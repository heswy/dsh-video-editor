/**
 * M0-03 preview harness server (dev-only, NOT product code).
 *
 * Serves exactly three things on loopback, mirroring the shape of the product
 * snapshot route (see host/snapshot.js) so the browser behaviour is comparable:
 *   1. `/`                 parent page: stand-in for the DSH plugin panel.
 *   2. `/composition`      the controlled composition document, loaded inside
 *                          `<iframe sandbox="allow-scripts">` (opaque origin).
 *   3. `/media/<name>`     allowlisted media with real HTTP Range support.
 *
 * Query knobs:
 *   csp  = absent | self | star | origin | defaultself   (composition CSP header)
 *   auto = none | muted | unmuted                        (autoplay attempt on load)
 *   range= on | off                                      (Range support toggle)
 *
 * The server records every media request (method, Range header, status, bytes)
 * so the runner can prove whether Chrome really asked for ranges.
 */
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, sep } from 'node:path';

const MEDIA = new Map([
  ['clip-30s.mp4', 'video/mp4'],
  ['clip-120s.mp4', 'video/mp4'],
  ['bgm-30s.wav', 'audio/wav'],
]);

const CSP_MODES = new Set(['absent', 'self', 'star', 'origin', 'defaultself']);
const AUTO_MODES = new Set(['none', 'muted', 'unmuted']);

function compositionCsp(mode, origin) {
  const base = [
    "default-src 'none'",
    "script-src 'unsafe-inline'",
    "style-src 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "connect-src 'none'",
  ];
  if (mode === 'absent') return null;
  if (mode === 'self') return [...base, "media-src 'self'"].join('; ');
  if (mode === 'star') return [...base, 'media-src *'].join('; ');
  if (mode === 'origin') return [...base, `media-src ${origin} blob:`].join('; ');
  if (mode === 'defaultself') return ["default-src 'self'", "script-src 'unsafe-inline'", "style-src 'unsafe-inline'", "img-src 'self' data: blob:", "connect-src 'none'"].join('; ');
  throw new Error('bad csp mode');
}

