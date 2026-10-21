/**
 * M0-04 scenario C: streaming SHA-256 (createReadStream + createHash).
 *
 * This is the v2 integrity primitive from timeline architecture §5.4.3: hash a
 * GB-class asset once at import/open/registration time, never on every request
 * and never by buffering the whole file.
 */
import { stat } from 'node:fs/promises';
import { emitResult, hashFileStream, mb, rss, startSampler, summarize } from './lib.mjs';

const file = process.argv[2];
if (!file) throw new Error('usage: bench-stream-hash.mjs <1GiB-file>');
const info = await stat(file);
const baselineRss = rss();
const stop = startSampler();
const started = performance.now();
const digest = await hashFileStream(file);
const sampler = stop();
emitResult('stream-hash', summarize('stream-hash', started, {
  fileBytes: info.size,
  baselineRssMb: mb(baselineRss),
  rssAfterMb: mb(rss()),
  ...sampler,
  digest,
}));
