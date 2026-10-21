/**
 * M0-03 real-Chrome evidence runner (puppeteer-core from the pinned alpha.11
 * staging node_modules; nothing is installed).
 *
 * IMPORTANT harness correctness note:
 *   Puppeteer's `page.evaluate` sends CDP `Runtime.evaluate` with
 *   `userGesture: true`, which grants the page transient user activation and
 *   silently defeats autoplay-policy measurements. Every read/inspect call in
 *   this runner therefore goes through a raw CDP session with
 *   `userGesture: false`; only `page.mouse.click` (trusted input) is used when a
 *   real user gesture is the thing under test.
 *
 * Usage:
 *   node run.mjs [--chrome <path>] [--media <dir>] [--out <dir>]
 */
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from './server.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const STAGING_NODE_MODULES = '/Users/orange/Orange Field/Matterhorn/dsh-video-editor-worktrees/artifacts/p2-b/staging-alpha11-51b95dc/engine-worker/node_modules/';
const requireFromStaging = createRequire(STAGING_NODE_MODULES);
const puppeteer = requireFromStaging('puppeteer-core');
const PUPPETEER_VERSION = requireFromStaging('puppeteer-core/package.json').version;

const DEFAULTS = {
  chrome: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  media: '/tmp/v1-m0/media',
  out: join(HERE, 'evidence'),
};

function parseArgs(argv) {
  const args = { ...DEFAULTS };
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === '--chrome') { args.chrome = resolve(argv[index + 1]); index += 1; }
    else if (argv[index] === '--media') { args.media = resolve(argv[index + 1]); index += 1; }
    else if (argv[index] === '--out') { args.out = resolve(argv[index + 1]); index += 1; }
  }
  return args;
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
let commandSeq = 0;

class Driver {
  static async create(page) {
    const driver = new Driver(page);
    driver.cdp = await page.createCDPSession();
    await driver.cdp.send('Runtime.enable');
    driver.console = [];
    page.on('console', (message) => driver.console.push({ type: message.type(), text: message.text().slice(0, 600) }));
    page.on('pageerror', (error) => driver.console.push({ type: 'pageerror', text: String(error && error.message).slice(0, 600) }));
    return driver;
  }

  constructor(page) { this.page = page; this.console = []; }

  /** Raw CDP evaluate: userGesture:false so reading state never grants activation. */
  async eval(expression) {
    const { result, exceptionDetails } = await this.cdp.send('Runtime.evaluate', {
      expression, awaitPromise: true, returnByValue: true, userGesture: false,
    });
    if (exceptionDetails) {
      const description = exceptionDetails.exception && exceptionDetails.exception.description;
      throw new Error(String(exceptionDetails.text || description).slice(0, 300));
    }
    return result.value;
  }

  async wait(expression, timeoutMs = 15000, label = 'condition') {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      if (await this.eval(`Boolean(${expression})`)) return true;
      await sleep(100);
    }
    throw new Error(`timeout waiting for ${label}`);
  }

  async goto(url) { await this.page.goto(url, { waitUntil: 'load', timeout: 30000 }); }

  async open({ origin, csp = 'origin', auto = 'none', allow = '1' }) {
    await this.goto(`${origin}/?csp=${csp}&auto=${auto}&allow=${allow}`);
    await this.wait('window.__m0parent && window.__m0parent.inbox.some(m => m && m.type === "ready")', 15000, 'child ready');
  }

  async inbox() { return this.eval('window.__m0parent.inbox'); }

  async lastSnap() {
    return this.eval('(function(){const inbox = window.__m0parent.inbox;for(let i=inbox.length-1;i>=0;i-=1){if(inbox[i]&&inbox[i].snap)return inbox[i].snap;}return null;})()');
  }

  async childEvents() {
    return this.eval('window.__m0parent.inbox.filter(m => m && m.type === "child-event").map(m => m.event)');
  }

  async waitChildEvent(eventName, timeoutMs = 15000) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      const found = await this.eval(`window.__m0parent.inbox.some(m => m && m.type === "child-event" && m.event === ${JSON.stringify(eventName)})`);
      if (found) return true;
      await sleep(100);
    }
    return false;
  }

  async send(cmd, extra = {}) {
    commandSeq += 1;
    const id = `cmd-${commandSeq}`;
    await this.eval(`window.__m0parent.send(${JSON.stringify({ cmd, id, ...extra })})`);
    return this.waitResult(id);
  }

  async waitResult(id, timeoutMs = 15000) {
    const started = Date.now();
    const expression = `(function(){const found = window.__m0parent.inbox.find(m => m && m.type === "result" && m.id === ${JSON.stringify(id)});return found || null;})()`;
    while (Date.now() - started < timeoutMs) {
      const result = await this.eval(expression);
      if (result) return result;
      await sleep(100);
    }
    return { type: 'result', id, ok: false, timeout: true };
  }

  async click(x, y) { await this.page.mouse.click(x, y); }

  async activation() { return this.eval('navigator.userActivation ? { isActive: navigator.userActivation.isActive, hasBeenActive: navigator.userActivation.hasBeenActive } : null'); }

  async close() { await this.page.close(); }
}

