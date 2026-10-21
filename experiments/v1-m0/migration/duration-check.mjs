#!/usr/bin/env node
/**
 * Validate composition duration/resolution with the installed @hyperframes/sdk,
 * independent of the browser capture path.
 *
 * Usage:
 *   node duration-check.mjs <projectDir>...
 *
 * Reads each project's index.html through `buildDocument()` (the same SDK
 * round-trip the product validator uses) and prints width/height/duration.
 * SDK path comes from SDK_ENTRY, defaulting to the staging engine-worker copy.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const SDK_ENTRY =
  process.env.SDK_ENTRY ??
  '/Users/orange/Orange Field/Matterhorn/dsh-video-editor-worktrees/artifacts/p2-b/staging-alpha11-51b95dc/engine-worker/node_modules/@hyperframes/sdk/dist/index.js';
const projects = process.argv.slice(2);
if (projects.length === 0) {
  console.error('usage: node duration-check.mjs <projectDir>...');
  process.exit(2);
}

const { buildDocument } = await import(pathToFileURL(SDK_ENTRY).href);
const rows = projects.map((projectArg) => {
  const project = resolve(projectArg);
  const entry = join(project, 'index.html');
  try {
    const html = readFileSync(entry, 'utf8');
    const document = buildDocument(html);
    const declared = html.match(/id="main"[^>]*data-duration="([0-9.]+)"/);
    return {
      project,
      ok: true,
      width: document.width,
      height: document.height,
      sdkDuration: document.compositionDuration,
      declaredDuration: declared ? Number(declared[1]) : null,
    };
  } catch (error) {
    return { project, ok: false, error: String(error).slice(0, 200) };
  }
});
console.log(JSON.stringify(rows, null, 2));
