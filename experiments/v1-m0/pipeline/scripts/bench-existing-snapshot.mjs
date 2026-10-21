/**
 * M0-04 scenario B: existing snapshot paths for one 1 GiB file.
 *
 * Two sub-scenarios, run as separate processes (each one is measured alone):
 *
 *  snapshot  = `Projects.snapshot()` (projects.mjs:994-1027): it calls read()
 *              TWICE (the revision re-check) before writing files from the
 *              first read's in-memory Map.
 *  preview   = `Previews.create()` (previews.mjs:89-187) on an already
 *              read()-loaded file: writeFile from memory, then re-read the
 *              target and sha256 it twice + Buffer.equals against the source.
 *
 * Usage: bench-existing-snapshot.mjs <1GiB-file> <snapshot|preview> <tmpDir>
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { emitResult, mb, rss, startSampler, summarize } from './lib.mjs';

const [file, scenario, tmpDir] = process.argv.slice(2);
if (!file || !scenario || !tmpDir) throw new Error('usage: bench-existing-snapshot.mjs <file> <snapshot|preview> <tmpDir>');
const info = await stat(file);
const dest = join(tmpDir, `snapshot-${scenario}-${process.pid}`);
await rm(dest, { recursive: true, force: true });
await mkdir(dest, { recursive: true });

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const baselineRss = rss();
const stop = startSampler();
const started = performance.now();

if (scenario === 'snapshot') {
  // Mirrors Projects.snapshot(): read #1 (held), read #2 (revision re-check),
  // then write each file from read #1's in-memory bytes.
  const first = { bytes: await readFile(file) };
  first.digest = sha256(first.bytes);
  const second = { bytes: await readFile(file) };
  second.digest = sha256(second.bytes);
  if (second.digest !== first.digest) throw new Error('fixture mutated during measurement');
  const out = join(dest, 'large-1g.bin');
  await writeFile(out, first.bytes);
  const written = (await stat(out)).size;
  const sampler = stop();
  emitResult('existing-snapshot', summarize('existing-snapshot', started, {
    scenario,
    fileBytes: info.size,
    writtenBytes: written,
    readPasses: 2,
    baselineRssMb: mb(baselineRss),
    rssAfterMb: mb(rss()),
    ...sampler,
    digest: first.digest,
  }));
} else if (scenario === 'preview') {
  // The caller already did read() for another request: that 1 GiB Map is live.
  const loaded = await readFile(file);
  const declared = { bytes: loaded.length, sha256: sha256(loaded) };
  const peakAfterLoad = mb(rss());
  const out = join(dest, 'large-1g.bin');
  await writeFile(out, loaded); // previews.create writes every file from memory
  const readback = await readFile(out); // ... then re-reads and hashes every file
  if (readback.length !== declared.bytes) throw new Error('size mismatch');
  const hashA = sha256(readback);
  const hashB = sha256(readback);
  if (hashA !== declared.sha256 || hashB !== declared.sha256 || !readback.equals(loaded)) {
    throw new Error('snapshot manifest mismatch');
  }
  const sampler = stop();
  emitResult('existing-preview-snapshot', summarize('existing-preview-snapshot', started, {
    scenario,
    fileBytes: info.size,
    baselineRssMb: mb(baselineRss),
    peakAfterLoadMb: peakAfterLoad,
    rssAfterMb: mb(rss()),
    ...sampler,
    digest: hashA,
    hashPasses: 2,
  }));
} else {
  throw new Error(`unknown scenario ${scenario}`);
}
await rm(dest, { recursive: true, force: true });
