# M0-06：第三方 bundle 注册 `@` source 的适配层草案与 spike 计划

日期：2026-10-21（Asia/Shanghai）。工作树 `v1-m0-validation`（`codex/v1-m0-validation`，base `1aabd6e`）。
状态：**草案 + 离线证据完成；真实 DSH spike 未执行**（按 M0 规则：不安装、不重启 DSH；需 Lead 构建一次性 spike staging 并向用户请示授权）。
写作用域：仅 `experiments/v1-m0/spike/`。未改产品代码（`client.js`/`host/`/`packages/` 零改动），未 commit。

隶属需求：V1 大版本需求 4「输入框 `@` 引用片段/素材」。关联审计：`../v1-plan/docs/research/2026-10-21-dsh-platform-capabilities.md`（能力矩阵 #1/#2/#3）。

## 0. 结论（TL;DR）

1. **机制存在且与官方 `@file/@session` 完全同源**：客户端服务 `ctx.inputTriggers` 暴露 `registerSource(src)`；官方 `@` source 就是用它注册的（asar 证据见 §1）。
2. 第三方 bundle 只需在 client 半拿到该服务并注册 source；**candidates/onPick/codec 三段是全链路必需**，其中 `codec.serialize` 必须写成 total（抛错会阻塞用户发送）。
3. chip 的 `appearance` 被 ui-conversation 的 draft schema 限死为 `session|file|folder`（越界 → 刷新后整份草稿被丢弃）；首版复用 `file`/`folder` 即可。
4. 适配层草案 `client-adapters.reference.mjs` 含：候选结构（片段/素材/场景/区间）、`registerSource` 自检、四级降级、total serialize；离线 smoke **14/14 PASS**。
5. spike bundle `spike-bundle/`（包名 `dsh-video-atspike`，独立于 `dsh-video`）可直接复制到 `/tmp` 供 Lead 授权后安装；loader 桩 smoke **5/5 PASS**。
6. **必须真机验证 3 件事**：第三方 client module 能否拿到 `inputTriggers`；`registerSource` 是否被接受（含第三方 bundle 激活时序）；chip 提交/刷新恢复是否满足 draft schema。其余（Host 路由 fetch、产品 `project.list` 复用）为次要验证。
7. 风险排序：内部 API 漂移 > chip 草稿兼容 > 停用后带 chip 草稿无法发送 > 菜单与其他 source 共存。安装/重启/回滚步骤见 §5，任何安装动作都需 Lead + 用户授权。

## 1. asar 证据复核（只读；路径相对 `.../Contents/Resources/app.asar/`）

解包方式：Node 读 8 字节 pickle header + JSON 目录，按 offset 取文件到 `/tmp/dsh-asar`（未改 App）。

