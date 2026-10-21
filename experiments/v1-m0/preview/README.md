# M0-03 预览链路验证：sandbox iframe 内的媒体 / Range / CSP / 自动播放

日期：2026-10-21（Asia/Shanghai）。状态：**已完成（17/17 场景 pass）**。
任务卡：[V1-M0-validation](../../../../docs/tasks/V1-M0-validation.md) M0-03。写作用域：`experiments/v1-m0/preview/`；不改产品代码、不安装、不 commit。

## TL;DR

1. **sandbox iframe（`sandbox="allow-scripts"`，无 `allow-same-origin`）内 `<video>` 完整可用**：真 Chrome 155 加载 30s/1280×720 H.264 MP4，`readyState=4`、`duration=30`、muted 播放正常、seek 2/10/20s 精度 ≤0.002s；`<audio>` 也能加载（`readyState=4`），但见第 3 条。
2. **Range 必须实现，且必须支持尾部区间**：Chrome 先发 `Range: bytes=0-`，再发 `bytes=10321920-` 取 MP4 尾部（moov），seek 时再发新区间（`bytes=3407872-`）；服务器 206 + `Content-Range` + `Accept-Ranges` 正常，HEAD 200/206、非法 range 416 均正确。无 Range 的服务器对 10 MB 文件仍能播+seek（退回 200 全量），但大文件会退化。
3. **有声播放必须一次用户手势（严格策略下）**：任何 unmuted `play()`（脚本自启、`postMessage` 触发、`allow="autoplay"` 委托）都被 `NotAllowedError` 拒绝；muted `<video>` 自动播放允许；**muted `<audio>` 也被拒**（Chrome 的静音豁免只对 video 生效）。muted 自动播放后直接 `unmute` 会**暂停**（`paused=true`），必须再 `play()`。在 iframe 内点一下（可信手势），随后 `postMessage` 触发 `play()` 成功。**父页面的点击不能替代 iframe 内手势**（S10：父页面 `activation.isActive=true`，iframe 内 `play()` 仍被拒，child `activation.isActive=false`）；父页面 `<audio>`/WebAudio 同样要父页面手势。
4. **CSP `media-src` 在同源媒体下不构成障碍**：`absent` / `'self'` / `*` / 显式 origin / `default-src 'self'` 五种策略下，sandbox 内 `<video>` 均正常加载+播放，无 CSP 违规。注意这是「媒体与快照同源」的结论；跨端口/跨源资源仍建议显式 origin（现有 `host/snapshot.js` 就是这么写的）。
5. **最可能的真实路径**：DSH 是 Electron，Electron 的 `autoplayPolicy` 默认是 `no-user-gesture-required`。若是这样，`postMessage`/脚本触发 unmuted 播放直接可用（本 harness 用同 flag 的 Chrome 复现：R0/R1 pass）。**但必须在真实 DSH 里确认 DSH 没有把它改回严格策略**（未验证，见 §7）。
6. **推荐路径**：预览媒体留在 sandbox iframe 内（可行性已证）；宿主若严格策略，则「muted 自动播放 + 预览画面内一次点击开声（点击后 `unmute` 且重新 `play()`）」；父页面 WebAudio/`<audio>` 只作为「宿主 policy 无法放宽且必须有声」时的兜底，且都要手势。
7. 方法学坑（影响所有后续媒体实验）：**Puppeteer `page.evaluate` 内部用 `userGesture:true`**，会给页面用户激活、把自动播放测成「能播」。本 harness 所有读取改走 CDP `Runtime.evaluate { userGesture:false }`；只有真实手势测试用 `page.mouse.click`。另：**sandbox 生效时 Chrome 155 的 `location.origin` 仍返回 URL origin**，判断 opaque origin 必须用 `localStorage`/`parent.document` 探测，不能用 `location.origin`。

## 1. 假设与问题

