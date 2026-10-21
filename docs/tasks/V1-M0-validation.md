# V1-M0 验证门任务卡（M0-01…M0-08）

日期：2026-10-21（Asia/Shanghai）。状态：**in_progress（用户已说“开始”）**。
工作树：`/Users/orange/Orange Field/Matterhorn/dsh-video-editor-worktrees/v1-m0-validation`（分支 `codex/v1-m0-validation`，base 缓存 `origin/main` `1aabd6e`，offline fetch 失败已注明）。
依据：[V1.0-PLAN §5 M0](../../../v1-plan/docs/plans/V1.0-PLAN.md)、[时间线架构](../../../v1-plan/docs/research/2026-10-21-timeline-architecture-research.md)、[代码审计](../../../v1-plan/docs/research/2026-10-21-video-plugin-architecture-audit.md)、[千问云调研](../../../v1-plan/docs/research/2026-10-21-qianwen-audio-provider.md)。
性质：**预研验证，不改产品代码、不安装、不发布**。产物是实测数据、原型脚本与 Go/No-Go 决策；允许在 `experiments/v1-m0/` 下写一次性脚本。

## 0. 环境与约束

- 复用**已安装 alpha.11 staging** 的依赖（只读）：`artifacts/p2-b/staging-alpha11-51b95dc/engine-worker/node_modules/`（HyperFrames 0.8.167、puppeteer-core）。
- Node：`/opt/homebrew/opt/node@24/bin/node`（v24.14.0）；Chrome：`/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`；ffmpeg/ffprobe：`/opt/homebrew/bin/`。
- 重产物只写 `/tmp/v1-m0/`；证据摘要写 `artifacts/v1/evidence/`（不在仓库）；仓库只提交 `experiments/v1-m0/**` 脚本与 `docs/research/V1-M0-report.md`。
- 不安装依赖（磁盘约 19 GiB）；不跑并发重渲染（基准串行，记录 load）；不改 DSH/profile/用户工程；读用户工程只读并复制到 `/tmp`。
- 密钥：仅从 `~/.dsh/dsh-video/secrets.env` 读取 `QIANWEN_API_KEY`；不写/不 echo/不入库/不进消息。

## 1. 实验清单

| ID | 实验 | 负责人 | 写作用域 | 通过/产出标准 |
|---|---|---|---|---|
| M0-01 | HyperFrames 媒体契约：`data-media-start/playback-rate/volume/fade`、嵌套 `data-composition-src`、音频自动化/变速变调 | m0-media | `experiments/v1-m0/media/` | 文档化属性行为 + 可复现测试 composition + 实际结果 |
| M0-02 | 渲染基准：20s/120s（3–5 media + 1 scene + BGM/旁白），耗时/帧数/音画偏移/内存/失败；超时公式 | m0-media | 同上 | 实测表 + ffprobe + 抽帧；给出 render 超时建议 |
| M0-03 | 预览：sandbox iframe 内 media 播放/seek；Range 路由；CSP `media-src`；自动播放策略 | m0-preview | `experiments/v1-m0/preview/` | 本地 harness + Puppeteer 结果；兜底方案 |
| M0-04 | 大文件：1 GiB 资产 readFile/snapshot 的内存/耗时；流式 hash、hardlink、Range 原型 | m0-pipeline | `experiments/v1-m0/pipeline/` | 数据表 + 原型；OOM/峰值记录 |
| M0-05 | 迁移原型：alpha.11 真实工程副本（「DS 宣传片」/demo）→ timeline v2 scene clip；前后抽帧 SSIM、时长/分辨率/音频一致；回滚 | m0-pipeline | 同上 | SSIM 报告、生成脚本、回滚说明 |
| M0-06 | @ 引用 spike：`inputTriggers.registerSource` 在第三方 bundle 的可用性；适配层 patch 草案；spike staging 计划 | m0-preview | `experiments/v1-m0/preview/` | 离线证据 + 可安装 spike 方案（不安装） |
| M0-07 | 音频链路：千问 TTS（含逐字时间戳）/`say` → 资产 → 测试 composition → HyperFrames render 混音；音画偏移测试片 | m0-audio | `experiments/v1-m0/audio/` | 生成样本 + ffprobe(a:0) + 偏移/响度结果 + 调用耗时/费用 |
| M0-08 | 报告与 Go/No-Go：汇总 M0-01…07，给 B-1 或 E2 结论、预算/风险调整 | Lead | `docs/research/V1-M0-report.md` | 报告 + DECISIONS 草案 |

## 2. 测试素材（Lead 统一生成，放 `/tmp/v1-m0/media/`）

- `clip-30s.mp4`：1280×720@30fps H.264 + AAC，画面含时间码与帧号，0/5/10/20s 处 1 kHz 短音（音画偏移测试）。
- `clip-120s.mp4`：同规格 120s（基准用，码率适中）。
- `bgm-30s.wav`、`voice-say-10s.aiff/m4a`：本地生成；千问旁白由 m0-audio 生成。
- `large-1g.bin/mp4`：按需生成（m0-pipeline），用完删除。
- 生成命令与 checksum 记录在 `experiments/v1-m0/media/README.md`。

## 3. 验收（M0 门）

- [ ] M0-01 媒体契约有结论（可用/不可用/限制）。
- [ ] M0-02 有 20s/120s 实测数据与超时公式；媒体逐帧 seek 是否可接受有明确判断。
- [ ] M0-03 预览 media/音频可行性与兜底方案。
- [ ] M0-04 大文件不 OOM 的方案已验证。
- [ ] M0-05 迁移 SSIM ≥0.98 或明确不达标原因。
- [ ] M0-06 @ spike 结论（可做/降级）。
- [ ] M0-07 有声 render + A/V 偏移结果。
- [ ] M0-08 报告：Go（B-1）或 No-Go（E2 兜底）+ 预算调整 + 风险清单。

## 4. 证据与报告

- 每个实验在 `experiments/v1-m0/<area>/` 放：`README.md`（假设/命令/结果/结论/未测）、脚本、样例 JSON。
- 原始产物 `/tmp/v1-m0/…`；摘要证据 `artifacts/v1/evidence/`；不 commit 大文件。
- Lead 汇总 `docs/research/V1-M0-report.md`，交用户过目后决定是否进入 M1。

## 5. 不做

- 不实现完整 timeline/asset/audio（只做验证原型）；不改 `host/`/`client.js`/`packages/` 产品代码（spike patch 以草案/独立副本形式存在 `experiments/`）。
- 不安装/不重启 DSH；真实 DSH 项（@、预览音频）若必须，先交 Lead 构建一次性 spike staging 并请示用户授权。
- 不碰用户工程（只复制到 /tmp 读取）。
