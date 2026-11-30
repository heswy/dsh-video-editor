# 当前架构决策

历史决策保留于 Git 历史；本页只列当前有效约定。

| 决策 | 约定 |
|---|---|
| 单一长期主线 | main 同时维护代码与项目记忆；具体问题使用独立 codex/ 分支和 PR。 |
| 原生 AI | 复用 DSH 会话、模型、输入框和权限；插件不复制聊天日志或凭据。 |
| 内容权威 | Host/worker 持有工程、revision、写入排序、冲突和持久化；UI 不建立第二份工程真相。 |
| 共享事务 | AI 与手动剪辑复用同一业务入口和撤销/重做历史。 |
| 独立引擎 | 视频工作在独立 Node worker 执行；[ADR-0001](adr/0001-independent-video-worker.md)。 |
| Host 边界 | 路径、工程/Session 归属与资源限制由可信 Host 校验；[ADR-0002](adr/0002-host-bridge-runtime-and-boundaries.md)。 |
| 预览 | 固定 revision 快照；失败保留上一有效画面，迟到结果不覆盖新版本。 |
| 数据稳定 | 用户工程保存在稳定数据根；更新替换插件，不覆盖作品。 |
| 音频入口 | AI 生成后直接上轨；用户上传进素材；不提供独立供应商设置面板。 |
| 安装与发布 | GitHub 源码、npm 和 Release 包均使用完整引擎及依赖；安装时不运行插件构建脚本。公开发布状态读 STATUS。 |
| 2.0 基线 | 只声明支持 DeepSeek Harness ≥ 0.2.2-rc.5、Node.js ≥ 24.9；更新检查按 `BundleInfo.update` 与 `listVersions` 的 `listed` 状态实现。 |
| 2.0 场景编辑 | `timeline.json` 是排列真源、场景 HTML 是视觉真源；timeline 工程暴露元素并写回场景文件，不引入声明式场景模型；[ADR-0003](adr/0003-unified-scene-editing-model.md)。 |
| 2.0 范围 | 编辑台（统一模型、画布、转场/属性）与发行工程化；字幕留 2.1，图像/视频生成留 2.1+，平台仍以 macOS 为正式支持。 |
| 工具上下文 | 模型工具保持精简描述，详细规则按域用 guide 动作读取；不为每个功能新增面板或复制聊天。 |
| 密钥与配置 | 凭据存 DSH credentials 记录并经 authorization flow 获取；可调参数走插件 Config/configEditor，不读写用户 profile 补丁。 |

协作与权限只维护在 [DEVELOPMENT](DEVELOPMENT.md)。
