# M0-01 / M0-02：HyperFrames 媒体契约与渲染基准（实测）

日期：2026-10-21（Asia/Shanghai）。负责人：m0-media。状态：**完成**（M0-01 全部实测；M0-02 20s/120s 实测完成，含 raw 与 production-equivalent 两组）。
工作树：`v1-m0-validation`（分支 `codex/v1-m0-validation`，base `1aabd6e`）。**未改产品代码、未安装依赖、未 commit 任何产物**；本目录只有 fixture HTML、脚本和本记录，重产物全部在 `/tmp/v1-m0/media/`。

## 0. 结论速览（给 M0 Go/No-Go）

| 问题 | 结论 | 性质 |
|---|---|---|
| 媒体逐帧 seek 是否可接受 | **可接受**。30fps 下 600/3600 帧全渲染，白闪落在**预期帧号本身**（0 丢帧/0 重复），120s 工程内音画偏移稳定（音频领先 6–8 ms，< 0.25 帧，无漂移），捕获 61–66 ms/帧（软件 GPU、单 worker、机器负载 loadavg 8–21） | 实测 |
| 嵌套 `data-composition-src` 子 composition | **渲染可用**：GSAP 子 composition 按父级 `data-start` 挂载/卸载（t=1 出现、t=3 消失），子 composition 内的 `<video>` 也能逐帧渲染（白闪命中）。预览路径未验（M0-03） | 实测（render）；预览=未验 |
| 音频混音 | **可用**：多 `<audio>` + BGM 走 ffmpeg `amix`，输出 AAC 48 kHz 立体声；`data-volume`、`data-fade-in`、`data-automation`(volume lane) 均生效。**但 `<audio muted>` 不生效**（仍满幅混入），需用 `data-volume="0"`/隐藏/不放元素规避 | 实测 |
| 变速是否变调 | **不变调**：render 音频用 ffmpeg `atempo`，rate=2 与 0.5 下 1 kHz 提示音仍为 1 kHz（仅时长按速率伸缩） | 实测 |
| `audioFailures` 诊断 | 缺失/损坏音频 → 每个元素一条 `[WARN] Audio track failed`，并输出机器可读 `@hf-diagnostic {"version":1,"operation":"render","audioFailures":[...]}`；本次配置下 render 被阻塞、**exit=1 且不产出视频**（非静默 video-only） | 实测 |
| 生产 900s render 超时对 120s 媒体工程 | **够用且有 ~3.5x 余量**：120s 工程实测 255.2 s（production-equivalent，loadavg 13.2 的并发负载下）。但 900s 只覆盖到约 3 分钟工程，长片必须自适应（见 §7） | 实测 |
| 45s 隐性等待 | 若根 composition 的 `data-composition-id` 没有同名 `window.__timelines` 条目，render 会白等 **45 s** 并报 `sub_timeline_readiness_timeout`；产品生成的 composition 注册了 `{ main: tl }`，生产路径不会踩到；自造 fixture/未来生成器必须注册 | 实测 |

## 1. 环境与方法

| 项 | 值 |
|---|---|
| 依赖 | 只读复用 staging：`artifacts/p2-b/staging-alpha11-51b95dc/engine-worker/node_modules`（hyperframes 0.8.167 / gsap 3.15.0 / puppeteer-core） |
| CLI | `node .../hyperframes/bin/hyperframes.mjs`（Node v24.14.0） |
| 浏览器 | `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`（Chrome 155.0.8059.85，`--no-browser-gpu`→SwiftShader headless shell） |
| ffmpeg/ffprobe | Homebrew 8.0.1 |
| 机器 | Mac15,12 / Apple M3 / 8 核 / 24 GB；macOS 26.6.2；磁盘 18.2 GiB free |
| 渲染 env | 完整照抄产品 `packages/video-engine-worker/src/jobs.mjs:env()`：`TMPDIR`、`HYPERFRAMES_BROWSER_PATH`、`PRODUCER_BROWSER_GPU_MODE=software`、`HYPERFRAMES_NO_TELEMETRY=1`、`DO_NOT_TRACK=1`、`HEYGEN_CONFIG_DIR`、`XDG_STATE_HOME`、`HYPERFRAMES_FONT_CACHE_DIR`、`HYPERFRAMES_EXTRACT_CACHE_DIR=off`，render 时 `HF_STATIC_DEDUP=false` |
| 渲染参数 | 与生产一致：`render . -c index.html -o out.mp4 --fps 30 --format mp4 --quality standard --workers 1 --no-browser-gpu` |
| 负载 | 机器为多 teammate 共享；基准期间有其它实验的音频/迁移 render 并发（benchmark 每 5 s 采样 loadavg/内存，见 `/tmp/v1-m0/media/evidence/load-*.json`） |

