# M0-04 大文件读取 / 快照 / 路由管线实测与原型

日期：2026-10-21（Asia/Shanghai）· 任务卡：`docs/tasks/V1-M0-validation.md` M0-04
工作树：`v1-m0-validation`（base `1aabd6e`）· 性质：**只读产品代码 + 一次性实验脚本**，未改产品代码、未安装、未 commit。
依据：`../v1-plan/docs/research/2026-10-21-timeline-architecture-research.md` §5.4（媒体资产路由/Range/hardlink/读取模型）、`2026-10-21-video-plugin-architecture-audit.md` §2/§4。

## 结论先行（TL;DR）

1. **现状不可用于 v1 媒体**：1 GiB 声明文件经 `Projects.read()` 后进程峰值 **≈1.07 GiB**（readFile 全量 + sha256）；`Projects.snapshot()` **≈2.09 GiB**（代码里 read() **两次**）；`Previews.create()` **≈2.09 GiB**（内存写盘后整文件回读 + 两次 sha256）。2 GiB 素材直接翻倍；4–8 GiB 4K 素材会 OOM（本机总内存 24 GiB，实验机 load 高时 2 GiB 峰值已明显挤压）。
2. **替代方案全部成立且内存低一个量级**：流式 sha256 **127–163 MiB / 1.17–1.64 s**；hardlink 快照 **link 本身 0.75–3.7 ms**（+ 一次流式 hash，合计 **127–167 MiB**）；v2 读取模型（manifest + stat + 信任 sha）**1 ms / 47 MiB**；HTTP Range 流式路由 **HEAD/206/416 全部正确，1 GiB 全量流式下载服务端峰值仅 135–151 MiB**。
3. **现状 Host 路由的每请求全量读取被实锤**：模拟现有 `serveFileHttp`（readFile + sha256 每请求）在 1 GiB 文件下 HEAD 峰值 **1.16–1.18 GiB**、耗时 0.8–1.0 s；第二次请求后常驻进程峰值升到 **2.16–2.20 GiB**（两个 1 GiB Buffer 未回收）——必须改成「注册时流式校验一次 + 请求时 createReadStream + Range」。
4. **hardlink 是导出/快照首选，但有前提**：同盘 hardlink 零拷贝；跨盘 **EXDEV 实测**（hdiutil 挂载 HFS+ 镜像）→ 必须 fallback `copyFile`（1 GiB 约 1.07–1.77 s，但峰值仅 **47.8 MiB**，可接受）。**hardlink 只在资产不可变/内容寻址时才是「快照」**：若源文件原地改写，job 快照会跟着变，必须保证资产只增不改、替换走 rename。
5. **APFS 没有观察到 clone 红利**：`fs.copyFile` 1 GiB 约 0.91–1.77 s、字节级真实复制（不是 COW 瞬时克隆），不能把「APFS 会克隆」当优化假设。
6. 建议按 timeline §5.4 原样落地，M1 必做「read() 只 stat + 流式 hash 一次 + preview 快照只含入口/overlay + Host media Range 路由」四项；M2 再做 proxy/thumb/waveform 派生。

## 环境与方法

| 项 | 值 |
|---|---|
| Host | Apple M3 / macOS（Darwin arm64）/ 24 GiB RAM / APFS 单可写卷 `/dev/disk3s5`（`/tmp` 与仓库同卷） |
| Node | `/opt/homebrew/opt/node@24/bin/node` v24.14.0 |
| ffmpeg/ffprobe | `/opt/homebrew/bin/`（8.0.1；本实验未用，媒体语义由 M0-01/02/03 负责） |
| 测试文件 | `/tmp/v1-m0/pipeline/large-1g.bin`，1 GiB（`0x49bc20df15e4…` 为 sha256），测完删除 |
| 测量 | 每个场景独立 Node 子进程；`/usr/bin/time -l` 取 `maximum resident set size`（内核峰值） + 子进程内 `process.resourceUsage().maxRSS` 交叉验证；`process.memoryUsage()` 5 ms 采样只用于曲线 |
| 负载 | 共享实验机，其它 M0 实验/渲染并发：三次完整运行的 loadavg 分别为 `[45.6, 26.7, 17.9]`；**时间数字抖动大（2–15×），内存峰值稳定可复现**，因此表中时间给区间、内存给中位/区间 |
| 缓存 | fixture 刚写入即测，OS page cache 为 warm；cold cache 需要 sudo purge，**未测** |

### 复现命令