| # | 事实 | 证据（file:line） |
|---|---|---|
| 1 | 客户端服务名 `inputTriggers`，`registerSource` 对 `(trigger,name)` 查重，重复 **throw** | `dsh/node_modules/@deepseek-ai/dsh-client-ui-input-trigger/lib/client.js:1545,1557-1580` |
| 2 | 官方 `@` source 注册方式：`ctx.effect(() => inputTriggers.registerSource(source), ...)`，且 `inject` 列表含 `inputTriggers` | `dsh-client-ui-reference/lib/client.js:253,295,369` |
| 3 | source 形态：`trigger:'@'`、`candidates(session,{query,quoted,drilled,signal})`、`onPick({candidate,action})`、`header`、`openReference`、`codec.serialize` | `dsh-client-ui-reference/lib/client.js:295-369`；`dsh-client-ui-input-trigger/README.md:29-35` |
| 4 | 候选行：`name/label/description/icon/section/value/drill`；`icon` 字符串走 `ReferenceIconRegular`，也接受 React 组件 | `dsh-client-ui-input-trigger/lib/client.js:1807-1815` |
| 5 | 提交时对每个 chip 调 `inputTriggers.serializeReference(source, ref, signal)`；owner 缺失或拒绝 → 提交失败并回滚草稿 | `dsh-client-ui-conversation/lib/client.js:15471-15522`；序列化入口 `dsh-client-ui-input-trigger/lib/client.js:1250-1255` |
| 6 | draft schema：`referenceSchema` 的 `appearance` 仅 `enum(session,file,folder)`；cheap chunk 文本 `clipboardText` 必须与 draft 文本 span 完全一致 | `dsh-client-ui-conversation/lib/client.js:4333-4365` |
| 7 | 草稿持久化在 `localStorage["dsh.conversation.<sessionId>"]`；解析失败静默丢弃草稿 | `dsh-client-ui-conversation/lib/client.js:4427,4465-4485` |
| 8 | 可选服务等待有 first-party 先例：ui-conversation 自己用 `actx.inject(["inputTriggers"], cb)` | `dsh-client-ui-conversation/lib/client.js:15818` |
| 9 | 客户端 bundle 契约：`dsh.client.platform` 必填、`exports["./client"]` 必须可解析；bundle 以包名注册 `window.__ModuleLoader__.load({id, factory})` | `dsh-client-modules/lib/client.js:64-76`；`dsh-client-modules/lib/index.js:171-181`；`dsh-client-modules/README.md:35,49-51` |
| 10 | 安装语义：新 bundle 可能经 HMR 立即生效；**替换已安装包需重启**才能加载新模块代 | dev-kit `skill/cordis-plugin-development/references/host-plugin.md:60` |
| 11 | 插件官方约束：可选服务放 `inject`/`ctx.inject`；不得 append 新 session 事件类型；调参进 `Config` | dev-kit `references/practices.md:20-22` |
| 12 | 产品 `@` 菜单的其他候选来源（`@file`）只覆盖 session cwd，工程素材若在外部目录不会出现 | `dsh-file-reference-local/README.md:29-55,121-131`；`dsh-file-reference/README.md:13,31-41` |

## 2. 适配层草案（`client-adapters.reference.mjs`）

设计原则：**不碰宿主 DOM、不 import 宿主 client 包、不假设 source 一定注册成功**。生产集成时把这套函数复制进 `client.js` 的 factory 作用域（去掉 `export`），或抽成构建期内联小模块。

### 2.1 关键接口

```text
installAtSource(ctx, { listItems, report, order }) -> { installed, code?, dispose?, adapter? }
  ├─ checkInputTriggers(ctx)   // ctx.get('inputTriggers') 存在且 registerSource 是函数
  ├─ createAtSourceAdapter()   // 纯数据 source：trigger '@' / name 'dsh-video' / showGroupTitle false
  └─ ctx.effect(() => service.registerSource(adapter), 'dsh-video: @ source')

source.candidates(session, {query, quoted, drilled, signal})
  └─ listItems({query, signal})  // 由调用方注入：走插件自己鉴权 Host 路由，不直连 worker
source.onPick({candidate, action}) -> { insert: { source, ref, label, appearance, clipboardText } }
source.codec.serialize(ref, signal) -> Promise<string>  // total：内部 catch + fallback，绝不 reject
```

`codec.clipboardText` 钩子当前 asar 版本未被消费（grep 无调用方）；真正生效的是 `onPick.insert.clipboardText`。保留该字段作前向兼容。

### 2.2 候选数据结构（Host 权威 → UI 投影）

Host 候选接口建议返回 `{ items: RefItem[] }`；UI 用 `normalizeRows()` 投影成菜单行（≤8 条、去重、label 安全化）。

| kind | 字段 | 菜单行（投影后） | ref 形态 |
|---|---|---|---|
| `clip` 片段 | `projectId, clipId, sceneId?, label, detail, startMs, endMs` | section「片段」icon `file` | `dshvideo:clip/<projectId>/<clipId>[?scene=<sceneId>]` |
| `asset` 素材 | `projectId, assetId, label, detail, mediaType` | section「素材」icon `file` | `dshvideo:asset/<projectId>/<assetId>` |
| `scene` 场景 | `projectId, sceneId, label, detail, index` | section「场景」icon `folder` | `dshvideo:scene/<projectId>/<sceneId>` |
| `range` 区间 | `projectId, label, startMs, endMs` | section「区间」icon `file` | `dshvideo:range/<projectId>/<startMs>-<endMs>` |

