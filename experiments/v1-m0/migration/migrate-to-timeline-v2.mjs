#!/usr/bin/env node
/**
 * M0-05 migration prototype: v0.3 single-document composition -> v2 timeline
 * with exactly one `composition` clip whose payload is the legacy HTML
 * (whole-document passthrough), plus a master composition that mounts the
 * payload through a nested `data-composition-src` host.
 *
 * Usage:
 *   node migrate-to-timeline-v2.mjs <sourceProjectDir> <workRoot> [--emit-negative]
 *
 * - Reads the source project read-only. Never writes below it (asserts the
 *   source index.html sha256 is unchanged before exiting).
 * - Creates <workRoot>/ws (copy), <workRoot>/master (generated v2 project),
 *   and with --emit-negative also negative-start/ and negative-duration/.
 * - Generated master layout: index.html (nested host), overlays/<sha256>.html
 *   (legacy document, `./assets/` rewritten to `../assets/`), assets/ (copy).
 */
import { createHash } from 'node:crypto';
import { cp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

const FPS = 30;
const CLIP_ID = 'cl_legacy0001';

function usage() {
  console.error('usage: node migrate-to-timeline-v2.mjs <sourceProjectDir> <workRoot> [--emit-negative]');
  process.exit(2);
}

const args = process.argv.slice(2);
const emitNegative = args.includes('--emit-negative');
const [sourceArg, workArg] = args.filter((arg) => arg !== '--emit-negative');
if (!sourceArg || !workArg) usage();

const source = resolve(sourceArg);
const work = resolve(workArg);
if (!source.startsWith('/') || !work.startsWith('/')) usage();
// Refuse to write anywhere except an explicit /tmp workspace: the real user
// project directories must never be targets of this prototype.
if (!work.startsWith('/tmp/')) {
  console.error(`refusing to write outside /tmp: ${work}`);
  process.exit(2);
}
if (source === work || work.startsWith(source + '/')) {
  console.error('work root must not be inside the source project');
  process.exit(2);
}
if ((await stat(source)).isDirectory() === false) usage();

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const htmlPath = join(source, 'index.html');
const originalHtml = await readFile(htmlPath);
const sourceSha = sha256(originalHtml);
const html = originalHtml.toString('utf8');

function attr(name) {
  const match = html.match(new RegExp(`id="main"[^>]*${name}="([^"]+)"`));
  return match ? match[1] : null;
}
const width = Number(attr('data-width'));
const height = Number(attr('data-height'));
const durationSec = Number(attr('data-duration'));
const fps = Number(attr('data-fps') ?? FPS) || FPS;
if (!(width > 0 && height > 0 && durationSec > 0)) {
  console.error('source composition #main is missing data-width/data-height/data-duration');
  process.exit(1);
}
const durationFrames = Math.round(durationSec * fps);
const projectId = `legacy-${basename(source)}`;

const dirs = { ws: join(work, 'ws'), master: join(work, 'master') };
for (const [name, dir] of Object.entries(dirs)) {
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  if (name === 'ws') {
    await cp(source, dir, { recursive: true });
  }
}

const overlayDir = join(dirs.master, 'overlays');
const assetsDir = join(dirs.master, 'assets');
await mkdir(overlayDir, { recursive: true });
await mkdir(assetsDir, { recursive: true });
// Nested documents resolve asset URLs relative to the document that owns them,
// so a payload moved into overlays/ must reference `../assets/...`.
const overlayHtml = html.replaceAll('src="./assets/', 'src="../assets/');
const overlaySha = sha256(Buffer.from(overlayHtml, 'utf8'));
const overlayPath = `overlays/${overlaySha}.html`;
await writeFile(join(dirs.master, overlayPath), overlayHtml);

const sourceAssets = join(source, 'assets');
if (existsSync(sourceAssets)) {
  for (const name of await readdir(sourceAssets)) {
    if ((await stat(join(sourceAssets, name))).isFile()) {
      await cp(join(sourceAssets, name), join(assetsDir, name));
    }
  }
}

const masterHtml = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>v2 master composition</title>
<style>
  html, body { margin: 0; width: 100%; height: 100%; overflow: hidden; background: #000; }
  #main { position: relative; width: ${width}px; height: ${height}px; overflow: hidden; background: #000; }
  #${CLIP_ID} { position: absolute; inset: 0; }
</style>
</head>
<body>
<div id="main" data-composition-id="main" data-width="${width}" data-height="${height}" data-fps="${fps}" data-duration="${durationSec}">
  <div id="${CLIP_ID}" class="clip" data-composition-id="${CLIP_ID}"
       data-composition-src="./${overlayPath}" data-start="0" data-duration="${durationSec}"
       data-scene-id="scene-1" data-hf-id="${CLIP_ID}"></div>
</div>
</body>
</html>
`;
await writeFile(join(dirs.master, 'index.html'), masterHtml);

const timeline = {
  schema: 'dsh-video/timeline@1',
  projectId,
  settings: { width, height, fps, durationFrames },
  assets: [{ assetId: `as_${overlaySha.slice(0, 8)}`, kind: 'html-overlay', path: overlayPath, sha256: overlaySha }],
  tracks: [
    {
      trackId: 'tr_v1',
      kind: 'video',
      name: '画面',
      clips: [
        {
          clipId: CLIP_ID,
          kind: 'composition',
          startFrame: 0,
          durationFrames,
          label: '整篇遗留 composition（scene HTML 透传）',
          overlay: { sha256: overlaySha, path: overlayPath },
        },
      ],
    },
  ],
};
await writeFile(join(dirs.master, 'timeline.v2.json'), JSON.stringify(timeline, null, 2) + '\n');

async function negativeVariant(name, { startSec, duration }) {
  const dir = join(work, name);
  await rm(dir, { recursive: true, force: true });
  await cp(dirs.master, dir, { recursive: true });
  const file = join(dir, 'index.html');
  const next = (await readFile(file, 'utf8'))
    .replace('data-start="0"', `data-start="${startSec}"`)
    .replace(`data-duration="${durationSec}"`, `data-duration="${duration}"`);
  await writeFile(file, next);
  return dir;
}
if (emitNegative) {
  await negativeVariant('negative-start', { startSec: 1, duration: durationSec });
  await negativeVariant('negative-duration', { startSec: 0, duration: 5 });
}

const afterSha = sha256(await readFile(htmlPath));
if (afterSha !== sourceSha) {
  console.error('FATAL: source project index.html changed during migration (must stay read-only)');
  process.exit(1);
}
console.log(
  JSON.stringify(
    {
      ok: true,
      source,
      work,
      sourceSha256: sourceSha,
      overlaySha256: overlaySha,
      overlayPath,
      width,
      height,
      fps,
      durationSec,
      durationFrames,
      master: dirs.master,
      negative: emitNegative ? [join(work, 'negative-start'), join(work, 'negative-duration')] : [],
      sourceUnchanged: true,
    },
    null,
    2,
  ),
);
