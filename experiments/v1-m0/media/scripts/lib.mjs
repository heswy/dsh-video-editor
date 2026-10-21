// Shared helpers for the M0-01/M0-02 media-contract and render-benchmark experiments.
// Read-only reuse of the installed alpha.11 staging node_modules; heavy artifacts go to /tmp/v1-m0/.
import { spawn } from 'node:child_process';
import { execFileSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import os from 'node:os';

export const REPO = resolve(fileURLToPath(new URL('../../../../', import.meta.url)));
export const EXP = resolve(REPO, 'experiments/v1-m0/media');
export const FIX = resolve(EXP, 'fixtures');
export const MEDIA = '/tmp/v1-m0/media';
export const PROJ = resolve(MEDIA, 'proj');
export const EVID = resolve(MEDIA, 'evidence');
export const STAGING =
  '/Users/orange/Orange Field/Matterhorn/dsh-video-editor-worktrees/artifacts/p2-b/staging-alpha11-51b95dc/engine-worker/node_modules';
export const CLI = resolve(STAGING, 'hyperframes/bin/hyperframes.mjs');
export const NODE = '/opt/homebrew/opt/node@24/bin/node';
export const FFMPEG = '/opt/homebrew/bin/ffmpeg';
export const FFPROBE = '/opt/homebrew/bin/ffprobe';
export const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

// The exact env the product's engine worker uses (packages/video-engine-worker/src/jobs.mjs:env()).
export function cliEnv(workdir, { render = false } = {}) {
  const tmp = resolve(workdir, 'tmp');
  const env = {
    ...process.env,
    TMPDIR: tmp,
    HYPERFRAMES_BROWSER_PATH: CHROME,
    PRODUCER_BROWSER_GPU_MODE: 'software',
    HYPERFRAMES_NO_TELEMETRY: '1',
    DO_NOT_TRACK: '1',
    HEYGEN_CONFIG_DIR: resolve(workdir, 'auth'),
    XDG_STATE_HOME: resolve(workdir, 'state'),
    HYPERFRAMES_FONT_CACHE_DIR: resolve(workdir, 'fonts'),
    HYPERFRAMES_EXTRACT_CACHE_DIR: 'off',
  };
  if (render) env.HF_STATIC_DEDUP = 'false';
  for (const k of ['TMPDIR', 'HEYGEN_CONFIG_DIR', 'XDG_STATE_HOME', 'HYPERFRAMES_FONT_CACHE_DIR']) {
    mkdirSync(env[k], { recursive: true });
  }
  return env;
}

const SHARED_ASSETS = [
  'clip-30s.mp4',
  'clip-120s.mp4',
  'bgm-30s.wav',
  'bgm-130s.wav',
  'narration-12s.wav',
  'gsap.min.js',
];

// Copy a fixture into /tmp/v1-m0/media/proj/<name> and hardlink the shared /tmp assets.
export function materialize(fixture, name) {
  const dst = resolve(PROJ, name);
  rmSync(dst, { recursive: true, force: true });
  cpSync(resolve(FIX, fixture), dst, { recursive: true });
  const assets = resolve(dst, 'assets');
  mkdirSync(assets, { recursive: true });
  for (const file of SHARED_ASSETS) {
    const src = resolve(MEDIA, file);
    if (!existsSync(src)) throw new Error(`missing shared test asset ${src}`);
    try {
      linkSync(src, resolve(assets, file));
    } catch {
      cpSync(src, resolve(assets, file));
    }
  }
  // Deliberately undecodable audio payload for the audioFailures probe.
  writeFileSync(resolve(assets, 'corrupt.wav'), 'this is not a wav file\n');
  return dst;
}

// Run the staging HyperFrames CLI, streaming output to a log file and enforcing a timeout.
export function runCli(args, { workdir, name, timeoutMs = 900_000, render = false, logDir } = {}) {
  const logPath = resolve(logDir || resolve(MEDIA, 'logs'), `${name}.log`);
  mkdirSync(resolve(logPath, '..'), { recursive: true });
  const log = [];
  const started = Date.now();
  const child = spawn(NODE, [CLI, ...args], {
    cwd: workdir,
    env: cliEnv(workdir, { render }),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const push = (chunk) => {
    const text = chunk.toString();
    log.push(text);
    process.stdout.write(text);
  };
  child.stdout.on('data', push);
  child.stderr.on('data', push);
  return new Promise((done) => {
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      const output = log.join('');
      writeFileSync(logPath, output);
      done({ code, signal, timedOut, durationMs: Date.now() - started, logPath });
    });
  });
}

export function probe(file) {
  const out = execFileSync(FFPROBE, [
    '-v', 'error', '-show_streams', '-show_format', '-of', 'json', file,
  ], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  return JSON.parse(out);
}

export function ffprobeCompact(file) {
  const out = execFileSync(FFPROBE, [
    '-v', 'error',
    '-show_entries', 'format=duration,start_time,size:stream=index,codec_type,codec_name,width,height,r_frame_rate,nb_frames,duration,start_time,sample_rate,channels',
    '-of', 'json', file,
  ], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  return JSON.parse(out);
}

export function stats(file) {
  const data = probe(file);
  const video = data.streams.find((s) => s.codec_type === 'video');
  const audio = data.streams.find((s) => s.codec_type === 'audio');
  return {
    file,
    format: { duration: Number(data.format?.duration), size: Number(data.format?.size) },
    video: video
      ? {
          codec: video.codec_name,
          width: video.width,
          height: video.height,
          fps: video.r_frame_rate,
          nbFrames: Number(video.nb_frames),
          duration: Number(video.duration),
          startTime: Number(video.start_time),
        }
      : null,
    audio: audio
      ? {
          codec: audio.codec_name,
          sampleRate: Number(audio.sample_rate),
          channels: audio.channels,
          duration: Number(audio.duration),
          startTime: Number(audio.start_time),
        }
      : null,
    streamCount: data.streams.length,
  };
}

export function snapshotLoad() {
  const load = os.loadavg();
  let rssKb = 0;
  let cpuSum = 0;
  try {
    const ps = execFileSync('ps', ['-A', '-o', 'rss=,pcpu='], { encoding: 'utf8' });
    for (const line of ps.split('\n')) {
      const [rss, cpu] = line.trim().split(/\s+/).map(Number);
      if (Number.isFinite(rss)) rssKb += rss;
      if (Number.isFinite(cpu)) cpuSum += cpu;
    }
  } catch {}
  return {
    t: new Date().toISOString(),
    load1: load[0],
    load5: load[1],
    load15: load[2],
    freeMemBytes: os.freemem(),
    totalMemBytes: os.totalmem(),
    chromeLikeProcs: (() => {
      try {
        return execFileSync('pgrep', ['-c', '-f', 'Google Chrome|chrome-headless-shell'], { encoding: 'utf8' }).trim();
      } catch {
        return '0';
      }
    })(),
    allProcsRssMb: Math.round(rssKb / 1024),
    allProcsCpuPct: Math.round(cpuSum),
  };
}

// Sample system load during a long render; returns the samples array (also written to disk by caller).
export function startLoadSampler(intervalMs = 5000) {
  const samples = [];
  const take = () => {
    try {
      samples.push(snapshotLoad());
    } catch {}
  };
  take();
  const timer = setInterval(take, intervalMs);
  return {
    stop() {
      clearInterval(timer);
      take();
      return samples;
    },
  };
}

export function readJson(file, fallback) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

export function writeJson(file, value) {
  mkdirSync(resolve(file, '..'), { recursive: true });
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}