| # | 问题 | 本次回答 |
|---|---|---|
| Q1 | 受控 composition 放进 `sandbox="allow-scripts"`（opaque origin）后，`<video>`/`<audio>` 能否加载、播放、seek？ | 能（视频全能力；音频能加载，播放受自动播放策略约束，见 Q3） |
| Q2 | 跨源 + sandbox 下浏览器是否真的用 HTTP Range？宿主快照路由需要什么 HTTP 契约？ | 真用；需要 200/206/HEAD/416 + `Accept-Ranges` + `Content-Range` |
| Q3 | 自动播放：父页面 `postMessage` 触发 vs 用户手势 vs muted vs 宿主 flag，现象与兜底？ | 严格策略全拒 unmuted；muted video 可；iframe 内手势可；放宽 policy 后可 |
| Q4 | CSP `media-src` 无 / `'self'` / `*` 的影响？ | 同源媒体下三者均可用；生产建议显式 origin + blob: |
| Q5 | 真实 DSH 插件面板里预览媒体+音频的可行路径与兜底？ | iframe 内方案为主；点击开声/宿主 policy 为关键分支；父页面 WebAudio 为兜底（详见 §6） |

## 2. 环境与约束

- 任务卡指定、复用 alpha.11 staging 依赖（**只读**，未安装）：`artifacts/p2-b/staging-alpha11-51b95dc/engine-worker/node_modules/`，`puppeteer-core 25.14.0`。
- Node `/opt/homebrew/opt/node@24/bin/node` v24.14.0；Chrome `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`，实测 `Chrome/155.0.8059.85`。
- 素材：`/tmp/v1-m0/media/clip-30s.mp4`（1280×720@30fps H.264+AAC，30.000s，10,364,222 B）、`bgm-30s.wav`（48 kHz 单声道，2,880,078 B）。
- 不跑真实 DSH；父页面是插件面板的替身（`900×700` 页面，`640×360` sandboxed iframe 舞台）。
- 产物：本文 + `server.mjs` + `run.mjs` + `evidence/m0-03-results.json`（约 45 KB，逐场景原始观察与请求日志）。无重产物、无截图。

## 3. Harness

```sh
cd experiments/v1-m0/preview
/opt/homebrew/opt/node@24/bin/node run.mjs --out evidence
# 可选：--chrome <path> --media <dir> --out <dir>
```

- `server.mjs`：loopback 精确路由（只服务白名单 3 个媒体 + 宿主页 + composition），带真实 HTTP Range（206/HEAD/416）、逐请求日志、CSP/auto/allow 三个实验旋钮；`rangeEnabled:false` 可起第二个服务器做「无 Range」对照。
- `run.mjs`：`createRequire` 从 staging node_modules 加载 puppeteer-core；两次 launch 分别带 `--autoplay-policy=document-user-activation-required`（严格，显式）与 `--autoplay-policy=no-user-gesture-required`（放宽，模拟 Electron 默认）；所有读取走 CDP `Runtime.evaluate { userGesture:false }`；`page.mouse.click` 只用于可信手势场景；记录服务器请求日志与 console（CSP 违规）。
- 复现时若 Chrome 版本变化，结论按版本重跑；证据 JSON 里带 `meta`（Node/Chrome/puppeteer/时间）。

## 4. 实测结果

### 4.1 HTTP Range 契约（Node fetch，不经浏览器）

| 请求 | 状态 | Accept-Ranges | Content-Range |
|---|---|---|---|
| `HEAD` 无 Range | 200 | bytes | — |
| `GET` 无 Range | 200（完整 10,364,222 B） | bytes | — |
| `GET Range: bytes=0-1023` | **206** | bytes | `bytes 0-1023/10364222` |
| `GET Range: bytes=10000000-` | **206** | bytes | `bytes 10000000-10364221/10364222` |
| `GET Range: bytes=-1024`（suffix） | **206** | bytes | `bytes 10363198-10364221/10364222` |
| `GET Range: bytes=99999999-` | **416** | bytes | `bytes */10364222` |
| `HEAD Range: bytes=0-1023` | **206** | bytes | `bytes 0-1023/10364222` |

Chrome 侧真实请求（S0 场景，5 次媒体请求，全部 Range）：

