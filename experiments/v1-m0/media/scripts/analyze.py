#!/usr/bin/env python3
"""Post-processing for M0-01/M0-02 HyperFrames renders.

Modes:
  mix <file>     audio-mix contract render: 1 kHz beep gains at 0.5/2.5/3.5/5.0 s, BGM bed level
  rate <file>    playback-rate contract render: beep frequency/duration at t=0.5 (rate 2) and t=4.0 (rate 0.5)
  av <file> --events 1,6,11 --fps 30
                 render benchmark: white-flash onset (video) vs 1 kHz beep onset (audio) => A/V skew
  audio-fail <file>  audioFailures probe: does the render carry a silent/absent audio stream

All files are decoded with the Homebrew ffmpeg/ffprobe. Output is JSON on stdout.
"""
import json
import math
import os
import subprocess
import sys
import tempfile
import wave

import numpy as np

FFMPEG = '/opt/homebrew/bin/ffmpeg'
FFPROBE = '/opt/homebrew/bin/ffprobe'
SR = 48000


def run(cmd):
    return subprocess.run(cmd, capture_output=True, text=True)


def probe(path):
    r = run([FFPROBE, '-v', 'error', '-show_streams', '-show_format', '-of', 'json', path])
    return json.loads(r.stdout)


def decode_audio(path, wav_path):
    r = run([FFMPEG, '-v', 'error', '-y', '-i', path, '-vn', '-ac', '1', '-ar', str(SR), '-f', 'wav', wav_path])
    if r.returncode != 0:
        raise RuntimeError(f'ffmpeg decode failed: {r.stderr[-800:]}')
    with wave.open(wav_path, 'rb') as w:
        n = w.getnframes()
        raw = w.readframes(n)
    return np.frombuffer(raw, dtype=np.int16).astype(np.float64) / 32768.0


def goertzel(samples, freq, win, hop):
    """Sliding-window amplitude at `freq` (Hann windowed Goertzel via complex demodulation)."""
    if len(samples) < win:
        return np.array([0.0]), np.array([0.0])
    n = np.arange(win)
    hann = 0.5 - 0.5 * np.cos(2 * np.pi * n / (win - 1))
    carrier = np.exp(-2j * np.pi * freq * n / SR) * hann
    norm = 2.0 / hann.sum()
    count = 1 + (len(samples) - win) // hop
    idx = np.arange(win)[None, :] + hop * np.arange(count)[:, None]
    frames = samples[idx]
    amps = np.abs(frames @ carrier) * norm
    times = (hop * np.arange(count) + win / 2) / SR
    return times, amps


def tone_events(samples, freq=1000.0, win_ms=12, hop_ms=2, min_ms=25, max_ms=400,
                near=None, near_window=0.6):
    win = int(SR * win_ms / 1000)
    hop = int(SR * hop_ms / 1000)
    times, amps = goertzel(samples, freq, win, hop)
    if len(amps) < 3:
        return []
    floor = float(np.percentile(amps, 25))
    peak = float(np.max(amps))
    thr = max(peak * 0.18, floor * 6.0, 1e-4)
    events = []
    i = 0
    while i < len(amps):
        if amps[i] > thr:
            j = i
            while j + 1 < len(amps) and amps[j + 1] > thr * 0.5:
                j += 1
            dur_ms = (times[j] - times[i]) * 1000 + win_ms
            if min_ms <= dur_ms <= max_ms and times[i] >= 0:
                seg_start = max(0, int((times[i] - 0.05) * SR))
                seg_end = min(len(samples), int((times[j] + 0.05) * SR))
                events.append({
                    'onset': round(float(times[i] - win_ms / 2000), 4),
                    'end': round(float(times[j] + win_ms / 2000), 4),
                    'durationMs': round(float(dur_ms), 1),
                    'peak': round(float(np.max(amps[i:j + 1])), 5),
                    'peakTime': round(float(times[i + int(np.argmax(amps[i:j + 1]))]), 4),
                    'freqHz': round(dominant_freq(samples[seg_start:seg_end])),
                })
            i = j + 1
        else:
            i += 1
    if near is not None:
        picked = []
        for target in near:
            candidates = [e for e in events if abs(e['peakTime'] - target) <= near_window]
            if candidates:
                picked.append(min(candidates, key=lambda e: abs(e['peakTime'] - target)))
            else:
                picked.append(None)
        return picked
    return events


def dominant_freq(segment):
    if len(segment) < 256:
        return 0
    spec = np.abs(np.fft.rfft(segment * np.hanning(len(segment))))
    freqs = np.fft.rfftfreq(len(segment), 1 / SR)
    band = (freqs >= 200) & (freqs <= 4000)
    if not band.any():
        return 0
    spec = spec[band]
    freqs = freqs[band]
    # Slight smoothing: a pure tone wins over speech formant noise.
    k = int(np.argmax(spec))
    return freqs[k]


def band_rms(samples, t0, t1):
    a, b = int(t0 * SR), int(t1 * SR)
    seg = samples[max(0, a):min(len(samples), b)]
    if len(seg) == 0:
        return None
    return float(20 * math.log10(math.sqrt(float(np.mean(seg ** 2))) + 1e-12))


