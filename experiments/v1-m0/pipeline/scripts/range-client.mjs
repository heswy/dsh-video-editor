/**
 * M0-04 Range prototype client: verifies 206/HEAD/416 + measures transfer cost.
 * Server peak RSS for each scenario is read between requests via /reset-peak and
 * /stats, so the numbers are attributable per scenario.
 *
 * Usage: range-client.mjs <baseUrl> <sizeBytes>
 */
import { emitResult, mb, rss, startSampler } from './lib.mjs';

const [baseUrl, sizeText] = process.argv.slice(2);
const size = Number(sizeText);
if (!baseUrl || !Number.isFinite(size)) throw new Error('usage: range-client.mjs <baseUrl> <sizeBytes>');

const scenarios = [];
async function stats() {
  const response = await fetch(`${baseUrl}/stats`);
  return response.json();
}
async function resetPeak() {
  await fetch(`${baseUrl}/reset-peak`, { method: 'POST' });
}

async function measure(label, request, consume) {
  await resetPeak();
  const clientStart = performance.now();
  const response = await fetch(request.url, request.init);
  const headerInfo = {
    status: response.status,
    contentRange: response.headers.get('content-range'),
    contentLength: Number(response.headers.get('content-length')),
    acceptRanges: response.headers.get('accept-ranges'),
    contentType: response.headers.get('content-type'),
    cors: response.headers.get('access-control-allow-origin'),
    corp: response.headers.get('cross-origin-resource-policy'),
  };
  let bytes = 0;
  if (consume === 'discard' && response.body !== null) {
    const reader = response.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.length;
    }
  } else {
    bytes = (await response.arrayBuffer()).byteLength;
  }
  const wallMs = Math.round(performance.now() - clientStart);
  const server = await stats();
  scenarios.push({
    label,
    ...headerInfo,
    bytes,
    wallMs,
    serverPeakRssMb: mb(server.peakRssBytes),
    serverRssAfterMb: mb(server.rssBytes),
  });
}

const url = (path) => `${baseUrl}${path}`;
await measure('HEAD /media', { url: url('/media'), init: { method: 'HEAD' } }, 'none');
await measure('GET /media range 0-1MiB', { url: url('/media'), init: { headers: { range: 'bytes=0-1048575' } } }, 'buffer');
await measure('GET /media range mid 1MiB', { url: url('/media'), init: { headers: { range: `bytes=${Math.floor(size / 2)}-${Math.floor(size / 2) + 1048575}` } } }, 'buffer');
await measure('GET /media range suffix 1MiB', { url: url('/media'), init: { headers: { range: 'bytes=-1048576' } } }, 'buffer');
await measure('GET /media invalid range', { url: url('/media'), init: { headers: { range: 'bytes=999999999999-' } } }, 'buffer');
await measure('GET /media full (stream discard)', { url: url('/media'), init: {} }, 'discard');
await measure('HEAD /media-naive (current per-request readFile+hash)', { url: url('/media-naive'), init: { method: 'HEAD' } }, 'none');
await measure('GET /media-naive range 0-1MiB (current model)', { url: url('/media-naive'), init: { headers: { range: 'bytes=0-1048575' } } }, 'buffer');

emitResult('range-prototype', {
  label: 'range-prototype',
  sizeBytes: size,
  clientPeakRssMb: mb(process.resourceUsage().maxRSS * 1024),
  clientBaselineRssMb: mb(rss()),
  scenarios,
});
