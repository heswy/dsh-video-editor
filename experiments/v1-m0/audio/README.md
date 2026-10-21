# M0-07 音频链路验证：千问 TTS / say → 资产 → composition → HyperFrames render

> 日期：2026-10-21（Asia/Shanghai）。验证性质：**只读复用 alpha.11 staging，不改产品代码、不安装、不 commit**。
> 本目录只含脚本与小结；音频/视频原始产物在 `/tmp/v1-m0/audio/`（不入库），密令只从 `~/.dsh/dsh-video/secrets.env` 的 `QIANWEN_API_KEY` 读取，未写入任何文件/输出/仓库。

## 0. 结论（先看这 8 条）

1. **链路可行**：千问 TTS（同步 HTTP + 24h URL）→ 立即下载 → 入采样目录 → composition `<audio>` → HyperFrames render 一步出有声 MP4。全程无需自定义混音步骤，M4 的 AudioProvider 按「调用→下载→入库→compose」直做即可。
2. **TTS 快且便宜**：12.64s 中文旁白，非流式总耗时 **2.07s**（请求 1.68s + 下载 0.39s），SSE **1.28s**（首字节 400ms）；单次费用 **≈¥0.002**（usage 62 in / 158 out token，官方 1.5/12 元/M token）。按此 30s 旁白约 **¥0.005**。
3. **逐字时间戳可用**：SSE + `word_timestamp_enabled=true` 返回 **56 个 token 级 words[]**（每字 begin/end ms，160–12320ms），可直接做字幕/旁白对齐；标点会并入相邻 token（如「，城」），消费侧需清洗。
4. **SSE 音频与非流式完全一致**：两种方式 WAV 的 sha256 **相同**（606,764 B / 12.640s / 24kHz mono pcm_s16le）。→ 只需时间戳时才走 SSE，否则一次非流式够用；两者都是「同一次生成」的费用量级。
5. **本地 say 兜底可用**：Tingting 生成 13.46s AIFF 用 1.17s + 转 m4a 0.29s，零成本；音质机械但作为离线/无 key 保底足够。
6. **HyperFrames 原生混音全部生效**（0.8.167，1 worker，1280×720@30fps，10s composition，单次 render 16–26s（首次冷 22–26s、重复热 16–22s））：
   - 输出 `v:0 h264` + `a:1 aac 48kHz stereo`，时长精确 10.000s；`muted` 视频 → 无音轨（a2 对照）。
   - `data-start="4"` 的 440Hz tone 实测 onset **4.000042s**（误差 0.04ms）；`data-volume="0.25"` 实测 **-12.0 dB**（=20log10 0.25）；`data-fade-in/out="0.5"` 使 -40dB 可闻区间两端各缩短约 0.16s，fade 头/尾窗口比稳态低 **-9.9 dB**。
   - 视频元素 `data-has-audio="true"` + 旁白 `<audio>` 时 render log `audioCount:2`，旁白 2.09s 起声（前 1.8s 为 -91dB 数字静音），视频自带 1kHz 测试音仍保留（5s 窗口 E -10.9dB vs 仅旁白 -15.4dB vs 纯视频 -10.5dB）。
   - `audioFailures` 诊断：0 条。
7. **音画偏移**：源片 5.0s 白闪（scene pts 5.000）与 1kHz 提示音 onset 5.000021s 对齐，偏移 **≤1 帧（33ms）**，渲染链没有引入可测偏移。
8. **风险/待办**：默认混音峰值 -1.5 dBFS（视频音频+旁白叠加，余量薄）；`data-has-audio` 与布尔 `muted` 语义容易写错；loudnorm 单遍 only 到 -14.79 LUFS，需两遍/增益分级；SSE 帧未返回 usage（计费估算要靠非流式或重算 token）。

## 1. 环境与方法

| 项 | 值 |
|---|---|
| Node | `/opt/homebrew/opt/node@24/bin/node` v24.14.0 |
| ffmpeg/ffprobe | `/opt/homebrew/bin/` 8.0.1 |
| HyperFrames | staging `alpha11-51b95dc` 的 `hyperframes@0.8.167`（只读复用 `node_modules`） |
| Chrome | 系统 `/Applications/Google Chrome.app`（headless，`--no-browser-gpu`，软件渲染） |
| 素材 | `/tmp/v1-m0/media/clip-30s.mp4`（1280×720@30fps，5s 处白闪+1kHz 提示音） |
| 产物 | `/tmp/v1-m0/audio/`（音频、MP4、日志、analysis.txt） |