```
GET /media/bgm-30s.wav   Range: bytes=0-            → 206  2,880,078 B
GET /media/clip-30s.mp4  Range: bytes=0-            → 206 10,364,222 B
GET /media/bgm-30s.wav   Range: bytes=0-            → 206  2,880,078 B
GET /media/clip-30s.mp4  Range: bytes=10321920-     → 206     42,302 B   ← MP4 尾部 moov
GET /media/clip-30s.mp4  Range: bytes=3407872-      → 206  6,956,350 B   ← seek 触发的新区间
```

结论：**Chrome 会主动用 Range，并且除了 `0-` 还会用「尾部区间」与「seek 点区间」**；快照路由只支持 `bytes=0-` 会在 seek/大文件上退化。`Accept-Ranges: bytes` 是让浏览器走 Range 的前提。

### 4.2 沙箱内媒体基线（S0，严格 autoplay 策略）

| 项 | 实测 |
|---|---|
| sandbox 生效证据 | child `localStorage` 抛 `SecurityError: ... document is sandboxed and lacks the 'allow-same-origin' flag`；`parent.document` 访问抛 SecurityError |
| 注意 | child `location.origin` 仍返回 `http://127.0.0.1:PORT`（**不能用它判断 opaque origin**） |
| `<video>` 加载 | `readyState=4`、`duration=30`、`1280×720`、`error=null`、`currentSrc` 为绝对 URL |
| muted 播放 | `play()` resolved；500ms 后 `paused=false`、`currentTime>0` |
| seek 2s / 10s / 20s | 全部 `seeked`；`currentTime = 2.0004 / 10.0003 / 20.0015`（误差 ≤2ms） |
| `<audio>` 加载 | `readyState=4`、`duration=30` |
| `<audio>` muted 播放 | **被拒** `NotAllowedError`（见 §4.3） |
| pause | `paused=true` |
| 事件序列 | `loadstart→loadedmetadata→loadeddata→canplay→canplaythrough→play→playing→seeking→seeked`（`video:suspend`/`audio:suspend` 也出现，属正常） |

### 4.3 自动播放矩阵（S1/S2/S3/S4/S9 + R0/R1）

| 场景 | 策略 | 触发方式 | 结果 |
|---|---|---|---|
| S9 | 严格 | composition 脚本在 load 时 unmuted `play()` | **拒绝** `NotAllowedError`（"user didn't interact with the document first"），仍暂停 |
| S1 | 严格 | 父页面 `postMessage` → iframe unmuted `play()`，无手势 | **拒绝** `NotAllowedError`，仍暂停 |
| S4 | 严格 | iframe 带 `allow="autoplay"`，父页面 `postMessage` 触发 | **仍拒绝**（permission-policy 委托本身不足以绕过；也无顶栏授权） |
| S3a | 严格 | muted 自动播放（load 时） | **允许**，`paused=false`、`muted=true` |
| S3b | 严格 | muted 播放中直接 `unmute`（无手势） | 调用成功但 **`paused=true`**（播放被暂停） |
| S3c | 严格 | 之后在 iframe 内点击一次，再 `postMessage` → `play()` | **成功**，`paused=false`、`muted=false` |
| S2 | 严格 | 在 iframe 内点击一次，然后 `postMessage` → unmuted `play()` | **成功**，`paused=false`（child 手势生效） |
| S10 | 严格 | 在**父页面**点击一次，然后 `postMessage` → iframe unmuted `play()` | **仍拒绝** `NotAllowedError`；父页 `activation.isActive=true` 但 child `isActive=false` |
| S5 | 严格 | 父页面 `<audio>` unmuted `play()`（无手势） | **拒绝** `NotAllowedError` |
| S5 | 严格 | 父页面 `<audio>` **muted** `play()`（无手势） | **也拒绝** `NotAllowedError` |
| S5 | 严格 | 父页面点击一次后再 unmuted `play()` | 成功 |
| S6 | 严格 | 父页面 `fetch`+`decodeAudioData`（无手势） | 解码成功（1ch/48 kHz/30s），`AudioContext.state=suspended` |
| S6 | 严格 | `AudioContext.resume()` 无手势（3s race） | 超时仍 `suspended`；父页面点击后 `resume()` → `running` |
| R0 | 放宽（Electron 默认） | iframe 脚本 load 时 unmuted 自动播放 | **成功**，`paused=false`、`muted=false` |
| R1 | 放宽 | 父页面 `postMessage` → unmuted `play()`，无手势 | **成功**，`paused=false` |

