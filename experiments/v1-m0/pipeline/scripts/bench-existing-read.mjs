/**
 * M0-04 scenario A: existing `Projects.read()` cost for one 1 GiB declared file.
 *
 * Mirrors packages/video-engine-worker/src/projects.mjs:357-431 (readFile every
 * declared file into a Map, sha256 each, then revision hash over entries). The
 * file content is irrelevant for the memory/IO model; this measures allocation
 * and hashing cost, not decode cost.
 */
import { stat } from 'node:fs/promises';
import { emitResult, kernelPeakRss, mb, readModel, rss, startSampler, summarize } from './lib.mjs';

const file = process.argv[2];
if (!file) throw new Error('usage: bench-existing-read.mjs <1GiB-file>');

const info = await stat(file);
const baselineRss = rss();
const stop = startSampler();
const started = performance.now();
const result = await readModel(file);
const wallMs = performance.now() - started;
const sampler = stop();
// Keep the buffer referenced until after measurement (the Map stays alive in read()).
const held = result.bytes.length;
emitResult('existing-read', summarize('existing-read', started, {
  fileBytes: info.size,
  baselineRssMb: mb(baselineRss),
  rssAfterMb: mb(rss()),
  ...sampler,
  digest: result.digest,
  revision: result.revision,
  heldBytes: held,
  wallMs: Math.round(wallMs),
  allocations: 1,
}));
