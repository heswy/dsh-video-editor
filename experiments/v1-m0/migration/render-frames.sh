#!/usr/bin/env bash
# Render still frames of any HyperFrames composition project with the exact
# worker-style snapshot invocation (see packages/video-engine-worker/src/jobs.mjs).
#
# Usage: TIMES=0.5,3.5,6.5,9.5,12.5 render-frames.sh <projectDir> <outDir>
#
# Only reads the project directory. HyperFrames cache/state is redirected below
# $HF_HOME so nothing is written to the user's home profile.
set -euo pipefail

STAGING="${STAGING:-/Users/orange/Orange Field/Matterhorn/dsh-video-editor-worktrees/artifacts/p2-b/staging-alpha11-51b95dc}"
NODE="${NODE:-/opt/homebrew/opt/node@24/bin/node}"
CLI="${CLI:-$STAGING/engine-worker/node_modules/hyperframes/dist/cli.js}"
HF_HOME="${HF_HOME:-/tmp/v1-m0/migration/.hf}"
TIMES="${TIMES:-0.5,3.5,6.5,9.5,12.5}"

if [[ $# -ne 2 ]]; then
  echo "usage: $0 <projectDir> <outDir>" >&2
  exit 2
fi
PROJECT="$1"
OUT="$2"

[[ -d "$PROJECT" ]] || { echo "missing project dir: $PROJECT" >&2; exit 1; }
[[ -f "$CLI" ]] || { echo "missing hyperframes CLI: $CLI" >&2; exit 1; }
mkdir -p "$OUT" "$HF_HOME/auth" "$HF_HOME/state" "$HF_HOME/fonts"

env \
  HEYGEN_CONFIG_DIR="$HF_HOME/auth" \
  XDG_STATE_HOME="$HF_HOME/state" \
  HYPERFRAMES_FONT_CACHE_DIR="$HF_HOME/fonts" \
  HYPERFRAMES_EXTRACT_CACHE_DIR=off \
  "$NODE" "$CLI" snapshot "$PROJECT" \
    --at "$TIMES" --no-end --keep --describe false --no-browser-gpu -o "$OUT"

echo "frames: $OUT"
ls -1 "$OUT"
