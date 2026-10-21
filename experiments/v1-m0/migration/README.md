# M0-05 旧工程迁移原型（scene clip + 嵌套 composition）与 SSIM 验证

日期：2026-10-21。工作树 `v1-m0-validation`（base `1aabd6e`）。**只读真实工程；只写 `/tmp/v1-m0/**`；不改产品代码、不安装、不 commit。**
脚本与证据：`experiments/v1-m0/migration/`；原始帧/生成工程在 `/tmp/v1-m0/migration-rerun/`。

## TL;DR

1. 真实工程「DS 宣传片」（`proj-mvhecao6-54fd712a`，1280×720 / 15s / 30fps，纯 DOM+GSAP、无 media）迁移为 v2 原型后，**迁移前/后 5 个时间点（0.5/3.5/6.5/9.5/12.5s）帧逐字节相同，SSIM=1.000000，分辨率一致**。
2. 原型 = 一条 `composition` clip（`startFrame=0 / durationFrames=450`），payload 为整篇 legacy HTML 透传；master composition 通过**嵌套 `data-composition-src`** 挂载（0.8.167 `dist/docs/compositions.md` 确认该属性）。
3. 时长/分辨率一致：SDK `buildDocument()` 对源文档与 master 均给出 **1280×720 / 15s**；timeline 记录 `durationFrames=450`（30fps）。
4. 负控制证明 SSIM 有效：嵌套 `data-start=1s` 在 0.5s 处 SSIM **0.000002**（片段未到点，画面黑）；嵌套 `data-duration=5s` 在 12.5s 处 SSIM **0.857381**（超过片段可见窗口）。
5. **关键发现（会影响 M1）**：嵌套 composition 的 `data-start` / `data-duration` 只控制**可见窗口**；子 composition 内部 GSAP 时间轴按 **master 绝对时间**驱动，不随 `data-start` 重锚（`start=1s` 时 master 3.5s 画面 ≈ 原 3.5s，SSIM 0.999999；原始 2.5s 对比仅 0.868795）。`data-hf-auto-start="true"` 未改变这一行为（手动实验，见 §6）。
6. 结论：**"整篇 composition → 单个 start=0 的 scene clip" 迁移路径视觉零差异，可安全用于 v0.3 工程**；但"把 scene clip 放到非零时间点/拆分多个 scene clip"需要生成侧时间偏移或等 M0-01 结论，否则动画相位会错。
7. mp4 级时长/帧数实测本次**未完成**：`hyperframes render` 启动 16+ 分钟无产物（进程 CPU 0.2%，当时 loadavg 6.66/10.10/12.58，其他 teammate 渲染实验并行），已 kill；改用 SDK+属性校验。正式基准归 M0-02。
8. 回滚：原型只写 `/tmp`，脚本以 sha256 断言源工程未被修改；产品侧迁移建议 `.dsh-video/legacy/` 备份 + 显式回滚动作（见 §7）。

## 1. 输入与只读证据

- Lead 指定的 alpha.11 staging（`artifacts/p2-b/staging-alpha11-51b95dc/projects/`）里**没有** `proj-mvhecao6-54fd712a`（只有 `demo`、`proj-mvhq5nnj-3eb8e5db`）。
- 真实工程在**只读**的 alpha.10 staging：`artifacts/p2-b/staging-alpha10-1cceb96/projects/proj-mvhecao6-54fd712a`（`project.json` title「DS 宣传片」；`index.html` 27812 B；sha256 `492dfbf03809f24e6c9cd298871a5d7eb55d03582a5565e72c2d434a3cce0a4b`）。
- 复制到 `/tmp/v1-m0/migration/ws` 后 sha256 相同；脚本每次运行前后都断言源 `index.html` hash 不变（`sourceUnchanged: true`）。原目录未写。
- 工程结构（用于迁移判定）：`#main[data-composition-id=main][data-width=1280][data-height=720][data-duration=15][data-fps=30]`，4 段 beat（`.b1`–`.b4`）的 GSAP `window.__timelines={main: tl}`，`assets/gsap.min.js`；**无 `data-scene-id`、无 `<video>/<audio>`**——即"单文档自定义 composition"，对应 v2 时间线里的一个 `composition` clip。

## 2. 迁移原型（最小 v2）

```
master/                              # 生成物（可删除重建）
  index.html                         # master composition：#main 1280x720x15s + 一个嵌套 host
  overlays/<sha256>.html             # legacy index.html 透传；仅把 ./assets/ 改写为 ../assets/
  assets/gsap.min.js                 # 复制声明资产
  timeline.v2.json                   # v2 timeline 原型（1 条 video 轨 + 1 个 composition clip）
```

master 的核心（`migrate-to-timeline-v2.mjs` 生成）：

```html
<div id="main" data-composition-id="main" data-width="1280" data-height="720"
     data-fps="30" data-duration="15">
  <div id="cl_legacy0001" class="clip" data-composition-id="cl_legacy0001"
       data-composition-src="./overlays/<sha256>.html"
       data-start="0" data-duration="15"></div>
</div>
```