function parentHtml(params) {
  const iframeSrc = `/composition?csp=${params.csp}&auto=${params.auto}`;
  const allowAttribute = params.allow === '0' ? '' : 'allow="autoplay; fullscreen" ';
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>M0-03 parent (plugin panel stand-in)</title>
<style>
html,body{margin:0;background:#15171a;color:#e8edf1;font:14px/1.5 -apple-system,BlinkMacSystemFont,sans-serif;}
main{display:flex;flex-direction:column;align-items:center;gap:10px;padding:12px;}
header{display:flex;gap:8px;align-items:center;font-size:13px;color:#9fb0bd;}
#stage{width:640px;height:360px;border:1px solid #3a444e;border-radius:8px;overflow:hidden;background:#000;}
iframe{display:block;width:640px;height:360px;border:0;}
#log{width:640px;max-height:140px;overflow:auto;background:#0f1113;border:1px solid #2b333a;border-radius:6px;padding:8px;font:12px/1.45 ui-monospace,monospace;white-space:pre-wrap;}
</style></head><body><main>
<header><b id="title">M0-03</b><span id="status">loading</span></header>
<div id="stage"><iframe id="preview" title="isolated composition preview" sandbox="allow-scripts" referrerpolicy="no-referrer" ${allowAttribute}src="${iframeSrc}"></iframe></div>
<div id="log"></div>
<audio id="paudio" src="/media/bgm-30s.wav" preload="auto" muted></audio>
</main>
<script>
(() => {
  const frame = document.getElementById('preview');
  const logEl = document.getElementById('log');
  const parentState = window.__m0parent = {
    inbox: [],            // every message from the sandboxed child
    events: [],           // local parent-side actions and results
    childOrigin: null,
    record(entry) { parentState.inbox.push(entry); if (parentState.inbox.length > 500) parentState.inbox.shift(); logEl.textContent = JSON.stringify(entry).slice(0, 400) + '\\n' + logEl.textContent; },
    rec(kind, extra) { const item = Object.assign({ channel: 'm0-parent-local', kind, at: Date.now() }, extra || {}); parentState.events.push(item); return item; },
    send(message) { frame.contentWindow.postMessage(Object.assign({ channel: 'm0-parent' }, message), '*'); },
    waitForResult(id, timeoutMs) {
      const started = Date.now();
      return new Promise((resolve) => {
        const tick = () => {
          const found = parentState.inbox.find((m) => m && m.type === 'result' && m.id === id);
          if (found) return resolve(found);
          if (Date.now() - started > (timeoutMs || 8000)) return resolve({ type: 'result', id, ok: false, timeout: true });
          setTimeout(tick, 100);
        };
        tick();
      });
    },
    // ---- parent-side fallback probes (audio outside the sandboxed iframe) ----
    audioPlayUnmuted() {
      const audio = document.getElementById('paudio');
      audio.muted = false;
      parentState.rec('parent-audio-play-attempt');
      return audio.play().then(() => ({ ok: true })).catch((error) => ({ ok: false, name: error.name, message: error.message }));
    },
    audioPlayMuted() {
      const audio = document.getElementById('paudio');
      audio.muted = true;
      return audio.play().then(() => ({ ok: true })).catch((error) => ({ ok: false, name: error.name, message: error.message }));
    },
    audioPause() { document.getElementById('paudio').pause(); },
    async webAudioDecode() {
      parentState.rec('parent-webaudio-decode-start');
      try {
        const response = await fetch('/media/bgm-30s.wav');
        const bytes = await response.arrayBuffer();
        const ctx = parentState.audioCtx = parentState.audioCtx || new (window.AudioContext || window.webkitAudioContext)();
        const buffer = await ctx.decodeAudioData(bytes);
        return { ok: true, channels: buffer.numberOfChannels, duration: buffer.duration, sampleRate: buffer.sampleRate, ctxState: ctx.state };
      } catch (error) {
        return { ok: false, name: error.name, message: error.message };
      }
    },
    async webAudioPlay() {
      const ctx = parentState.audioCtx;
      if (!ctx) return { ok: false, reason: 'no-context' };
      const buffer = parentState.audioBuffer || null;
      return { ok: true, ctxState: ctx.state, hasBuffer: Boolean(buffer) };
    },
    async webAudioStart() {
      const ctx = parentState.audioCtx;
      if (!ctx) return { ok: false, reason: 'no-context' };
      const source = ctx.createBufferSource();
      source.buffer = parentState.audioBuffer;
      source.connect(ctx.destination);
      source.start();
      return { ok: true, ctxState: ctx.state };
    },
    async webAudioResume() {
      const ctx = parentState.audioCtx;
      if (!ctx) return { ok: false, reason: 'no-context' };
      try {
        const result = await Promise.race([
          ctx.resume().then(() => ({ resumed: true })),
          new Promise((done) => setTimeout(() => done({ resumed: false, timedOut: true }), 3000)),
        ]);
        return { ok: true, ctxState: ctx.state, ...result };
      } catch (error) { return { ok: false, name: error.name, message: error.message, ctxState: ctx.state }; }
    },
  };
  // keep the decoded buffer when the decode probe runs (separate call for clarity)
  const origDecode = parentState.webAudioDecode;
  parentState.webAudioDecode = async () => {
    const result = await origDecode();
    if (result.ok) {
      const response = await fetch('/media/bgm-30s.wav');
      parentState.audioBuffer = await parentState.audioCtx.decodeAudioData(await response.arrayBuffer());
    }
    return result;
  };
  window.addEventListener('message', (event) => {
    const data = event.data;
    if (!data || data.channel !== 'm0-child') return;
    if (data.origin) parentState.childOrigin = data.origin;
    if (data.type === 'event') parentState.record({ type: 'child-event', event: data.event, at: data.at, snap: data.snap });
    else parentState.record(data);
  });
})();
</script></body></html>`;
}

function compositionHtml(params) {
  const auto = params.auto;
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>M0-03 composition (sandboxed)</title>
<style>
html,body{margin:0;background:#000;overflow:hidden}
#stage{position:relative;width:1280px;height:720px}
#v{width:1280px;height:720px;display:block;object-fit:contain;background:#000}
#a{display:none}
#hint{position:absolute;left:16px;top:16px;color:#9fe0a8;font:13px/1.4 ui-monospace,monospace;background:#000a;padding:4px 8px;border-radius:4px}
</style></head><body>
<div id="stage">
  <video id="v" src="/media/clip-30s.mp4" playsinline preload="auto" muted data-media-start="0" data-scene-id="scene-1"></video>
  <audio id="a" src="/media/bgm-30s.wav" preload="auto" muted data-media-role="music"></audio>
  <div id="hint">sandbox · opaque origin</div>
</div>
<script>
(() => {
  const v = document.getElementById('v');
  const a = document.getElementById('a');
  const m0 = window.__m0 = { events: [], origin: location.origin, isOpaqueOrigin: location.origin === 'null', auto: ${JSON.stringify(auto)} };
  const sandboxProbe = (() => { try { localStorage.getItem('m0-sandbox-probe'); return { sandboxed: false, localStorageError: null }; } catch (error) { return { sandboxed: true, localStorageError: error.name + ': ' + error.message }; } })();
  const send = (payload) => parent.postMessage(Object.assign({ channel: 'm0-child', origin: m0.origin, at: Date.now() }, payload), '*');
  const snap = () => ({
    origin: m0.origin,
    isOpaqueOrigin: m0.isOpaqueOrigin,
    sandbox: sandboxProbe,
    userActivation: navigator.userActivation ? { isActive: navigator.userActivation.isActive, hasBeenActive: navigator.userActivation.hasBeenActive } : null,
    video: {
      readyState: v.readyState, networkState: v.networkState,
      duration: Number.isFinite(v.duration) ? v.duration : null,
      videoWidth: v.videoWidth, videoHeight: v.videoHeight,
      currentTime: v.currentTime, paused: v.paused, ended: v.ended,
      muted: v.muted, volume: v.volume,
      error: v.error ? { code: v.error.code, message: v.error.message } : null,
      currentSrc: v.currentSrc,
    },
    audio: {
      readyState: a.readyState, duration: Number.isFinite(a.duration) ? a.duration : null,
      paused: a.paused, muted: a.muted, volume: a.volume,
      error: a.error ? { code: a.error.code, message: a.error.message } : null,
    },
  });
  m0.snap = snap;
  const rec = (event, extra) => {
    const entry = Object.assign({ event, at: Date.now(), currentTime: v.currentTime, readyState: v.readyState }, extra || {});
    m0.events.push(entry);
    if (m0.events.length > 300) m0.events.shift();
    send({ type: 'event', event, snap: snap() });
  };
  for (const name of ['loadstart', 'loadedmetadata', 'loadeddata', 'canplay', 'canplaythrough', 'play', 'playing', 'pause', 'seeking', 'seeked', 'waiting', 'stalled', 'suspend', 'error', 'ended']) {
    v.addEventListener(name, () => rec('video:' + name, { error: v.error ? { code: v.error.code, message: v.error.message } : undefined }));
  }
  for (const name of ['loadstart', 'loadedmetadata', 'canplay', 'play', 'playing', 'error', 'stalled', 'suspend']) {
    a.addEventListener(name, () => rec('audio:' + name, { error: a.error ? { code: a.error.code, message: a.error.message } : undefined }));
  }
  const settle = (id, ok, extra) => send(Object.assign({ type: 'result', id, ok, snap: snap() }, extra || {}));
  async function tryPlay(id, element, options) {
    element.muted = options.muted;
    element.volume = options.volume === undefined ? 1 : options.volume;
    try {
      await element.play();
      rec((element === v ? 'video' : 'audio') + ':play-resolved', { id });
      settle(id, true);
      return { ok: true };
    } catch (error) {
      rec((element === v ? 'video' : 'audio') + ':play-rejected', { id, name: error.name, message: error.message });
      settle(id, false, { name: error.name, message: error.message });
      return { ok: false };
    }
  }
  const handlers = {
    async 'play-unmuted'(id) { return tryPlay(id, v, { muted: false }); },
    async 'play-muted'(id) { return tryPlay(id, v, { muted: true }); },
    async 'audio-play-unmuted'(id) { return tryPlay(id, a, { muted: false }); },
    async 'audio-play-muted'(id) { return tryPlay(id, a, { muted: true }); },
    async 'unmute'(id) { v.muted = false; rec('video:unmute', {}); settle(id, true); },
    async 'pause'(id) { v.pause(); a.pause(); rec('manual:pause'); settle(id, true); },
    async 'seek'(id, payload) {
      const target = payload.time;
      return new Promise((resolve) => {
        const done = () => { rec('manual:seek-done', { target }); settle(id, true); resolve({ ok: true }); };
        v.addEventListener('seeked', done, { once: true });
        try { v.currentTime = target; } catch (error) { settle(id, false, { name: error.name, message: error.message }); resolve({ ok: false }); return; }
        setTimeout(() => { rec('manual:seek-timeout'); settle(id, false, { timeout: true }); resolve({ ok: false }); }, 10000);
      });
    },
    async 'snap'(id) { settle(id, true); },
  };
  window.addEventListener('message', async (event) => {
    const data = event.data;
    if (!data || data.channel !== 'm0-parent') return;
    const handler = handlers[data.cmd];
    if (!handler) { send({ type: 'result', id: data.id, ok: false, reason: 'unknown-cmd' }); return; }
    await handler(data.id, data);
  });
  window.addEventListener('error', (event) => rec('window:error', { message: String(event.message || event.error) }));
  window.addEventListener('unhandledrejection', (event) => rec('window:unhandledrejection', { message: String(event.reason) }));
  // autoplay probe: run once the document has parsed (same tick order as a status/play overlay would).
  if (m0.auto === 'muted') tryPlay('auto-muted', v, { muted: true });
  else if (m0.auto === 'unmuted') tryPlay('auto-unmuted', v, { muted: false });
  send({ type: 'ready', snap: snap() });
})();
</script></body></html>`;
}

export function startServer({ mediaDir, rangeEnabled = true } = {}) {
  const mediaLog = [];
  const server = createServer(async (request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1');
    const pathname = decodeURIComponent(url.pathname);
    const origin = `http://127.0.0.1:${server.address().port}`;
    const send = (status, type, bytes, headers) => {
      response.writeHead(status, Object.assign({
        'content-type': type,
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
        'cross-origin-resource-policy': 'cross-origin',
        'access-control-allow-origin': '*',
      }, headers || {}));
      response.end(bytes);
    };
    try {
      if (pathname === '/' || pathname === '/host') {
        const csp = CSP_MODES.has(url.searchParams.get('csp')) ? url.searchParams.get('csp') : 'self';
        const auto = AUTO_MODES.has(url.searchParams.get('auto')) ? url.searchParams.get('auto') : 'none';
        const allow = url.searchParams.get('allow') === '0' ? '0' : '1';
        send(200, 'text/html; charset=utf-8', Buffer.from(parentHtml({ csp, auto, allow })), {
          'content-security-policy': "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; media-src 'self'",
        });
        return;
      }
      if (pathname === '/composition' || pathname === '/composition/') {
        const csp = CSP_MODES.has(url.searchParams.get('csp')) ? url.searchParams.get('csp') : 'self';
        const auto = AUTO_MODES.has(url.searchParams.get('auto')) ? url.searchParams.get('auto') : 'none';
        const header = compositionCsp(csp, origin);
        send(200, 'text/html; charset=utf-8', Buffer.from(compositionHtml({ csp, auto })), header ? { 'content-security-policy': header } : {});
        return;
      }
      if (pathname === '/__log') {
        send(200, 'application/json; charset=utf-8', Buffer.from(JSON.stringify({ mediaLog, origin })));
        return;
      }
      if (pathname === '/__reset-log') {
        mediaLog.length = 0;
        send(200, 'application/json; charset=utf-8', Buffer.from('{"ok":true}'));
        return;
      }
      if (pathname.startsWith('/media/')) {
        const name = pathname.slice('/media/'.length);
        const type = MEDIA.get(name);
        if (!type) { send(404, 'text/plain; charset=utf-8', Buffer.from('not found')); return; }
        const target = join(mediaDir, name);
        const info = await stat(target);
        const total = info.size;
        const rangeHeader = request.headers.range;
        const logEntry = { method: request.method, path: pathname, range: rangeHeader || null, status: null, bytesSent: 0, at: Date.now() };
        if (rangeEnabled === false || !rangeHeader) {
          if (request.method === 'HEAD') {
            logEntry.status = 200;
            mediaLog.push(logEntry);
            send(200, type, Buffer.alloc(0), { 'accept-ranges': rangeEnabled ? 'bytes' : 'none', 'content-length': String(total) });
            return;
          }
          const bytes = await readFile(target);
          logEntry.status = 200;
          logEntry.bytesSent = bytes.length;
          mediaLog.push(logEntry);
          send(200, type, bytes, { 'accept-ranges': rangeEnabled ? 'bytes' : 'none', 'content-length': String(total) });
          return;
        }
        const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
        if (!match) {
          logEntry.status = 416;
          mediaLog.push(logEntry);
          send(416, 'text/plain; charset=utf-8', Buffer.alloc(0), { 'content-range': `bytes */${total}`, 'accept-ranges': 'bytes' });
          return;
        }
        let start = match[1] === '' ? null : Number(match[1]);
        let end = match[2] === '' ? null : Number(match[2]);
        if (start === null && end === null) {
          logEntry.status = 416;
          mediaLog.push(logEntry);
          send(416, 'text/plain; charset=utf-8', Buffer.alloc(0), { 'content-range': `bytes */${total}`, 'accept-ranges': 'bytes' });
          return;
        }
        if (start === null) { start = Math.max(0, total - end); end = total - 1; }
        if (end === null || end >= total) end = total - 1;
        if (start >= total || start > end) {
          logEntry.status = 416;
          mediaLog.push(logEntry);
          send(416, 'text/plain; charset=utf-8', Buffer.alloc(0), { 'content-range': `bytes */${total}`, 'accept-ranges': 'bytes' });
          return;
        }
        logEntry.status = 206;
        logEntry.rangeStart = start;
        logEntry.rangeEnd = end;
        logEntry.bytesSent = end - start + 1;
        mediaLog.push(logEntry);
        if (request.method === 'HEAD') {
          send(206, type, Buffer.alloc(0), {
            'accept-ranges': 'bytes', 'content-range': `bytes ${start}-${end}/${total}`, 'content-length': String(end - start + 1),
          });
          return;
        }
        const file = await readFile(target);
        send(206, type, file.subarray(start, end + 1), {
          'accept-ranges': 'bytes', 'content-range': `bytes ${start}-${end}/${total}`, 'content-length': String(end - start + 1),
        });
        return;
      }
      send(404, 'text/plain; charset=utf-8', Buffer.from('not found'));
    } catch (error) {
      try { send(500, 'text/plain; charset=utf-8', Buffer.from(String(error && error.message))); } catch { /* response already sent */ }
    }
  });
  return new Promise((resolveListen) => {
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      resolveListen({
        origin: `http://127.0.0.1:${port}`,
        port,
        mediaLog,
        resetLog() { mediaLog.length = 0; },
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const mediaDir = process.argv[2] || '/tmp/v1-m0/media';
  const server = await startServer({ mediaDir });
  console.log(`M0-03 harness server: ${server.origin}/  (media dir ${mediaDir})`);
  console.log(`  parent     ${server.origin}/?csp=self&auto=none`);
  console.log(`  composition ${server.origin}/composition?csp=origin&auto=muted`);
  console.log(`  media      ${server.origin}/media/clip-30s.mp4`);
  console.log('Ctrl-C to stop.');
  process.on('SIGINT', async () => { await server.close(); process.exit(0); });
}