- 行 `value` = `JSON.stringify({v:1, ref, label, kind})`（不透明字符串，官方同样用 JSON.stringify）。
- `clipboardText` = `@<安全化 label>`：必须与 draft 文本 span 一致、去控制字符/引号/折叠空白、≤48 字符（`sanitizeLabel`）。
- `codec.serialize` 产出模型可读 mention：`@[clip](dshvideo:clip/demo/c-01)`；模型侧由 system prompt + Tool 解析（见 §7 后续路线）。
- Host 侧建议在候选里带足信息，**不要让 UI 拼接路径或访问文件系统**（M0 边界 + 安全边界）。

### 2.3 失败自检与降级矩阵

| 级别 | 触发 | 适配层行为 | 用户可见影响 |
|---|---|---|---|
| L0 | `inputTriggers` 服务缺失 / 老宿主 | `checkInputTriggers` 返回 `AT_SERVICE_UNAVAILABLE`，`installAtSource` 失败但不抛 | 面板照常可用，只是没有 `@` 菜单；可用“复制引用文本”兜底 |
| L0b | `ctx.get` 抛错（context 已释放） | `AT_SERVICE_THROWN`，结构化返回 | 同上 |
| L1 | `registerSource` 抛错（同名已注册/签名变化） | 捕获 → `AT_SOURCE_REGISTER_FAILED`；不重试、不阻塞 panel | 无菜单；console 记录一次 |
| L2 | `candidates` 抛错/网络失败/超时 | 捕获 → `[]` + `AT_CANDIDATES_FAILED`；尊重 `signal.aborted` | 菜单其它 source 正常，本组静默无行（官方语义） |
| L2b | `quoted === true`（用户输入 `@"`） | 直接 `[]`，不参与文件路径补全 | 不污染官方 `@file` 语义 |
| L3 | `codec.serialize` 抛错 | **内部 catch → fallback 文本**，永不 reject（否则提交被拒 + 草稿回滚） | 模型看到可读但降级的 mention |
| L4 | `appearance` 越界 | 强制 clamp 到 `file`/`folder`；自定义 kind 永不写未知 appearance | 刷新后草稿仍可恢复 |
| L5 | 插件停用后，旧草稿里仍有 chip | owner 缺失 → 提交会失败（宿主行为）；适配层无法修复 | 需用户删除 chip 或重启用插件（应写进产品已知限制） |

## 3. 离线证据（本次实际运行，2026-10-21）

```bash
node --check experiments/v1-m0/spike/client-adapters.reference.mjs   # ok
node --check experiments/v1-m0/spike/adapter-smoke.mjs               # ok
node --check experiments/v1-m0/spike/spike-bundle/index.js           # ok
node --check experiments/v1-m0/spike/spike-bundle/client.js          # ok
node experiments/v1-m0/spike/adapter-smoke.mjs                       # PASS 14/14
node experiments/v1-m0/spike/spike-loader-smoke.mjs                  # PASS 5/5
```

- `adapter-smoke.mjs` 覆盖：ref 编解码、行投影/去重/限量、onPick 的 appearance/clipboardText、畸形 candidate、serialize total、candidates 抛错降级、quoted 忽略、服务缺失/ctx.get 抛错/注册抛错三条失败路径、正常 effect 注册+dispose。
- `spike-loader-smoke.mjs` 用最小桩执行 `spike-bundle/client.js`：验证 loader 形态、`ctx.inject(['inputTriggers'])` 路径、`registerSource` 调用一次、candidates（fetch 404→本地 fallback）、onPick、serialize、quoted。
- 这些只是离线逻辑证据，**不证明真实 DSH 可用**（见 §6）。

## 4. spike bundle（`spike-bundle/`，未安装）

独立于产品 `dsh-video`：包名/id/行 id 均为 `dsh-video-atspike`，零第三方依赖（离线可装）。