关键结论：
1. **静音豁免只对 `<video>` 生效**；`<audio>` 即使 muted 也要手势。若要用「独立 audio 元素」做 BGM 预览，在严格策略下拿不到自动播放——BGM 也应作为 `<video>` 的音频轨或等手势后再播。
2. **muted 自动播放 → 直接 unmute 不可行**（会暂停）；正确顺序是「点击 → unmute → play()」。
3. **手势必须发生在 media 所在的 frame（iframe）内**：S2（点 iframe 内）通过；S10（点父页面、父 page activation=true）iframe 内仍 `NotAllowedError`、child `isActive=false`；S5 则是父页面点击后父页面 `<audio>` 通过——两种手势互不通用。
4. **`allow="autoplay"` 不是免死金牌**；严格策略下仍然拒绝。
5. **宿主 policy 是分水岭**：Electron 默认 `no-user-gesture-required`；若 DSH 保持默认，则无手势 unmuted 播放直接成立（R0/R1）。这需要真实 DSH 验证，不能只用 Chrome flag 推断。

### 4.4 CSP `media-src` 矩阵（S7，sandbox 内、同源媒体、muted 播放）

| composition CSP | 媒体加载 | muted 播放 | console CSP 违规 |
|---|---|---|---|
| 无 CSP 头（absent） | ✅ | ✅ | 无 |
| `media-src 'self'` | ✅ | ✅ | 无 |
| `media-src *` | ✅ | ✅ | 无 |
| `media-src <explicit origin> blob:` | ✅ | ✅ | 无 |
| `default-src 'self'`（无显式 media-src，回落） | ✅ | ✅ | 无 |

结论：**同源媒体下，CSP 的 `'self'` 在 sandbox/opaque 文档里仍然匹配（Chrome 155 按文档 URL 的 origin 处理 `'self'`）**，不会像预期那样被拦。这不代表可以省 CSP：媒体若走不同端口/不同 host（或未来加 CDN），`'self'` 就会失败；保持现有 `host/snapshot.js` 的显式 origin + `blob:` 写法更稳（本实验也验证可用）。

### 4.5 无 Range 服务器对照（S8）

| 项 | 实测 |
|---|---|
| Chrome 是否仍发 Range | 是（`bytes=0-`，3 次） |
| 服务器响应 | 全部 200 全量 |
| 10 MB MP4 播放 / seek 5s | 可以，`seeked` 正常 |
| 含义 | 小文件可退化为全量下载；1 GiB 资产（M0-04）会明显退化，Range 是硬需求 |

## 5. 与现有产品代码的关系（只读参考，未改）

- 现有 `host/snapshot.js` 的 public exact 路由已用 `media-src <origin> blob:`、`frame-ancestors 'self'` 与 CSP 头；本实验对应验证：**该 CSP 写法在 sandbox 内可用**，但 `frame-ancestors 'self'` 对 opaque-origin child 不构成额外阻碍（父页面同源加载）。
- 本次明确的新增要求：媒体路由需要 `Accept-Ranges` + 206/HEAD/416（现有 preview spike 的服务器是 `readFile` 全量 200，只适用于小 fixture）；真实 v1 预览路由必须支持尾部区间与 seek 区间。
- 父页面 + iframe 的通信保持 `postMessage`（本 harness 用 `{channel:'m0-parent'|'m0-child'}`）；媒体元素在 child 内，父页面只发命令、不持有 media 对象。

## 6. 推荐路径（给 v1 预览实现）

**A. 默认（推荐）：媒体留在 sandbox iframe 内 + muted 自动播放 + 一次点击开声**
- 快照 HTML 内注入一个极小的「声音已静音 · 点击开启」覆盖层（我们控制注入脚本，不依赖 AI 生成的 composition 结构）；点击发生在 iframe 内 → 拿到手势 → `video.muted=false; await video.play()`。
- **面板层按钮 + `postMessage` 不足以开声**：S10 已实测「父页面点击 → 父 page 有 activation → `postMessage` 让 iframe `play()`」仍被 `NotAllowedError` 拒绝（child `activation.isActive=false`）。因此开声按钮/覆盖层必须渲染在 **iframe 内**（我们注入的 snapshot 覆盖层），点击直接落在 composition 文档里。
- 视频 muted 自动播放让画面立即动起来；声音在用户第一次点预览时开启，符合用户预期，也避开策略。

