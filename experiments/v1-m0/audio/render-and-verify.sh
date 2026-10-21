#!/bin/bash
# M0-07: 构造测试 composition（video + audio），用 staging HyperFrames CLI render，
# 然后 ffprobe / ffmpeg 验证音轨、混音、音量、淡入淡出、音画偏移与响度。
#
# 用法：bash render-and-verify.sh
# 依赖只读复用 alpha.11 staging：$STAGING/engine-worker/node_modules/hyperframes
# 产物：/tmp/v1-m0/audio/{project,out-*.mp4,analysis.txt,render-timings.ndjson,*.log}
set -u
NODE=/opt/homebrew/opt/node@24/bin/node
FFMPEG=/opt/homebrew/bin/ffmpeg
FFPROBE=/opt/homebrew/bin/ffprobe
STAGING="/Users/orange/Orange Field/Matterhorn/dsh-video-editor-worktrees/artifacts/p2-b/staging-alpha11-51b95dc/engine-worker"
HF="$STAGING/node_modules/hyperframes"
CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
MEDIA=/tmp/v1-m0/media
OUT=/tmp/v1-m0/audio
PROJ=$OUT/project
ASSETS=$PROJ/assets
export PATH="/opt/homebrew/bin:$PATH"

mkdir -p "$ASSETS" "$OUT/fonts" "$OUT/tmp"

# ---- 0) 素材准备 ----
cp "$MEDIA/clip-30s.mp4" "$ASSETS/clip-30s.mp4"
cp "$OUT/voice-qianwen.wav" "$ASSETS/voice-qianwen.wav" 2>/dev/null || true
cp "$STAGING/node_modules/gsap/dist/gsap.min.js" "$ASSETS/gsap.min.js"
$FFMPEG -y -v error -f lavfi -i "sine=frequency=440:duration=2" -ar 48000 -ac 1 "$ASSETS/tone-440.wav"

# ---- 1) composition 模板 ----
# $1=文件 $2=标题 $3=额外 media 元素 $4=video 音频模式（keep|muted）
write_comp() {
  local file="$1" label="$2" extra="$3" vaudio="$4"
  local vtag
  if [ "$vaudio" = "keep" ]; then
    vtag='data-has-audio="true"'
  else
    vtag='muted'
  fi
  cat > "$PROJ/$file" <<HTML
<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<style>
  *{margin:0;padding:0;box-sizing:border-box}
  html,body{margin:0;width:1280px;height:720px;overflow:hidden;background:#000}
  #root{position:relative;width:1280px;height:720px}
  #clip{position:absolute;inset:0;width:1280px;height:720px;object-fit:cover}
  #badge{position:absolute;left:24px;top:20px;color:#fff;font:600 28px/1.2 Inter,system-ui,sans-serif;
         background:rgba(0,0,0,.55);padding:8px 14px;border-radius:8px;opacity:0}
</style>
<script src="assets/gsap.min.js"></script>
</head>
<body>
<div id="root" data-composition-id="main" data-start="0" data-duration="10"
     data-width="1280" data-height="720">
  <video id="clip" src="assets/clip-30s.mp4" data-start="0" data-duration="10"
         data-media-start="0" data-track-index="0" $vtag></video>
  $extra
  <div id="badge" data-start="0" data-duration="10">$label</div>
</div>
<script>
  const tl = gsap.timeline({ paused: true });
  tl.to("#badge", { opacity: 1, duration: 0.2 }, 0);
  window.__timelines["main"] = tl;
  tl.seek(0);
</script>
</body>
</html>
HTML
}

TONE_BASE='<audio id="tone" src="assets/tone-440.wav" data-start="4" data-duration="2" data-track-index="1"'
write_comp a.html "A: video(own audio) @0s" "" "keep"
write_comp a2.html "A2: video muted (no audio)" "" "muted"
write_comp b.html "B: video muted + tone vol=1 @4s" "$TONE_BASE data-volume=\"1\"></audio>" "muted"
write_comp c.html "C: tone vol=0.25 fade .5/.5" "$TONE_BASE data-volume=\"0.25\" data-fade-in=\"0.5\" data-fade-out=\"0.5\"></audio>" "muted"
write_comp e.html "E: video(own audio)+narration @2s" '<audio id="vo" src="assets/voice-qianwen.wav" data-start="2" data-duration="8" data-track-index="1" data-volume="1" data-fade-in="0.5" data-fade-out="0.5"></audio>' "keep"
write_comp e2.html "E2: video muted + narration @2s (control)" '<audio id="vo" src="assets/voice-qianwen.wav" data-start="2" data-duration="8" data-track-index="1" data-volume="1" data-fade-in="0.5" data-fade-out="0.5"></audio>' "muted"