| 文件 | 作用 |
|---|---|
| `package.json` | `dsh.manifestVersion:1`；`dsh.bundle.patch`；`dsh.client{platform:'web',immediately:true,inject:[]}`；`exports['./client']` |
| `cordis.patch.yml` | 一行 insert：`id/name: dsh-video-atspike` |
| `index.js` | Host 半：`inject:['connection']`，`connection.fetch.register` 注册 `GET /api/atspike/candidates`，返回片段/素材/场景/区间固定候选（用于验证 plugin client 同源 fetch） |
| `client.js` | 浏览器半：`window.__ModuleLoader__.load({id:'dsh-video-atspike'})`；`inject:[]` + `apply` 内 `ctx.inject(['inputTriggers'], cb)`；注册 `@` source；候选优先 fetch 自己的 Host 路由、失败回退本地固定列表；debug 全局 `window.__DSH_ATSPIKE__`（phase/installed/serviceAvailable/fetchMode/pickCount/serializeCount/lastError） |

`window.__DSH_ATSPIKE__` 是给真机验证用的观测点：Phase 关键值应为 `applyRan:true → serviceAvailable:true → installed:true → phase:'registered'`，`fetchMode:'http'`（Host 路由可用）或 `'fallback'`（路由不可用但 UI 链路仍验证）。

## 5. 真实 DSH spike 计划（需授权；本人未执行）

前提：M0 规则禁止安装/重启；由 Lead 构建一次性 staging 并请示用户授权后执行。安装第 5.2 步属“修改 profile”行为，必须在授权记录里明确。

### 5.1 构建（可离线；不写 profile）

```bash
mkdir -p /tmp/v1-m0/spike-staging/bundle
cp -R experiments/v1-m0/spike/spike-bundle/. /tmp/v1-m0/spike-staging/bundle/
node --check /tmp/v1-m0/spike-staging/bundle/index.js
node --check /tmp/v1-m0/spike-staging/bundle/client.js
node -e "JSON.parse(require('fs').readFileSync('/tmp/v1-m0/spike-staging/bundle/package.json','utf8'))"
```

- 无需 `stage-dev.mjs`（它假设产品 bundle 结构、engine 包与完整性清单）；spike 零依赖，目录即 bundle。
- 产物只放 `/tmp/v1-m0/`（M0 规则：重产物不进仓库）。

### 5.2 安装/启用（Lead 执行，需用户授权）

1. DSH 窗口 → 侧栏 **Plugins → Add plugin** → 填绝对路径 `/tmp/v1-m0/spike-staging/bundle` → **Install** → **Enable now**。
2. 若 Plugins 页显示 `failed/restart-required`：按提示重启 DSH（需授权），不要用 profile `cordis.patch.yml` 手插入（M0 禁止）。
3. 打开任意会话，页面 console 执行 `__DSH_ATSPIKE__` 取观测值；允许有 console warn（fetch 404 fallback / 注册失败都带 code）。

### 5.3 Phase A/B/C（可串行，约 30–45 min）

| Phase | 内容 | 通过标准 |
|---|---|---|
| A | 只验证客户端链路（Host 路由可先不工作） | console 打字 `@` 出现分组「片段/素材/场景/区间」；选中一行插入 chip；发送后用户消息文本含 `@[clip](dshvideo:...)`；刷新页面草稿 chip 恢复 |
| B | 验证插件自己的 Host 路由 | `__DSH_ATSPIKE__.fetchMode === 'http'`；候选来自 Host fixture（可用 `curl` 带浏览器 cookie 复测同一路由观测 200/json） |
| C（可选） | 验证复用产品数据源：client 直接 `fetch('api/dsh-video/request', {method:'POST', body:{method:'project.list',params:{}}})`，用返回的工程列表替换候选 | 返回 `{ok:true,result:{projects,...}}`（`project.list` 是 UI-only，`source:'http'` 允许，见 `host/bridge.js:1350-1353`）；候选显示真实工程名；**不改产品代码** |

补充观测：`pickCount/serializeCount` 是否增长；`lastError` 是否仅在预期降级时出现；浏览器 console 无 `slot entry crashed`。

### 5.4 回滚

1. Plugins 页停用并移除 `dsh-video-atspike`（不触碰 `dsh-video`）；必要时重启 DSH。
2. `rm -rf /tmp/v1-m0/spike-staging`（移除后 profile 若仍引用会显示 failed；先移除再加清理顺序）。
3. 若安装导致页面异常：移除 bundle 后刷新页面即可恢复；本 spike 无 Host 持久化写入、无 session 事件变更。

