/**
 * M0-06 离线适配层 smoke：只验证 `client-adapters.reference.mjs` 的纯逻辑与降级分支，
 * **不接触真实 DSH**（真实可用性见 README「必须真机验证」）。
 *
 * 运行：
 *   node experiments/v1-m0/spike/adapter-smoke.mjs
 * 期望：最后一行 `PASS 14/14`
 */

import assert from 'node:assert/strict';
import {
  ALLOWED_APPEARANCES,
  ISSUE,
  checkInputTriggers,
  createAtSourceAdapter,
  decodeRef,
  encodeRef,
  installAtSource,
  modelMentionFor,
  normalizeRows,
  serializeRef,
} from './client-adapters.reference.mjs';

const results = [];
function check(name, fn) {
  try {
    fn();
    results.push({ name, ok: true });
  } catch (error) {
    results.push({ name, ok: false, error });
  }
}
async function checkAsync(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
  } catch (error) {
    results.push({ name, ok: false, error });
  }
}

const fixtureItems = [
  { kind: 'clip', projectId: 'demo', clipId: 'c-01', sceneId: 's-01', label: '开场镜头', detail: '0.0–2.5s · V1', startMs: 0, endMs: 2500 },
  { kind: 'asset', projectId: 'demo', assetId: 'a-bgm', label: 'BGM·轻快', detail: 'audio/m4a · 30s', mediaType: 'audio/mp4' },
  { kind: 'scene', projectId: 'demo', sceneId: 's-01', label: '场景 1', detail: '#1 · 0.0–5.0s' },
  { kind: 'range', projectId: 'demo', label: '已选区间', detail: '1.2–3.4s', startMs: 1200, endMs: 3400 },
];

// 1) ref 编解码往返
check('ref encode/decode roundtrip', () => {
  const ref = encodeRef(fixtureItems[0]);
  assert.match(ref, /^dshvideo:clip\/demo\/c-01/u);
  const decoded = decodeRef(ref);
  assert.equal(decoded.kind, 'clip');
  assert.equal(decoded.projectId, 'demo');
  assert.equal(decoded.id, 'c-01');
  assert.equal(decoded.sceneId, 's-01');
  const range = decodeRef(encodeRef(fixtureItems[3]));
  assert.equal(range.kind, 'range');
  assert.equal(range.startMs, 1200);
  assert.equal(range.endMs, 3400);
});

// 2) 非法 kind 的编码抛错（内部被 toRow 捕获）
check('encodeRef rejects unknown kind', () => {
  assert.throws(() => encodeRef({ kind: 'nope', projectId: 'demo' }));
});

// 3) 行投影：去重/限量/安全 label/section
check('normalizeRows shape + dedupe + clamp', () => {
  const rows = normalizeRows([...fixtureItems, ...fixtureItems]);
  assert.equal(rows.length, 4);
  assert.equal(rows[0].label, '开场镜头');
  assert.equal(rows[0].section, '片段');
  assert.equal(rows[0].icon, 'file');
  assert.equal(rows[2].icon, 'folder');
  assert.equal(typeof rows[0].value, 'string');
  assert.ok(rows.length <= 8);
});

// 4) onPick → insert：appearance 落在官方 enum，clipboardText 与 label 一致
check('onPick insert stays inside draft schema', () => {
  const source = createAtSourceAdapter({ listItems: async () => fixtureItems });
  const rows = normalizeRows(fixtureItems);
  for (const row of rows) {
    const pick = source.onPick({ candidate: row, action: 'pick' });
    assert.ok(pick && pick.insert, 'insert expected');
    assert.equal(pick.insert.source, 'dsh-video');
    assert.ok(ALLOWED_APPEARANCES.includes(pick.insert.appearance));
    assert.equal(pick.insert.clipboardText, `@${row.label}`);
  }
});

// 5) 畸形 candidate → undefined（不抛、不产生 insert）
check('onPick malformed candidate returns undefined', () => {
  const issues = [];
  const source = createAtSourceAdapter({
    listItems: async () => [],
    report: (code) => issues.push(code),
  });
  assert.equal(source.onPick({ candidate: { value: 'not-json' }, action: 'pick' }), undefined);
  assert.equal(source.onPick({ candidate: null, action: 'pick' }), undefined);
  assert.ok(issues.includes(ISSUE.BAD_PICK));
});