**B. 若真实 DSH（Electron）的 `autoplayPolicy` 为 `no-user-gesture-required`（默认值）**
- 直接在 iframe 里 unmuted `play()`（脚本或 `postMessage` 均可），无需覆盖层；仍建议保留点击恢复逻辑作为健壮性兜底（用户切后台、系统策略变化、未来 Web 版）。
- 验证方式（未做，需 spike/真实 DSH）：在真实 DSH 的 preview iframe 里读 `navigator.userActivation.isActive` 并用 `video.play()` 看是否 NotAllowedError；或检查 DSH 启动命令是否带 `--autoplay-policy=document-user-activation-required`。

**C. 兜底：父页面 WebAudio（或父页面 `<audio>`）**
- `fetch` 媒体（需要 CORS，服务器已带 `access-control-allow-origin: *`）→ `decodeAudioData` → `AudioContext`；`resume()` 需要父页面手势；`<audio>` 同理。
- 仅在「媒体不能进 iframe」或「需要父页面统一混音/波形」时使用；正常预览不推荐（多一份解码与同步成本）。

**D. 不要做**
- 不要用 `location.origin === 'null'` 判断 sandbox；用 `localStorage` 探测。
- 不要依赖 `allow="autoplay"` 解决严格策略。
- 不要把「父页面点击」当成 iframe 内 medias 的手势来源。
- 不要把独立 `<audio>` 当 BGM 的自动播放方案（严格策略下 muted 也拒）。
- 不要在媒体路由上省 Range（大文件 seek 会退化）。

## 7. 未验证 / 风险

1. **真实 DSH 的 autoplayPolicy 未验证**（最关键）：本实验用 Chrome flag 模拟两档策略；DSH Electron 实际值、DSH 是否设置 `--autoplay-policy`、以及真实 iframe 是否带 `sandbox`/`allow` 都需在 spike staging 或真机上测（任务卡要求真实 DSH 项先请示）。
2. **可听性（audibility）未验证**：puppeteer 默认 `--mute-audio`，headless 无真实声卡；本实验只验证 `play()`/`currentTime`/`paused`/`decode`，没有验证「人耳能听到」。需真机确认音量、系统静音、输出设备。
3. **仅在 Chrome 155 / macOS arm64 / headless(new) 下测得**；headful Chrome、Windows/Linux Electron、Web 宿主可能有差异（尤其 autoplay 与 CSP `'self'` 实现）。Chrome 版本变化需重跑。
4. **只测同源媒体**（媒体与快照同 host/port）。跨端口/跨源（asset 服务器、CDN）的 CSP 与 CORS 行为未测；建议按显式 origin 实现。
5. **编解码只测 H.264/AAC MP4 + WAV**；WebM/VP9/AV1、HEVC、图片序列未测（HyperFrames 渲染输出多为 H.264，风险低但非零）。
6. **MEI（Media Engagement Index）与跨页面手势持久化**未测：本实验每次 launch 全新 profile；真实用户在同一宿主里反复使用后，Chrome/Electron 的自动播放判定可能更宽松（尤其 Web GUI 场景）。
7. **长时播放/内存/掉帧**未测（属 M0-02 渲染基准与本轮后续）；本实验只验证链路可达。
8. **iframe 内 audio 与 video 同步**（同一 composition 内多媒体 seek/暂停）未做严格 A/V 偏移测量，留给 M0-02/M0-07。

## 8. 证据文件

- `evidence/m0-03-results.json`：17 个场景的 `criteria`/`observations`/逐请求 `mediaRequests`/`consoleErrors`，以及 `rangeProbes`、`policies`、`meta`。
- 服务器日志在每次运行内嵌于上述 JSON（`mediaRequests`）；无截图/视频产物。