## 6. 必须真机验证（通过/不通过直接决定大版本方案）

| # | 待验证假设 | 验证方法 | 通过标准 | 失败时的降级 |
|---|---|---|---|---|
| 1 | 第三方 client module 能拿到 `inputTriggers` | `__DSH_ATSPIKE__.serviceAvailable` + phase | `true` / `'registered'` | 退化为“复制引用文本”按钮，不做原生 @ 菜单 |
| 2 | `registerSource` 接受第三方 source（无同名冲突/激活时序问题） | phase + console | `installed:true`，无 `AT_SOURCE_REGISTER_FAILED` | 换更独特 name、或改用改写官方 `@file` 路径方案 |
| 3 | 菜单/分组/关键字过滤渲染正常 | 手输 `@`、`@开`、`@b` | 出现预期分组和行，图标不崩 | 去掉 section/icon 极简化 |
| 4 | chip 插入 + 提交序列化 | 发送后看用户消息 | 文本为 `@[kind](dshvideo:...)` | 改 serialize 输出为更简单 `@clip/...` |
| 5 | draft schema 接受 chip（刷新恢复） | 插入 chip 不发送 → F5 → 看草稿 | chip 原样恢复（appearance file/folder） | 查 appearance/clipboardText 是否越界；必要时 reduction 为纯文本 |
| 6 | 插件自己 Host 路由可被 client 同源 fetch | `fetchMode==='http'` | 是 | 改用产品 Host 路由（Phase C） |
| 7 | 停用插件后带 chip 草稿行为 | 停用后尝试发送 | 记录真实表现（预期：提交失败+草稿回滚） | 写进产品限制/提供“转换为纯文本”动作 |
| 8 | 与官方 `@file/@session` 共存 | 输入 `@` 看是否混合分组；输入 `@"` 看是否只出文件 | 不抢占、不报错 | 调整 order/showGroupTitle；quoted 模式直接返回空（已实现） |

## 7. 若 spike 通过，产品集成路线（不属 M0 实施）

1. `client.js`：`inject` 增加 `'inputTriggers'`（可选服务，失败不阻塞 panel）；在 `apply` 内 `installAtSource`；候选 fetch 加到现有 `api/dsh-video/request` dispatcher（新增只读 method，如 `reference.candidates`）。
2. `host/bridge.js`：新增只读 `reference.candidates`（片段/素材/场景/区间查询），走现有 allowlist/信任边界；Tool 侧不直接复用 `project.list`（UI-only），模型解析由 system prompt + Tool method（如 `reference.describe`）承担。
3. 素材库页面（需求 3）与 @ 候选共用同一 Host 查询；前端页面沿用现有 `sidebar.panellist + main` slot 与主题 token。
4. 限制/文档：停用插件后带 chip 草稿的处置、模型侧 quirk（自定义 scheme 需 prompt 说明）、`appearance` 仅三种的视觉约束。

## 8. 风险与未验证

风险：
1. **内部 API 漂移（最高）**：`ctx.inputTriggers` 非官方插件文档承诺面；DSH nightly 通道近期已从 0.2.0-rc.2 → 0.2.1-rc.2（4 天），asar 行号会随之漂移。
2. **chip 草稿兼容**：`appearance`/`clipboardText` 任一不一致会静默丢草稿（readConversationDraft catch 为空）；大版本需在升级回归里固定“插入 chip→刷新→恢复”用例。
3. **停用/卸载后的 chip**：owner 缺失导致含 chip 草稿无法发送，需产品级兜底（如“引用失效”提示 + 转纯文本）。
4. **与官方 source 共存**：同一 `@` 下分组排序、`quoted` 语义、菜单高度有限（本适配层已做 quoted 空返回 + 限量 8 行）。
5. **安装风险**：spike bundle 的 Host 半在 DSH 进程内执行（插件安装即授权）；本 bundle 仅注册只读 GET 路由、无持久化/无 session 写入，回滚成本低。
6. **产品数据源边界**：`project.list` 被标为 UI-only（`host/bridge.js:1348-1353` 对 `source:'tool'` 拒绝），因此模型侧能力必须新增专用 method，不能靠 @ 候选查 UI-only 数据。
7. **label 安全化**：工程名/片段名可能含引号/控制字符/超长；`sanitizeLabel` 已处理，但产品需确认 chip 文本与显示 label 的差异可接受。