> 重要：**必须传 `HYPERFRAMES_BROWSER_PATH`**。第一次 render 未传该 env 时 CLI 进入 `renderSetupWorker` 尝试联网获取浏览器，进程挂起 >3 分钟无输出（`n` 无子进程、event loop 空转）；按生产 env 设置后立即正常。生产 env 已包含，故不影响产品；但任何裸跑 CLI 的实验都要注意。

### 复现

```bash
NODE=/opt/homebrew/opt/node@24/bin/node
cd experiments/v1-m0/media/scripts
$NODE run.mjs contract    # M0-01：2 个 snapshot + 3 个 render
$NODE run.mjs bench20     # 20s benchmark（raw：root 无 timeline 注册）
$NODE run.mjs bench20tl   # 20s benchmark（production-equivalent：注册 root timeline）
$NODE run.mjs bench120
$NODE run.mjs bench120tl
# 分析（ffprobe/亮度白闪/1 kHz 窄带包络/A/V 偏移/混音增益）
/usr/bin/python3 analyze.py av  <mp4> --events 1,28,50,74
/usr/bin/python3 analyze.py mix <mp4>
/usr/bin/python3 analyze.py rate <mp4>
```

`run.mjs` 会把 fixture 复制到 `/tmp/v1-m0/media/proj/<name>/`，用 **hardlink** 挂共享素材，再按生产 env 调 CLI；结果汇总写 `/tmp/v1-m0/media/evidence/results.json`，每个 render 的完整 CLI 日志在 `/tmp/v1-m0/media/logs/`。

## 2. 测试素材

Lead 统一生成（`/tmp/v1-m0/media/`，本实验只读复用；白闪 + 1 kHz 80 ms 提示音对齐，burned-in 时间码 + 帧号）：

| 文件 | 规格 | 事件点（源内） | md5 |
|---|---|---|---|
| `clip-30s.mp4` | 1280×720@30 H.264 + AAC 48 kHz mono，30 s，10 MiB | 白闪+1 kHz beep @ 0/5/10/20 s（t=0 只有 beep 无闪） | `97fe892d66548fa0cff5e63c1660e827` |
| `clip-120s.mp4` | 同规格 120 s，40 MiB | 白闪+beep @ 5/30/60/90 s（120 s 处只有 beep） | `4bd4750e440888d325827616a079e3cb` |
| `bgm-30s.wav` | 48 kHz mono，30 s | — | `df727233fc7034ecb8534cab44cd93a5` |
| `narration-12s.wav` | `say -v Tingting` → 48 kHz mono，12.56 s（基准里 trim 到 12 s） | — | `2a2e69852c5f51599d9e0cdcc8a9e122` |
| `bgm-130s.wav` | 本实验用 `ffmpeg -stream_loop 4` 生成，130 s | 120s 基准的 BGM | — |
| `gsap.min.js` | 从 staging `gsap/dist` 只读复制（72 KB） | 子 composition / scene 动画 | `bf3fd8ec2a5d9f4531b4c310222361f8` |

## 3. M0-01 媒体契约（逐项实测）

Fixture：`fixtures/attrs|rate|nested|audio-mix|audio-fail/`。所有结果来自真实 `hyperframes snapshot/render` 输出 + ffprobe/像素/频谱分析，不是读文档。

