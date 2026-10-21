#!/usr/bin/env node
/**
 * M0-07: 千问云 TTS 端到端（非流式 URL 下载 + SSE 逐字时间戳）。
 *
 * 用法（key 只经环境变量继承，不落盘/不回显）：
 *   set -a; source ~/.dsh/dsh-video/secrets.env; set +a
 *   /opt/homebrew/opt/node@24/bin/node tts-qianwen.mjs
 *
 * 输出（全部在 /tmp/v1-m0/audio/）：
 *   voice-qianwen.wav       非流式 24kHz mono WAV
 *   voice-qianwen-sse.wav   SSE 拼块得到的 WAV（同文本）
 *   timestamps.json         逐字时间戳 + usage + 耗时 + 费用估算
 *   tts-result.json         两次调用的结构化结果（不含 key/URL 签名）
 */
import { mkdir, writeFile } from "node:fs/promises";

const BASE = "https://maas.qianwenaiapi.com/api/v1/services/audio/tts/SpeechSynthesizer";
const MODEL = "qwen-audio-3.1-tts-flash";
const VOICES = ["longanhuan_v3.1", "xunanchuan_v3.1", "longanlingxin_v3.1"];
const OUT = "/tmp/v1-m0/audio";
const TEXT =
  "清晨的阳光洒在窗台上，城市慢慢醒来。我们记录下每一个值得被记住的瞬间，让故事从这一刻开始。接下来的每一帧，都由我们一起完成。";

