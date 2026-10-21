# v1.0 M0 验证门（进行中）

启动：2026-10-21 14:35 CST（用户“开始做 M0”）。工作树 `v1-m0-validation`（`codex/v1-m0-validation`，base 缓存 `origin/main` `1aabd6e`）。
任务卡：[../../docs/tasks/V1-M0-validation.md](../../docs/tasks/V1-M0-validation.md)。方案：[V1.0-PLAN](../../../v1-plan/docs/plans/V1.0-PLAN.md) §5 M0。

## 环境（不安装依赖）

- HyperFrames 0.8.167 / puppeteer-core 只读复用已安装 alpha.11 staging：`artifacts/p2-b/staging-alpha11-51b95dc/engine-worker/node_modules/`。
- Node `/opt/homebrew/opt/node@24/bin/node`；Chrome `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`；ffmpeg/ffprobe `/opt/homebrew/bin/`。
- 测试素材：`/tmp/v1-m0/media/`（`clip-30s.mp4` 含白闪+1kHz 提示音、`clip-120s.mp4`、`bgm-30s.wav`；生成命令见下）。
- 重产物 `/tmp/v1-m0/<area>/`；摘要证据 `artifacts/v1/evidence/`。

## Lead 冒烟（2026-10-21 14:41，已通过）

最小 composition：`<video src=clip.mp4 data-start=0 data-duration=5 data-media-start=0 muted>` + `<audio src=bgm.wav data-start=0 data-duration=5 data-volume=0.6>` + GSAP 标题动画；用 staging HyperFrames CLI render：

| 项 | 结果 |
|---|---|
| 命令 | `hyperframes render /tmp/v1-m0/lead-smoke/project -c index.html -o out.mp4 --fps 30 --format mp4 --quality standard --workers 1 --no-browser-gpu`（env 同 worker：HYPERFRAMES_BROWSER_PATH 等） |
| 耗时 | **5s 视频 render 10s**（capture 8.5s / audio 0.2s / encode 8.5s） |
| 输出 | h264 1280×720 30fps **150 帧** + **AAC 48kHz 双声道** 236 帧，时长 5.000s |
| 画面 | t=2s 抽帧正确显示源视频内置时间码 `00:00:02.000 / 60` + GSAP 标题叠加 → **媒体帧 seek 正确** |
| 音频 | volumedetect mean −23.6 dB / max −15.9 dB → **BGM 真实混入**（非静音） |
| 证据 | `artifacts/v1/evidence/lead-smoke-{render.log,ffprobe.json,frame-2s.png}` |

结论（初步）：**B-1 管线（timeline→composition→HyperFrames render，媒体+音频混流）在本机可行**；真实 20s/120s 基准见 `experiments/v1-m0/media/README.md`（m0-media 进行中）。

## 并行实验（任务板 task-8…task-14）

| 实验 | 负责人 | 目录 | 状态 |
|---|---|---|---|
| M0-01/02 媒体契约 + 渲染基准 | m0-media | `experiments/v1-m0/media/` | 进行中 |
| M0-03 预览 media/Range/CSP/自动播放 | baocut-scout | `experiments/v1-m0/preview/` | 进行中 |
| M0-04 大文件读取/快照 | codebase-auditor | `experiments/v1-m0/pipeline/` | 进行中 |
| M0-05 旧工程迁移原型 | timeline-architect | `experiments/v1-m0/migration/` | 进行中 |
| M0-06 @ 引用 spike 准备 | dsh-platform-scout | `experiments/v1-m0/spike/` | 进行中 |
| M0-07 音频生成→render | audio-scout | `experiments/v1-m0/audio/` | 进行中 |
| M0-08 报告汇总 | Lead（其余结果到齐后） | `docs/research/V1-M0-report.md` | 待开始 |

## 测试素材生成命令

