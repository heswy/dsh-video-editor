# 当前状态

更新：2026-11-30。

## 2.0（开发中，未发布）

分支 `codex/v2-foundation` 起步，决策见 [ADR-0003](adr/0003-unified-scene-editing-model.md)，范围与里程碑见 [2.0 计划](2.0-PLAN.md)。

已完成：DSH 基线对齐 0.2.2-rc.5 / Node.js 24.9；修复 0.2.2 起的更新检查断裂（`BundleInfo.update` 取代 `updatable`、`listVersions` 成功状态为 `listed`）；新增 CI 门禁；场景编辑模型决策；时间线属性面板提供转场入口（复用引擎 `clip.transition`，仅在相邻下一段为画面/图片时开放，已用真实 Chrome 验收：写入 crossfade、渲染帧红蓝混合、归零移除）。

进行中：timeline `inspect` 暴露场景/元素（M1）；后续为写入与迁移（M2）、画布（M3）、转场与属性（M4）、发行（M5）。字幕复用宿主 `ctx.speechToText`，留 2.1；图像/视频生成与跨平台正式支持不在 2.0。

独立验收：真实 Chrome 驱动器驱动时间线属性面板（写入 crossfade、渲染帧红蓝混合、归零移除）；隔离 DSH 0.2.2-rc.5 profile 实装分支 tarball，侧栏加载无控制台错误，`/api/dsh-video/updates` 返回 `current` 而非 `unsupported`/`check-failed`；真实 CLI 0.9.9→1.0.0 升级保留工程 revision 并完成真实抽帧。

本分支未替换用户安装、未重启用户 DSH、未发布，1.0.0 的发行事实仍以下文为准。

## 1.0.0

功能开发已完成，最后功能通过 PR #33 合入 main（56841bb）。本机仍是此前已验收的 `dsh-video` 1.0.0 / engine 0.9.0 固定 link 包；本轮不替换用户安装或重启 DSH。

已完成：AI 对话生成/续改、自动预览、稳定工程存储、素材导入、多轨剪辑、撤销重做、真实波形、连续缩略图、分离音频、轨道画面/声音控制、带声音 MP4 导出、插件更新入口。

## 仓库与发行整理

- 公开包名调整为 `dsh-video-editor`，避免与他人已占用的 `dsh-video` 混淆。稳定用户数据、UI key 和 API 路由保持不变。
- GitHub/npm 安装带 JS 与引擎源码、固定根依赖；安装无需插件构建脚本。修正引擎对嵌套 node_modules 布局的假设。
- 中英文 README 已精简为产品与使用入口，封面统一为荧光黄/电光蓝撞色风格；另交付知乎与 X 各四张宣传图。安全指南、发布步骤与依赖锁文件保留。
- 历史实验、第三方开发包副本、任务/评审流水与原始证据从当前树移除；整理前固定提交仍保留全部 Git 历史，本机另外保存完整归档。当前 docs 仅保留有效入口与规范。
- Gitleaks 在发布前扫描305个历史提交、当前受控树与最终60文件发行包，均未发现密钥。

## 验证与发行边界

源码门禁58/86/71通过；安装/更新相关15项测试通过；版本门禁10项通过。临时 DSH_HOME 的0.9.9→1.0.0安装、工程revision保留和真实抽帧通过。此为隔离安装/引擎证据，不冒充用户 Desktop 新包验收。

PR #34 已合入 main（3217bff）。GitHub 直接输入仓库首页 URL 安装、创建工程和真实抽帧通过。

npm **dsh-video-editor@1.0.0** 已于2026-10-25公开发布：[npm 包](https://www.npmjs.com/package/dsh-video-editor)。公网 latest 为1.0.0，SHA512完整性与已验证包一致。发布后使用独立缓存，不带版本的 `dsh-video-editor` 包名安装、工程创建和真实抽帧全部通过；初次发布的占位版本不是正式发行内容。GitHub Release 尚未发布。操作见[发行指南](releases/UPDATE-CHANNEL.md)。

## 当前边界

实测平台为 macOS Apple Silicon；Node22+、FFmpeg/ffprobe、Chrome 由系统提供。Windows/Linux/Intel、扬声器听感及真实模型复杂多轮效果未在本轮复验。画布对象直接编辑延期。

开发规则见 [DEVELOPMENT](DEVELOPMENT.md)，交接见 [handoffs](handoffs/README.md)。历史证据见[整理前固定版本](https://github.com/heswy/dsh-video-editor/tree/56841bb60b989aa55aa0ef4897f107a8a66823d1)。