const key = process.env.QIANWEN_API_KEY;
if (!key) {
  console.error("QIANWEN_API_KEY 未设置（请从 secrets.env source 后运行，勿手写）");
  process.exit(2);
}
await mkdir(OUT, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function baseHeaders(extra = {}) {
  return {
    Authorization: `Bearer ${key}`,
    "Content-Type": "application/json",
    ...extra,
  };
}

function redactError(body) {
  // 只保留 code/message/request_id，不回显任何 header
  try {
    const j = JSON.parse(body);
    return { code: j.code, message: j.message, request_id: j.request_id };
  } catch {
    return { raw_prefix: String(body).slice(0, 200) };
  }
}

async function download(url) {
  const t0 = performance.now();
  let res = await fetch(url);
  if (!res.ok) res = await fetch(url, { headers: baseHeaders() });
  if (!res.ok) throw new Error(`download HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  return { buf, ms: Math.round(performance.now() - t0) };
}

function costCny(usage) {
  if (!usage) return null;
  const inTok = Number(usage.input_tokens ?? 0);
  const outTok = Number(usage.output_tokens ?? 0);
  if (!inTok && !outTok) return null;
  // 官方价格页 2026-10-21：qwen-audio-3.1-tts-flash 输入 1.5 / 输出 12 元每 M tokens
  return Number(((inTok * 1.5 + outTok * 12) / 1e6).toFixed(6));
}

async function nonStreaming(voice) {
  const t0 = performance.now();
  const res = await fetch(BASE, {
    method: "POST",
    headers: baseHeaders(),
    body: JSON.stringify({
      model: MODEL,
      input: { text: TEXT, voice, format: "wav", sample_rate: 24000 },
    }),
  });
  const text = await res.text();
  const ms = Math.round(performance.now() - t0);
  if (!res.ok) {
    const err = redactError(text);
    return { ok: false, status: res.status, error: err, ms };
  }
  const j = JSON.parse(text);
  const url = j?.output?.audio?.url;
  if (!url) return { ok: false, status: res.status, error: { code: "NO_URL" }, ms, body: text.slice(0, 300) };
  const { buf, ms: downloadMs } = await download(url);
  await writeFile(`${OUT}/voice-qianwen.wav`, buf);
  return {
    ok: true,
    status: res.status,
    model: MODEL,
    voice,
    textChars: TEXT.length,
    requestId: j.request_id,
    finishReason: j.output?.finish_reason,
    usage: j.usage ?? null,
    audioBytes: buf.length,
    expiresAt: j.output?.audio?.expires_at ?? null,
    uploadMs: ms,
    downloadMs,
    totalMs: ms + downloadMs,
    costCny: costCny(j.usage),
  };
}

function parseSseBuffer(state, chunk) {
  state.buf += chunk;
  const events = [];
  let idx;
  while ((idx = state.buf.indexOf("\n\n")) !== -1) {
    const raw = state.buf.slice(0, idx);
    state.buf = state.buf.slice(idx + 2);
    events.push(raw);
  }
  return events;
}

function eventData(raw) {
  const lines = raw.split("\n");
  const dataLines = [];
  for (const line of lines) {
    if (line.startsWith("data:")) dataLines.push(line.slice(5).replace(/^ /, ""));
  }
  if (!dataLines.length) return null;
  const payload = dataLines.join("\n");
  try {
    return JSON.parse(payload);
  } catch {
    return null;
  }
}

async function streaming(voice) {
  const t0 = performance.now();
  const res = await fetch(BASE, {
    method: "POST",
    headers: baseHeaders({ "X-DashScope-SSE": "enable" }),
    body: JSON.stringify({
      model: MODEL,
      input: {
        text: TEXT,
        voice,
        format: "wav",
        sample_rate: 24000,
        word_timestamp_enabled: true,
      },
    }),
  });
  if (!res.ok || !res.body) {
    const body = await res.text();
    return { ok: false, status: res.status, error: redactError(body), ms: Math.round(performance.now() - t0) };
  }
  const state = { buf: "" };
  const decoder = new TextDecoder();
  const audioChunks = [];
  const words = [];
  const events = [];
  let usage = null;
  let requestId = null;
  let sentenceText = "";
  let finishReason = null;

  const reader = res.body.getReader();
  let firstByteMs = null;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (firstByteMs === null) firstByteMs = Math.round(performance.now() - t0);
    const eventsRaw = parseSseBuffer(state, decoder.decode(value, { stream: true }));
    for (const raw of eventsRaw) {
      const evName = (raw.match(/^event:\s*(\S+)/m) || [])[1] || "";
      const j = eventData(raw);
      if (!j) continue;
      events.push(evName);
      if (j.request_id) requestId = j.request_id;
      const out = j.output || {};
      if (out.audio?.data) audioChunks.push(Buffer.from(out.audio.data, "base64"));
      if (out.usage) usage = out.usage;
      if (out.finish_reason) finishReason = out.finish_reason;
      const sent = out.sentence;
      if (sent?.text) sentenceText = sent.text;
      const w = sent?.words;
      if (Array.isArray(w)) {
        for (const item of w) {
          if (item && typeof item.text === "string" && Number.isFinite(item.begin_time)) {
            const id = `${item.begin_index ?? item.begin_time}-${item.end_index ?? item.end_time}-${item.text}`;
            if (!words.some((x) => x.id === id)) {
              words.push({ id, text: item.text, beginMs: item.begin_time, endMs: item.end_time, beginIndex: item.begin_index, endIndex: item.end_index });
            }
          }
        }
      }
    }
  }
  const ms = Math.round(performance.now() - t0);
  const audio = Buffer.concat(audioChunks);
  await writeFile(`${OUT}/voice-qianwen-sse.wav`, audio);
  const payload = {
    ok: true,
    status: res.status,
    model: MODEL,
    voice,
    textChars: TEXT.length,
    requestId,
    finishReason,
    usage,
    eventCounts: events.reduce((acc, e) => ((acc[e] = (acc[e] || 0) + 1), acc), {}),
    sentenceText,
    wordCount: words.length,
    firstWordMs: words[0]?.beginMs ?? null,
    lastWordEndMs: words.length ? words[words.length - 1].endMs : null,
    audioBytes: audio.length,
    firstByteMs,
    totalMs: ms,
    costCny: costCny(usage),
    words,
  };
  await writeFile(`${OUT}/timestamps.json`, JSON.stringify(payload, null, 2));
  return payload;
}

const results = { model: MODEL, text: TEXT, textChars: TEXT.length, startedAt: new Date().toISOString() };
let voice = VOICES[0];
for (const candidate of VOICES) {
  const r = await nonStreaming(candidate);
  if (r.ok) {
    voice = candidate;
    results.nonStreaming = r;
    break;
  }
  console.error(`voice ${candidate} failed: ${JSON.stringify(r.error)}`);
  if (r.status === 401 || r.status === 403) break;
  await sleep(300);
}
if (!results.nonStreaming) {
  await writeFile(`${OUT}/tts-result.json`, JSON.stringify(results, null, 2));
  console.error("非流式 TTS 全部音色失败");
  process.exit(1);
}
const s = await streaming(voice);
results.streaming = s;
results.finishedAt = new Date().toISOString();
await writeFile(`${OUT}/tts-result.json`, JSON.stringify(results, null, 2));

const summary = {
  voice,
  nonStreaming: {
    ok: results.nonStreaming.ok,
    requestMs: results.nonStreaming.uploadMs,
    downloadMs: results.nonStreaming.downloadMs,
    totalMs: results.nonStreaming.totalMs,
    bytes: results.nonStreaming.audioBytes,
    usage: results.nonStreaming.usage,
    costCny: results.nonStreaming.costCny,
  },
  streaming: {
    ok: s.ok,
    totalMs: s.totalMs,
    firstByteMs: s.firstByteMs,
    events: s.eventCounts,
    words: s.wordCount,
    firstWordMs: s.firstWordMs,
    lastWordEndMs: s.lastWordEndMs,
    bytes: s.audioBytes,
    usage: s.usage,
    costCny: s.costCny,
  },
};
console.log(JSON.stringify(summary, null, 2));
