/**
 * M0-04 scenario E: byte-copy alternatives (for environments where hardlink is
 * unavailable) — kernel `copyFile` (APFS may clone), readFile+writeFile (the
 * current `Projects.snapshot` approach), and createReadStream pipeline.
 *
 * Usage: bench-copy.mjs <1GiB-file> <tmpDir>
 */
import { createReadStream, createWriteStream } from 'node:fs';
import { copyFile, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { emitResult, mb, rss, startSampler } from './lib.mjs';

const [file, tmpDir, variant] = process.argv.slice(2);
if (!file || !tmpDir) throw new Error('usage: bench-copy.mjs <file> <tmpDir> <kernel|readfile|stream>');
const dir = join(tmpDir, `copy-${process.pid}`);
await rm(dir, { recursive: true, force: true });
await mkdir(dir, { recursive: true });
const source = await stat(file);
const baselineRss = rss();

async function run(label, fn) {
  const stop = startSampler();
  const started = performance.now();
  const target = join(dir, `${label}.bin`);
  await fn(target);
  const wallMs = performance.now() - started;
  const sampler = stop();
  const targetStat = await stat(target);
  emitResult(label, {
    label,
    fileBytes: source.size,
    copiedBytes: targetStat.size,
    wallMs: Math.round(wallMs),
    baselineRssMb: mb(baselineRss),
    rssAfterMb: mb(rss()),
    processPeakRssMb: mb(process.resourceUsage().maxRSS * 1024),
    ...sampler,
    sameInode: targetStat.ino === source.ino,
    blocks: targetStat.blocks,
  });
  await rm(target, { force: true });
}

const variants = {
  kernel: ['copy-kernel-copyFile', async (target) => copyFile(file, target)],
  readfile: ['copy-readFile-writeFile', async (target) => writeFile(target, await readFile(file))],
  stream: ['copy-stream-pipeline', async (target) => {
    await new Promise((resolve, reject) => {
      const input = createReadStream(file, { highWaterMark: 1024 * 1024 });
      const output = createWriteStream(target);
      input.on('error', reject);
      output.on('error', reject);
      output.on('close', resolve);
      input.pipe(output);
    });
  }],
};
const selected = variants[variant];
if (!selected) throw new Error(`unknown variant ${variant}`);
await run(selected[0], selected[1]);

await rm(dir, { recursive: true, force: true });
