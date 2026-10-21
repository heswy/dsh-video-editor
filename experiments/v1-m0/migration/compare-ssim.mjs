#!/usr/bin/env node
/**
 * Compare still frames with ffmpeg's SSIM filter and report byte identity,
 * dimensions and SSIM per time point.
 *
 * Usage:
 *   node compare-ssim.mjs --before <dir> --after <dir> --times 0.5,3.5,6.5,9.5,12.5
 *                         [--out <json>]
 *
 * Frames must follow HyperFrames' `--keep` naming: `at-<seconds>s.png`.
 * Prints a JSON report and a markdown table. Uses `ffmpeg` from FFMPEG
 * (default /opt/homebrew/bin/ffmpeg).
 */
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { join, resolve } from 'node:path';

const run = promisify(execFile);
const FFMPEG = process.env.FFMPEG ?? '/opt/homebrew/bin/ffmpeg';

function parseArgs(argv) {
  const options = {};
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i];
    const value = argv[i + 1];
    if (!key?.startsWith('--') || value === undefined) usage();
    options[key.slice(2)] = value;
  }
  return options;
}
function usage() {
  console.error('usage: node compare-ssim.mjs --before <dir> --after <dir> --times a,b,c [--out report.json]');
  process.exit(2);
}

/** PNG dimensions from the IHDR chunk (bytes 16..23). */
async function pngSize(file) {
  const bytes = await readFile(file);
  if (bytes.length < 24 || bytes.readUInt32BE(0) !== 0x89504e47) return null;
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

async function ssim(beforeFile, afterFile) {
  const { stderr } = await run(
    FFMPEG,
    ['-hide_banner', '-nostats', '-i', beforeFile, '-i', afterFile, '-lavfi', '[0:v][1:v]ssim', '-f', 'null', '-'],
    { maxBuffer: 8 * 1024 * 1024 },
  ).catch((error) => ({ stderr: error.stderr ?? '' }));
  const match = stderr.match(/All:\s*([0-9.]+)/);
  return match ? Number(match[1]) : null;
}

const options = parseArgs(process.argv.slice(2));
if (!options.before || !options.after || !options.times) usage();
const times = options.times
  .split(',')
  .map((value) => value.trim())
  .filter(Boolean);

const rows = [];
for (const time of times) {
  const name = `at-${time}s.png`;
  const beforeFile = resolve(options.before, name);
  const afterFile = resolve(options.after, name);
  const beforeBytes = await readFile(beforeFile);
  const afterBytes = await readFile(afterFile);
  const beforeSize = await pngSize(beforeFile);
  const afterSize = await pngSize(afterFile);
  rows.push({
    time: Number(time),
    file: name,
    beforeSha256: sha256(beforeBytes),
    afterSha256: sha256(afterBytes),
    byteIdentical: sha256(beforeBytes) === sha256(afterBytes),
    beforePng: beforeSize,
    afterPng: afterSize,
    dimensionsMatch:
      beforeSize !== null && afterSize !== null &&
      beforeSize.width === afterSize.width && beforeSize.height === afterSize.height,
    ssim: await ssim(beforeFile, afterFile),
  });
}

const report = {
  before: resolve(options.before),
  after: resolve(options.after),
  ffmpeg: FFMPEG,
  frames: rows,
  allByteIdentical: rows.every((row) => row.byteIdentical),
  allDimensionsMatch: rows.every((row) => row.dimensionsMatch),
  minSsim: Math.min(...rows.map((row) => (row.ssim ?? 0))),
  meanSsim: rows.reduce((sum, row) => sum + (row.ssim ?? 0), 0) / rows.length,
};
if (options.out) await writeFile(options.out, JSON.stringify(report, null, 2) + '\n');

const markdown = [
  '| time (s) | byte-identical | dims match | SSIM All |',
  '|---|---|---|---|',
  ...rows.map(
    (row) =>
      `| ${row.time} | ${row.byteIdentical ? 'yes' : 'no'} | ${row.dimensionsMatch ? 'yes' : 'no'} | ${
        row.ssim === null ? 'n/a' : row.ssim.toFixed(6)
      } |`,
  ),
].join('\n');
console.log(JSON.stringify(report, null, 2));
console.error(markdown);