`timeline.v2.json`（节选；完整样本见 `./timeline.v2.json`）：`settings {width:1280,height:720,fps:30,durationFrames:450}`；`tracks[0] = {trackId:"tr_v1", kind:"video", clips:[{clipId:"cl_legacy0001", kind:"composition", startFrame:0, durationFrames:450, label:"整篇遗留 composition（scene HTML 透传）", overlay:{sha256, path}}]}`。

两种资产布局都实测可用：payload 放**工程根**（`scene-1.html`）与放 **`overlays/` 子目录**（需把 `./assets/` 改写为 `../assets/`）均通过（后者是 `run-all.sh` 的主路径，5/5 帧字节一致）。

## 3. 复现命令

```bash
cd experiments/v1-m0/migration
WORK=/tmp/v1-m0/migration-rerun ./run-all.sh          # 迁移+抽帧+SSIM+负控制，约 1–2 分钟
# 或分步：
node migrate-to-timeline-v2.mjs "$SOURCE" /tmp/v1-m0/mytest --emit-negative
node duration-check.mjs /tmp/v1-m0/mytest/ws /tmp/v1-m0/mytest/master
TIMES=0.5,3.5,6.5,9.5,12.5 ./render-frames.sh /tmp/v1-m0/mytest/ws /tmp/v1-m0/mytest/before
TIMES=0.5,3.5,6.5,9.5,12.5 ./render-frames.sh /tmp/v1-m0/mytest/master /tmp/v1-m0/mytest/after
node compare-ssim.mjs --before /tmp/v1-m0/mytest/before --after /tmp/v1-m0/mytest/after \
  --times 0.5,3.5,6.5,9.5,12.5 --out /tmp/v1-m0/mytest/ssim-after.json
```

- `render-frames.sh` 复用 worker 同款调用：`hyperframes snapshot <dir> --at <t1,t2,…> --no-end --keep --describe false --no-browser-gpu -o <out>`；HF 缓存/state 全部重定向到 `$HF_HOME`（/tmp），不写用户 profile。
- Node `/opt/homebrew/opt/node@24/bin/node`（v24.14.0）；ffmpeg `/opt/homebrew/bin/ffmpeg`；HyperFrames `0.8.167`（只读复用 alpha.11 staging `engine-worker/node_modules`）。

## 4. 结果

### 4.1 迁移前 vs 迁移后（`results/ssim-after.json`）

| time (s) | byte-identical | dims match | SSIM All |
|---|---|---|---|
| 0.5 | yes | yes | 1.000000 |
| 3.5 | yes | yes | 1.000000 |
| 6.5 | yes | yes | 1.000000 |
| 9.5 | yes | yes | 1.000000 |
| 12.5 | yes | yes | 1.000000 |

`allByteIdentical=true`、`allDimensionsMatch=true`、`minSsim=meanSsim=1`（1280×720，rgb24）。

### 4.2 时长/分辨率（`results/duration-check.json`）

| project | width | height | declaredDuration | SDK compositionDuration |
|---|---|---|---|---|
| `/tmp/.../ws`（迁移前） | 1280 | 720 | 15 | 15 |
| `/tmp/.../master`（迁移后） | 1280 | 720 | 15 | 15 |

timeline：`fps=30`、`durationFrames=450` → 与 15s 一致。

### 4.3 负控制（证明 SSIM 能检出差异）

| 控制 | 0.5s | 3.5s | 6.5s | 12.5s | 解释 |
|---|---|---|---|---|---|
| 嵌套 `data-start=1s`（`overlays` 布局） | **0.000002** | 0.999999 | 0.999999 | 0.999999 | 0.5s 片段未开始（黑）→ 检出；3.5s 起可见但内部相位=master 绝对时间（见 §6）|
| 嵌套 `data-duration=5s` | 1.000000 | 1.000000 | 0.954539 | 0.857381 | 5s 后片段被隐藏 → 6.5/12.5s 检出；0.5/3.5s 仍一致 |

补充（手动，未复现实验）：`before 2.5s` 由同一 CLI 单独渲染；`before 3.5 vs before 2.5` SSIM **0.868795**，用于说明该工程 1s 相位差是显著差异，排除"画面本来就没变化"。

## 5. 差异原因分析

- **0.5–12.5s 全部字节一致**说明：master 的嵌套挂载没有引入缩放（host 元素 `position:absolute;inset:0` 且 master 与子 composition 同尺寸 1280×720）、没有引入编码/字体差异、没有改变可见窗口（start=0/duration=15），GSAP 状态与迁移前完全相同。
- 帧字节一致也意味着**同一 revision 的 snapshot 在当前环境是确定性的**；但另有一次手动 `overlays` 布局重复运行出现 SSIM 0.999999（≈1 像素级差异），说明跨运行存在轻微非确定性（字体/捕获时序），未见功能差异；M0-01/M0-02 建议把"帧一致性容差"定为 SSIM ≥0.999 而非字节相等。

## 6. 关键发现：嵌套 composition 的时间语义（影响 M1 设计）

实测（`negative-start` + 手动 `before 2.5s` + 手动 `data-hf-auto-start`）：

