/**
 * M0-06 草案：第三方 bundle 在 DSH 原生 Composer 注册 `@` source 的薄适配层。
 *
 * 状态：**未接入产品**。本文件不被 client.js import；生产集成时把下列函数复制进
 * `client.js` 的 `window.__ModuleLoader__.load({ factory(require){ ... } })` 作用域内，
 * 并去掉 `export`（或在 bundle 构建时内联）。真实 DSH 可用性尚未验证（见 README）。
 *
 * 证据基础（asar 只读，路径相对 /Applications/DeepSeek Harness.app/Contents/Resources/app.asar/）：
 *   dsh/node_modules/@deepseek-ai/dsh-client-ui-input-trigger/lib/client.js:1250  serializeReference(source, ref, signal)
 *   dsh/node_modules/@deepseek-ai/dsh-client-ui-input-trigger/lib/client.js:1557  registerSource(src) —— (trigger,name) 重复时 throw
 *   dsh/node_modules/@deepseek-ai/dsh-client-ui-input-trigger/lib/client.js:1780 候选行渲染：name/label/description/icon/section/value/drill
 *   dsh/node_modules/@deepseek-ai/dsh-client-ui-reference/lib/client.js:253   inject 列表含 'inputTriggers'
 *   dsh/node_modules/@deepseek-ai/dsh-client-ui-reference/lib/client.js:295   trigger:"@"、candidates、onPick、codec
 *   dsh/node_modules/@deepseek-ai/dsh-client-ui-reference/lib/client.js:369   ctx.effect(() => inputTriggers.registerSource(source))
 *   dsh/node_modules/@deepseek-ai/dsh-client-ui-conversation/lib/client.js:4333 草稿 referenceSchema
 *   dsh/node_modules/@deepseek-ai/dsh-client-ui-conversation/lib/client.js:4339 appearance 仅 enum(session|file|folder)
 *   dsh/node_modules/@deepseek-ai/dsh-client-ui-conversation/lib/client.js:15512 提交时 inputTriggers.serializeReference(...)
 *
 * 契约摘要（来自上述源码 + ui-input-trigger README:29-35）：
 *   source = {
 *     trigger: '@', name: 全局唯一（'@' 下官方已占用 'reference'）,
 *     showGroupTitle?: false, order?: number,
 *     warm?(projection),  // 可选预取
 *     candidates(session, { query, quoted, drilled, signal }) => Promise<row[]>,
 *     header?(session, req), onPick({candidate, action}) => insert|text|undefined,
 *     openReference?(session, reference) => boolean,
 *     codec: { serialize(ref, signal) => Promise<string> },  // clipboardText 钩子当前未被消费
 *     lexicon?(projection), subscribeLexicon?(projection, cb),
 *     matchSpace?/matchEnter?/matchClaim?  // 本适配层不需要
 *   }
 *   row = { name, label?, description?, icon?, section?, value, drill? }
 *   insert = { source, ref, label, appearance?: 'session'|'file'|'folder', clipboardText }
 *
 * 失败语义（决定了本文件的降级写法）：
 *   - candidates 抛错 → 该 source 静默无行（有 console 记录），不会打断菜单；
 *   - codec.serialize 抛错 → **提交被拒绝并回滚草稿**（不是静默降级），因此 serialize 必须 total；
 *   - appearance 越界 → 草稿持久化 schema 校验失败，刷新后草稿被丢弃（readConversationDraft 的 catch 返回空）；
 *   - 插件停用后已有 chip 的 owner 缺失 → serializeReference reject → 含该 chip 的草稿无法发送。
 */

export const AT_TRIGGER = '@';
export const AT_SOURCE_NAME = 'dsh-video'; // 必须与官方 'reference' 区分；不要用 'reference'
export const REF_SCHEME = 'dshvideo';
export const ALLOWED_APPEARANCES = Object.freeze(['session', 'file', 'folder']);
export const MAX_ROWS = 8;
export const MAX_LABEL_LEN = 48;

/** @typedef {'clip'|'asset'|'scene'|'range'} RefKind */
/**
 * @typedef {object} RefItem 候选数据（Host 权威，UI 只投影）
 * @property {RefKind} kind
 * @property {string} projectId
 * @property {string} [clipId]
 * @property {string} [assetId]
 * @property {string} [sceneId]
 * @property {string} label        显示名（会做安全化）
 * @property {string} [detail]     次要说明（如 0.0–2.5s / 轨道 / 媒体类型）
 * @property {number} [startMs]
 * @property {number} [endMs]
 * @property {number} [durationMs]
 * @property {string} [mediaType]
 */