| # | 属性/行为 | 测试 composition | 实测结果 | 结论 |
|---|---|---|---|---|
| 1 | `<video>` `data-start` + `data-duration` | `attrs`：v1 t[0,2) src 2s；v2 t[2,4) src 8s；v3 t[4,6) src 9s | snapshot t=2.5 显示 burned-in `00:00:08.500`（frame 255）→ v2 从 t=2.0 起接管，v1 被 2s duration 截断；时间码精确到 0.5 s 采样点 | **精确可用** |
| 2 | `data-media-start`（源内 in 点） | 同上 | t=0.5 → `00:00:02.500`；t=2.5 → `00:00:08.500`；t=4.5 → `00:00:09.500`；均与 `start+mediaStart` 完全一致 | **精确可用（帧级）** |
| 3 | `data-playback-rate`（画面） | `rate`：v1 rate=2 mediaStart 4；v2 rate=0.5 mediaStart 9 | 源 5.0 s 白闪应在 t=0.5 → 实测**白闪正好 t=0.50**（frame 15）；源 10.0 s 白闪应在 t=2+(10−9)/0.5=4.0 → 实测**正好 t=4.00**（frame 120）；输出 135 帧 / 4.500 s | **精确可用** |
| 4 | `data-playback-rate`（音频音调） | 同上，视频音频被混入 | 两处 beep 的 FFT 主频均 = **1000 Hz**（rate=2 处 68 ms、rate=0.5 处 208 ms；1 kHz 不变）→ 引擎音频走 **ffmpeg `atempo`（变速不变调）** | **不变调** |
| 5 | `data-volume` | `audio-mix`：a1 vol 默认 1.0；BGM `data-volume=0.2` | 基准 beep 峰值 0.600；BGM bed 在无 beep 窗口 **−33.1 dBFS** 可测；多元素混音后各 beep 相对增益符合预期（见 #7/#8） | **生效** |
| 6 | `data-fade-in` | a3：`data-fade-in=1.5`，beep 在 clip 内 0.5 s 处（理论增益 1/3 ≈ −9.54 dB） | 实测相对基准 **−8.34 dB**（包络测量偏乐观 ~1.2 dB，方向/量级正确） | **生效** |
| 7 | `data-automation`（volume lane） | a4：`{"version":1,"lanes":[{"target":"volume","points":[{"t":0,"v":1},{"t":1.5,"v":0.1}]}]}`，beep 在 clip 内 0.5 s（理论 0.7 → −3.10 dB） | 实测相对基准 **−3.26 dB** | **生效** |
| 8 | 多 `<audio>` 混音 | `audio-mix`：a1/a2/a3/a4 + BGM 共 5 个音频元素（`audioCount:5`） | 输出有 `a:0`：AAC 48 kHz 2ch；各 beep 与 BGM bed 同时存在；不是只取第一条 | **生效（amix）** |
| 9 | `muted` | a2：`<audio ... muted>`，其 beep 应消失 | **实测 muted 的 beep 仍以满幅出现**（峰值 0.6004 vs 基准 0.6001）；日志 `audioCount:5` 证明 muted 元素仍进入混音。源码 `chunk-4U5FN6FY.js` 音频收集只检查 hidden/分组/时间窗，**没有 muted 判断**（`<video>` 路径有：`video[id][data-has-audio="true"]` 且 `isAudibleVideoElement` 排除 `muted`） | **⚠ `<audio muted>` 不生效**；规避：`data-volume="0"` / `hidden`/`display:none` / 不生成元素（volume=0 走 track volume 过滤，源码可证；未单独实跑） |
| 10 | `data-track-index` | `nested`/`bench*`：子 scene/overlay 在 track 2/3 覆盖 track 0 视频 | 子 composition 徽标/overlay 正确覆盖在视频之上；同 track 顺序拼接正常 | **基本可用**（层叠/分组符合文档；同轨重叠限制未专门测） |
| 11 | 嵌套 `data-composition-src` | `nested`：subscene（GSAP，父级 t=1 放置）+ submedia（子 comp 内含 `<video>`，父级 t=3.5） | t=0.5 无徽标；t=2.0 **SUB-OK 徽标可见**（像素差 70.6）；t=3.2 徽标消失（差 14.2，仅背景运动）；t=4.5 **整帧纯白 YAVG=253** → 子 composition 内视频也渲染。`snapshot` 与 `render` 两条路径均通过 | **渲染可用**；preview 未验 |
| 12 | `audioFailures` 诊断 | `audio-fail`：一个不存在的 wav + 一个文本假 wav | 每个失败元素一条 `[WARN] Audio track failed {elementId, stage, reason, owner, retryable, detail}`（`source_not_found` / `invalid_media`）；另输出机器可读 `@hf-diagnostic {"version":1,"operation":"render","audioFailures":[{"stage":"source","reason":"source_not_found",...},{"stage":"prepare","reason":"invalid_media",...}]}`；**render 被阻塞：exit=1，无输出文件**（不是静默 video-only） | **可诊断**；产品需解析 `@hf-diagnostic` 行；是否保留“无音频 fallback 输出”是产品策略问题 |
| 13 | 45 s 隐性等待 | 任何 `#main[data-composition-id]` 在 `window.__timelines` 无同名条目 | 每次多等 45 s，`capture_streaming` 内 `pollSubCompositionTimelines complete (timeout) (45469ms)`，warning `sub_timeline_readiness_timeout`；注册 root timeline 后等待消失（bench20 92.5 s→42.4 s，bench120 307.9 s→255.2 s 的差值 ~45s 即来自此） | **关键运维点**；产品 scenes 生成器已 `window.__timelines = { main: tl }`，正常路径不踩 |
| 14 | `data-start` 相对引用（`data-start="intro"`、`+2` 表达式） | 文档有，未测 | — | **未测** |
| 15 | `data-end` / `data-loop` / rate lane（`data-automation` 的 `rate` 目标） | 源码存在，未测 | — | **未测（推断可用）** |