```sh
cd experiments/v1-m0/pipeline
/opt/homebrew/opt/node@24/bin/node scripts/run-all.mjs --keep-fixture --tag=run-a   # 首次会自动 dd 1 GiB fixture
/opt/homebrew/opt/node@24/bin/node scripts/run-all.mjs --keep-fixture --tag=run-b
# 结果：results-run-a.json / results-run-b.json / results-run-c.json；表格同时打印到 stdout
# 清理：rm -rf /tmp/v1-m0/pipeline
```

脚本：`scripts/run-all.mjs`（编排 + `/usr/bin/time -l` 解析 + results.json）、`bench-existing-read.mjs`、`bench-existing-snapshot.mjs`（snapshot/preview 两个场景）、`bench-stream-hash.mjs`、`bench-hardlink.mjs`、`bench-copy.mjs`（kernel/readfile/stream 各自独立进程）、`bench-v2-read-model.mjs`、`bench-cross-volume.mjs`（hdiutil 真跨卷）、`range-server.mjs` + `range-client.mjs`、`lib.mjs`。

## 1. 现有读取/快照模型实测

对应 alpha.11 staging 源码（与仓库同文件）：`projects.mjs:357-431`（`read()`：对每个声明文件 `readFile` 进内存 Map + 每文件 sha256 + revision 哈希）、`projects.mjs:994-1027`（`snapshot()`：**先 `read()`，再 `read()` 一次比对 revision**，然后从第一次的内存 Map 写盘）、`previews.mjs:89-187`（`create()`：从内存 `writeFile` 全部文件 → 逐个 `readFile` 回读 + 2× sha256 + `Buffer.equals`）。

| 场景（1 GiB 单文件） | 耗时（3 次运行，负载相关） | 进程峰值 RSS（内核，稳定） | 内存放大 | 说明 |
|---|---:|---:|---:|---|
| `Projects.read()` = readFile + sha256 + revision | 1.04 / 1.88 / 1.90 s | **1066.9–1073.3 MiB** | ≈1.0× 文件 | 全量字节常驻；Map 生命周期内不释放 |
| `Projects.snapshot()`（**双 read** + 写盘） | 3.54 / 3.78 / 6.45 s | **2076–2098 MiB** | ≈2.0× 文件 | 两个 1 GiB Buffer 同时存活（第一份还持有） |
| `Previews.create()`（已 read 后：写盘+回读+2 次 hash） | 5.37 / 5.70 / 6.48 s | **2084–2092 MiB** | ≈2.0× 文件 | 回读又分配一份 1 GiB |
| Host `serveFileHttp` 现状（每请求 readFile + sha256；模拟） | HEAD 0.82–1.03 s；第 2 次 Range 请求 1.08–2.25 s | **1162–1177 MiB → 第 2 次后 2163–2199 MiB** | 1×→2× 且**不回落** | GC 未触发时长驻进程 RSS 只增不减；每次请求都重算 1 GiB |

推论：内存代价 ≈ 文件大小 × 读取层数。当前模型对 1 GiB 已经 2 GiB 峰值；v1 的目标素材（长视频 1–10 GiB）在 `read()`/`snapshot()`/preview 回读任一层都会 OOM 或把机器拖入 swap。**"先提高限制"不是选项，必须换读取模型。**

## 2. 替代方案原型实测

| 方案 | 做法 | 耗时（负载相关） | 进程峰值 RSS | 结论 |
|---|---|---:|---:|---|
| **流式 sha256** | `createReadStream` + `createHash`（highWaterMark 1 MiB） | 1.17 / 1.24 / 1.64 s | **138–163 MiB** | ✅ 完整性校验基元；比 readFile+hash 省 ≈6.5× 内存 |
| **hardlink 快照** | `fs.link(src, dst)` + 一次流式 hash | hash 1.13–2.46 s + **link 0.75–3.7 ms** | **127–167 MiB** | ✅ 同盘零字节复制；`same inode=true`、`nlink=2` |
| hardlink EXDEV fallback | 捕获 `EXDEV/EPERM/EACCES/ENOTSUP` → `copyFile` | fallback copy 1.07–1.77 s | 47.8 MiB | ✅ 真跨卷（HFS+ dmg）实测 `EXDEV`；fallback 内存低、慢 1–2 s |
| `fs.copyFile`（内核复制） | `copyFile` 1 GiB | 0.91–1.77 s（run-c 隔离 1.26 s） | **47.5–47.9 MiB** | ✅ 内存最省的 copy fallback；**未见 APFS clone 瞬时复制**（≈1 GiB/s 真实写） |
| `readFile`+`writeFile` | 现状 snapshot 写法 | 0.75–2.30 s | **1073–1075 MiB** | ❌ 内存放大 1×；不建议 |
| `createReadStream().pipe(writeStream)` | 流式复制 | 0.70–1.45 s（含高负载抖动） | **145 MiB** | ✅ 需字节复制时的默认选择 |
| **v2 read 模型（stat-only）** | manifest + `stat`（size/mtime/ino）+ 信任 timeline sha | **0.9–1.2 ms** | **46.5–46.9 MiB**（≈基线） | ✅ 打开/检查工程不再读媒体字节 |
| 两遍 `readFile`（现状 snapshot 内核） | 见上 | 3.5–6.5 s | 2076–2098 MiB | ❌ 必须消除的重复读 |