function mediaSnapshot(server, fromIndex) {
  return server.mediaLog.slice(fromIndex).map((entry) => ({
    method: entry.method, path: entry.path, range: entry.range, status: entry.status, bytesSent: entry.bytesSent,
  }));
}

function summarizeMedia(requests) {
  const ranged = requests.filter((request) => (request.range || null) !== null);
  const statuses = [...new Set(requests.map((request) => request.status))].sort();
  return {
    count: requests.length,
    rangedCount: ranged.length,
    statuses,
    sampleRanges: ranged.slice(0, 4).map((request) => request.range),
  };
}

async function runScenario({ id, description, policy, server, logStart, body }) {
  const startedAt = Date.now();
  const checks = {};
  const observations = {};
  let error = null;
  try {
    await body({ checks, observations });
  } catch (thrown) {
    error = String(thrown && thrown.stack ? thrown.stack.split('\n')[0] : thrown).slice(0, 400);
  }
  const criteria = Object.entries(checks).filter(([key]) => key.startsWith('~') === false);
  const pass = error === null && criteria.every(([, value]) => value === true);
  const requests = mediaSnapshot(server, logStart);
  return {
    id, description, policy, pass, error,
    durationMs: Date.now() - startedAt,
    criteria: Object.fromEntries(criteria),
    observations,
    media: summarizeMedia(requests),
    mediaRequests: requests,
  };
}

function cspViolations(consoleMessages) {
  return consoleMessages.filter((message) => /content security policy|refused to load/i.test(message.text)).map((message) => message.text);
}