未验证（本任务明确不做的）：
- 真实 DSH 上第三方 client module 的 `inputTriggers` 可用性（Phase A 才能回答）。
- 真实 draft schema 对自定义 source chip 的接受度（Phase A 的刷新用例）。
- 插件 Host 路由在插件 client 页的 fetch 鉴权表现（Phase B）。
- `ctx.inject` 在 client root context 的精确语义（离线桩能过，真机待验）。
- DSH 升级后这些 asar 行号/接口是否漂移（每升级必须重跑本 spike）。

## 9. 文件清单

- `experiments/v1-m0/spike/README.md`（本文件）
- `experiments/v1-m0/spike/client-adapters.reference.mjs`（适配层草案：source/候选/降级/total serialize）
- `experiments/v1-m0/spike/adapter-smoke.mjs`（离线 smoke，14 断言通过）
- `experiments/v1-m0/spike/spike-loader-smoke.mjs`（client bundle loader 形态 smoke，5 断言通过）
- `experiments/v1-m0/spike/spike-bundle/{package.json,cordis.patch.yml,index.js,client.js}`（可安装 spike，未安装）

---

## 10. 真实 DSH autoplay 策略（只读复核，2026-10-21 追加）

来源与方式（全部只读，未安装/未重启/未改代码）：
1. `/tmp/dsh-asar` 解包（`app.asar` 8 字节 pickle header + JSON 目录 + offset 取文件）；
2. 整包字节扫描：18,312 个文件 / 398,938,647 字节，搜索 `autoplay`、`appendSwitch`、`commandLine`、`mute`、`audio-output`、`audio_output`；
3. `/Applications/DeepSeek Harness.app/Contents/Frameworks/Electron Framework.framework/Versions/A/{Resources/Info.plist,Electron Framework}` 读取版本与 UA 字面量；
4. `electron@44.7.0` npm tarball 下载到 `/tmp`（未安装），只解出 `package/electron.d.ts` 核对官方 JSDoc 默认值。

### 10.1 版本纠正与事实

| 事实 | 值 | 证据 |
|---|---|---|
| Electron 版本 | **44.7.0** | `Electron Framework.framework/Versions/A/Resources/Info.plist` `CFBundleVersion = 44.7.0`（PlistBuddy 实际读取） |
| Chromium 版本 | **152.0.7977.130**（非 155） | Framework 二进制内 UA 字面量 `Chrome/152.0.7977.130`（grep -a 实际读取） |
| 桌面 GUI 载体 | Electron 主窗口加载自定义协议 `dsh-app://app/`（dist 静态资源 + 其余请求转发 Host） | `lib/main.js:7010`（`SCHEME="dsh-app"`）、`:11936`（createWindow）、`:12890`（mainWindow）、`:12407-12413`（protocol.handle）、`:12941`（`navigateMain(applicationUrl)`） |
| 另一载体 | 外部浏览器可打开 Host URL（`http://127.0.0.1:<port>`；desktop-host `--port 0` 随机端口） | `dsh-desktop-host/lib/index.js:236-240,343`；本会话 `DSH_WEB_URL=http://127.0.0.1:61275` |
| App 是否设置 autoplay 策略 | **否**：`lib/main.js` 无任何 `autoplay`/`autoplayPolicy`/`appendSwitch`/`commandLine` 调用；`dsh-desktop-host/lib/{index.js,cli.js}` 同样为零 | 整包扫描：`lib/main.js` 中 `autoplay*` 0 次、`appendSwitch` 0 次；`audio-output`/`audio_output` 全包 0 次 |
| Info.plist 启动开关 | 无 `ElectronCommandLine`/autoplay 相关键 | `plutil -p Contents/Info.plist`（仅 CFBundle/AsarIntegrity/min TLS 等） |
| 5 处 webPreferences 均未显式设 `autoplayPolicy` | 见 10.2 | `lib/main.js:6842,8613,10157,11555,11961`；`grep -c autoplay lib/main.js = 0` |
| 无 `Permissions-Policy` 响应头设置 | Host webserver 与 Electron main 均未设置 | `grep -rin 'permissions-policy' lib/main.js dsh-host-webserver/lib/index.js` = 0 命中 |
| `autoplay` 关键字所在文件 | 全部是 vendor 库：右侧文档预览内嵌 DOMPurify（`dsh-client-ui-sidebar-documentpreview/lib/client.js`）、pdf.js（`client.pdf.js`）、inspector devtools bundle、domino 解析器；**无 DSH 自有媒体播放/自动播放代码** | 整包扫描命中清单；与 M0-06 结论（聊天无音频播放器）一致 |