def flash_onsets(path, threshold=200.0):
    r = run([FFMPEG, '-hide_banner', '-i', path, '-an',
             '-vf', 'signalstats,metadata=print:key=lavfi.signalstats.YAVG', '-f', 'null', '-'])
    times, yavgs = [], []
    cur_t = None
    for line in r.stderr.splitlines():
        if 'pts_time:' in line:
            try:
                cur_t = float(line.split('pts_time:')[1].split()[0])
            except ValueError:
                cur_t = None
        elif 'lavfi.signalstats.YAVG=' in line and cur_t is not None:
            try:
                yavgs.append((cur_t, float(line.split('YAVG=')[1])))
            except ValueError:
                pass
    onsets = []
    prev_white = False
    for t, y in yavgs:
        white = y > threshold
        if white and not prev_white:
            onsets.append(round(t, 3))
        prev_white = white
    return onsets, len(yavgs)


def av_report(path, events, fps):
    data = probe(path)
    streams = data['streams']
    v = next((s for s in streams if s['codec_type'] == 'video'), None)
    a = next((s for s in streams if s['codec_type'] == 'audio'), None)
    tmp = tempfile.mktemp(suffix='.wav')
    samples = decode_audio(path, tmp)
    os.unlink(tmp)
    beeps = tone_events(samples, 1000.0, near=events)
    flashes, nframes = flash_onsets(path)
    rows = []
    for expected, beep in zip(events, beeps):
        flash = min(flashes, key=lambda f: abs(f - expected)) if flashes else None
        row = {
            'expected': expected,
            'videoFlash': flash,
            'audioBeep': beep['peakTime'] if beep else None,
            'audioOnset': beep['onset'] if beep else None,
            'audioFreqHz': beep['freqHz'] if beep else None,
            'audioDurMs': beep['durationMs'] if beep else None,
            'videoFrame': round(flash * fps) if flash is not None else None,
            'expectedFrame': round(expected * fps),
            'videoVsExpectedS': round(flash - expected, 3) if flash is not None else None,
            'avSkewS': round(beep['peakTime'] - flash, 4) if (beep and flash is not None) else None,
        }
        rows.append(row)
    return {
        'file': path,
        'video': {k: v.get(k) for k in ('codec_name', 'width', 'height', 'r_frame_rate', 'nb_frames', 'duration', 'start_time')} if v else None,
        'audio': {k: a.get(k) for k in ('codec_name', 'sample_rate', 'channels', 'duration', 'start_time', 'bit_rate')} if a else None,
        'format': {k: data['format'].get(k) for k in ('duration', 'size', 'bit_rate')},
        'decodedFrames': nframes,
        'flashes': flashes,
        'beeps': [{k: e[k] for k in ('onset', 'durationMs', 'freqHz', 'peakTime')} for e in beeps if e],
        'rows': rows,
    }


def main():
    mode = sys.argv[1]
    path = sys.argv[2]
    tmp = tempfile.mktemp(suffix='.wav')
    samples = decode_audio(path, tmp)
    os.unlink(tmp)

    if mode == 'mix':
        targets = [0.5, 2.5, 3.5, 5.0]
        beeps = tone_events(samples, 1000.0, near=targets)
        baseline = next((b['peak'] for b in beeps if b), None)
        rows = []
        for target, beep in zip(targets, beeps):
            if beep is None:
                rows.append({'expected': target, 'peak': 0.0, 'relDb': None, 'freqHz': None, 'presence': 'absent'})
            else:
                rel = 20 * math.log10(beep['peak'] / baseline) if baseline else None
                rows.append({
                    'expected': target,
                    'peak': beep['peak'],
                    'relDb': round(rel, 2) if rel is not None else None,
                    'freqHz': beep['freqHz'],
                    'presence': 'present',
                })
        # BGM bed: quiet window between beeps must not be digital silence if the bed is mixed in.
        bed = band_rms(samples, 1.85, 2.15)
        out = {
            'file': path,
            'durationS': round(len(samples) / SR, 3),
            'rows': rows,
            'bgmBedDbFS': round(bed, 1) if bed is not None else None,
            'note': 'relDb is 1 kHz peak relative to the volume-1.0 baseline beep at t=0.5',
        }
        print(json.dumps(out, indent=2))
    elif mode == 'rate':
        targets = [0.5, 4.0]
        beeps = tone_events(samples, 1000.0, near=targets, near_window=0.8)
        rows = []
        for target, beep in zip(targets, beeps):
            rows.append({
                'expected': target,
                'found': beep is not None,
                'onset': beep['onset'] if beep else None,
                'durationMs': beep['durationMs'] if beep else None,
                'freqHz': beep['freqHz'] if beep else None,
            })
        print(json.dumps({'file': path, 'rows': rows}, indent=2))
    elif mode == 'av':
        events = [float(x) for x in sys.argv[sys.argv.index('--events') + 1].split(',')]
        fps = float(sys.argv[sys.argv.index('--fps') + 1]) if '--fps' in sys.argv else 30.0
        print(json.dumps(av_report(path, events, fps), indent=2))
    elif mode == 'audio-fail':
        data = probe(path)
        streams = data['streams']
        a = next((s for s in streams if s['codec_type'] == 'audio'), None)
        out = {
            'file': path,
            'streams': [{k: s.get(k) for k in ('codec_type', 'codec_name', 'duration', 'start_time')} for s in streams],
            'audioPresent': a is not None,
        }
        if a is not None:
            out['decodeRmsDbFS'] = round(band_rms(samples, 0, len(samples) / SR), 1)
        print(json.dumps(out, indent=2))
    else:
        raise SystemExit(f'unknown mode {mode}')


if __name__ == '__main__':
    main()