# ---- 2) render ----
render_one() {
  local comp="$1" outfile="$2"
  local start end
  start=$(/opt/homebrew/opt/node@24/bin/node -e 'console.log(Date.now())')
  HYPERFRAMES_BROWSER_PATH="$CHROME" \
  PRODUCER_BROWSER_GPU_MODE=software \
  HYPERFRAMES_NO_TELEMETRY=1 DO_NOT_TRACK=1 \
  HF_STATIC_DEDUP=false \
  HYPERFRAMES_EXTRACT_CACHE_DIR=off \
  HYPERFRAMES_FONT_CACHE_DIR=/tmp/v1-m0/audio/fonts \
  TMPDIR=/tmp/v1-m0/audio/tmp \
    $NODE "$HF/bin/hyperframes.mjs" render "$PROJ" -c "$comp" -o "$OUT/$outfile" \
      --fps 30 --format mp4 --quality standard --workers 1 --no-browser-gpu \
    > "$OUT/render-$comp.log" 2>&1
  local rc=$?
  end=$(/opt/homebrew/opt/node@24/bin/node -e 'console.log(Date.now())')
  echo "{\"comp\":\"$comp\",\"rc\":$rc,\"ms\":$((end-start))}" >> "$OUT/render-timings.ndjson"
}

: > "$OUT/render-timings.ndjson"
render_one a.html out-a.mp4
render_one a2.html out-a2.mp4
render_one b.html out-b.mp4
render_one c.html out-c.mp4
render_one e.html out-e.mp4
render_one e2.html out-e2.mp4

# ---- 3) 分析 ----
probe_json() {
  local f="$1" tag="$2"
  $FFPROBE -v error -show_entries stream=index,codec_type,codec_name,sample_rate,channels,width,height,avg_frame_rate \
    -show_entries format=duration,size,bit_rate -of json "$f" > "$OUT/probe-$tag.json"
}

extract_audio() {
  local f="$1" out="$2"
  $FFMPEG -y -v error -i "$f" -vn -ac 1 -ar 48000 "$out"
}

silence_events() { # $1=wav $2=bandpass center Hz $3=threshold dB
  local wav="$1" freq="$2" thr="$3"
  $FFMPEG -v info -i "$wav" -af "bandpass=f=$freq:width_type=o:w=100,silencedetect=n=${thr}dB:d=0.15" -f null - 2>&1 \
    | grep -E "silence_(start|end)" | sed -E 's/.*silence_(start|end): ([0-9.]+).*/\1 \2/'
}

volume_stats() { # $1=wav $2=start $3=dur
  local wav="$1" ss="$2" t="$3"
  $FFMPEG -v info -ss "$ss" -t "$t" -i "$wav" -af volumedetect -f null - 2>&1 \
    | grep -E "mean_volume|max_volume" | sed -E 's/.*(mean_volume|max_volume): ([^ ]+) dB/\1 \2/'
}

flash_times() { # $1=mp4
  $FFMPEG -v info -i "$1" -vf "select='gt(scene,0.2)',showinfo" -an -f null - 2>&1 \
    | grep -oE "pts_time:[0-9.]+" | sed 's/pts_time://' | head -20
}

extract_audio "$OUT/out-a.mp4" "$OUT/a.wav" 2>/dev/null || true
extract_audio "$OUT/out-b.mp4" "$OUT/b.wav"
extract_audio "$OUT/out-c.mp4" "$OUT/c.wav"
extract_audio "$OUT/out-e.mp4" "$OUT/e.wav"
extract_audio "$OUT/out-e2.mp4" "$OUT/e2.wav" 2>/dev/null || true