/** 错误码：全部用于 report()（Host/console 可观测），不向用户弹窗。 */
export const ISSUE = Object.freeze({
  SERVICE_UNAVAILABLE: 'AT_SERVICE_UNAVAILABLE',
  SERVICE_THROWN: 'AT_SERVICE_THROWN',
  REGISTER_FAILED: 'AT_SOURCE_REGISTER_FAILED',
  CANDIDATE_FAILED: 'AT_CANDIDATES_FAILED',
  SERIALIZE_FALLBACK: 'AT_SERIALIZE_FALLBACK',
  BAD_PICK: 'AT_BAD_PICK',
});

/** 去掉控制字符/引号，折叠空白；用于 chip 文本与 console。 */
export function sanitizeLabel(value) {
  if (typeof value !== 'string') return '';
  const cleaned = value
    .replace(/[\u0000-\u001f\u007f-\u009f"]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
  return cleaned.length > MAX_LABEL_LEN ? `${cleaned.slice(0, MAX_LABEL_LEN - 1)}…` : cleaned;
}

/** @param {RefItem} item @returns {string} 稳定、可解析的 ref（模型不直接见，见 serializeRef） */
export function encodeRef(item) {
  const kind = item.kind;
  const project = encodeURIComponent(item.projectId);
  if (!['clip', 'asset', 'scene', 'range'].includes(kind)) throw new TypeError(`unknown ref kind: ${String(kind)}`);
  if (kind === 'clip') {
    const id = encodeURIComponent(item.clipId || '');
    const scene = item.sceneId ? `?scene=${encodeURIComponent(item.sceneId)}` : '';
    return `${REF_SCHEME}:clip/${project}/${id}${scene}`;
  }
  if (kind === 'asset') return `${REF_SCHEME}:asset/${project}/${encodeURIComponent(item.assetId || '')}`;
  if (kind === 'scene') return `${REF_SCHEME}:scene/${project}/${encodeURIComponent(item.sceneId || '')}`;
  return `${REF_SCHEME}:range/${project}/${Math.max(0, Math.round(item.startMs || 0))}-${Math.max(0, Math.round(item.endMs || 0))}`;
}

/** 宽容解析；任何畸形输入返回 null（serialize 再走 fallback，不抛）。 */
export function decodeRef(ref) {
  if (typeof ref !== 'string' || ref.length === 0 || ref.length > 512) return null;
  const m = /^dshvideo:(clip|asset|scene|range)\/([^/]+)\/([^?]*)(?:\?(.*))?$/u.exec(ref);
  if (m === null) return null;
  try {
    const kind = m[1];
    const projectId = decodeURIComponent(m[2]);
    if (kind === 'range') {
      const parts = m[3].split('-');
      const startMs = Number(parts[0]);
      const endMs = Number(parts[1]);
      if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return null;
      return { kind, projectId, startMs, endMs };
    }
    const id = decodeURIComponent(m[3]);
    if (id === '') return null;
    const sceneId = m[4] ? decodeURIComponent(new URLSearchParams(m[4]).get('scene') || '') : '';
    return kind === 'scene' ? { kind, projectId, sceneId: id } : { kind, projectId, id, ...(sceneId ? { sceneId } : {}) };
  } catch {
    return null;
  }
}

/**
 * token 用**行内代码**包裹的原因（真实 DSH 2026-10-21 实测）：
 * 宿主 ui-reference 的 `@file` userText 规则为 `/(-|^)(?<!\S)(@"[^"\n]+"|@[^\s]+)/gu`
 * 一类语法：任何以 `@` 开头且不含空白的 token 会被当成文件引用渲染，chip label 取路径最后
 * 一段（markdown-link 形态 `@[clip](dshvideo:...)` 会显示成 `c-01)`）。反引号在 `@` 前使
 * 该规则不匹配，模型仍能读到完整 token。产品侧 M5 应注册 `ctx.uiConversation.userText`
 * 规则，把自定义 token 渲染成真正的片段/素材 chip（spike 未做该步）。
 */
export function fallbackModelText(ref) {
  const parsed = decodeRef(ref);
  const token = parsed === null
    ? `@${REF_SCHEME}:unparsed/${sanitizeLabel(String(ref)).slice(0, 64)}`
    : parsed.kind === 'range'
      ? `@${REF_SCHEME}:range/${parsed.projectId}/${parsed.startMs}-${parsed.endMs}`
      : `@${REF_SCHEME}:${parsed.kind}/${parsed.projectId}/${parsed.kind === 'scene' ? parsed.sceneId : parsed.id}`;
  return '`' + token + '`';
}

/** 模型可见形态：行内代码包住稳定 token，避免与宿主 @file 语法冲突。 */
export function modelMentionFor(ref) {
  const parsed = decodeRef(ref);
  if (parsed === null) return fallbackModelText(ref);
  const target = parsed.kind === 'range'
    ? `${parsed.startMs}-${parsed.endMs}`
    : parsed.kind === 'scene' ? parsed.sceneId : parsed.id;
  return '`@' + REF_SCHEME + ':' + parsed.kind + '/' + parsed.projectId + '/' + target + '`';
}

/**
 * 候选 item → 菜单 row。`value` 是不透明字符串（官方用 JSON.stringify）。
 * @param {RefItem} item
 * @returns {{name:string,label:string,description?:string,icon?:string,section?:string,value:string}|null}
 */
export function toRow(item) {
  if (item === null || typeof item !== 'object') return null;
  if (typeof item.projectId !== 'string' || item.projectId.length === 0) return null;
  const label = sanitizeLabel(item.label) || sanitizeLabel(item.clipId || item.assetId || item.sceneId || '') || '(未命名)';
  let ref;
  try {
    ref = encodeRef(item);
  } catch {
    return null;
  }
  const sectionOf = { clip: '片段', asset: '素材', scene: '场景', range: '区间' };
  const description = typeof item.detail === 'string' && item.detail.trim() !== '' ? item.detail.trim() : undefined;
  return {
    name: label,
    label,
    ...(description === undefined ? {} : { description }),
    // icon 只给官方已知 kind；未知字符串交给 ReferenceIconRegular 可能无图标。
    icon: item.kind === 'scene' ? 'folder' : 'file',
    section: sectionOf[item.kind] || '引用',
    value: JSON.stringify({ v: 1, ref, label, kind: item.kind }),
  };
}

/** 批量投影：过滤 null、去重、限量。 */
export function normalizeRows(items) {
  const rows = [];
  const seen = new Set();
  for (const item of Array.isArray(items) ? items : []) {
    const row = toRow(item);
    if (row === null || seen.has(row.value)) continue;
    seen.add(row.value);
    rows.push(row);
    if (rows.length >= MAX_ROWS) break;
  }
  return rows;
}

/** parseCandidate → insert；无法解析返回 undefined（菜单手势保持原样）。 */
export function pickToInsert(candidate, report) {
  let parsed;
  try {
    parsed = JSON.parse(candidate && typeof candidate.value === 'string' ? candidate.value : '');
  } catch {
    report && report(ISSUE.BAD_PICK, candidate);
    return undefined;
  }
  if (parsed === null || typeof parsed !== 'object' || typeof parsed.ref !== 'string') {
    report && report(ISSUE.BAD_PICK, candidate);
    return undefined;
  }
  const label = sanitizeLabel(parsed.label) || sanitizeLabel(parsed.ref) || '引用';
  // appearance 必须落在官方 enum 内，否则草稿持久化 schema 会拒绝整份草稿。
  const appearance = ALLOWED_APPEARANCES.includes(parsed.kind === 'scene' ? 'folder' : 'file')
    ? (parsed.kind === 'scene' ? 'folder' : 'file')
    : 'file';
  return {
    insert: {
      source: AT_SOURCE_NAME,
      ref: parsed.ref,
      label,
      appearance,
      // chip 在编辑器里的文本投影；draft schema 要求它与 draft.text 的对应 span 完全一致。
      clipboardText: `@${label}`,
    },
  };
}

/**
 * serialize 必须是 total 函数：内部 catch 后走 fallback，绝不 reject。
 * 原因：ui-conversation 提交时 await inputTriggers.serializeReference(...)，reject 会
 * 阻止发送并回滚草稿（client.js:15471-15522 的 settleDetachedFailure）。
 * @param {string} ref @param {(issue:string, error?:unknown)=>void} [report]
 * @returns {Promise<string>}
 */
export function serializeRef(ref, report) {
  try {
    const text = modelMentionFor(ref);
    return Promise.resolve(text);
  } catch (error) {
    report && report(ISSUE.SERIALIZE_FALLBACK, error);
    try {
      return Promise.resolve(fallbackModelText(ref));
    } catch {
      return Promise.resolve(`@${REF_SCHEME}:invalid`);
    }
  }
}

/**
 * 构造 source 对象（纯数据，不做注册）。listItems 由调用方注入：
 * 通常 = 插件自己的鉴权 Host 路由（connection.fetch 注册），不要直连 worker。
 * @param {object} options
 * @param {(req:{query:string, signal:AbortSignal}) => Promise<RefItem[]>} options.listItems
 * @param {(issue:string, error?:unknown) => void} [options.report]
 * @param {number} [options.order]
 */
export function createAtSourceAdapter(options) {
  const report = typeof options.report === 'function' ? options.report : function noop() {};
  const listItems = options.listItems;
  if (typeof listItems !== 'function') throw new TypeError('createAtSourceAdapter: listItems is required');
  return {
    trigger: AT_TRIGGER,
    name: AT_SOURCE_NAME,
    showGroupTitle: false,
    order: typeof options.order === 'number' ? options.order : 50,
    async candidates(_session, request) {
      const req = request || {};
      if (req.quoted === true) return []; // `@"` 是官方文件路径语法，本 source 不参与
      try {
        const items = await listItems({ query: typeof req.query === 'string' ? req.query : '', signal: req.signal });
        return normalizeRows(items);
      } catch (error) {
        if (req.signal && req.signal.aborted) return [];
        report(ISSUE.CANDIDATE_FAILED, error);
        return [];
      }
    },
    onPick(pick) {
      return pickToInsert(pick && pick.candidate, report);
    },
    codec: {
      serialize: (ref) => serializeRef(ref, report),
    },
  };
}

/**
 * 服务自检。第三方 client 通过 cordis `inject: ['inputTriggers']` 或 `ctx.get` 拿到服务；
 * 任一环节异常都不抛到 apply（否则整个插件 panel 可能不渲染）。
 * @returns {{ok:boolean, service?:any, code?:string, error?:unknown}}
 */
export function checkInputTriggers(ctx) {
  if (ctx === null || typeof ctx !== 'object') return { ok: false, code: ISSUE.SERVICE_UNAVAILABLE };
  let service;
  try {
    service = typeof ctx.get === 'function' ? ctx.get('inputTriggers') : undefined;
  } catch (error) {
    return { ok: false, code: ISSUE.SERVICE_THROWN, error };
  }
  if (!service || typeof service.registerSource !== 'function') return { ok: false, code: ISSUE.SERVICE_UNAVAILABLE };
  return { ok: true, service };
}

/**
 * 安装：自检 → 注册 → 失败降级（返回结构化结果，不抛）。
 * 生产集成示例（client.js 的 apply 内）：
 *   installAtSource(ctx, { listItems: fetchAtCandidates, report: reportOnce });
 *   // 返回 installed=false 时面板仍可用，仅没有 @ 菜单。
 * @param {object} ctx cordis client root context
 * @param {{listItems:Function, report?:Function, order?:number}} options
 * @returns {{installed:boolean, code?:string, dispose?:Function, adapter?:object}}
 */
export function installAtSource(ctx, options) {
  const report = typeof options.report === 'function' ? options.report : function noop() {};
  const check = checkInputTriggers(ctx);
  if (check.ok !== true) {
    report(check.code, check.error);
    return { installed: false, code: check.code };
  }
  let adapter;
  try {
    adapter = createAtSourceAdapter({ listItems: options.listItems, report, order: options.order });
  } catch (error) {
    report(ISSUE.REGISTER_FAILED, error);
    return { installed: false, code: ISSUE.REGISTER_FAILED };
  }
  try {
    // 与官方向导一致：注册是 effect 资源，必须由 ctx.effect 持有 disposer。
    const dispose = ctx.effect(() => check.service.registerSource(adapter), 'dsh-video: @ source');
    return { installed: true, adapter, dispose };
  } catch (error) {
    // 典型原因：同名 source 已注册（registerSource throws）、ctx.effect 不可用。
    report(ISSUE.REGISTER_FAILED, error);
    return { installed: false, code: ISSUE.REGISTER_FAILED, adapter };
  }
}

/**
 * 默认候选抓取：走插件自己的鉴权 Host 路由（文档相对路径，同源带 cookie）。
 * 生产实现应与 dsh-video 现有 `fetch('api/dsh-video/request', ...)` 同款。
 * @param {string} routePath 例如 'api/dsh-video/at-candidates'
 * @returns {(req:{query:string,signal:AbortSignal}) => Promise<RefItem[]>}
 */
export function createHttpLister(routePath) {
  return async function list(req) {
    const url = `${routePath}?q=${encodeURIComponent(req.query || '')}`;
    const response = await fetch(url, { method: 'GET', credentials: 'same-origin', signal: req.signal });
    if (response.ok !== true) throw new Error(`at-candidates http ${response.status}`);
    const payload = await response.json();
    return Array.isArray(payload && payload.items) ? payload.items : [];
  };
}