补充：[B 方案映射](../../../../v1-plan/docs/research/2026-10-21-timeline-architecture-research.md) §3.2 里“音频轨用独立 `<audio>` 元素、视频原声走 `<video>`”的映射成立；但“静音底片”不能用 `muted`，要用 `data-volume=0` 或不生成音频元素。

## 4. M0-02 渲染基准

两个工程均为“3–5 media clip 拼切 + 1 个 GSAP scene（以 `data-composition-src` 子 composition 形式）+ BGM + 旁白”，1280×720@30，生产 render 参数。

- **20s**：4×5 s 视频（源 in 4 s，白闪+beep 落在 t=1/6/11/16），overlay scene（嵌套子 comp，t=0.5 起），BGM vol .35，旁白（say，12 s，t=2 起）。
- **120s**：5×24 s 视频（`clip-120s` in 4/26/58/88/95 → 白闪+beep 落在 t=1/28/50/74），overlay（t=10），BGM 120 s，2 段旁白。
- 每组跑两次：**raw**（root 未注册 timeline → 白等 45 s）与 **production-equivalent**（注册 root timeline，无等待；产品生成 composition 属于这一类）。

### 4.1 耗时/帧数/流校验

| 工程 | 组 | 总耗时 | 捕获耗时（fps/帧率） | 其它阶段 | ffprobe `v:0` | ffprobe `a:0` | 输出 |
|---|---|---|---|---|---|---|---|
| 20 s / 600 帧 | raw | **92.5 s** | 88.3 s（含 45 s 空等；净 39.8 s ≈ 66.3 ms/帧） | browser_probe 46.6 s、extract 0.7 s、audio 0.9 s、assemble 1.4 s | h264 1280×720 30/1，600 帧，20.000 s，start 0 | aac 48 kHz 2ch，20.000 s，start 0 | 11.65 MB |
| 20 s / 600 帧 | **prod-equivalent** | **42.4 s** | 36.9 s（**61.4 ms/帧**；1.84× 实时） | browser_probe 1.1 s、extract 0.6 s、audio 0.9 s、assemble 1.2 s | 同上 | 同上 | 11.65 MB（与 raw 同尺寸） |
| 120 s / 3600 帧 | raw | **307.9 s** | 301.2 s（含 45 s 空等；净 236.8 s ≈ 65.8 ms/帧） | browser_probe 46.1 s、video_extract **14.5 s**、audio 3.5 s、assemble 4.2 s | h264 1280×720 30/1，3600 帧，120.000 s，start 0 | aac 48 kHz 2ch（192 kb/s），120.000 s，start 0 | 71.75 MB |
| 120 s / 3600 帧 | **prod-equivalent** | **255.2 s** | 227.4 s（**63.2 ms/帧**；1.90× 实时） | browser_probe 1.3 s、video_extract 13.0 s、audio 3.4 s、assemble 7.2 s | 同上 | 同上 | 71.75 MB（与 raw 输出 **md5 完全一致** `24131f1d…` → 渲染确定性） |

