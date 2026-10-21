/**
 * M0-04 scenario D: hardlink-based render-job snapshot (timeline §5.4.6).
 *
 * Measures `fs.link` alone for the 1 GiB asset (same APFS volume here), verifies
 * inode identity / link count, and measures the realistic v2 snapshot primitive:
 * stream-hash once + hardlink (instead of readFile + copy). Also exercises the
 * EXDEV/EPERM fallback helper and a forced-copy path so the fallback cost is
 * known.
 *
 * Usage: bench-hardlink.mjs <1GiB-file> <tmpDir>
 */
import { link, mkdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { emitResult, hashFileStream, mb, rss, startSampler, summarize } from './lib.mjs';

const [file, tmpDir] = process.argv.slice(2);
if (!file || !tmpDir) throw new Error('usage: bench-hardlink.mjs <file> <tmpDir>');

const destDir = join(tmpDir, `hardlink-${process.pid}`);
await rm(destDir, { recursive: true, force: true });
await mkdir(destDir, { recursive: true });
const linked = join(destDir, 'large-1g.bin');
const copied = join(destDir, 'large-1g-copy.bin');

const source = await stat(file);
const baselineRss = rss();
const stop = startSampler();
const started = performance.now();

// 1. v2 integrity: stream-hash once (never buffering the file).
const hashStart = performance.now();
const digest = await hashFileStream(file);
const hashMs = Math.round(performance.now() - hashStart);

// 2. v2 render snapshot: hardlink the immutable content-addressed asset.
const linkStart = performance.now();
await link(file, linked);
const linkMs = (performance.now() - linkStart);
const linkStat = await stat(linked);
const sameInode = linkStat.ino === source.ino && linkStat.dev === source.dev;
const linkCount = linkStat.nlink;

const sampler = stop();
emitResult('hardlink-snapshot', summarize('hardlink-snapshot', started, {
  fileBytes: source.size,
  baselineRssMb: mb(baselineRss),
  rssAfterMb: mb(rss()),
  ...sampler,
  digest,
  sameInode,
  linkCount,
  hashMs,
  linkMs: Math.round(linkMs * 100) / 100,
  hashPlusLinkMs: Math.round(performance.now() - started),
}));

// Forced-copy fallback (what a cross-volume EXDEV must do): kernel copyFile.
const copyStart = performance.now();
const { copyFile } = await import('node:fs/promises');
await copyFile(file, copied);
const copyMs = Math.round(performance.now() - copyStart);
const copyStat = await stat(copied);
emitResult('hardlink-fallback-copy', {
  label: 'hardlink-fallback-copy',
  fileBytes: copyStat.size,
  copyMs,
  sameInode: copyStat.ino === source.ino,
  processPeakRssMb: mb(process.resourceUsage().maxRSS * 1024),
});

// Prove the fallback branch of a linkOrCopy helper on a forced link failure.
async function linkOrCopy(sourcePath, targetPath, { forceFailLink = false } = {}) {
  if (!forceFailLink) {
    try {
      await link(sourcePath, targetPath);
      return 'link';
    } catch (error) {
      if (error.code !== 'EXDEV' && error.code !== 'EPERM' && error.code !== 'EACCES' && error.code !== 'ENOTSUP') throw error;
    }
  }
  const { copyFile: copy } = await import('node:fs/promises');
  await copy(sourcePath, targetPath);
  return 'copy';
}
const forced = await linkOrCopy(file, join(destDir, 'forced-fallback.bin'), { forceFailLink: true });
const forcedStat = await stat(join(destDir, 'forced-fallback.bin'));
emitResult('hardlink-fallback-branch', { label: 'hardlink-fallback-branch', mode: forced, bytes: forcedStat.size });

await rm(destDir, { recursive: true, force: true });