脚本：`tts-qianwen.mjs`（TTS+SSE）、`say-tts.sh`（本地对照）、`render-and-verify.sh`（5 变体 render+ffprobe/ffmpeg 分析）。运行方式见第 6 节。

## 2. 千问云 TTS 实测（qwen-audio-3.1-tts-flash，voice=longanhuan_v3.1）

文本 59 字（API 字符计费 118 = 汉字×2）：
> 清晨的阳光洒在窗台上，城市慢慢醒来。我们记录下每一个值得被记住的瞬间，让故事从这一刻开始。接下来的每一帧，都由我们一起完成。

| 指标 | 非流式（URL） | SSE（逐字时间戳） | macOS say（Tingting） |
|---|---|---|---|
| 成功 | ✅ 200 | ✅ 200 | ✅ |
| 请求/总耗时 | 1.68s / **2.07s**（含下载 0.39s） | first byte 400ms / **1.28s** | **1.17s** 生成 + 0.29s 转 m4a |
| 输出 | WAV 606,764 B / 12.640s / 24kHz mono pcm_s16le | 同左（sha256 相同） | AIFF 597,732 B / 13.461s → m4a 185,257 B |
| 事件/时间戳 | — | 27 个 result 事件；words=56；160–12,320ms | — |
| usage | input 62 / output 158 / total 220；characters=118 | 帧内未返回（null） | — |
| 估算费用 | **¥0.001989** | ≈同量级（约 ¥0.002） | **¥0** |

逐字时间戳样例（前 8 条）：

| text | beginMs | endMs |
|---|---|---|
| 清 | 160 | 320 |
| 晨 | 320 | 480 |
| 的 | 480 | 560 |
| 阳 | 560 | 800 |
| 光 | 800 | 960 |
| 洒 | 960 | 1120 |
| 在 | 1120 | 1200 |
| 窗 | 1200 | 1360 |

> 样例文件：`timestamps-sample.json`；完整 56 条在 `/tmp/v1-m0/audio/timestamps.json`。旁白音频最后 token 结束 12,320ms、文件 12,640ms，尾部 ~320ms 静音。

## 3. Composition 变体与 render 结果

项目目录 `/tmp/v1-m0/audio/project/`：`assets/`（clip-30s.mp4、voice-qianwen.wav、tone-440.wav、gsap.min.js）+ 5 个 composition。每个 composition `data-duration=10`、1280×720、video `data-start=0 data-duration=10 data-media-start=0`。

| 变体 | video 音轨 | 额外 `<audio>` | render 耗时 | ffprobe |
|---|---|---|---|---|
| A | `data-has-audio="true"` | — | 25.4s（热 16.4s） | h264 + **aac 48k stereo**, 10.000s |
| A2 | `muted` | — | 25.1s（热 19.9s） | h264 only（**无音轨**，对照） |
| B | `muted` | tone 440Hz `data-start=4 data-duration=2 data-volume=1` | 25.6s（热 18.8s） | h264 + aac 48k stereo |
| C | `muted` | 同 B，`data-volume=0.25 data-fade-in=0.5 data-fade-out=0.5` | 23.7s（热 19.0s） | h264 + aac 48k stereo |
| E | `data-has-audio="true"` | 旁白 `data-start=2 data-duration=8 data-volume=1 data-fade-in/out=0.5` | 23.4s（热 21.6s） | h264 + aac 48k stereo |
| E2（对照） | `muted` | 同 E（仅旁白） | 22.4s（热 21.9s） | h264 + aac 48k stereo |

关键测量（ffmpeg 命令见脚本）：

| 检查 | 期望 | 实测 | 判定 |
|---|---|---|---|
| tone `data-start=4` onset | 4.000s | **4.000042s**（bandpass 440 + silencedetect） | ✅ 误差 0.04ms |
| tone 结束 | 6.000s | 5.999979s | ✅ |
| `data-volume=0.25` | -12.04dB vs vol=1 | B -21.1dB → C -33.1dB，**Δ-12.0dB** | ✅ |
| fade-in（4.05–4.25s）| 明显低于稳态 | -43.0dB vs 稳态 -33.1dB（**-9.9dB**） | ✅ |
| fade-out（5.75–5.95s）| 同上 | -43.0dB | ✅ |
| 旁白 `data-start=2` | 2.0s 起声 | 前窗 1.0–1.8s = **-91dB 静音**；2.09s 起可闻 | ✅ |
| 视频自带 1kHz（5s） | 混音后保留 | A -10.5dB / E -10.9dB / E2（仅旁白）-15.4dB | ✅ 两路都混入 |
| render log `audioCount` | A=1、A2=0、E=2 | 1 / 0 / 2 | ✅ |
| 白闪 vs 1kHz（5s） | 对齐 | scene pts 5.000 & 5.133333；beep onset 5.000021 | ✅ ≤1 帧 |
| 响度（EBU R128） | — | A **-11.5 LUFS** / LRA 0.0 / peak -4.4 dBFS；B -19.4 / 8.2 / -18.0；E **-16.7** / 4.6 / **-1.5** | E 峰值余量薄 |
| loudnorm 单遍（E → -14） | ≈-14 | input -20.14 / TP -1.55 → output **-14.79** / TP -1.50 / dynamic，target_offset 0.79 | 建议两遍或提高目标+增益分级 |
| `audioFailures` | 0 | 0 | ✅ |

