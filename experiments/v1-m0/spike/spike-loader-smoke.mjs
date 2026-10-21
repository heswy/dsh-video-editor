/**
 * M0-06 离线 loader smoke：在 Node 里用最小桩执行 `spike-bundle/client.js`，
 * 验证它符合 `window.__ModuleLoader__.load({id, factory})` 形态、apply 能拿到
 * 假 inputTriggers 并完成 registerSource（离线证据，不代表真实 DSH 可用性）。
 *
 * 运行：node experiments/v1-m0/spike/spike-loader-smoke.mjs
 * 期望：最后一行 `PASS ...`
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const clientPath = join(here, 'spike-bundle', 'client.js');
const sourceText = readFileSync(clientPath, 'utf8');
assert.ok(sourceText.includes("id: 'dsh-video-atspike'"), 'client.js must declare its package id');

let captured = null;
globalThis.window = {
  __ModuleLoader__: {
    load(spec) {
      captured = spec;
    },
  },
};
// client.js 是普通脚本（依赖 window），但没有 export；用 Function 在隔离作用域执行。
// eslint-disable-next-line no-new-func
new Function('window', sourceText)(globalThis.window);
assert.ok(captured !== null, 'loader.load must be called');
assert.equal(captured.id, 'dsh-video-atspike');

const registered = [];
const disposed = [];
const fakeService = {
  registerSource(src) {
    registered.push(src);
    return () => disposed.push(src.name);
  },
};
const fakeScope = {
  get: (name) => (name === 'inputTriggers' ? fakeService : undefined),
  effect: (fn) => {
    const off = fn();
    return () => { if (typeof off === 'function') off(); };
  },
};
const fakeCtx = {
  inject: (deps, cb) => {
    assert.deepEqual(deps, ['inputTriggers']);
    cb(fakeScope);
  },
};
const plugin = captured.factory(() => { throw new Error('spike requires no modules'); });
assert.equal(typeof plugin.apply, 'function');

// 假 fetch：本地兜底路径
globalThis.fetch = async (url) => {
  assert.match(String(url), /^api\/atspike\/candidates\?q=/u);
  return {
    ok: false,
    status: 404,
    json: async () => ({}),
  };
};

plugin.apply(fakeCtx);
await new Promise((resolve) => setTimeout(resolve, 10));

const state = globalThis.window.__DSH_ATSPIKE__;
assert.ok(state, 'debug global present');
assert.equal(state.applyRan, true);
assert.equal(state.serviceAvailable, true);
assert.equal(state.installed, true);
assert.equal(registered.length, 1);
assert.equal(registered[0].trigger, '@');
assert.equal(registered[0].name, 'dsh-video-atspike');

// 走一遍 candidates（fetch 404 → fallback）与 onPick/serialize
const rows = await registered[0].candidates({}, { query: '开场', quoted: false, drilled: false, signal: new AbortController().signal });
assert.equal(rows.length, 1);
assert.equal(rows[0].label, '开场镜头');
const pick = registered[0].onPick({ candidate: rows[0], action: 'pick' });
assert.equal(pick.insert.source, 'dsh-video-atspike');
assert.equal(pick.insert.appearance, 'file');
const serialized = await registered[0].codec.serialize(pick.insert.ref);
assert.match(serialized, /^@\[clip\]\(dshvideo:clip\/spike-demo\/c-01\)$/u);

// quoted 模式不参与
const quotedRows = await registered[0].candidates({}, { query: '', quoted: true, signal: new AbortController().signal });
assert.deepEqual(quotedRows, []);

console.log('ok loader format id/factory');
console.log('ok apply via ctx.inject(inputTriggers)');
console.log('ok registerSource called once');
console.log('ok candidates fallback + onPick + serialize');
console.log('ok quoted mode ignored');
console.log('PASS 5/5');