**内存对比一句话**：同一 1 GiB 文件，现状 1.07–2.10 GiB vs 新方案 47–167 MiB → **6.5×–45× 降低**。

## 3. HTTP Range 路由原型（Host media 路由，§5.4.1–4）

`range-server.mjs` 用 `createReadStream` 实现，`/reset-peak` + `/stats` 逐场景归因；所有响应带 `Access-Control-Allow-Origin: *`、`Cross-Origin-Resource-Policy: cross-origin`、`Accept-Ranges: bytes`、`Cache-Control: no-store`。

| 请求 | 状态 | 关键响应头 | 耗时（3 次中位） | 服务端峰值 RSS |
|---|---|---:|---:|---:|
| `HEAD /media` | 200 | `content-length=1073741824`, `accept-ranges=bytes` | 5 ms | 55.9 MiB |
| `GET /media` `Range: bytes=0-1048575` | **206** | `content-range: bytes 0-1048575/1073741824` | 8 ms | 56.6 MiB |
| `GET /media` mid-range 1 MiB | **206** | `content-range: bytes 536870912-537919487/…` | 4 ms | 56.6 MiB |
| `GET /media` suffix `bytes=-1048576` | **206** | `content-range: bytes 1072693248-1073741823/…` | 5 ms | 58.8 MiB |
| `GET /media` invalid `bytes=999999999999-` | **416** | `content-range: bytes */1073741824` | 1 ms | 58.8 MiB |
| `GET /media` 全量 1 GiB（流式丢弃） | 200 | `content-length` | 745–834 ms（重载下 12.7 s 离群） | **137.7–151.2 MiB** |
| `/media-naive`（=现状每请求 readFile+hash）`HEAD` | 200 | + `x-sha256` | 815–1032 ms | **1162–1177 MiB** |
| `/media-naive` `GET Range 0-1MiB`（现状模型） | 206 | + `x-sha256` | 1079–2254 ms | **2163–2199 MiB**（两个 Buffer 累计） |

结论：协议层（206 + `Content-Range` + `Accept-Ranges` + HEAD + 416 + CORS/CORP）**全部按预期工作**，且流式实现的服务端内存与文件大小无关（1 GiB 峰值 ≈150 MiB，主要是 Node/http 缓冲）。同一份数据用现状模型则每请求 1.1–2.2 GiB、0.8–2.3 s。**Host `snapshot.js` 的 `serveFileHttp`（readFile 全量 + 每请求 sha256 校验）必须替换成该原型。**

> 说明：`/media-naive` 的第二次请求峰值 2.2 GiB 是"前一个 1 GiB Buffer 未被 GC + 新 Buffer"的实测结果，正是长驻 worker/长驻 Host 进程的风险形态；TTL 到期删除文件不会让 RSS 回落，只有进程重启。

## 4. 对 v1 的改造结论（对应 timeline §5.4 / 风险 R3）

