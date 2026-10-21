#!/usr/bin/env bash
# M0-05 end-to-end reproducible run: copy a real (or fixture) project, migrate it
# to the v2 timeline prototype, render before/after/negative still frames, and
# compare with SSIM. Writes only below $WORK (default /tmp/v1-m0/migration-rerun).
#
# Usage:
#   SOURCE=<projectDir> ./run-all.sh
#   SOURCE=<projectDir> WORK=/tmp/v1-m0/my-run ./run-all.sh
#
# SOURCE defaults to the read-only alpha.11 staging copy of the real "DS 宣传片";
# if the alpha.11 staging does not carry it, point SOURCE at the alpha.10
# staging copy (as documented in README).
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WORK="${WORK:-/tmp/v1-m0/migration-rerun}"
SOURCE="${SOURCE:-/Users/orange/Orange Field/Matterhorn/dsh-video-editor-worktrees/artifacts/p2-b/staging-alpha10-1cceb96/projects/proj-mvhecao6-54fd712a}"
TIMES="${TIMES:-0.5,3.5,6.5,9.5,12.5}"
NEGATIVE_TIMES="${NEGATIVE_TIMES:-0.5,3.5,6.5,12.5}"
NODE="${NODE:-/opt/homebrew/opt/node@24/bin/node}"
export HF_HOME="${HF_HOME:-$WORK/.hf}"

[[ -f "$SOURCE/index.html" ]] || { echo "missing source project: $SOURCE" >&2; exit 1; }
mkdir -p "$WORK"

echo "== 1/5 migrate (source read-only; work: $WORK)"
"$NODE" "$HERE/migrate-to-timeline-v2.mjs" "$SOURCE" "$WORK" --emit-negative | tee "$WORK/migrate.json"

echo "== 2/5 composition duration/resolution via SDK"
"$NODE" "$HERE/duration-check.mjs" "$WORK/ws" "$WORK/master" | tee "$WORK/duration-check.json"

echo "== 3/5 render before/after/negative frames"
TIMES="$TIMES" HF_HOME="$HF_HOME" "$HERE/render-frames.sh" "$WORK/ws" "$WORK/before"
TIMES="$TIMES" HF_HOME="$HF_HOME" "$HERE/render-frames.sh" "$WORK/master" "$WORK/after"
TIMES="$NEGATIVE_TIMES" HF_HOME="$HF_HOME" "$HERE/render-frames.sh" "$WORK/negative-start" "$WORK/negative-start-frames"
TIMES="$NEGATIVE_TIMES" HF_HOME="$HF_HOME" "$HERE/render-frames.sh" "$WORK/negative-duration" "$WORK/negative-duration-frames"

echo "== 4/5 SSIM: before vs after"
"$NODE" "$HERE/compare-ssim.mjs" --before "$WORK/before" --after "$WORK/after" \
  --times "$TIMES" --out "$WORK/ssim-after.json" > /dev/null
echo "== 5/5 SSIM: before vs negative controls (metric sensitivity)"
"$NODE" "$HERE/compare-ssim.mjs" --before "$WORK/before" --after "$WORK/negative-start-frames" \
  --times "$NEGATIVE_TIMES" --out "$WORK/ssim-negative-start.json" > /dev/null
"$NODE" "$HERE/compare-ssim.mjs" --before "$WORK/before" --after "$WORK/negative-duration-frames" \
  --times "$NEGATIVE_TIMES" --out "$WORK/ssim-negative-duration.json" > /dev/null

"$NODE" - "$WORK" <<'EOF'
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const work = process.argv[2];
const load = (name) => JSON.parse(readFileSync(join(work, name), 'utf8'));
const after = load('ssim-after.json');
const negativeStart = load('ssim-negative-start.json');
const negativeDuration = load('ssim-negative-duration.json');
const row = (r) => `| ${r.time} | ${r.byteIdentical ? 'yes' : 'no'} | ${r.dimensionsMatch ? 'yes' : 'no'} | ${r.ssim === null ? 'n/a' : r.ssim.toFixed(6)} |`;
console.log('\n## before vs after (migration pass-through)\n');
console.log('| time (s) | byte-identical | dims match | SSIM All |\n|---|---|---|---|');
for (const r of after.frames) console.log(row(r));
console.log('\n## before vs negative controls (SSIM must drop)\n');
console.log('| control | time (s) | SSIM All |\n|---|---|---|');
for (const r of negativeStart.frames) console.log(`| nested data-start=1s | ${r.time} | ${r.ssim?.toFixed(6) ?? 'n/a'} |`);
for (const r of negativeDuration.frames) console.log(`| nested data-duration=5s | ${r.time} | ${r.ssim?.toFixed(6) ?? 'n/a'} |`);
console.log(`\nsummary: after minSsim=${after.minSsim} meanSsim=${after.meanSsim} allByteIdentical=${after.allByteIdentical} allDimensionsMatch=${after.allDimensionsMatch}`);
console.log(`negative-start minSsim=${negativeStart.minSsim}`);
console.log(`negative-duration minSsim=${negativeDuration.minSsim}`);
EOF

echo "\n== artifacts: $WORK (ssim-after.json, ssim-negative-*.json, before/, after/, negative-*-frames/)"
