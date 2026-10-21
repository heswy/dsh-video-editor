/**
 * M0-06 spike — 浏览器半（第三方 bundle 的 client.js）。
 *
 * 验证目标（真实 DSH，需 Lead 授权后安装）：
 *   A. 第三方 client module 能否拿到客户端服务 `ctx.inputTriggers`（cordis inject / ctx.inject）；
 *   B. 能否 `registerSource` 一个 trigger 为 `@` 的 source；
 *   C. `candidates` → `onPick` → chip 插入 → 提交时 `codec.serialize` 是否全链路通；
 *   D. chip 是否满足 ui-conversation 的 draft schema（刷新后草稿能否恢复）；
 *   E. 自己的 client 能否同源 fetch 自己 Host 半注册的 `/api/atspike/candidates`。
 *
 * 诊断入口：页面 console 里看 `window.__DSH_ATSPIKE__`（phase / 计数 / lastError）。
 * 该文件不进入产品；spike 结束随 bundle 停用/删除。
 */
window.__ModuleLoader__.load({
  id: 'dsh-video-atspike',
  factory: function factory(require) {
    var SOURCE_NAME = 'dsh-video-atspike';
    var ROUTE = 'api/atspike/candidates';
    var MAX_ROWS = 8;
    var ALLOWED_APPEARANCES = ['session', 'file', 'folder'];

    // 本地兜底候选：与 Host 半 fixture 保持一致；Host 路由不可用时仍能验证 @ 菜单。
    var FALLBACK_ITEMS = [
      { kind: 'clip', projectId: 'spike-demo', clipId: 'c-01', sceneId: 's-01', label: '开场镜头', detail: '0.0–2.5s · V1' },
      { kind: 'clip', projectId: 'spike-demo', clipId: 'c-02', sceneId: 's-01', label: '产品特写', detail: '2.5–5.0s · V1' },
      { kind: 'scene', projectId: 'spike-demo', sceneId: 's-01', label: '场景 1', detail: '#1 · 0.0–5.0s' },
      { kind: 'asset', projectId: 'spike-demo', assetId: 'a-bgm', label: 'BGM·轻快', detail: 'audio/m4a · 30s' },
      { kind: 'range', projectId: 'spike-demo', label: '已选区间', detail: '1.2–3.4s', startMs: 1200, endMs: 3400 },
    ];

    var state = {
      moduleLoaded: true,
      applyRan: false,
      serviceAvailable: false,
      installed: false,
      phase: 'module-loaded',
      fetchMode: 'none',
      rowsServed: 0,
      pickCount: 0,
      serializeCount: 0,
      serializeFallback: 0,
      candidateErrors: 0,
      lastError: null,
      lastSerializedText: null,
      registeredSource: null,
    };
    try {
      window.__DSH_ATSPIKE__ = state;
    } catch (error) {
      /* ignore */
    }

    function note(error) {
      state.lastError = error && error.stack ? String(error.stack) : String(error);
      try {
        console.warn('[dsh-video-atspike]', error);
      } catch (ignored) {
        /* ignore */
      }
    }

    function sanitizeLabel(value) {
      if (typeof value !== 'string') return '';
      var cleaned = value.replace(/[\u0000-\u001f\u007f-\u009f"]/gu, ' ').replace(/\s+/gu, ' ').trim();
      return cleaned.length > 48 ? cleaned.slice(0, 47) + '…' : cleaned;
    }

    function encodeRef(item) {
      var project = encodeURIComponent(item.projectId || '');
      if (item.kind === 'clip') return 'dshvideo:clip/' + project + '/' + encodeURIComponent(item.clipId || '');
      if (item.kind === 'asset') return 'dshvideo:asset/' + project + '/' + encodeURIComponent(item.assetId || '');
      if (item.kind === 'scene') return 'dshvideo:scene/' + project + '/' + encodeURIComponent(item.sceneId || '');
      if (item.kind === 'range') return 'dshvideo:range/' + project + '/' + Math.max(0, Math.round(item.startMs || 0)) + '-' + Math.max(0, Math.round(item.endMs || 0));
      throw new TypeError('unknown ref kind');
    }

    function toRow(item) {
      if (item === null || typeof item !== 'object' || typeof item.projectId !== 'string' || item.projectId === '') return null;
      var label = sanitizeLabel(item.label) || '(未命名引用)';
      var ref;
      try {
        ref = encodeRef(item);
      } catch (error) {
        return null;
      }
      var sectionOf = { clip: '片段', asset: '素材', scene: '场景', range: '区间' };
      return {
        name: label,
        label: label,
        description: typeof item.detail === 'string' ? item.detail : undefined,
        icon: item.kind === 'scene' ? 'folder' : 'file',
        section: sectionOf[item.kind] || '引用',
        value: JSON.stringify({ v: 1, ref: ref, label: label, kind: item.kind }),
      };
    }

    function normalizeRows(items) {
      var rows = [];
      var seen = {};
      var list = Array.isArray(items) ? items : [];
      for (var i = 0; i < list.length && rows.length < MAX_ROWS; i += 1) {
        var row = toRow(list[i]);
        if (row === null || seen[row.value] === true) continue;
        seen[row.value] = true;
        rows.push(row);
      }
      return rows;
    }

    // 真实 DSH 发现（2026-10-21）：serialized 文本若以 `@...` 开头且不含空白，会被宿主
    // 内置 @file userText 规则（/(?<!\S)(@"[^"\n]+"|@[^\s]+)/gu）当成文件引用，
    // chip 只显示路径最后一段（如 `c-01)` / `a-bgm)`）。因此改用**行内代码**包住稳定
    // token：反引号在 `@` 前，文件规则不匹配；模型仍能读到完整 token。
    // 产品侧（M5）应进一步注册 `ctx.uiConversation.userText` 规则渲染自己的 chip。
    function fallbackText(ref) {
      var text = String(ref == null ? '' : ref).replace(/[`\u0000-\u001f\u007f-\u009f]/gu, '').slice(0, 160);
      return '`@dshvideo:unparsed/' + (text || 'invalid') + '`';
    }

    function modelMention(ref) {
      var match = /^dshvideo:(clip|asset|scene|range)\/([^/]+)\/([^?]*)/u.exec(String(ref == null ? '' : ref));
      if (match === null) return fallbackText(ref);
      return '`@dshvideo:' + match[1] + '/' + match[2] + '/' + match[3] + '`';
    }

    /** total：绝不 reject，否则 ui-conversation 会拒绝提交并回滚草稿。 */
    function serializeRef(ref) {
      state.serializeCount += 1;
      try {
        var text = modelMention(ref);
        state.lastSerializedText = text;
        return Promise.resolve(text);
      } catch (error) {
        state.serializeFallback += 1;
        note(error);
        var fallback = fallbackText(ref);
        state.lastSerializedText = fallback;
        return Promise.resolve(fallback);
      }
    }

    /** 同源 fetch 自己的 Host 路由；失败时用本地兜底并记录 fetchMode。 */
    function listItems(request) {
      var req = request || {};
      var signal = req.signal;
      var query = typeof req.query === 'string' ? req.query : '';
      return fetch(ROUTE + '?q=' + encodeURIComponent(query), { method: 'GET', credentials: 'same-origin', signal: signal })
        .then(function onResponse(response) {
          if (response.ok !== true) throw new Error('atspike http ' + response.status);
          return response.json();
        })
        .then(function onJson(payload) {
          state.fetchMode = 'http';
          return Array.isArray(payload && payload.items) ? payload.items : [];
        })
        .catch(function onFetchError(error) {
          if (signal && signal.aborted) return [];
          state.candidateErrors += 1;
          state.fetchMode = 'fallback';
          note(error);
          var needle = query.trim().toLowerCase();
          return FALLBACK_ITEMS.filter(function match(item) {
            return needle === '' || item.label.toLowerCase().indexOf(needle) !== -1;
          });
        });
    }

    function createSource() {
      return {
        trigger: '@',
        name: SOURCE_NAME,
        showGroupTitle: false,
        order: 50,
        candidates: function candidates(_session, request) {
          var req = request || {};
          if (req.quoted === true) return Promise.resolve([]);
          return listItems({ query: typeof req.query === 'string' ? req.query : '', signal: req.signal }).then(function onItems(items) {
            var rows = normalizeRows(items);
            state.rowsServed += rows.length;
            return rows;
          });
        },
        onPick: function onPick(pick) {
          var candidate = pick && pick.candidate;
          var parsed;
          try {
            parsed = JSON.parse(candidate && typeof candidate.value === 'string' ? candidate.value : '');
          } catch (error) {
            note(error);
            return undefined;
          }
          if (parsed === null || typeof parsed !== 'object' || typeof parsed.ref !== 'string') return undefined;
          var label = sanitizeLabel(parsed.label) || '引用';
          var appearance = ALLOWED_APPEARANCES.indexOf(parsed.kind === 'scene' ? 'folder' : 'file') !== -1
            ? (parsed.kind === 'scene' ? 'folder' : 'file')
            : 'file';
          state.pickCount += 1;
          return {
            insert: {
              source: SOURCE_NAME,
              ref: parsed.ref,
              label: label,
              appearance: appearance,
              // 必须与 draft.text 中的文本 span 完全一致（ui-conversation draft schema）。
              clipboardText: '@' + label,
            },
          };
        },
        codec: {
          serialize: function serialize(ref) {
            return serializeRef(ref);
          },
        },
      };
    }

    function register(ctx, scope) {
      var service = null;
      try {
        service = scope && typeof scope.get === 'function' ? scope.get('inputTriggers') : null;
      } catch (error) {
        note(error);
      }
      if (service == null && ctx && typeof ctx.get === 'function') {
        try {
          service = ctx.get('inputTriggers');
        } catch (error) {
          note(error);
        }
      }
      if (service == null || typeof service.registerSource !== 'function') {
        state.phase = 'service-unavailable';
        note('inputTriggers service unavailable');
        return;
      }
      state.serviceAvailable = true;
      var source = createSource();
      var owner = scope && typeof scope.effect === 'function' ? scope : ctx;
      try {
        owner.effect(function registerSourceEffect() {
          return service.registerSource(source);
        }, 'dsh-video-atspike: @ source');
        state.installed = true;
        state.registeredSource = { trigger: source.trigger, name: source.name };
        state.phase = 'registered';
      } catch (error) {
        state.phase = 'register-failed';
        note(error);
      }
    }

    function apply(ctx) {
      state.applyRan = true;
      state.phase = 'apply-ran';
      try {
        if (ctx && typeof ctx.inject === 'function') {
          // 可选服务按官方 practices：用 ctx.inject 等待 inputTriggers，避免插件整体不激活。
          ctx.inject(['inputTriggers'], function onService(scope) {
            register(ctx, scope);
          });
          state.phase = 'service-pending';
          return;
        }
        register(ctx, ctx);
      } catch (error) {
        state.phase = 'apply-failed';
        note(error);
      }
    }

    return { inject: [], apply: apply };
  },
});
