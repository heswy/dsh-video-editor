# ADR-0003：2.0 统一场景编辑模型

状态：Accepted（实现中）。日期：2026-11-30。决定者：主会话，用户授权自行决定 2.0 方向。

## 背景

1.0 同时存在两套编辑模型：

- legacy 场景模型：`scene.create/update/compose`、`project.compose`、`edit`（元素级 text/timing/layout/style），场景 HTML 是单文档，画布手动编辑 P3-008 也只在这套模型上工作。
- timeline 模型：`timeline.json` 管排列，场景是 `scenes/<sha>.html` 文件，由 `scene.compose` 写入，作为嵌套 iframe 播放；`inspect` 在 timeline 工程返回 `scenes: []`、`elements: []`，`edit`、`scene.update` 被 `E_TIMELINE_MODE` 拒绝。

结果是：主力 timeline 工程只能靠 AI 重写整份场景 HTML，用户侧只能挪片段；已经实现并通过组件级验证的画布手动编辑落不到这里。2.0 要做的「画布直接编辑」，先要决定场景的可编辑表示。

## 决定

1. **排列与视觉分层**：`timeline.json` 是排列真源，场景 HTML 是视觉真源；2.0 不引入声明式场景模型，也不改渲染路径。
2. **元素级契约**：timeline 工程的 `inspect` 暴露 `scenes[]` 与 `elements[]`（`data-hf-id`、文本、timing、layout、style、capabilities）。元素级 `text`/`timing`/`layout`/`style` 操作写回对应 `scenes/<sha>.html`，与 AI 写入共用同一 revision、单写者队列、`operationId` 幂等。
3. **画布**：画布选择、拖拽、缩放、内联文本与样式复用同一组元素操作；命中通过既有 postMessage 通道转发到嵌套场景 frame（`dsh-scene-hit`），2.0 不做编辑时扁平化，避免预览与导出不一致。
4. **版本与迁移**：`dsh-video/timeline@2` 为增量 schema；`@1` 必须可读，首次写入时迁移并保留 `@1` 备份；迁移失败不改变原工程。协议 v2 与引擎版本对齐，旧客户端不支持 2.0 工程。
5. **基线**：2.0 只声明支持 DeepSeek Harness ≥ 0.2.2-rc.5、Node.js ≥ 24.9；更新检查按 `BundleInfo.update` 与 `listVersions().status === 'listed'` 实现，兼容旧 Host 的 `updatable`/`accepted` 作为回退。
6. **范围**：2.0 做编辑台（统一模型、画布、转场/属性、发行工程化）；字幕留 2.1（复用宿主 `ctx.speechToText` 的实验能力）；图像/视频生成留 2.1+；平台仍以 macOS Apple Silicon 为正式支持，其他平台标注未验证。

## 替代与代价

- 声明式场景模型：编辑和迁移更干净，但要重写模板、渲染、AI 契约与全部既有工程，2.0 内不可控；留到 2.x 评估。
- 编辑时扁平化场景：命中简单，但预览、导出与编辑看到的 DOM 不一致，且失去 iframe 隔离；不采用。
- 维持两套模型：改动最小，但画布永远只能覆盖 legacy 工程，2.0 的核心价值不成立；不采用。

## 验收

- 1.0 工程可打开、可只读预览、首次写入可迁移、可撤销、可导出；迁移失败保留原工程。
- 画布编辑与 AI 发布竞争同一 revision 时，过期写入被拒绝且不覆盖新版本。
- 真实浏览器预览、真实 DSH 安装、真实 MP4 导出分层取证，不以组件测试代替。
- 发行前按 `docs/DEVELOPMENT.md` 当次授权执行；本 ADR 不包含发布授权。
