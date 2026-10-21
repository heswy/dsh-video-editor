/**
 * M0-04 scenario G: real cross-volume hardlink behaviour.
 *
 * The host has one writable APFS volume, so a second device is created from a
 * small disposable disk image (hdiutil needs no privilege for user images).
 * A hardlink from /tmp into the mounted image must fail with EXDEV; the
 * linkOrCopy fallback must then copy the 1 GiB asset. This is the exact
 * situation a Windows setup with outputRoot on another drive, or an external
 * media drive, would hit.
 *
 * Usage: bench-cross-volume.mjs <1GiB-file> <tmpDir>
 */
import { execFileSync } from 'node:child_process';
import { link, mkdir, rm, stat, copyFile } from 'node:fs/promises';
import { join } from 'node:path';
import { emitResult, mb, summarize } from './lib.mjs';

const [file, tmpDir] = process.argv.slice(2);
if (!file || !tmpDir) throw new Error('usage: bench-cross-volume.mjs <file> <tmpDir>');

const dmg = join(tmpDir, 'm0-cross-volume.dmg');
const mount = join(tmpDir, 'mnt-cross');
await rm(dmg, { force: true });
await rm(mount, { recursive: true, force: true });
await mkdir(mount, { recursive: true });

const started = performance.now();
let attached = false;
try {
  execFileSync('hdiutil', ['create', '-size', '1200m', '-fs', 'HFS+', '-volname', 'M0CROSS', '-quiet', dmg], { stdio: 'pipe' });
  execFileSync('hdiutil', ['attach', '-nobrowse', '-quiet', '-mountpoint', mount, dmg], { stdio: 'pipe' });
  attached = true;
  const source = await stat(file);
  const target = join(mount, 'large-1g.bin');
  let linkOutcome;
  try {
    await link(file, target);
    linkOutcome = { linked: true };
  } catch (error) {
    linkOutcome = { linked: false, code: error.code, message: String(error.message).slice(0, 160) };
  }
  const sourceDev = source.dev;
  const mountDev = (await stat(mount)).dev;
  const fallbackStart = performance.now();
  await copyFile(file, target);
  const copyMs = Math.round(performance.now() - fallbackStart);
  const copied = await stat(target);
  emitResult('cross-volume-hardlink', summarize('cross-volume-hardlink', started, {
    sourceDev,
    mountDev,
    differentDevice: sourceDev !== mountDev,
    linkOutcome,
    fallback: { mode: 'copyFile', copyMs, bytes: copied.size },
    processPeakRssMb: mb(process.resourceUsage().maxRSS * 1024),
  }));
} finally {
  if (attached) {
    try {
      execFileSync('hdiutil', ['detach', '-force', mount, '-quiet'], { stdio: 'pipe' });
    } catch (_error) {
      /* best effort */
    }
  }
  await rm(dmg, { force: true });
  await rm(mount, { recursive: true, force: true });
}
