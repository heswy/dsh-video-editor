/**
 * M0-04 scenario F: proposed v2 `Projects.read()` model for media assets
 * (timeline §5.4.5): read the small manifest/timeline, `stat` every declared
 * media file, trust the sha recorded in the timeline — never readFile a GB file.
 *
 * Usage: bench-v2-read-model.mjs <1GiB-file>
 */
import { stat, readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { emitResult, mb, rss, startSampler, summarize } from './lib.mjs';

const file = process.argv[2];
if (!file) throw new Error('usage: bench-v2-read-model.mjs <1GiB-file>');
const tmpDir = '/tmp/v1-m0/pipeline';
await mkdir(tmpDir, { recursive: true });
const manifestPath = join(tmpDir, `manifest-${process.pid}.json`);
await writeFile(manifestPath, JSON.stringify({ entry: 'index.html', media: [{ asset: 'assets/large-1g.mp4' }] }));

const baselineRss = rss();
const stop = startSampler();
const started = performance.now();
// Small reads only: manifest + (trusted) timeline record.
const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
const entries = [];
for (const asset of manifest.media) {
  const info = await stat(file); // stat: size/mtime/inode, no read
  entries.push({ asset: asset.asset, bytes: info.size, mtimeMs: Math.round(info.mtimeMs), ino: info.ino });
}
const sampler = stop();
emitResult('v2-read-model-stat-only', summarize('v2-read-model-stat-only', started, {
  fileBytes: entries[0].bytes,
  manifestBytes: (await stat(manifestPath)).size,
  baselineRssMb: mb(baselineRss),
  rssAfterMb: mb(rss()),
  ...sampler,
  entries,
}));
await rm(manifestPath, { force: true });
