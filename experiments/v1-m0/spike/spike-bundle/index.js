/**
 * M0-06 spike — Host 半。
 *
 * 唯一职责：注册一个 GET `/api/atspike/candidates`（经 connection 的鉴权 `/api` fence），
 * 返回固定候选列表，用来验证两件事：
 *   1) 第三方 bundle 的 Host 代码可以在真实 DSH 内通过 `connection.fetch.register` 注册路由；
 *   2) 插件自己的 client module 能从页面同源 fetch 到这条路由（cookie 鉴权）。
 *
 * 该文件不进入产品；spike 结束后随 bundle 一起停用/删除。
 */

const CANDIDATES_PATH = '/api/atspike/candidates';

/** 固定候选：覆盖 片段 / 素材 / 场景 / 区间 四种形态（与 README 的候选结构一致）。 */
const FIXTURES = Object.freeze([
  Object.freeze({ kind: 'clip', projectId: 'spike-demo', clipId: 'c-01', sceneId: 's-01', label: '开场镜头', detail: '0.0–2.5s · V1', startMs: 0, endMs: 2500 }),
  Object.freeze({ kind: 'clip', projectId: 'spike-demo', clipId: 'c-02', sceneId: 's-01', label: '产品特写', detail: '2.5–5.0s · V1', startMs: 2500, endMs: 5000 }),
  Object.freeze({ kind: 'scene', projectId: 'spike-demo', sceneId: 's-01', label: '场景 1', detail: '#1 · 0.0–5.0s' }),
  Object.freeze({ kind: 'asset', projectId: 'spike-demo', assetId: 'a-bgm', label: 'BGM·轻快', detail: 'audio/m4a · 30s', mediaType: 'audio/mp4' }),
  Object.freeze({ kind: 'range', projectId: 'spike-demo', label: '已选区间', detail: '1.2–3.4s', startMs: 1200, endMs: 3400 }),
]);

/** @param {string} query */
function filtered(query) {
  const needle = typeof query === 'string' ? query.trim().toLowerCase() : '';
  const items = needle === ''
    ? FIXTURES
    : FIXTURES.filter((item) => item.label.toLowerCase().includes(needle) || item.kind.includes(needle));
  return items.map((item) => ({ ...item }));
}

export const name = 'dsh-video-atspike';
export const inject = ['connection'];

/** Cordis Host plugin body. */
export function apply(ctx) {
  const report = (code, error) => {
    try {
      if (ctx && typeof ctx.logger === 'function') ctx.logger('dsh-video-atspike').warn?.(code, error);
      else console.warn(`[dsh-video-atspike] ${code}`, error);
    } catch {
      /* diagnostics must not break activation */
    }
  };

  ctx.effect(
    function registerCandidatesRoute() {
      try {
        return ctx.connection.fetch.register({
          path: CANDIDATES_PATH,
          methods: ['GET'],
          requestBody: 'buffered',
          fetch: async (request) => {
            const url = new URL(String(request.url), 'http://spike.invalid');
            const items = filtered(url.searchParams.get('q') || '');
            return new Response(JSON.stringify({ ok: true, items }), {
              headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
            });
          },
        });
      } catch (error) {
        report('candidates-route-registration-failed', error);
        return function noopDispose() {};
      }
    },
    'dsh-video-atspike: /api/atspike/candidates',
  );
}