| 观察 | 结果 | 含义 |
|---|---|---|
| 嵌套 host `data-start=1s`，master 0.5s 帧 | 全黑（SSIM 0.000002 vs 原始 0.5s） | `data-start` 控制**可见窗口**（生效） |
| 同上，master 3.5s 帧 | 与原始 3.5s 字节/SSIM≈1，与原始 **2.5s** 仅 0.868795 | 子 composition 内部时间轴按 **master 绝对时间**驱动，**不随 data-start 重锚** |
| 嵌套 host `data-duration=5s`，master 6.5/12.5s | 子 composition 被隐藏（SSIM 0.954539/0.857381 且画面为父背景） | `data-duration` 控制可见窗口（生效） |
| host 加 `data-hf-auto-start="true"` + `data-start=1s`，master 3.5s | 仍 ≈ 原始 3.5s（SSIM 0.999999，vs 2.5s 0.868796） | 该属性未改变 capture 时的子时间轴锚定（至少 0.8.167 + snapshot 路径） |

（以上数值证据见 `results/auto-start-probe.json`，手动 probe，未纳入 `run-all.sh`。）

对迁移/架构的结论：

1. **整篇透传（start=0、duration=master 时长）零风险**，v0.3 工程可按此路径惰性迁移。
2. 若 v2 要把 scene clip **移到非零 startFrame**（重排/分切后的"片段"），必须在生成 master 时把 scene 文档的内部时间轴偏移（例如生成 scene HTML 时把 GSAP 时间点整体平移 start、或使用 M0-01 找到的正式机制），否则"挪到后面的 scene clip"会显示动画后段而不是开头。
3. 对**新建 v2 工程**（模板 scene spec 由生成器产生）不构成阻塞：生成器本来就可以用全局时间生成 section/tween；只有"任意自定义 HTML clip 的移动"受限，M1 可先把自定义 composition clip 定义为原子（只允许整体移动且时间重写需重新生成）。
4. 待 M0-01 复验：嵌套 composition 在 `data-start > 0` 时的正式契约（是否 render 与 snapshot 行为不同、是否有 offset 属性/变量机制）。

## 7. 回滚结论

- 原型侧：脚本只创建/覆盖 `/tmp/v1-m0/**`；源工程只读且以 sha256 断言未变化；失败可 `rm -rf /tmp/v1-m0/migration-rerun` 重来。
- 产品侧（建议，M1 落地）：迁移前把 `index.html`+`project.json` 备份到 `.dsh-video/legacy/`；迁移作为一次显式 revision（history entry `kind:"migrate"`）；回滚用备份恢复 manifest+entry 并重建 revision，或提供 `project.restoreLegacy` 管理动作；**不删除** legacy 文件直到用户确认。
- 迁移失败判据（建议门禁）：SSIM ≥0.999（或字节一致）且 width/height/duration 一致；不满足则中止并保留 legacy。

## 8. 未完成 / 未验证

1. **mp4 级时长/帧数/音频一致性未实测**：本次 `render` 在负载下 16+ 分钟无产物（CPU 0.2%，loadavg 6.66/10.10/12.58），已 kill；仅用 SDK duration + 属性校验。归 M0-02 基准。
2. **多 Scene 模板工程**（数据 `scenes[]` >1、每个 Scene 拆一个 scene clip、非零 startFrame）未验证；受 §6 语义影响，是 M1 迁移前置。
3. `data-hf-auto-start` 等偏移机制仅做单点手动实验，未穷尽；等 M0-01 结论。
4. 跨运行帧确定性只在一次手动重复里看到 1 像素级差异；未做多次统计。
5. alpha.11 staging 缺少 Lead 所述真实工程，本报告使用的是 alpha.10 staging 的同名只读工程（内容 sha256 已记录）；若用户工程在 alpha.11 里另有更新版本，需要 Lead 确认后重跑（脚本只换 `SOURCE=`）。
6. 未跑真实 DSH/Host 预览路径（M0-03）；未验证 4K/其他工程；未测 render 稳定性/超时。

## 9. 文件清单

| 文件 | 作用 |
|---|---|
| `migrate-to-timeline-v2.mjs` | 复制真实工程（只读）、生成 `timeline.v2.json` + master composition + overlay payload + 负控制变体；断言源未被修改 |
| `render-frames.sh` | 用 worker 同款 HyperFrames snapshot 调用渲染任意时间点帧（缓存指向 $HF_HOME） |
| `compare-ssim.mjs` | ffmpeg `ssim` 逐帧对比 + 字节 hash + PNG 尺寸检查，输出 JSON/markdown |
| `duration-check.mjs` | @hyperframes/sdk `buildDocument()` 校验 width/height/duration |
| `run-all.sh` | 端到端复现（迁移→抽帧→SSIM→负控制→汇总） |
| `timeline.v2.json` | 真实工程迁移出的 v2 timeline 样本（450 帧、单 composition clip） |
| `results/*.json` | 本次运行证据摘要（migrate/duration/ssim-after/ssim-negative-*/auto-start-probe） |