### 10.2 所有 webPreferences 清单（均无 autoplayPolicy）

| # | 行号 | 窗口/视图 | 用途 | webPreferences 关键项 |
|---|---|---|---|---|
| 1 | `lib/main.js:6842` | `WebContentsView`（唯一一处，非窗口） | DesktopPlatformView：平台账号页 | `session, preload, sandbox:true, contextIsolation:true, nodeIntegration:false, webSecurity:true` |
| 2 | `lib/main.js:8613` | `BrowserWindow` | Welcome 窗口（`loadFile renderer/welcome.html`，:8698） | `preload, nodeIntegration:false, contextIsolation:true, sandbox:true, webSecurity:true` |
| 3 | `lib/main.js:10157` | `BrowserWindow` | 平台账号 policy 登录窗口（`loadURL(origin)`，:10230） | `session, nodeIntegration:false, contextIsolation:true, sandbox:true, webSecurity:true, webviewTag:false, devTools:true` |
| 4 | `lib/main.js:11555` | `BrowserWindow` | 透明模态/overlay 子窗口 | `preload, contextIsolation:true, sandbox:true, nodeIntegration:false, webSecurity:true` |
| 5 | `lib/main.js:11961` | `BrowserWindow`（`createWindow`） | **主应用窗口**（默认会话 GUI，载入 `dsh-app://app/`；primary 时 `webviewTag:true`） | `preload, nodeIntegration:false, contextIsolation:true, sandbox:true, webSecurity:true, webviewTag:primary, devTools:true` |

→ 由于全部未设 `autoplayPolicy`，行为取决于 Electron 44.7.0 的 `autoplayPolicy` 默认值。

### 10.3 Electron 44.7.0 的默认值（官方 typings，只读核对）

`/tmp/electron-pkg/package/electron.d.ts:19522-19527`（tarball `electron-44.7.0.tgz` 从 npm registry 下载，仅解出 typings）：

```text
Autoplay policy to apply to content in the window, can be
`no-user-gesture-required`, `user-gesture-required`,
`document-user-activation-required`. Defaults to `no-user-gesture-required`.
```

→ Electron 桌面主窗口默认 **`no-user-gesture-required`**（无需用户手势即可自动播放，包括有声音的媒体）。

### 10.4 结论：三种载体的预期行为

| 载体 / 场景 | 静态结论 | 依据 | 置信度 |
|---|---|---|---|
| Electron 主窗口（`dsh-app://app/`，用户实际看到的 DSH 面板）内 `<audio>`/`new Audio()` **unmuted autoplay** | **预计允许，无需手势** | Electron 44.7.0 默认 `no-user-gesture-required` + App 未覆盖 + 主文档无 Permissions-Policy 限制 | 高（静态）；仍需真机确认 |
| Electron 主窗口内 **sandbox iframe**（opaque origin，`sandbox="allow-scripts"`；产品画布预览现状 `client.js:4123`）内 unmuted autoplay | **预计被拒或不可保证**：`autoplay` 是 Permissions Policy 受控特性，默认 allowlist 为 `self`；sandbox 无 `allow-same-origin` 时 origin 为 opaque，不匹配 `self` → 该 frame 的 autoplay 特性默认关闭 | Permissions Policy 语义（Chromium 152）；本机无 `Permissions-Policy` 响应头覆盖 → 用默认 allowlist | 中；**必须真机 spike 验证** |
| 外部浏览器打开 Host URL（`http://127.0.0.1:<port>`）内 unmuted autoplay | **预计被拒**（需用户手势/站点互动）；Chrome 默认 `document-user-activation-required`，Safari 更严；muted autoplay 通常允许 | 浏览器默认策略（与 Electron 默认不同）；DSH 未做任何覆盖 | 高（浏览器默认），具体浏览器版本仍需真机确认 |
| 任一载体 **muted autoplay** | 基本允许 | Chromium muted autoplay 不受用户手势限制 | 高 |
| DSH 聊天/文档预览里的音频附件自动播放 | 不适用：DSH 无音频播放器（仅通用文件卡，见 M0-06 §1/能力矩阵 #7） | `dsh-attachment`/`dsh-client-ui-attachment` asar 证据 | 高 |