```sh
# 30s：白闪 + 1kHz 提示音（0/5/10/20s）
ffmpeg -y -f lavfi -i "testsrc2=size=1280x720:rate=30:duration=30" \
  -f lavfi -i "aevalsrc='if(between(t,5,5.08),0.6*sin(2*PI*1000*t),0)+if(between(t,10,10.08),0.6*sin(2*PI*1000*t),0)+if(between(t,20,20.08),0.6*sin(2*PI*1000*t),0)':s=48000:d=30" \
  -vf "drawbox=x=0:y=0:w=1280:h=720:color=white:t=fill:enable='between(t\,5\,5.1)+between(t\,10\,10.1)+between(t\,20\,20.1)'" \
  -c:v libx264 -preset veryfast -pix_fmt yuv420p -c:a aac -b:a 128k -shortest clip-30s.mp4
# 120s 同构；BGM：220/277.18/329.63Hz 正弦叠加 30s pcm_s16le
```

## 未验证

真实 DSH 面板内预览（M0-03 先本地 harness；真实安装需 spike staging + 用户授权）、@ 真机行为、120s 基准、迁移 SSIM、千问 TTS 长旁白/字幕时间戳端到端。

---

## 阶段结果（2026-10-21 15:15 CST，6/8 实验完成）

| 实验 | 状态 | 关键结果（详见各目录 README） |
|---|---|---|
| Lead 冒烟 | ✅ | 5s media+BGM render 10s；h264 150 帧 + AAC 48k stereo；t=2s 源视频时间码正确、BGM 实混（mean −23.6dB） |
| M0-01 媒体契约 | ✅（bench 中） | `data-start/duration/media-start` 精确到帧；`playback-rate` 画面精确、音频 atempo 不变调；多 audio/volume/fade/automation 生效；**嵌套 `data-composition-src` 可用（子 composition 内 video 也能渲染）**；**render 侧忽略 `muted`**（用 `data-volume=0` 规避）；`audioFailures` 可诊断且阻塞 render |
| M0-02 渲染基准 | 🔄 | bench20 收尾；bench120 进行中（~0.45s/帧、3600 帧，预计 24–30min）→ 生产 900s 超时明显不够 |
| M0-03 预览 | ✅ | sandbox iframe 内 video 可用、seek 误差 ≤2ms；Chrome 真发 Range（moov/seek 区间），必须实现 206/HEAD/416；CSP 5 档同源均可用；**严格自动播放策略拒绝 unmuted audio（muted audio 也被拒，muted video 可播）**；父页面手势不能替代 iframe 手势；放宽策略/Electron 主窗口预计允许（源码复核见 spike §10），sandbox iframe 仍待真机 |
| M0-04 大文件 | ✅ | 1 GiB：现状 read 峰值 1067–1073 MiB；snapshot 2076–2098 MiB；streaming hash 138–163 MiB；hardlink 0.75–3.7ms；Range 原型全通过；主进程每请求 readFile+hash 会到 1.16–2.2 GiB → 必须改 stat+流式+Range |
| M0-05 迁移 | ✅ | 整篇 composition → 单 scene clip + 嵌套 master：5/5 帧逐字节相同、SSIM=1.000000、时长/分辨率一致；负控制有效；**嵌套 data-start 不重锚子 GSAP 时间轴**（非零 start 的 scene 移动需生成侧偏移） |
| M0-06 @ spike | ✅草案（真机待授权） | 适配层离线 smoke 14/14 + loader 5/5；spike bundle 已在 `/tmp/v1-m0/spike-staging/bundle`；真实 DSH 8 项验证需用户授权安装（见 spike README §5/§6）；asar 复核 Electron 44.7.0 未覆盖 autoplay 策略（默认 no-user-gesture-required），sandbox iframe 自动播放预计受限 |
| M0-07 音频 | ✅ | 千问 TTS 12.64s/2.07s/≈¥0.002；SSE 逐字时间戳 56 tokens；`say` 兜底 1.17s；render 混音/volume/fade 全部实测生效；A/V 偏移 ≤1 帧；音轨 aac 48k stereo；响度 −16.7 LUFS（目标 −14，需两遍 loudnorm）；峰值余量 −1.5dBFS 偏薄 |

待办：bench120 完成 → M0-08 汇总报告（Go/No-Go）→ 用户过目；真实 DSH @/autoplay 需授权后 spike；M0 脚本未 commit（待报告后一起提交）。