## 4. 对 M4 实现的建议（AudioProvider → 资产 → composition）

1. **调用方式**：TTS/Audiogen 都是同步 HTTP（返回 24h OSS URL，无 task_id）；`submit()` 内发起请求并在拿到 URL 后**立即下载**，把 bytes 写入 `assetInboxRoot`（0600），再走现有 `asset.import` 登记。不要只存 URL。
2. **时间戳**：需要字幕/对齐时用 SSE + `word_timestamp_enabled=true`；`words[]` 为 token 级（标点并入相邻 token），做 caption 前清洗并聚合成句。SSE 与 URL 方式音频字节一致，可按「一次请求二选一」实现。
3. **资产校验**：入库前 ffprobe 记录 codec/sample_rate/channels/duration；旁白统一 24kHz mono → 渲染时 HyperFrames 混到 48k stereo；对 >8MiB（现有 `MAX_ASSET_BYTES`）按类型放宽并做时长/体积上限。
4. **composition 契约**：`<audio>/<video>` + `data-start/duration/media-start/playback-rate/volume/fade-in/fade-out`；视频要保留原声必须写 `data-has-audio="true"`（布尔 `muted` 会静音，别写 `muted="false"` 这种无效值）；外部 URL 仍应禁止，只允许已声明本地资产。
5. **混音/响度**：默认混音不做归一（`amix normalize=0`），多路叠加峰值**接近 0 dBFS**（本次 -1.5）；产品侧应在导出前做增益分级 + 两遍 loudnorm（目标 -14 LUFS / TP -1.5），并利用 HyperFrames `normalize-audio`（按元素 `data-volume` 调整）或 worker 侧 loudnorm。
6. **错误/成本**：同步接口无取消语义（客户端 Abort 即断开）；失败不计费但重试需防重复计费；SSE 帧未给 usage，估算费用需基于输入字符/非流式 usage，UI 上展示「预计费用」并记录 request_id。
7. **兜底**：无 key/离线时用 macOS `say`（1.17s 生成 13s 中文）或用户上传；BGM 侧千问 Fun-Music 当前 key 403（见上游调研），v1.0 必须另有来源。

## 5. 未验证 / 风险

- 未验证：长文本分段（>36s 旁白）、真实网络抖动/重试、并发 2+ 渲染、预览端 `<audio>` 播放（M0-03）、BGM/SFX 生成、其他音色与 `rate/volume` 参数、AIGC 标签。
- 风险：loudness 未达标（-14 目标 vs 实测 -16.7）；峰值余量薄；`data-has-audio`/`muted` 语义坑；SSE usage 缺失；TTS 逐字 token 含标点；音频资产体积上限（现有 8MiB）需按类型放宽；staging 依赖只读、版本锁定 0.8.167。
- 说明：E 与 E2 相减残差不为 0 属 AAC 有损再编码正常现象，不能当作精确 null test。

## 6. 复现步骤

```bash
cd <worktree>/experiments/v1-m0/audio
# 1) TTS（key 只从 secrets.env 入环境，不写文件）
set -a; source ~/.dsh/dsh-video/secrets.env; set +a
/opt/homebrew/opt/node@24/bin/node tts-qianwen.mjs
# 2) 本地对照
bash say-tts.sh
# 3) 5 变体 render + 分析（约 2 分钟；读 staging node_modules）
bash render-and-verify.sh
# 结果：/tmp/v1-m0/audio/{analysis.txt,analysis-extra*.txt,out-*.mp4,probe-*.json}
```

文件清单：`README.md`（本文件）、`tts-qianwen.mjs`、`say-tts.sh`、`render-and-verify.sh`、`timestamps-sample.json`、`results-summary.json`。