// 6) serialize 产出模型可读 mention（不可识别 ref 也不 reject）
await checkAsync('serialize mention + unknown ref fallback', async () => {
  const ref = encodeRef(fixtureItems[0]);
  const text = await serializeRef(ref);
  assert.match(text, /^@\[clip\]\(dshvideo:clip\/demo\/c-01\)$/u);
  const weird = await serializeRef('garbage://');
  assert.equal(typeof weird, 'string');
  assert.ok(weird.length > 0);
});

// 7) candidates 抛错 → 空数组（不 reject），并上报
await checkAsync('candidates failure is swallowed to []', async () => {
  const issues = [];
  const source = createAtSourceAdapter({
    listItems: async () => {
      throw new Error('boom');
    },
    report: (code) => issues.push(code),
  });
  const rows = await source.candidates({}, { query: 'x', quoted: false, drilled: false, signal: new AbortController().signal });
  assert.deepEqual(rows, []);
  assert.ok(issues.includes(ISSUE.CANDIDATE_FAILED));
});

// 8) quoted 模式不污染官方 `@"` 文件检索
await checkAsync('quoted mode returns []', async () => {
  const source = createAtSourceAdapter({ listItems: async () => fixtureItems });
  const rows = await source.candidates({}, { query: '', quoted: true, signal: new AbortController().signal });
  assert.deepEqual(rows, []);
});

// 9) 服务缺失 → 不注册、不抛、有结构化 code
check('install degrades when service missing', () => {
  const issues = [];
  const result = installAtSource(
    { get: () => undefined },
    { listItems: async () => [], report: (code) => issues.push(code) },
  );
  assert.equal(result.installed, false);
  assert.equal(result.code, ISSUE.SERVICE_UNAVAILABLE);
  assert.ok(issues.includes(ISSUE.SERVICE_UNAVAILABLE));
});

// 10) ctx.get 抛错 → 结构化 THROWN
check('install degrades when ctx.get throws', () => {
  const result = installAtSource(
    { get: () => { throw new Error('dead context'); } },
    { listItems: async () => [] },
  );
  assert.equal(result.installed, false);
  assert.equal(result.code, ISSUE.SERVICE_THROWN);
});

// 11) 正常注册：registerSource 被调用、dispose 处理 effect 清理
check('install registers source through ctx.effect', () => {
  const registered = [];
  const disposed = [];
  const fakeCtx = {
    get: (name) => (name === 'inputTriggers'
      ? { registerSource: (src) => { registered.push(src); return () => disposed.push(src.name); } }
      : undefined),
    effect: (fn) => {
      const off = fn();
      return () => { if (typeof off === 'function') off(); };
    },
  };
  const result = installAtSource(fakeCtx, { listItems: async () => fixtureItems });
  assert.equal(result.installed, true);
  assert.equal(registered.length, 1);
  assert.equal(registered[0].trigger, '@');
  assert.equal(registered[0].name, 'dsh-video');
  assert.equal(typeof result.dispose, 'function');
  result.dispose();
  assert.deepEqual(disposed, ['dsh-video']);
});

// 12) registerSource 抛错（重复注册/API 变化）→ 结构化失败，不炸 panel
check('install degrades when registerSource throws', () => {
  const issues = [];
  const fakeCtx = {
    get: () => ({ registerSource: () => { throw new Error('slash source "@dsh-video" is already registered'); } }),
    effect: (fn) => fn(),
  };
  const result = installAtSource(fakeCtx, { listItems: async () => [], report: (code) => issues.push(code) });
  assert.equal(result.installed, false);
  assert.equal(result.code, ISSUE.REGISTER_FAILED);
  assert.ok(issues.includes(ISSUE.REGISTER_FAILED));
});

// 13) modelMentionFor 对 range 的形态
check('model mention for range', () => {
  assert.equal(
    modelMentionFor(encodeRef(fixtureItems[3])),
    '@[range](dshvideo:range/demo/1200-3400)',
  );
});

// 14) checkInputTriggers 成功路径
check('checkInputTriggers ok path', () => {
  const service = { registerSource: () => () => {} };
  assert.deepEqual(checkInputTriggers({ get: () => service }), { ok: true, service });
});

const failed = results.filter((entry) => entry.ok !== true);
for (const entry of results) {
  if (entry.ok === true) console.log(`ok ${entry.name}`);
  else console.error(`FAIL ${entry.name}: ${entry.error && entry.error.stack ? entry.error.stack : entry.error}`);
}
console.log(`\n${failed.length === 0 ? 'PASS' : 'FAIL'} ${results.length - failed.length}/${results.length}`);
process.exitCode = failed.length === 0 ? 0 : 1;
