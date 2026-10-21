/**
 * M0-04 Range HTTP prototype server (timeline §5.4.1-4).
 *
 * Routes:
 *   /health            liveness
 *   /stats             { peakRssBytes, rssBytes, size, sha256, requests }
 *   /reset-peak        reset the sampled peak (POST)
 *   /media             206/200/416 with Accept-Ranges, CORS/CORP, streaming
 *                      createReadStream — never buffers the file
 *   /media-naive        current Host `serveFileHttp` model: readFile the whole
 *                      file + sha256 it on EVERY request, then answer the slice
 *                      from the in-memory buffer (snapshot.js per-request verify)
 *
 * Usage: range-server.mjs <file> [port]
 * Prints `PORT <n>` on stdout once listening.
 */
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import http from 'node:http';

const file = process.argv[2];
const requestedPort = Number(process.argv[3] || 0);
if (!file) throw new Error('usage: range-server.mjs <file> [port]');

const size = (await stat(file)).size;
let peakRss = 0;
let rssNow = 0;
const sampler = setInterval(() => {
  const usage = process.memoryUsage();
  rssNow = usage.rss;
  if (usage.rss > peakRss) peakRss = usage.rss;
}, 5);
sampler.unref();

function headers(extra = {}) {
  return {
    'access-control-allow-origin': '*',
    'cross-origin-resource-policy': 'cross-origin',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...extra,
  };
}

function parseRange(header) {
  if (typeof header !== 'string' || header.length === 0) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (match === null) return { invalid: true };
  const startEmpty = match[1] === '';
  const endEmpty = match[2] === '';
  if (startEmpty && endEmpty) return { invalid: true };
  if (startEmpty) {
    const suffix = Number(match[2]);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return { invalid: true };
    return { start: Math.max(0, size - suffix), end: size - 1, suffix };
  }
  const start = Number(match[1]);
  let end = endEmpty ? size - 1 : Number(match[2]);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= size) return { invalid: true };
  end = Math.min(end, size - 1);
  return { start, end };
}

async function streamRange(res, range, extraHeaders = {}) {
  if (range === null) {
    res.writeHead(200, headers({ 'content-length': String(size), 'accept-ranges': 'bytes', 'content-type': 'application/octet-stream', ...extraHeaders }));
    createReadStream(file, { highWaterMark: 1024 * 1024 }).pipe(res);
    return;
  }
  const length = range.end - range.start + 1;
  res.writeHead(206, headers({
    'content-length': String(length),
    'accept-ranges': 'bytes',
    'content-range': `bytes ${range.start}-${range.end}/${size}`,
    'content-type': 'application/octet-stream',
    ...extraHeaders,
  }));
  createReadStream(file, { start: range.start, end: range.end, highWaterMark: 1024 * 1024 }).pipe(res);
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/health') {
      res.writeHead(200, headers({ 'content-type': 'application/json' }));
      res.end('{"ok":true}');
      return;
    }
    if (url.pathname === '/reset-peak') {
      peakRss = process.memoryUsage().rss;
      res.writeHead(200, headers({ 'content-type': 'application/json' }));
      res.end('{"reset":true}');
      return;
    }
    if (url.pathname === '/stats') {
      res.writeHead(200, headers({ 'content-type': 'application/json' }));
      res.end(JSON.stringify({ peakRssBytes: peakRss, rssBytes: process.memoryUsage().rss, size, requests }));
      return;
    }
    if (url.pathname === '/media' || url.pathname === '/media-naive') {
      requests += 1;
      const range = parseRange(req.headers.range);
      if (range !== null && range.invalid === true) {
        res.writeHead(416, headers({ 'content-range': `bytes */${size}` }));
        res.end('range not satisfiable');
        return;
      }
      if (url.pathname === '/media-naive') {
        // Current model: full readFile + sha256 on every request (HEAD included).
        const bytes = await readFile(file);
        const digest = createHash('sha256').update(bytes).digest('hex');
        if (bytes.length !== size) throw new Error('fixture changed');
        if (req.method === 'HEAD') {
          res.writeHead(200, headers({ 'content-length': String(size), 'accept-ranges': 'bytes', 'x-sha256': digest }));
          res.end();
          return;
        }
        const slice = range === null ? bytes : bytes.subarray(range.start, range.end + 1);
        res.writeHead(range === null ? 200 : 206, headers({
          'content-length': String(slice.length),
          'accept-ranges': 'bytes',
          'content-type': 'application/octet-stream',
          'x-sha256': digest,
          ...(range === null ? {} : { 'content-range': `bytes ${range.start}-${range.end}/${size}` }),
        }));
        res.end(slice);
        return;
      }
      if (req.method === 'HEAD') {
        res.writeHead(range === null ? 200 : 206, headers({
          'content-length': String(range === null ? size : range.end - range.start + 1),
          'accept-ranges': 'bytes',
          'content-type': 'application/octet-stream',
          ...(range === null ? {} : { 'content-range': `bytes ${range.start}-${range.end}/${size}` }),
        }));
        res.end();
        return;
      }
      await streamRange(res, range);
      return;
    }
    res.writeHead(404, headers());
    res.end('not found');
  } catch (error) {
    res.writeHead(500, headers());
    res.end(String(error && error.message).slice(0, 160));
  }
});

let requests = 0;
await new Promise((resolve) => server.listen(requestedPort, '127.0.0.1', resolve));
console.log(`PORT ${server.address().port}`);
process.on('SIGTERM', () => {
  server.close(() => process.exit(0));
});
