/**
 * Shared measurement helpers for M0-04 pipeline experiments.
 *
 * Run with /opt/homebrew/opt/node@24/bin/node (Node v24) as the task card
 * requires. Nothing here imports product code or writes outside the paths the
 * caller passes in; heavy artifacts live under /tmp/v1-m0/pipeline only.
 */
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile } from 'node:fs/promises';

export const MB = 1024 * 1024;

/** Current RSS in bytes. */
export function rss() {
  return process.memoryUsage().rss;
}

/** Kernel-reported peak RSS for this process, in bytes (resourceUsage.maxRSS is KiB on all platforms). */
export function kernelPeakRss() {
  return process.resourceUsage().maxRSS * 1024;
}

/**
 * Cheap RSS sampler for the timing curve (kernel peak stays authoritative for
 * the true maximum; sampling only shows when the allocation happens).
 */
export function startSampler(intervalMs = 5) {
  const started = performance.now();
  let peak = rss();
  let peakHeap = process.memoryUsage().heapUsed;
  let peakExternal = process.memoryUsage().external;
  const samples = [];
  const timer = setInterval(() => {
    const usage = process.memoryUsage();
    peak = Math.max(peak, usage.rss);
    peakHeap = Math.max(peakHeap, usage.heapUsed);
    peakExternal = Math.max(peakExternal, usage.external);
    samples.push({
      tMs: Math.round(performance.now() - started),
      rssMb: round(usage.rss / MB),
    });
  }, intervalMs);
  timer.unref();
  return function stop() {
    clearInterval(timer);
    const usage = process.memoryUsage();
    peak = Math.max(peak, usage.rss);
    return {
      sampledPeakRssMb: round(peak / MB),
      sampledPeakHeapMb: round(peakHeap / MB),
      sampledPeakExternalMb: round(peakExternal / MB),
      sampleCount: samples.length,
      samples,
    };
  };
}

/** Streaming SHA-256 of one file (never buffers the whole file). */
export async function hashFileStream(path) {
  const hash = createHash('sha256');
  await new Promise((resolve, reject) => {
    const stream = createReadStream(path, { highWaterMark: 1024 * 1024 });
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', resolve);
  });
  return hash.digest('hex');
}

/** Existing `Projects.read()` model: readFile + sha256 + revision over entries. */
export async function readModel(path) {
  const bytes = await readFile(path);
  const digest = createHash('sha256').update(bytes).digest('hex');
  const revision = createHash('sha256')
    .update(JSON.stringify({ entry: 'index.html', files: [{ path, bytes: bytes.length, sha256: digest }] }))
    .digest('hex');
  return { bytes, digest, revision };
}

export function round(value, digits = 1) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

export function mb(bytes) {
  return round(bytes / MB);
}

/** Print one machine-readable result line consumed by run-all.mjs. */
export function emitResult(label, payload) {
  console.log(`RESULT ${JSON.stringify({ label, ...payload })}`);
}

export function summarize(label, startedAt, extra) {
  return {
    label,
    wallMs: round(performance.now() - startedAt),
    processPeakRssMb: mb(kernelPeakRss()),
    ...extra,
  };
}