### 10.5 建议（衔接 M0-03 预览实验与 V1 音频播放）

1. **不要把"自动播放有声媒体"做成硬依赖**：插件面板播放统一走"用户手势触发 `play()`"（点击播放器/场景）；muted 循环预览可直接 autoplay。
2. **sandbox iframe 内的媒体**：若必须自动播放，由插件自建 iframe 时加 `allow="autoplay"`（插件控制该 iframe 标记；不是改宿主 DOM），或改为主文档 `<audio>` + 画面用 iframe；否则默认假设被拒。
3. M0-03 必须补的最小真机用例：①Electron 主窗口 unmuted 自动播放；②现有 sandbox 预览 iframe 内 unmuted/muted `play()`；③iframe 加 `allow="autoplay"` 后对比；④外部浏览器 unmuted/muted；⑤蓝牙/外接输出设备切换（未测）；⑥页面无 `Permissions-Policy` 响应头时 iframe 行为是否与 Chromium 语义一致。
4. 本节的"预计"结论来自静态源码 + 官方 typings，**未在本机运行验证**；sandbox iframe、外部浏览器与真实音频输出设备三项明确写 **需真机 spike 验证**。


---

## 11. 真实 DSH 首次发送发现（2026-10-21，Phase A 补充）

用户在真实 DSH 中插入 chip 并发送后，**用户消息气泡显示为 `c-01)` / `a-bgm)` 而不是有意义引用**（截图存 `artifacts/v1/evidence/m0-06-atspike-real-dsh.webp`）。

**根因**：本 spike 原先把 `codec.serialize(ref)` 输出为 markdown-link 形态 `@[clip](dshvideo:clip/spike-demo/c-01)`。宿主 `ui-reference` 注册的 `@file` userText 规则会用 `/(?<!\S)(@"[^"\n]+"|@[^\s]+)/gu` 匹配**任何以 `@` 开头、不含空白的 token**，把整段当成文件路径；chip label 取路径最后一段 → `c-01)`、`a-bgm)`。这不是产品 bug，是「自定义 mention 文本与宿主 @file 语法冲突」。

**修复（spike v2，已改文件）**：
- `codec.serialize` 改为行内代码包裹的稳定 token：`` `@dshvideo:clip/<project>/<id>` ``；反引号在 `@` 前使 `@file` 规则不匹配，模型仍能读到完整 token。
- `client-adapters.reference.mjs` 的 `modelMentionFor/fallbackModelText` 同步修正，并加注释。
- `window.__DSH_ATSPIKE__.lastSerializedText` 可用于 console 核对实际序列化结果。

**产品（M5）正确做法（已写入 V1.0-PLAN M5-02 / DECISIONS D039）**：
1. 序列化文本必须**避免**与宿主 `@file` 语法冲突（优先行内代码 token，或其它不含裸 `@token` 的稳定形式）。
2. 若要给用户显示真正的「片段 chip」，需注册 `ctx.uiConversation.userText` 规则 + 自定义 chip 渲染（与官方 `@file` 同机制），而不是依赖宿主把 `@...` 当文件引用。
3. 模型侧仍由 system prompt + `timeline.resolve` 解析 token；不要依赖用户可见文本。

**复测**：spike staging 已更新为 v2（`/tmp/v1-m0/spike-staging/bundle`）。若需真机复测：DSH 重启（或停用→启用）后重新插入 chip 发送，预期用户消息显示行内代码 token（不再出现 `c-01)`）。不强制；M5 用产品候选 staging 复验即可。