- 无失败、无超时；内存最低 free 70–87 MB（macOS 内存压力大但未 OOM）。benchmark 期间 loadavg 1min：20s raw avg 8.58/max 11.8；20s clean avg 9.44/max 11.4；120s raw avg 11.28/max 17.6；120s clean avg 13.24/max 21.5（其它 teammate render 并发，**数字是偏保守的**）。
- 8 个事件点与 1 kHz beep 的对齐（`decodedFrames` = nb_frames，无丢帧）：

| 工程 | 期望事件 t(s) | 视频白闪起始 | 白闪帧号 | 音频 beep onset | 音画偏移（onset − flash） |
|---|---|---|---|---|---|
| 20 s | 1 / 6 / 11 / 16 | 1.000 / 6.000 / 11.000 / 16.000 | 30 / 180 / 330 / 480（=30×t） | 0.992 / 5.994 / 10.994 / 15.994 | −8 / −6 / −6 / −6 ms |
| 120 s | 1 / 28 / 50 / 74 | 1.000 / 28.000 / 50.000 / 74.000 | 30 / 840 / 1500 / 2220（=30×t） | 0.992 / 27.994 / 49.994 / 73.994 | −8 / −6 / −6 / −6 ms |

  - **结论**：视频逐帧 seek 完全跟得上，白闪落在**预期帧号本身**（0 漂移）；音频相对画面系统性领先约 6–8 ms（< 0.25 帧，约为 AAC 编码/包络检测偏差量级），120 s 跨度内无累积漂移。`peakTime` 指标有 ±70 ms 抖动（窄带包络在多音源下的测量噪声），不作为同步判据；判据用 onset。
  - 音频含有旁白和 BGM 时 1 kHz 检测仍稳健（窄带 + 邻近帧抑制），说明混音后 1 kHz 尖峰未被掩蔽到不可检出。

### 4.2 负载简记

取样脚本 `startLoadSampler` 每 5 s 记录 `os.loadavg()`、`os.freemem()`、全机 `ps` RSS/CPU 汇总；原始样本：`/tmp/v1-m0/media/evidence/load-bench*.json`。基准期间机器持续有别的实验 render（音频 e*.html、迁移 render），因此 loadavg 1min 峰值 17–21，未见 Chrome 崩溃/超时/音频失败；**所有基准数字应视为“有并发竞争”的上界**。

## 5. 对 v1.0 的直接建议（M0 结论）

1. **继续用 HyperFrames 单管线（E1/B-1）**：媒体契约、变速、混音、嵌套子 composition、逐帧 seek 都有实测支撑；不需要另起 ffmpeg 时间线渲染器。
2. **音量/静音映射**：timeline `volumeDb` → `data-volume`（不是 `muted`）；静音 clip 生成 `data-volume="0"` 或不生成元素。视频原声：本次 `rate` fixture 未写 `data-has-audio` 也成功混入了视频音频（引擎在编译/探测阶段自行标注），但 `<video muted>` 会被排除；若生成器显式写 `data-has-audio`，要保证真值。
3. **每个 composition 都必须注册 `window.__timelines`**（root 用 `main`，AI 场景片段用各自 `data-composition-id`），否则每次 render 多等 45 s；生成器里加静态检查（产品已有 `composition.mjs` 检查 `window.__timelines = { main: … }`，扩展到子 composition 即可）。
4. **render 超时自适应**（§7）；900 s 保留为最小值，>3 分钟工程需要更长。
5. **render 产物校验扩到 `a:0`**：本次所有有声工程都产出 AAC 48 kHz 2ch、start=0、时长与视频完全一致（120.000/120.000）；建议 `jobs.mjs` 在 `v:0` 基础上校验 `a:0` 存在、codec/sample_rate/channels、|v.duration−a.duration| ≤ 1 帧。
6. **解析 `@hf-diagnostic`**：audioFailures 是机器可读 JSONL，但当前产品 `jobs.mjs` 只透传 CLI 输出/进度，不解析它；建议 worker 捕获该行并把 `audioFailures` 透到 job 结果（否则用户只看到 exit=1 的笼统错误）。同时明确策略：音频全失败时应 fail（引擎默认行为）还是输出无声视频（需产品决策）。
7. **预览侧注意**：demo composition 里 `<audio muted>` 在浏览器预览可能“看起来静音正确”，但 render 会把它混进去 → **预览与导出不一致**；生成器层面统一用 `data-volume=0`。预览的媒体同步/自动播放由 M0-03 覆盖。