probe_json "$OUT/out-a.mp4" a
probe_json "$OUT/out-a2.mp4" a2
probe_json "$OUT/out-b.mp4" b
probe_json "$OUT/out-e.mp4" e
probe_json "$OUT/out-e2.mp4" e2

{
  echo "=== render timings ==="
  cat "$OUT/render-timings.ndjson"
  echo "=== probe a (video with own audio) ==="
  cat "$OUT/probe-a.json"; echo
  echo "=== probe a2 (video muted, expect no audio stream) ==="
  cat "$OUT/probe-a2.json"; echo
  echo "=== probe b (video muted + tone) ==="
  cat "$OUT/probe-b.json"; echo
  echo "=== probe e (video own audio + narration) ==="
  cat "$OUT/probe-e.json"; echo
  echo "=== probe e2 (narration only, control) ==="
  cat "$OUT/probe-e2.json"; echo
  echo "=== A: 1kHz beep onsets (clip audio) ==="
  silence_events "$OUT/a.wav" 1000 -40 || true
  echo "=== A: white-flash scene changes (pts_time) ==="
  flash_times "$OUT/out-a.mp4" || true
  echo "=== B: 440Hz tone onset (expect ~4.000) ==="
  silence_events "$OUT/b.wav" 440 -40
  echo "=== C: 440Hz tone onset/offset (fade shortens -40dB span) ==="
  silence_events "$OUT/c.wav" 440 -40
  echo "=== B tone volume (4.5-5.5, expect ~ -21dB) ==="
  volume_stats "$OUT/b.wav" 4.5 1.0
  echo "=== C tone volume (4.5-5.5, expect -12dB vs B) ==="
  volume_stats "$OUT/c.wav" 4.5 1.0
  echo "=== C fade-in head (4.05-4.25) ==="
  volume_stats "$OUT/c.wav" 4.05 0.2
  echo "=== C fade-out tail (5.75-5.95) ==="
  volume_stats "$OUT/c.wav" 5.75 0.2
  echo "=== E narration presence: pre-voice (1.0-1.8) vs voice (3.0-4.5) vs post (8.2-9.2) ==="
  volume_stats "$OUT/e.wav" 1.0 0.8
  volume_stats "$OUT/e.wav" 3.0 1.5
  volume_stats "$OUT/e.wav" 8.2 1.0
  echo "=== beep 5s window (4.95-5.05): A=video-only / E=video+voice / E2=voice-only ==="
  volume_stats "$OUT/a.wav" 4.95 0.1
  volume_stats "$OUT/e.wav" 4.95 0.1
  volume_stats "$OUT/e2.wav" 4.95 0.1
  echo "=== E2 narration onset (voice-only control) ==="
  $FFMPEG -v info -i "$OUT/e2.wav" -af "silencedetect=n=-45dB:d=0.2" -f null - 2>&1 | grep -E "silence_(start|end)" | head -2
  echo "=== loudness A (video audio only) ==="
  $FFMPEG -v info -i "$OUT/out-a.mp4" -af ebur128=peak=true -f null - 2>&1 | grep -E "^\s+(I|LRA|Peak):" | tail -3
  echo "=== loudness E (video+voice mix) ==="
  $FFMPEG -v info -i "$OUT/out-e.mp4" -af ebur128=peak=true -f null - 2>&1 | grep -E "^\s+(I|LRA|Peak):" | tail -3
  echo "=== loudnorm dry-run on E (target -14 LUFS) ==="
  $FFMPEG -hide_banner -i "$OUT/e.wav" -af loudnorm=I=-14:TP=-1.5:LRA=11:print_format=json -f null - 2>&1 \
    | grep -E '"(input_i|input_tp|input_lra|input_thresh|output_i|output_tp|output_lra|normalization_type|target_offset)"'
  echo "=== audioFailure diagnostic lines in render logs (if any) ==="
  grep -h "audioFailure\|@hf-diagnostic" "$OUT/render-"*.log 2>/dev/null | head -5 || true
} > "$OUT/analysis.txt" 2>&1

echo "DONE; see $OUT/analysis.txt"