async function newDriver(browser, viewport = { width: 900, height: 700 }) {
  const page = await browser.newPage();
  await page.setViewport(viewport);
  return Driver.create(page);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  await mkdir(args.out, { recursive: true });
  const server = await startServer({ mediaDir: args.media });
  const noRangeServer = await startServer({ mediaDir: args.media, rangeEnabled: false });
  const results = {
    meta: {
      generatedAt: new Date().toISOString(),
      node: process.version,
      puppeteer: PUPPETEER_VERSION,
      chromePath: args.chrome,
      mediaDir: args.media,
      primaryOrigin: server.origin,
      noRangeOrigin: noRangeServer.origin,
      harnessNote: 'all reads go through CDP Runtime.evaluate with userGesture:false; page.mouse.click is trusted input; puppeteer default --mute-audio means audibility is NOT verified.',
      viewport: '900x700 host page, 640x360 sandboxed iframe stage',
    },
    rangeProbes: [],
    policies: {},
    scenarios: [],
  };

  try {
    // ---- server-side HTTP Range contract (Node fetch, no browser) ----------
    const probe = async (label, request) => {
      const response = await fetch(request);
      results.rangeProbes.push({
        label, status: response.status,
        acceptRanges: response.headers.get('accept-ranges'),
        contentRange: response.headers.get('content-range'),
        contentLength: response.headers.get('content-length'),
      });
    };
    const mediaUrl = `${server.origin}/media/clip-30s.mp4`;
    await probe('HEAD no range', new Request(mediaUrl, { method: 'HEAD' }));
    await probe('GET no range', mediaUrl);
    await probe('GET range 0-1023', new Request(mediaUrl, { headers: { range: 'bytes=0-1023' } }));
    await probe('GET open range 10000000-', new Request(mediaUrl, { headers: { range: 'bytes=10000000-' } }));
    await probe('GET suffix range -1024', new Request(mediaUrl, { headers: { range: 'bytes=-1024' } }));
    await probe('GET out-of-range 99999999-', new Request(mediaUrl, { headers: { range: 'bytes=99999999-' } }));
    await probe('HEAD range 0-1023', new Request(mediaUrl, { method: 'HEAD', headers: { range: 'bytes=0-1023' } }));

    // ---- strict autoplay policy browser (explicit desktop default) ---------
    const strictBrowser = await puppeteer.launch({
      executablePath: args.chrome, headless: true,
      args: ['--disable-gpu', '--no-sandbox', '--disable-dev-shm-usage', '--autoplay-policy=document-user-activation-required'],
    });
    results.policies.strict = { arg: '--autoplay-policy=document-user-activation-required', chrome: await strictBrowser.version() };
    try {
      {
        const driver = await newDriver(strictBrowser);
        await driver.open({ origin: server.origin, csp: 'origin', auto: 'none', allow: '0' });
        results.policies.strict.initialUserActivation = await driver.activation();
        await driver.close();
      }

      // S0: sandbox + media baseline (load / muted play / seek / audio element / Range)
      {
        const logStart = server.mediaLog.length;
        const driver = await newDriver(strictBrowser);
        results.scenarios.push(await runScenario({
          id: 'S0-sandbox-media-baseline',
          description: 'sandbox="allow-scripts" composition, CSP media-src explicit origin: <video>/<audio> load, muted play, seek 2/10/20s, Range evidence',
          policy: 'strict', server, logStart,
          body: async ({ checks, observations }) => {
            await driver.open({ origin: server.origin, csp: 'origin', auto: 'none', allow: '0' });
            const loaded = await driver.waitChildEvent('video:loadedmetadata', 15000);
            checks.metadataEvent = loaded;
            const snap = await driver.lastSnap();
            observations.initialSnap = snap;
            checks.sandboxEnforced = Boolean(snap && snap.sandbox && snap.sandbox.sandboxed === true);
            checks.videoReadyState = Boolean(snap && snap.video.readyState >= 1);
            checks.videoDuration30 = Boolean(snap && Math.abs(snap.video.duration - 30) < 0.2);
            checks.video1280x720 = Boolean(snap && snap.video.videoWidth === 1280 && snap.video.videoHeight === 720);
            checks.noMediaError = Boolean(snap && snap.video.error === null);
            checks.childUserActivationInitiallyFalse = Boolean(snap && snap.userActivation && snap.userActivation.isActive === false);

            const play = await driver.send('play-muted');
            checks.mutedPlayOk = Boolean(play && play.ok === true);
            await sleep(500);
            const playing = await driver.lastSnap();
            observations.afterMutedPlay = playing && playing.video;
            checks.playing = Boolean(playing && playing.video.paused === false && playing.video.currentTime > 0);

            for (const target of [2, 10, 20]) {
              const seek = await driver.send('seek', { time: target });
              const after = await driver.lastSnap();
              observations[`seek${target}`] = { resultOk: Boolean(seek && seek.ok), currentTime: after && after.video.currentTime };
              checks[`seek${target}Ok`] = Boolean(seek && seek.ok && after && Math.abs(after.video.currentTime - target) < 0.35);
            }

            const audio = await driver.send('audio-play-muted');
            await sleep(300);
            const audioSnap = await driver.lastSnap();
            observations.audio = audioSnap && audioSnap.audio;
            checks.audioElementLoaded = Boolean(audioSnap && audioSnap.audio.readyState >= 2);
            observations.audioMutedPlay = audio && { ok: audio.ok, name: audio.name, message: audio.message && String(audio.message).slice(0, 160) };
            observations['~audioMutedPlayOk'] = Boolean(audio && audio.ok === true && audioSnap && audioSnap.audio.paused === false);

            const pause = await driver.send('pause');
            const afterPause = await driver.lastSnap();
            checks.pauseOk = Boolean(pause && pause.ok && afterPause && afterPause.video.paused === true);

            const events = await driver.childEvents();
            observations.eventNames = [...new Set(events)];
            const requests = mediaSnapshot(server, logStart);
            observations.mediaRequests = summarizeMedia(requests);
            checks.rangeRequestedByChrome = requests.some((request) => (request.range || null) !== null);
            checks.partialContent206 = requests.some((request) => request.status === 206);
            await driver.close();
          },
        }));
      }

      // S1/S2: autoplay policy — postMessage play rejected, then gesture inside the sandboxed iframe
      {
        const logStart = server.mediaLog.length;
        const driver = await newDriver(strictBrowser);
        await driver.open({ origin: server.origin, csp: 'origin', auto: 'none', allow: '0' });
        await driver.waitChildEvent('video:loadedmetadata', 15000);
        results.scenarios.push(await runScenario({
          id: 'S1-autoplay-postmessage-no-gesture',
          description: 'strict policy + no allow="autoplay": parent postMessage triggers unmuted play() inside sandboxed iframe with no user gesture',
          policy: 'strict', server, logStart,
          body: async ({ checks, observations }) => {
            const before = await driver.activation();
            const play = await driver.send('play-unmuted');
            observations.result = play && { ok: play.ok, name: play.name, message: play.message && String(play.message).slice(0, 200) };
            observations.activationBefore = before;
            const snap = await driver.lastSnap();
            observations.snap = snap && { paused: snap.video.paused, muted: snap.video.muted, currentTime: snap.video.currentTime };
            checks.playRejected = Boolean(play && play.ok === false);
            checks.notAllowedError = Boolean(play && play.name === 'NotAllowedError');
            checks.stillPaused = Boolean(snap && snap.video.paused === true);
          },
        }));

        results.scenarios.push(await runScenario({
          id: 'S2-autoplay-gesture-inside-iframe',
          description: 'same page after a trusted click inside the sandboxed iframe: unmuted play() via postMessage is now allowed',
          policy: 'strict', server, logStart,
          body: async ({ checks, observations }) => {
            await driver.click(320, 220); // middle of the 640x360 sandboxed iframe stage
            await sleep(200);
            const activation = await driver.activation();
            const play = await driver.send('play-unmuted');
            const snap = await driver.lastSnap();
            observations.activationAfterClick = activation;
            observations.result = play && { ok: play.ok, name: play.name, message: play.message && String(play.message).slice(0, 200) };
            observations.snap = snap && { paused: snap.video.paused, muted: snap.video.muted, currentTime: snap.video.currentTime, childActivation: snap.userActivation };
            checks.playAllowedAfterGesture = Boolean(play && play.ok === true);
            checks.playing = Boolean(snap && snap.video.paused === false);
            await driver.close();
          },
        }));
      }

      // S10: does a PARENT-page gesture unlock media inside the sandboxed iframe?
      {
        const logStart = server.mediaLog.length;
        const driver = await newDriver(strictBrowser);
        results.scenarios.push(await runScenario({
          id: 'S10-parent-gesture-does-not-unlock-iframe',
          description: 'strict policy: trusted click in the parent document, then postMessage play() inside the sandboxed iframe (no click inside the iframe)',
          policy: 'strict', server, logStart,
          body: async ({ checks, observations }) => {
            await driver.open({ origin: server.origin, csp: 'origin', auto: 'none', allow: '0' });
            await driver.waitChildEvent('video:loadedmetadata', 15000);
            await driver.click(60, 16); // trusted click in the parent page header
            await sleep(200);
            const parentActivation = await driver.activation();
            const play = await driver.send('play-unmuted');
            const snap = await driver.lastSnap();
            observations.parentActivation = parentActivation;
            observations.result = play && { ok: play.ok, name: play.name, message: play.message && String(play.message).slice(0, 160) };
            observations.snap = snap && { paused: snap.video.paused, muted: snap.video.muted, childActivation: snap.userActivation };
            checks.parentGestureRejectedForIframe = Boolean(play && play.ok === false && play.name === 'NotAllowedError');
            checks.childStillPaused = Boolean(snap && snap.video.paused === true);
            observations['~childActivationAfterParentClick'] = snap && snap.userActivation;
            await driver.close();
          },
        }));
      }

      // S3: muted autoplay at load, then unmute without gesture
      {
        const logStart = server.mediaLog.length;
        const driver = await newDriver(strictBrowser);
        results.scenarios.push(await runScenario({
          id: 'S3-muted-autoplay-then-unmute',
          description: 'strict policy: muted autoplay on load (allowed), then unmute without user gesture',
          policy: 'strict', server, logStart,
          body: async ({ checks, observations }) => {
            await driver.open({ origin: server.origin, csp: 'origin', auto: 'muted', allow: '0' });
            const auto = await driver.waitResult('auto-muted', 12000);
            const before = await driver.lastSnap();
            observations.autoMuted = auto && { ok: auto.ok, name: auto.name };
            observations.beforeUnmute = before && { paused: before.video.paused, muted: before.video.muted, currentTime: before.video.currentTime };
            checks.mutedAutoplayAllowed = Boolean(auto && auto.ok === true);
            checks.mutedAutoplayPlaying = Boolean(before && before.video.paused === false);
            const unmute = await driver.send('unmute');
            await sleep(500);
            const after = await driver.lastSnap();
            observations.result = unmute && { ok: unmute.ok };
            observations.afterUnmute = after && { paused: after.video.paused, muted: after.video.muted, currentTime: after.video.currentTime };
            checks.unmuteCallAccepted = Boolean(unmute && unmute.ok);
            observations['~unmutedPlaybackContinues'] = Boolean(after && after.video.muted === false && after.video.paused === false);
            // the realistic fallback flow: one click inside the sandboxed preview, then (re)start with sound
            await driver.click(320, 220);
            await sleep(200);
            const resumePlay = await driver.send('play-unmuted');
            await sleep(300);
            const restored = await driver.lastSnap();
            observations.gestureThenPlay = resumePlay && { ok: resumePlay.ok };
            observations.afterGesturePlay = restored && { paused: restored.video.paused, muted: restored.video.muted, currentTime: restored.video.currentTime };
            checks.gestureRestoresAudio = Boolean(resumePlay && resumePlay.ok === true && restored && restored.video.paused === false && restored.video.muted === false);
            await driver.close();
          },
        }));
      }

      // S4: allow="autoplay" permission-policy delegation, no gesture
      {
        const logStart = server.mediaLog.length;
        const driver = await newDriver(strictBrowser);
        results.scenarios.push(await runScenario({
          id: 'S4-autoplay-postmessage-with-allow-attr',
          description: 'strict policy + iframe allow="autoplay": parent postMessage triggers unmuted play() with no gesture',
          policy: 'strict', server, logStart,
          body: async ({ checks, observations }) => {
            await driver.open({ origin: server.origin, csp: 'origin', auto: 'none', allow: '1' });
            const loaded = await driver.waitChildEvent('video:loadedmetadata', 15000);
            checks.metadata = loaded;
            const play = await driver.send('play-unmuted');
            const snap = await driver.lastSnap();
            observations.result = play && { ok: play.ok, name: play.name, message: play.message && String(play.message).slice(0, 200) };
            observations.snap = snap && { paused: snap.video.paused, muted: snap.video.muted, currentTime: snap.video.currentTime };
            observations['~allowAttrAutoplay'] = Boolean(play && play.ok === true);
            checks.observationRecorded = true;
            await driver.close();
          },
        }));
      }

      // S9: strict policy — script-initiated unmuted autoplay on load (no gesture)
      {
        const logStart = server.mediaLog.length;
        const driver = await newDriver(strictBrowser);
        results.scenarios.push(await runScenario({
          id: 'S9-strict-unmuted-autoplay-on-load',
          description: 'strict policy: unmuted autoplay from the composition script at load, before any gesture or postMessage',
          policy: 'strict', server, logStart,
          body: async ({ checks, observations }) => {
            await driver.open({ origin: server.origin, csp: 'origin', auto: 'unmuted', allow: '0' });
            const auto = await driver.waitResult('auto-unmuted', 12000);
            const snap = await driver.lastSnap();
            observations.result = auto && { ok: auto.ok, name: auto.name, message: auto.message && String(auto.message).slice(0, 160) };
            observations.snap = snap && { paused: snap.video.paused, muted: snap.video.muted, currentTime: snap.video.currentTime };
            checks.rejectedOnLoad = Boolean(auto && auto.ok === false);
            checks.notAllowedError = Boolean(auto && auto.name === 'NotAllowedError');
            checks.stillPaused = Boolean(snap && snap.video.paused === true);
            await driver.close();
          },
        }));
      }

      // S5: parent-page <audio> fallback before/after a parent-page gesture
      {
        const logStart = server.mediaLog.length;
        const driver = await newDriver(strictBrowser);
        results.scenarios.push(await runScenario({
          id: 'S5-parent-audio-fallback',
          description: 'parent page (plugin panel stand-in) <audio>: play before gesture is rejected, muted play allowed, after a parent-page click unmuted play is allowed',
          policy: 'strict', server, logStart,
          body: async ({ checks, observations }) => {
            await driver.open({ origin: server.origin, csp: 'origin', auto: 'none', allow: '0' });
            const before = await driver.eval('window.__m0parent.audioPlayUnmuted()');
            observations.beforeGesture = before;
            checks.rejectedBeforeGesture = Boolean(before && before.ok === false);
            checks.notAllowedBeforeGesture = Boolean(before && before.name === 'NotAllowedError');
            const muted = await driver.eval('window.__m0parent.audioPlayMuted()');
            observations.mutedPlay = muted && { ok: muted.ok, name: muted.name };
            observations['~mutedAudioFallbackOk'] = Boolean(muted && muted.ok === true);
            await driver.click(60, 16); // trusted click in the parent document header
            await sleep(200);
            const after = await driver.eval('window.__m0parent.audioPlayUnmuted()');
            observations.afterGesture = after;
            checks.allowedAfterGesture = Boolean(after && after.ok === true);
            await driver.eval('window.__m0parent.audioPause()');
            await driver.close();
          },
        }));
      }

      // S6: parent-page WebAudio decode + AudioContext resume before/after gesture
      {
        const logStart = server.mediaLog.length;
        const driver = await newDriver(strictBrowser);
        results.scenarios.push(await runScenario({
          id: 'S6-parent-webaudio-fallback',
          description: 'parent page: fetch + decodeAudioData (CORS) then AudioContext.resume() gated by user activation',
          policy: 'strict', server, logStart,
          body: async ({ checks, observations }) => {
            await driver.open({ origin: server.origin, csp: 'origin', auto: 'none', allow: '0' });
            const decode = await driver.eval('window.__m0parent.webAudioDecode()');
            observations.decode = decode;
            checks.decodeOk = Boolean(decode && decode.ok === true);
            checks.decodeStereoOrMono = Boolean(decode && (decode.channels === 1 || decode.channels === 2));
            const resumeBefore = await driver.eval('window.__m0parent.webAudioResume()');
            observations.resumeBeforeGesture = resumeBefore;
            const start = await driver.eval('window.__m0parent.webAudioStart()');
            observations.startBeforeGesture = start;
            await driver.click(60, 16);
            await sleep(200);
            const resumeAfter = await driver.eval('window.__m0parent.webAudioResume()');
            observations.resumeAfterGesture = resumeAfter;
            checks.runningAfterGesture = Boolean(resumeAfter && resumeAfter.ctxState === 'running');
            await driver.close();
          },
        }));
      }

      // S7: CSP media-src matrix in the sandboxed composition
      for (const csp of ['absent', 'self', 'star', 'origin', 'defaultself']) {
        const logStart = server.mediaLog.length;
        const driver = await newDriver(strictBrowser);
        const result = await runScenario({
          id: `S7-csp-${csp}`,
          description: `composition CSP media-src variant "${csp}": load + muted play`,
          policy: 'strict', server, logStart,
          body: async ({ checks, observations }) => {
            await driver.open({ origin: server.origin, csp, auto: 'none', allow: '0' });
            const metadata = await driver.waitChildEvent('video:loadedmetadata', 7000);
            const errored = await driver.waitChildEvent('video:error', 1500);
            const snap = await driver.lastSnap();
            const play = await driver.send('play-muted');
            await sleep(300);
            const after = await driver.lastSnap();
            observations.metadata = metadata;
            observations.mediaErrorEvent = errored;
            observations.initialSnap = snap && { readyState: snap.video.readyState, error: snap.video.error, currentSrc: snap.video.currentSrc };
            observations.play = play && { ok: play.ok, name: play.name };
            observations.afterPlay = after && { paused: after.video.paused, currentTime: after.video.currentTime, error: after.video.error };
            checks.mediaLoaded = Boolean(metadata && snap && snap.video.error === null);
            checks.mutedPlayOk = Boolean(play && play.ok === true && after && after.video.paused === false);
            await driver.close();
          },
        });
        result.consoleErrors = cspViolations(driver.console);
        results.scenarios.push(result);
      }

      // S8: server without Range support (progressive 200) — does preview still work?
      {
        const logStart = noRangeServer.mediaLog.length;
        const driver = await newDriver(strictBrowser);
        results.scenarios.push(await runScenario({
          id: 'S8-no-range-server',
          description: 'same preview against a server that ignores Range (always 200 full body): load / muted play / seek',
          policy: 'strict', server: noRangeServer, logStart,
          body: async ({ checks, observations }) => {
            await driver.open({ origin: noRangeServer.origin, csp: 'origin', auto: 'none', allow: '0' });
            const metadata = await driver.waitChildEvent('video:loadedmetadata', 10000);
            const play = await driver.send('play-muted');
            const seek = await driver.send('seek', { time: 5 });
            const snap = await driver.lastSnap();
            const requests = mediaSnapshot(noRangeServer, logStart);
            observations.metadata = metadata;
            observations.play = play && { ok: play.ok };
            observations.seek = seek && { ok: seek.ok };
            observations.snap = snap && { paused: snap.video.paused, currentTime: snap.video.currentTime, error: snap.video.error };
            observations.mediaRequests = summarizeMedia(requests);
            checks.loaded = Boolean(metadata);
            checks.mutedPlayOk = Boolean(play && play.ok === true);
            checks.seekFrameworkOk = Boolean(seek && seek.ok === true);
            checks.requestsWere200 = requests.length > 0 && requests.every((request) => request.status === 200);
            await driver.close();
          },
        }));
      }
    } finally {
      await strictBrowser.close();
    }

    // ---- relaxed autoplay policy browser (Electron default autoplayPolicy) --
    const relaxedBrowser = await puppeteer.launch({
      executablePath: args.chrome, headless: true,
      args: ['--disable-gpu', '--no-sandbox', '--disable-dev-shm-usage', '--autoplay-policy=no-user-gesture-required'],
    });
    results.policies.relaxed = { arg: '--autoplay-policy=no-user-gesture-required', chrome: await relaxedBrowser.version() };
    try {
      {
        const logStart = server.mediaLog.length;
        const driver = await newDriver(relaxedBrowser);
        results.scenarios.push(await runScenario({
          id: 'R0-relaxed-autoplay-on-load',
          description: 'relaxed policy: unmuted autoplay inside sandboxed iframe at load, no gesture',
          policy: 'relaxed', server, logStart,
          body: async ({ checks, observations }) => {
            await driver.open({ origin: server.origin, csp: 'origin', auto: 'unmuted', allow: '0' });
            const auto = await driver.waitResult('auto-unmuted', 12000);
            await sleep(400);
            const snap = await driver.lastSnap();
            observations.result = auto && { ok: auto.ok, name: auto.name, message: auto.message && String(auto.message).slice(0, 200) };
            observations.snap = snap && { paused: snap.video.paused, muted: snap.video.muted, currentTime: snap.video.currentTime };
            checks.unmutedAutoplayOk = Boolean(auto && auto.ok === true);
            checks.playing = Boolean(snap && snap.video.paused === false);
            await driver.close();
          },
        }));
      }
      {
        const logStart = server.mediaLog.length;
        const driver = await newDriver(relaxedBrowser);
        results.scenarios.push(await runScenario({
          id: 'R1-relaxed-postmessage-play',
          description: 'relaxed policy: unmuted play() inside sandboxed iframe after parent postMessage, no gesture',
          policy: 'relaxed', server, logStart,
          body: async ({ checks, observations }) => {
            await driver.open({ origin: server.origin, csp: 'origin', auto: 'none', allow: '0' });
            await driver.waitChildEvent('video:loadedmetadata', 12000);
            const play = await driver.send('play-unmuted');
            const snap = await driver.lastSnap();
            observations.result = play && { ok: play.ok, name: play.name };
            observations.snap = snap && { paused: snap.video.paused, muted: snap.video.muted };
            checks.playOk = Boolean(play && play.ok === true);
            checks.playing = Boolean(snap && snap.video.paused === false);
            await driver.close();
          },
        }));
      }
    } finally {
      await relaxedBrowser.close();
    }
  } finally {
    await server.close();
    await noRangeServer.close();
  }

  results.summary = results.scenarios.map((scenario) => ({
    id: scenario.id, pass: scenario.pass, policy: scenario.policy,
    durationMs: scenario.durationMs,
    media: scenario.media,
    criteria: scenario.criteria,
    errorName: scenario.observations && scenario.observations.result && scenario.observations.result.name,
  }));
  const outFile = join(args.out, 'm0-03-results.json');
  await writeFile(outFile, JSON.stringify(results, null, 2));
  console.log(JSON.stringify({ outFile, policies: results.policies, summary: results.summary }, null, 2));
}

await main();
