// M0-01/M0-02 runner. Usage (from anywhere, with /opt/homebrew/opt/node@24/bin/node):
//   node run.mjs contract          # contract snapshots + small renders
//   node run.mjs bench20           # 20s benchmark, production render flags
//   node run.mjs bench120          # 120s benchmark, production render flags
//   node run.mjs analyze [file...] # post-process outputs with ffmpeg
// Heavy outputs: /tmp/v1-m0/media/proj/<name>/out/*.mp4 ; evidence summaries: /tmp/v1-m0/media/evidence/.
import { resolve } from 'node:path';
import { existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import {
  EVID,
  MEDIA,
  PROJ,
  materialize,
  readJson,
  runCli,
  snapshotLoad,
  startLoadSampler,
  stats,
  writeJson,
} from './lib.mjs';

const RENDER_ARGS = (out) => [
  'render', '.', '-c', 'index.html', '-o', out,
  '--fps', '30', '--format', 'mp4', '--quality', 'standard', '--workers', '1', '--no-browser-gpu',
];

function outDir(workdir, sub = 'out') {
  const d = resolve(workdir, sub);
  mkdirSync(d, { recursive: true });
  return d;
}

const resultsFile = resolve(EVID, 'results.json');
const results = readJson(resultsFile, { contract: {}, bench: {} });
const save = () => writeJson(resultsFile, results);

async function snapshotTest(name, fixture, times, notes) {
  const workdir = materialize(fixture, name);
  const out = outDir(workdir);
  const started = Date.now();
  const r = await runCli(
    ['snapshot', '.', '--at', times.join(','), '--no-end', '--keep',
      '--describe', 'false', '--no-browser-gpu', '-o', out],
    { workdir, name: `snap-${name}`, timeoutMs: 600_000, render: false },
  );
  const files = readdirSync(out).filter((f) => f.endsWith('.png')).sort();
  results.contract[name] = {
    kind: 'snapshot',
    times,
    notes,
    durationMs: r.durationMs,
    exitCode: r.code,
    timedOut: r.timedOut,
    log: r.logPath,
    frames: files.map((f) => resolve(out, f)),
    expected: notes?.expected,
  };
  save();
  console.log(`[snapshot ${name}] ${r.code === 0 ? 'ok' : 'FAIL'} in ${(r.durationMs / 1000).toFixed(1)}s`);
  return results.contract[name];
}

async function renderTest(name, fixture, { timeoutMs = 900_000, notes } = {}) {
  const workdir = materialize(fixture, name);
  const out = resolve(outDir(workdir), `${name}.mp4`);
  const loadBefore = snapshotLoad();
  const sampler = startLoadSampler(5000);
  const r = await runCli(RENDER_ARGS(out), { workdir, name: `render-${name}`, timeoutMs, render: true });
  const load = sampler.stop();
  const exists = existsSync(out);
  const info = exists ? stats(out) : null;
  const progress = parseProgress(readFileSync(r.logPath, 'utf8'));
  results.contract[name] = {
    kind: 'render',
    notes,
    durationMs: r.durationMs,
    exitCode: r.code,
    timedOut: r.timedOut,
    log: r.logPath,
    output: exists ? out : null,
    stats: info,
    loadBefore,
    loadDuring: summarizeLoad(load),
    progress,
  };
  save();
  console.log(`[render ${name}] ${r.code === 0 ? 'ok' : 'FAIL'} in ${(r.durationMs / 1000).toFixed(1)}s`);
  return results.contract[name];
}

async function bench(name, fixture, { timeoutMs, expectedFrames, notes } = {}) {
  const workdir = materialize(fixture, name);
  const out = resolve(outDir(workdir), `${name}.mp4`);
  const loadBefore = snapshotLoad();
  const sampler = startLoadSampler(5000);
  const r = await runCli(RENDER_ARGS(out), { workdir, name: `render-${name}`, timeoutMs, render: true });
  const load = sampler.stop();
  const exists = existsSync(out);
  const info = exists ? stats(out) : null;
  const progress = parseProgress(readFileSync(r.logPath, 'utf8'));
  results.bench[name] = {
    notes,
    expectedFrames,
    durationMs: r.durationMs,
    exitCode: r.code,
    timedOut: r.timedOut,
    log: r.logPath,
    output: exists ? out : null,
    stats: info,
    loadBefore,
    loadDuring: summarizeLoad(load),
    progress,
    secondsPerFrame:
      progress.framesCompleted > 0 ? progress.captureMs / 1000 / progress.framesCompleted : null,
  };
  save();
  writeJson(resolve(EVID, `load-${name}.json`), load);
  console.log(
    `[bench ${name}] ${r.code === 0 ? 'ok' : 'FAIL'} in ${(r.durationMs / 1000).toFixed(1)}s ` +
      `(${(r.durationMs / 1000 / expectedFrames).toFixed(3)} s/frame)`,
  );
  return results.bench[name];
}

function parseProgress(log) {
  const done = [...log.matchAll(/"code":"capture","done":(\d+),"total":(\d+)/g)];
  const trace = [...log.matchAll(/\[Render:trace\] (\{.*?)\n/g)]
    .map((m) => {
      try {
        return JSON.parse(m[1]);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
  const captureEnd = trace.find((t) => t.phase === 'capture_streaming' && t.status === 'end');
  const assembleEnd = trace.find((t) => t.phase === 'assemble' && t.status === 'end');
  const pipeline = trace.find((t) => t.phase === 'pipeline' && t.status === 'end');
  const warn = /\[WARN\] Render completed capture with correctness warnings (\{.*?\})\n/.exec(log);
  return {
    framesCompleted: done.length ? Number(done.at(-1)[1]) : 0,
    totalFrames: done.length ? Number(done.at(-1)[2]) : 0,
    captureMs: captureEnd?.elapsedMs ?? null,
    captureMode: captureEnd?.captureMode ?? null,
    forceScreenshot: captureEnd?.forceScreenshot ?? null,
    assembleMs: assembleEnd?.elapsedMs ?? null,
    pipelineElapsedMs: pipeline?.totalElapsedMs ?? null,
    hasAudio: trace.find((t) => t.phase === 'assemble' && t.status === 'start')?.hasAudio ?? null,
    warning: warn ? JSON.parse(warn[1]) : null,
  };
}

function summarizeLoad(samples) {
  if (!samples.length) return null;
  const max = (key) => Math.max(...samples.map((s) => s[key] ?? 0));
  const avg = (key) => samples.reduce((a, s) => a + (s[key] ?? 0), 0) / samples.length;
  return {
    samples: samples.length,
    load1Max: Number(max('load1').toFixed(2)),
    load1Avg: Number(avg('load1').toFixed(2)),
    allProcsCpuMax: max('allProcsCpuPct'),
    freeMemMinMb: Math.round(Math.min(...samples.map((s) => s.freeMemBytes)) / 1048576),
    chromeProcsMax: max('chromeLikeProcs'),
  };
}

const phase = process.argv[2];
mkdirSync(EVID, { recursive: true });

if (phase === 'contract') {
  await snapshotTest('attrs', 'attrs', [0.5, 2.5, 4.5], {
    expected: {
      0.5: 'burned-in source timecode 00:00:02.500 (data-media-start=2)',
      2.5: 'clip v2 visible, timecode 00:00:08.500 (data-start=2 trims v1 after 2s)',
      4.5: 'clip v3 visible, timecode 00:00:09.500; muted attr set on v3',
    },
  });
  await snapshotTest('nested', 'nested', [0.5, 2.0, 3.2, 4.5], {
    expected: {
      0.5: 'no SUB-OK badge (nested comp not mounted yet)',
      2.0: 'SUB-OK badge visible (nested GSAP comp mounted at t=1, duration from its timeline)',
      3.2: 'SUI-OK badge gone (sub timeline 2s, ends at t=3)',
      4.5: 'white flash from video INSIDE nested submedia comp (media-start=19, parent start=3.5)',
    },
  });
  await renderTest('rate', 'rate', {
    notes: 'data-playback-rate=2 (t=0-2) and 0.5 (t=2-4.5); beeps expected at t=0.5 and t=4.0; pitch should stay 1kHz if atempo path is used',
  });
  await renderTest('audio-mix', 'audio-mix', {
    notes: 'baseline vol1 beep t=0.5; muted beep t=2.5 must be absent; fade-in 1.5s beep t=3.5 gain 0.333; volume automation beep t=5.0 gain 0.7; BGM bed 0.2 all 6s',
  });
  await renderTest('audio-fail', 'audio-fail', {
    timeoutMs: 600_000,
    notes: 'missing + corrupt audio sources: how are audio failures surfaced (warning/exit/diagnostic)',
  });
} else if (phase === 'bench20' || phase === 'bench20tl') {
  const clean = phase.endsWith('tl');
  await bench(phase, phase, {
    timeoutMs: 900_000,
    expectedFrames: 600,
    notes: (clean ? 'PRODUCTION-EQUIVALENT (root timeline registered, no 45s readiness wait). ' : 'RAW (root window.__timelines empty => 45s sub_timeline_readiness_timeout). ') +
      '4x5s media clips (source in 4s), 1 nested GSAP overlay, BGM vol .35, narration 12s at t=2; production render flags',
  });
} else if (phase === 'bench120' || phase === 'bench120tl') {
  const clean = phase.endsWith('tl');
  await bench(phase, phase, {
    timeoutMs: 7200_000,
    expectedFrames: 3600,
    notes: (clean ? 'PRODUCTION-EQUIVALENT (root timeline registered, no 45s readiness wait). ' : 'RAW (root window.__timelines empty => 45s sub_timeline_readiness_timeout). ') +
      '5x24s media clips (clip-120s in-points 4/26/58/88/95), 1 nested GSAP overlay, BGM 120s, 2 narration clips; production render flags',
  });
} else {
  console.error('usage: node run.mjs contract|bench20|bench120');
  process.exitCode = 2;
}
