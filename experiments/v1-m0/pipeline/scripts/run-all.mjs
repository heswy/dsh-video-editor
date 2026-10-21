#!/usr/bin/env node
/**
 * M0-04 orchestrator: runs every scenario in its own Node process (isolated
 * memory), parses `/usr/bin/time -l` peak RSS plus in-process RESULT lines,
 * writes results.json and prints a markdown summary.
 *
 * Usage:
 *   /opt/homebrew/opt/node@24/bin/node scripts/run-all.mjs [--keep-fixture] [--only=<name>]
 *
 * Fixture: /tmp/v1-m0/pipeline/large-1g.bin (created with dd if missing,
 * deleted after the run unless --keep-fixture). Heavy artifacts never touch the
 * repository; only results.json lands in this experiment directory.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { fsyncSync, openSync, closeSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const TMP = '/tmp/v1-m0/pipeline';
const FIXTURE = join(TMP, 'large-1g.bin');
const FIXTURE_BYTES = 1024 * 1024 * 1024;
const NODE = process.execPath;
const TIME = '/usr/bin/time';
const MB = 1024 * 1024;

const argv = process.argv.slice(2);
const keepFixture = argv.includes('--keep-fixture');
const onlyArg = argv.find((value) => value.startsWith('--only='));
const tagArg = argv.find((value) => value.startsWith('--tag='));
const tag = tagArg ? tagArg.slice('--tag='.length) : null;
const only = onlyArg ? onlyArg.slice('--only='.length) : null;

function round(value, digits = 1) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}
const mb = (bytes) => round(bytes / MB);

async function exists(path) {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

async function ensureFixture() {
  await mkdir(TMP, { recursive: true });
  if (await exists(FIXTURE)) {
    const info = await stat(FIXTURE);
    if (info.size === FIXTURE_BYTES) return info;
    await rm(FIXTURE, { force: true });
  }
  console.log(`[fixture] creating ${FIXTURE} (${mb(FIXTURE_BYTES)} MB, zeros)...`);
  const started = performance.now();
  const result = spawnSync('dd', ['if=/dev/zero', `of=${FIXTURE}`, 'bs=1m', 'count=1024'], { encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`dd failed: ${result.stderr}`);
  console.log(`[fixture] created in ${Math.round(performance.now() - started)} ms`);
  return stat(FIXTURE);
}

function parseTimeStderr(stderr) {
  const match = /(\d+)\s+maximum resident set size/.exec(stderr || '');
  const footprint = /(\d+)\s+peak memory footprint/.exec(stderr || '');
  return {
    timeToolPeakRssMb: match ? mb(Number(match[1])) : null,
    timeToolPeakFootprintMb: footprint ? mb(Number(footprint[1])) : null,
  };
}

function parseResults(stdout) {
  const results = [];
  for (const line of (stdout || '').split('\n')) {
    if (!line.startsWith('RESULT ')) continue;
    try {
      results.push(JSON.parse(line.slice('RESULT '.length)));
    } catch (_error) {
      /* ignore malformed line */
    }
  }
  return results;
}

/** Run one benchmark child under `/usr/bin/time -l`; return merged timed result. */
function runTimed(label, script, args) {
  const started = performance.now();
  const result = spawnSync(TIME, ['-l', NODE, join(HERE, script), ...args], { encoding: 'utf8', cwd: ROOT });
  const wallMs = Math.round(performance.now() - started);
  if (result.status !== 0) {
    throw new Error(`${label} failed (${result.status}): ${(result.stderr || '').slice(-800)}`);
  }
  const parsed = parseResults(result.stdout);
  const primary = parsed[0] || { label };
  return { ...primary, ...parseTimeStderr(result.stderr), childWallMs: wallMs, extra: parsed.slice(1) };
}

async function runRangeServer(fixture) {
  const child = spawn(NODE, [join(HERE, 'range-server.mjs'), fixture], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
  let buffer = '';
  const port = await new Promise((resolvePort, reject) => {
    const timer = setTimeout(() => reject(new Error(`range server did not print PORT; output: ${buffer}`)), 15000);
    child.stdout.on('data', (chunk) => {
      buffer += chunk.toString();
      const match = /PORT (\d+)/.exec(buffer);
      if (match) {
        clearTimeout(timer);
        resolvePort(Number(match[1]));
      }
    });
    child.stderr.on('data', (chunk) => {
      buffer += chunk.toString();
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`range server exited early (${code}): ${buffer}`));
    });
  });
  return { child, port };
}

async function sha256File(path) {
  const bytes = await readFile(path);
  return createHash('sha256').update(bytes).digest('hex');
}