1. **`Projects.read()` v2（M1 必做）**：媒体资产不再 `readFile`；改为读 manifest/timeline + `stat`（size/mtime/ino）+ 信任 timeline 中记录的 sha；仅在**导入时/首次打开/渲染前**流式校验一次。实测：stat-only 0.9–1.2 ms / 47 MiB（vs 1.07 GiB）。
2. **`Previews.create()` / preview 快照**：媒体**不进** revision 快照复制；快照只含生成的入口 HTML + 小 overlay（保留现有 65 文件/128 MiB 上限用于小文件）。若渲染 job 需要媒体文件，用 hardlink 引用（同盘）而不是复制；preview 不再回读 GB 文件做 sha。
3. **Host media 路由（M1 必做）**：工程级稳定 asset 路由（`…/media/<projectId>/<sha8>.<ext>` 或 capability 路径），`createReadStream` + Range/206/HEAD/416，注册/导入时**一次性**流式 sha256 校验（之后请求不再 hash），`ETag`/`Cache-Control` 用 sha，工程关闭/TTL 注销；CSP 由 `media-src 'none'` 改为 `media-src 'self'`（`snapshot.js:376` 现状），补 ACAO/CORP。**不要**沿用现状每请求 readFile+hash。
4. **渲染 job 快照（`Projects.snapshot()`）**：去掉重复 `read()`；小文件（HTML/overlay）正常写盘，媒体用 hardlink + 同盘检测；跨盘（EXDEV）fallback `copyFile`（实测 1 GiB ≈1.1–1.8 s、47 MiB 内存，可接受；Redis/Windows 跨盘同此路径）。
5. **完整性策略**：sha256 只在"资产写入/注册"时计算一次；资产目录只增不改（内容寻址 `assets/<sha>…`，替换=rename 新文件），这样 hardlink 快照天然不可变；若要原地改文件，必须先解锁 hardlink 方案（改成 copy 或 rename-replace）。
6. **M2 建议**：导入后异步生成 `proxies/<sha>.mp4`（720p）、`thumbs/<sha>.jpg`、`waveforms/<sha>.json`，均可重建、不进 revision；预览优先 proxy，导出用原文件（hardlink 进 job 快照）。
7. **测试门禁（M1）**：`read()` 不 OOM（1 GB 素材 + 峰值断言）；Range 206/HEAD/416/Content-Range；跨盘 EXDEV fallback；hardlink 快照后源文件不可变（内容寻址）；1 GB 素材 preview 打开时间与内存；现场 worker 连续 3 次快照后 RSS 不涨。

## 5. 风险与边界

| 风险 | 证据/说明 | 缓解 |
|---|---|---|
| hardlink 依赖"同文件系统 + 资产不可变" | 真跨卷 `EXDEV` 已实测；`fs.link` 只有同盘 0.75–3.7 ms，跨盘必失败 | 注册时同盘检测 `dev`；EXDEV/EPERM/ENOTSUP → `copyFile` fallback；资产内容寻址、只增不改 |
| Windows | 未在 Windows 实测（本机 macOS）；NTFS 同卷支持 hardlink，跨盘/网络盘会 `EXDEV`/`EPERM`；FAT/exFAT 不支持 hardlink | 沿用同一条「try link → fallback copy」分支；M1 在 Windows CI/实机补一条用例 |
| 每请求 hash 的历史包袱 | `snapshot.js:282-297` 现在逐请求校验 sha256；1 GB 素材不可行 | 一次性校验 + 内容寻址 + ETag(sha)；若需热替换则先 unregister 再注册新 sha |
| APFS clone 假设 | `copyFile` 1 GiB ≈0.9–1.8 s，未见瞬时克隆 | 不依赖 COW；copy 路径按真实 1 GiB/s 量级估时 |
| 冷缓存未测 | 无法 `purge`（需 sudo）；fixture 刚写入即测 | M1 用真实用户素材评估首帧/首播；生产用 proxy 降低首次读放大 |
| 共享机负载导致时间抖动 | loadavg 17–46，range 全量下载 0.75 s vs 12.7 s 离群 | 时间数字只作量级参考；**内存峰值是稳定判据**；M1 基准在独占时复测 |
| 单客户端吞吐 | 本机 Node HTTP 服务器；未测多浏览器并发/HTTP keep-alive 复用 | 预览只有 1 个 iframe；M2 若多标签再评估 |
| `copyFile` 跨 HFS+ 镜像 | 1 GiB 到 HFS+ dmg 1.07–1.77 s（比 APFS 慢 0–70%） | fallback 只在跨盘时出现，属可接受一次性成本 |

## 6. 未测 / 证据

- **未测**：cold page cache（需 sudo purge）；Windows/FAT/exFAT hardlink；2–8 GiB 素材（按内存线性放大推断，未实测 OOM）；多进程并发读同一媒体；Chrome/iframe 内 `<video>` 对 Range 的实际请求模式（属 M0-03）；APFS clone 机制未从系统调用层面确认（仅按时间判断非 clone）。
- 原始产物：`/tmp/v1-m0/pipeline/large-1g.bin`（1 GiB，已按任务要求删除）；跨卷 dmg 由脚本自动创建/卸载/删除；仓库只保留本 README、`scripts/*` 与 `results-run-{a,b,c}.json`（小体积证据）。
- 结果文件：`results-run-a.json`（loadavg 45.6）、`results-run-b.json`（26.7）、`results-run-c.json`（17.9，含 copy 三变体隔离测量）。表中"3 次运行"即来自这三份。