## 6. 未测 / 属推断

- **预览路径**（studio/preview 的 media seek、音频自动播放、muted、WebAudio 混音）：未测，属 M0-03。
- `data-fade-out` 未单独实跑（与 fade-in 同一 `audioFade.js` 实现，属**源码推断**）；`data-volume="0"` 未实跑（track volume 过滤源码可证）。
- 相对时间引用（`data-start="intro"`/表达式）、`data-end`、`data-loop`、`rate` lane 自动化、多 track 同轨重叠限制：未测。
- 硬件 GPU / `--experimental-fast-capture` 的加速效果（可能 ~2×）与 BUG-001 的交互：未测；本实验严格用生产参数（`--no-browser-gpu`）。
- 真实产品 scenes composition（模板生成的 12-scene 工程）端到端 render：未测，本实验用「等价的 root timeline 注册 + 嵌套 overlay」fixture；时间模型应可直接套用。
- 4K / 竖屏 / HDR / 转场（shader transition）：未测。
- 素材编码差异（ProRes/HEVC/可变帧率源）：未测；本次只用 H.264/AAC 30fps 恒定帧率素材。

## 7. render 超时公式建议

实测模型（macOS M3 8 核、软件 GPU、单 worker、30fps、并发负载 loadavg 8–21）：

```
T_render(s) ≈ 3 + 0.07 × frames           # frames = duration × fps
            ≈ 3 + 2.1 × duration_seconds
```

拟合依据：20 s/600 帧 prod-equivalent 42.4 s（公式 45 s）、120 s/3600 帧 255.2 s（公式 255 s）。固定项（compile 0.25 s + 浏览器启动/probe 1–2 s）很小；额外开销随媒体量增长：20 s 工程 video extract 0.6 s + audio 0.9 s + assemble 1.2 s，120 s 工程为 video extract 13.0 s + audio 3.4 s + assemble 7.2 s，二者合并后仍近似“小截距 + 约 2.1 s/视频秒”的线性模型。

**建议产品公式**（2× 安全系数 + 60 s 头寸，帧驱动，避免 fps/分辨率变化时失效）：

```
timeoutMs = max(300_000, 60_000 + 140 × frames)     // 140 ms/帧 = 2× 实测 ~70ms
          // 20s/600f → 144 s；120s/3600f → 564 s；300s/9000f → 1320 s；3600s/108000f → 15180 s
timeoutMs = min(timeoutMs, 4h 硬上限)
```

对照现网 900 s：在实测速率下可覆盖 **约 200 s 的 30fps 工程**（900 s 含 2× 安全余量）；本次 120 s 工程 raw 307.9 s / prod-equivalent 255.2 s，**900 s 无需上调即可支持 v1 目标（≤3 分钟视频）**；但若保留产品 `MAX_DURATION=3600 s` 的承诺，必须改成随 `durationFrames` 自适应（上面公式），否则 5 分钟以上工程会稳定超时。

## 8. 文件与证据

- `fixtures/`：`attrs`、`rate`、`nested`（+`subscene.html`/`submedia.html`）、`audio-mix`、`audio-fail`、`bench20`/`bench120`（+`overlay.html`；`*tl` 为注册 root timeline 的 production-equivalent 变体）。
- `scripts/lib.mjs`：生产 env、hardlink 素材、CLI 调用、ffprobe、load 采样。
- `scripts/run.mjs`：`contract | bench20 | bench20tl | bench120 | bench120tl`。
- `scripts/analyze.py`：白闪检测（signalstats YAVG）、1 kHz 窄带包络/FFT（numPy）、A/V 偏移、混音增益、audio-fail 流检查。
- 机器可读结果：`/tmp/v1-m0/media/evidence/results.json`、`analysis-*.json`、`audio-fail-diagnostic.jsonl`、`load-*.json`；渲染产物与日志：`/tmp/v1-m0/media/proj/**/out/*.mp4`、`/tmp/v1-m0/media/logs/*.log`。仓库内不放大文件。
