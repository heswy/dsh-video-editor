#!/bin/bash
# M0-07: macOS say 本地中文 TTS 对照（AIFF -> m4a），并记录耗时。
set -u
OUT=/tmp/v1-m0/audio
mkdir -p "$OUT"
TEXT="清晨的阳光洒在窗台上，城市慢慢醒来。我们记录下每一个值得被记住的瞬间，让故事从这一刻开始。接下来的每一帧，都由我们一起完成。"
VOICE="${1:-Tingting}"

if ! say -v '?' 2>/dev/null | grep -q "^$VOICE "; then
  echo "[warn] voice '$VOICE' not found; available zh voices:"
  say -v '?' 2>/dev/null | grep -iE "zh_|chinese" | head -5
  exit 3
fi

START=$(/opt/homebrew/opt/node@24/bin/node -e 'console.log(Date.now())')
say -v "$VOICE" -o "$OUT/voice-say.aiff" "$TEXT"
SAY_MS=$(( $(/opt/homebrew/opt/node@24/bin/node -e 'console.log(Date.now())') - START ))

FSTART=$(/opt/homebrew/opt/node@24/bin/node -e 'console.log(Date.now())')
/opt/homebrew/bin/ffmpeg -y -v error -i "$OUT/voice-say.aiff" -c:a aac -b:a 128k -ar 24000 -ac 1 "$OUT/voice-say.m4a"
FF_MS=$(( $(/opt/homebrew/opt/node@24/bin/node -e 'console.log(Date.now())') - FSTART ))

AIFF_BYTES=$(stat -f%z "$OUT/voice-say.aiff")
M4A_BYTES=$(stat -f%z "$OUT/voice-say.m4a")
AIFF_DUR=$(/opt/homebrew/bin/ffprobe -v error -show_entries format=duration -of csv=p=0 "$OUT/voice-say.aiff")
M4A_DUR=$(/opt/homebrew/bin/ffprobe -v error -show_entries format=duration -of csv=p=0 "$OUT/voice-say.m4a")

cat > "$OUT/say-result.json" <<EOF
{"voice":"$VOICE","text":"$TEXT","sayStatus":0,"sayMs":$SAY_MS,
 "aiffToM4aMs":$FF_MS,"aiffBytes":$AIFF_BYTES,"m4aBytes":$M4A_BYTES,
 "aiffDurationSec":$AIFF_DUR,"m4aDurationSec":$M4A_DUR,
 "costCny":0,"measuredAt":"$(date -u +%Y-%m-%dT%H:%M:%SZ)"}
EOF
cat "$OUT/say-result.json"