async function main() {
  const fixtureInfo = await ensureFixture();
  const environment = {
    node: process.version,
    platform: `${process.platform} ${process.arch}`,
    cpus: (await import('node:os')).cpus().length,
    totalMemMb: mb((await import('node:os')).totalmem()),
    timeTool: TIME,
    fixture: { path: FIXTURE, bytes: fixtureInfo.size },
    loadavg: (await import('node:os')).loadavg().map((value) => Math.round(value * 100) / 100),
    note: 'OS page cache is warm for the fixture (it was just written); cold-start not measured (purge requires sudo). Shared host: other M0 experiments/render jobs can inflate wall times; memory peaks are the stable signal.',
  };
  console.log('[env]', JSON.stringify(environment));

  const measurements = {};
  const plan = [
    ['existing-read', 'bench-existing-read.mjs', [FIXTURE]],
    ['existing-snapshot', 'bench-existing-snapshot.mjs', [FIXTURE, 'snapshot', TMP]],
    ['existing-preview-snapshot', 'bench-existing-snapshot.mjs', [FIXTURE, 'preview', TMP]],
    ['stream-hash', 'bench-stream-hash.mjs', [FIXTURE]],
    ['hardlink-snapshot', 'bench-hardlink.mjs', [FIXTURE, TMP]],
    ['copy-kernel-copyFile', 'bench-copy.mjs', [FIXTURE, TMP, 'kernel']],
    ['copy-readFile-writeFile', 'bench-copy.mjs', [FIXTURE, TMP, 'readfile']],
    ['copy-stream-pipeline', 'bench-copy.mjs', [FIXTURE, TMP, 'stream']],
    ['v2-read-model-stat-only', 'bench-v2-read-model.mjs', [FIXTURE]],
    ['cross-volume-hardlink', 'bench-cross-volume.mjs', [FIXTURE, TMP]],
  ];
  for (const [label, script, args] of plan) {
    if (only !== null && only !== label) continue;
    console.log(`[run] ${label}`);
    measurements[label] = runTimed(label, script, args);
  }
  if (only === null || only === 'range-prototype') {
    console.log('[run] range-prototype');
    const { child, port } = await runRangeServer(FIXTURE);
    try {
      measurements['range-prototype'] = runTimed('range-prototype', 'range-client.mjs', [`http://127.0.0.1:${port}`, String(fixtureInfo.size)]);
    } finally {
      child.kill('SIGTERM');
      await new Promise((resolveExit) => {
        const timer = setTimeout(() => {
          child.kill('SIGKILL');
          resolveExit();
        }, 3000);
        child.on('exit', () => {
          clearTimeout(timer);
          resolveExit();
        });
      });
    }
  }

  // Keep evidence small: peak numbers only, no per-sample curves.
  const stripSamples = (value) => {
    if (Array.isArray(value)) return value.forEach(stripSamples);
    if (value && typeof value === 'object') {
      delete value.samples;
      for (const key of Object.keys(value)) stripSamples(value[key]);
    }
  };
  stripSamples(measurements);
  measurements.fixtureSha256 = await sha256File(FIXTURE).then((sha) => sha);
  const output = {
    experiment: 'M0-04 large-file read/snapshot/route pipeline',
    generatedAt: new Date().toISOString(),
    environment,
    measurements,
  };
  const resultsPath = join(ROOT, tag ? `results-${tag}.json` : 'results.json');
  await writeFile(resultsPath, JSON.stringify(output, null, 2) + '\n');

  // Markdown summary for the README (one row per scenario; child sub-results inline).
  const rows = [];
  rows.push('| scenario | wall ms | process peak RSS MiB (time -l) | in-process peak RSS MiB | notes |');
  rows.push('|---|---:|---:|---:|---|');
  const noteOf = (value) => {
    const notes = [];
    if (value.readPasses) notes.push(`read passes=${value.readPasses}`);
    if (value.hashPasses) notes.push(`hash passes=${value.hashPasses}`);
    if (value.sameInode !== undefined) notes.push(`same inode=${value.sameInode}`);
    if (value.linkCount !== undefined) notes.push(`nlink=${value.linkCount}`);
    if (value.digest) notes.push(`sha256=${String(value.digest).slice(0, 12)}…`);
    if (value.copyMs !== undefined) notes.push(`copy ${value.copyMs} ms`);
    if (value.linkMs !== undefined) notes.push(`link ${value.linkMs} ms`);
    if (value.hashMs !== undefined) notes.push(`hash ${value.hashMs} ms`);
    if (value.mode !== undefined) notes.push(`fallback mode=${value.mode}`);
    if (value.differentDevice !== undefined) {
      notes.push(`different device=${value.differentDevice}`);
      if (value.linkOutcome) notes.push(`link outcome=${value.linkOutcome.code || (value.linkOutcome.linked ? 'linked' : 'unknown')}`);
      if (value.fallback) notes.push(`fallback copy ${value.fallback.copyMs} ms`);
    }
    return notes;
  };
  for (const [label, value] of Object.entries(measurements)) {
    if (label === 'fixtureSha256') continue;
    if (label === 'range-prototype') {
      for (const scenario of value.scenarios || []) {
        rows.push(`| range: ${scenario.label} | ${scenario.wallMs} | ${value.timeToolPeakRssMb} (wrapper) | ${scenario.serverPeakRssMb} (server) | status ${scenario.status}${scenario.contentRange ? `, content-range ${scenario.contentRange}` : ''}; bytes ${scenario.bytes} |`);
      }
      continue;
    }
    const notes = noteOf(value);
    if (Array.isArray(value.extra) && value.extra.length > 0) {
      for (const extra of value.extra) notes.push(`${extra.label}: wall=${extra.wallMs ?? '?'} ms, peak=${extra.processPeakRssMb ?? '?'} MiB${extra.copyMs !== undefined ? `, copy=${extra.copyMs} ms` : ''}`);
    }
    rows.push(`| ${label} | ${value.wallMs ?? value.childWallMs} | ${value.timeToolPeakRssMb} | ${value.processPeakRssMb} | ${notes.join('; ')} |`);
  }
  console.log('\n' + rows.join('\n'));
  console.log(`\n[results] ${resultsPath}`);

  if (!keepFixture) {
    await rm(FIXTURE, { force: true });
    console.log(`[cleanup] removed ${FIXTURE}`);
  }
}

await main();
