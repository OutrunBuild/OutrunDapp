# 真实测试网本地基线

## 交易阶段详情与切签专项

[Observed] 本机 `docs/audit/local-testnet-evidence/desk/`，对照为下节换户构建，非 `main`。Node 26.15.1，Next 16.5.3，4176 无 worker。两侧各重启 3 次，每次测同一英文 Locked 详情的第一、第二个请求。`node docs/audit/local-testnet-evidence/desk/probe.mjs 3` 在空闲 localhost:4198 启动已构建的生产服务；从请求到 fetch 返回响应头计 ms，不是下文的 body 首字节。OBS 记录单调起点、耗时、HTTP 状态（0 表示未拿到响应）及 Graph 操作名或合约选择器，不记录 URL、参数或返回内容。归档采集器从 CJS 改为 ESM 后另跑一次，13,135 / 38 ms，不并入对照。

- [Observed] `before.log` → `after.log`：首次 8,733 / 11,095 / 16,809 → 7,529 / 8,311 / 14,837；第二次 386 / 377 / 1,368 → 52 / 53 / 46。12 次均 200。首次 fetch 次数 17 / 16 / 17 → 15 / 14 / 16，第二次均 1 → 0。仅指插桩观察到的服务端 fetch，不代表全页面无请求。
- [Observed] `lib/data/onchain-source.ts:1481`、`components/verse/verse-page.tsx:577`、`components/verse/verse-trade-desk.tsx:94`：交易阶段不再等待创世统计用的 VersePoolPrices 和 token stats；交易台市值仍由交易台价格、全链供应量及资产 USD 价计算。中英文各两次均见 $14.70 K / $29.40 K / 1.47 B（市值、流动性、总供应）。`tests/unit/data/verse-request-dedupe.test.ts:141` 覆盖四阶段与完整读取隔离。
- [Observed] `after.log:55`–`59`：最慢一次阶段与供应量请求各等 10,002 ms 未获响应；同选择器随后分别用 1,641 / 902 ms 返回 200。两段重叠，不可相加。`before.log:64` 同样出现供应量等待。[Unknown] 不能据此归因下节的 30 秒样本，或推算生产分位数。
- [Observed] `node docs/audit/local-testnet-evidence/clicks.mjs cold,clicks,hit,vault,claim 3`，4175，方法见 B，`before.jsonl` / `after.jsonl` 各 15 次，errors 均为 0。内容可见 p50（ms）：未预取 DAO 1,239 → 70，四签连点 1,429 → 29，已命中 12 → 13，Vault 4,257 → 56，Claim 1,054 → 37。连点 POST 数 2/2/2 → 3/4/4，快速完成时中间选择也会实际发出；不声称请求总数下降。
- [Observed] `node docs/audit/local-testnet-evidence/desk/held.mjs clicks 2`：人为扣住 POL 响应 1,500 ms，DAO 到最后点击后 1,379 / 1,360 ms 才发，内容可见 5,399 / 1,373 ms。`components/verse/verse-tabs.tsx:290` 的合并策略和 Next `node_modules/next/dist/docs/app/guides/server-actions.md:28` 的单客户端队列仍在，快路径不能代表阻塞已消除。

### 详情冷请求第二轮：提前启动可判定读数

[Observed] 同一 `probe.mjs`、同一 Verse、每组 3 次独立重启（`desk/cold2-before.log` 为页面投影构建、`cold2-extras.log` 为交易附加读提前构建、`cold2-final.log` 为最终构建）。首次请求 12,683 / 5,842 / 6,847 → 9,923 / 11,985 / 7,956 → 8,744 / 7,436 / 6,332，中位数 6,847 → 9,923 → 7,436 ms，三组区间重叠；第二次均在 34–414 ms 且 200。单链 RPC 每腿在同组内波动 187–4,576 ms，n=3 不支持“总时延已降低”的结论；能证明的是关键路径上各读数的启动时刻（下条）与单元时序测试。

- [Observed] 启动时刻（单调时钟，ms）：全链供应量与费用 Graph 在前构建等储备全部返回后才启动（8,309 / 8,310 / 8,311、4,369–4,372、5,020–5,023），最终构建在代币元数据确认时启动（5,740–5,744、6,412–6,416、4,655–4,658，`lib/data/onchain-source.ts:2374` 的 `readTradeExtras` 提前路径）；注册检查的逐链阶段读在前构建等整条 Verse 返回后启动（6,622、6,770–6,771、5,041–5,042），最终构建在选定展示链时启动（2,584、2,534–2,536、2,402–2,403，`lib/data/onchain-source.ts:1467` 的 `onCanonical` 报告、`components/verse/verse-page.tsx:180` 提前调用）。元数据失败仍不启动附加读（`tests/unit/data/onchain-trade.test.ts:216`），写失效与 30 秒 TTL 到期不复用提前读数（`lib/data/onchain-source.ts:1401`、`tests/unit/data/verse-request-dedupe.test.ts:216`、`tests/unit/data/onchain-trade.test.ts:200`）。
- [Observed] 最终构建切签（`desk/cold2-clicks-final.jsonl`，15 次 errors 0）：未预取 DAO 68、连点 33、命中 12、Vault 54、Claim 39 ms（p50）；扣住 POL 的受控实验仍是 DAO 等到 1,368 / 1,372 ms 才发、内容可见 1,384 / 1,388 ms，单客户端 Server Action 队列未变。`pnpm gates` 12/12（测试 2,673 passed）、`pnpm test:e2e` 69 passed、CSP 三项通过、双语三视口状态验收 6/6。
- [Unknown] 冷请求剩余尾部是外部单腿波动（供应量某链 1,163–4,576 ms、Graph 1,465–4,364 ms、阶段读 1,146–3,289 ms）与真实依赖（POL 仓位在分账信息之后才读 YT 余额，`lib/data/onchain-source.ts:2581`）。没有生产遥测前，不能把本机三组样本折算为生产分位数，也不能声称 RPC 供应商或 Hedged 请求的收益。

### 第三轮：切签并行、回执双路、写后刷新独立接口

[Observed] `desk/cold3-final.log` 最终构建冷首请求 11,925 / 9,702 / 9,075 ms（中位 9,702）、第二次 35–39 ms，与第二轮同口径区间重叠（公网单腿波动未变）；本轮不改变 SSR 数据路径，收益在切签与确认链路：

- [Observed] 切签改走 `GET /api/verse-tab`（`app/api/verse-tab/route.ts`、`lib/data/verse-tab-load.ts`、`components/verse/verse-tab-client.tsx`），面板全部同步化、USD 样本由构建器以 props 传入。扣住 POL 响应 1,500 ms 的受控实验（`desk/cold3-held.log`）：DAO 在最后点击后 12–15 ms 发出（此前 1,360–1,379 ms），暖样本内容可见 41 ms；冷样本同轮四标签并发首次读数慢腿仍达约 19 s（服务端进程冷缓存）。最终构建常规切签 p50（`desk/cold3-clicks-final.jsonl`，15 次 errors 0）：冷 DAO 44、连点 29、命中 12、Vault 38、Claim 37 ms。`proxy.ts` 对 `/api/` 放行语言树改写（与 CSP 收集器同规则），否则接口被改写进 `/en/api/**` 返回页面 404。
- [Observed] 交易回执等待双路竞速（`lib/web3/tx-executor.ts` `watchSettlement`）：viem 等待保留替换分类，直连轮询钱包读者与浏览器只读节点（`lib/web3/browser-rpc.ts`）的本哈希回执；只接受 `transactionHash` 为本笔哈希的回执，双路皆不可达才按旧语义返回 pending。钱包拒绝区块读取时轮询仍确认成功（`tests/unit/web3/executor-boundary.test.ts` 新增用例）；替换/取消/速度提升分类语义由 `executor-replacement.test.ts` 全组回归钉住。
- [Observed] 写后刷新改走 `POST /api/verse-write-refresh`（`app/api/verse-write-refresh/route.ts`），不再经 Server Action 队列；参数在路由层校验（测试网链、规范 verse id、tx hash 形状、`stageOnly` 枚举），非法链返回 400。真实调用计时：合法请求 200、7.94 s（本机服务端子图追平门 + 预热）；未做真实钱包 Verse 写入的浏览器端到端计时（上一节三笔仍只是 Faucet 路径）。
- [Observed] 最终构建：`pnpm gates` 12/12（测试 2,675 passed）、`pnpm test:e2e` 69 passed、CSP 三项通过、双语三视口状态验收 6/6（`verify-states.mjs` 的扣留目标改为 `GET /api/verse-tab?tab=vault`）。

### Sepolia 单币领取

[Observed] 本地 Chromium、受限 EIP-1193 测试钱包、真实 `Faucet.claim(token)`（`../OutStake/test/support/Faucet.sol:68`，`components/faucet/faucet-claims.tsx:344`）。测试钱包只允许指定币种、登记目标、零 value、链 11155111 的一次发送。计时以钱包返回交易哈希为零，不是出块时间。`desk/s.log`：sUSDS 公开 RPC 首次观察到成功回执 +2,514 ms、余额增加 +2,792 ms；钱包回执 +5,522 ms；成功弹窗可见 +5,765 ms、目标行冷却可见 +6,268 ms（距钱包回执 243 / 746 ms）。浏览器等待完成时间不是首次绘制的精确时间。区块前后余额差与铸造事件核对用于 USDC、aUSDC；sUSDS 核对发送前后余额差。三笔均经另一公开 RPC 复核，重开页面均显示冷却且按钮禁用。

[Observed] `desk/drip.log` / `a3.log`：USDC、aUSDC 公网已成功，原页等待 90 秒超时。USDC 测试钱包未按要求返回完整区块；aUSDC 修正了参数但部分只读调用仍被测试钱包拒绝，未采集到钱包成功回执。sUSDS 测试放行登记合约只读调用并记录整块送达。不得把三笔合并为 UI 成功率或断言产品根因。签名程序、地址及密钥不归档。[Unknown] 该路径不是 Verse 写入，不验证子图追平、RSC 刷新、仓位或跨链到账。

## 独立基准组 · 换户与外部读取并发专项

[Observed] 本节使用本机 `docs/audit/local-testnet-evidence/handoff/`，完整对照 `/tmp/od-next-2BB7Ez/`、最终构建 `/tmp/od-optimized-9dVqls/`，均为 `perf/architecture-refactor` 工作区，不是 `main`。沿用下文采集脚本、设备和 Verse；本节两侧 4176 均无本地 worker 监听，5432 有数据库监听，不能和下面有 worker 的基准组合并。每次重启先测 `baseline.mjs`，再运行 `switch.mjs 1`、`clicks.mjs cold,hover,sweep,clicks,hit,vault,claim 3`。时间单位 ms，p50 取升序第 `ceil(0.5 × n)` 个。

| 同口径测量 | 本节对照 | 最终构建 |
| --- | ---: | ---: |
| 禁写 Cookie，切换至分区加载态，6 次范围 | 272–285 | 18–24 |
| 禁写 Cookie，切换至新行和总额，6 次范围（含人为等待 300） | 613–631 | 377–403 |
| 禁写 Cookie，放行 RPC 至新行和总额，6 次范围 | 34–49 | 44–59 |
| Locked 首次 TTFB，单次 | 12,336.99 | 30,337.17 |
| Locked 暖 TTFB，12 次 p50 / p95 | 250.76 / 3,506.30 | 437.36 / 4,226.10 |
| 冷开 DAO，3 次中位数 / 最大 | 375 / 3,462 | 589 / 1,050 |
| 冷开 Vault，3 次中位数 / 最大 | 395 / 705 | 965 / 2,244 |
| 冷开 Claim，3 次中位数 / 最大 | 465 / 1,138 | 362 / 681 |
| 连点四签，3 次中位数 / 最大 | 578 / 622 | 518 / 4,982 |
| DAO 预取命中，3 次中位数 / 最大 | 13 / 14 | 13 / 14 |

- [Observed] `before-switch.log`、`switch.log`、`switch-cookie.log`：禁写 Cookie 的加载态 p50 从 277 到 21，节省的是开始等待前的时间，非 RPC 提速。最终允许 Cookie 时完整切换 354–380。两组最终样本合计 279 帧，新地址与旧金额同框 0 帧，假空卡 0 帧。余额为浏览器测试注入的 111 → 222 UUSD，不是真实签名或到账测量。
- [Observed] `ledger.log`：三视口双语的加载、切换故障、重试三段各为 14、12、11 次夹具 HTTP 请求。公共输入刷新时仅合并同账户、同候选、同读取轮次的在途参与扫描；聚焦、手动重试、领取后及已结束的读取不复用该 Promise（`components/portfolio/participations-zone.tsx:1804`、`tests/unit/participations-account.test.ts:116`）。
- [Observed] `after-clicks.jsonl`：最慢连点在最后一次点击后 1 ms 反馈，DAO 请求在 3,688 ms 才发出，POL 请求结束事件在 3,690 ms，DAO 结束事件在 4,988 ms。仅发两次 POST 仍有排队等待。`result.json`：六组真实页面均 Locked，页面及控制台错误 0；平板中文 TTFB 9,110，FCP/LCP 9,348。
- [Observed] 独立重启跟踪组 `before-timing.log`、`timing.log` 只记请求类别和单调时钟。详情首次 TTFB 分别为 6,723 和 7,275；两次各观察到 17 条上游请求，最终组手续费相关阶段的 Graph 与外部读数有重叠。DAO 冷点击窗口观察到的非 Graph 外部请求数为 5 → 4，Graph 各 1。时间窗口并非逐调用归因。供应量、元数据、治理状态与价格的真实并发依赖由 `tests/unit/data/onchain-trade.test.ts:200,714` 另验。
- [Unknown] 30,337.17 ms 样本没有逐请求跟踪，不能将它归因于某个服务，也不能用另一次更快的跟踪样本替换。当前数据不支持详情或全部冷切签提速的结论。应分别记录上游等待、服务端处理和客户端排队，再验证下一步改动。
- [Observed] `compare.json`：首页、Explore 的静态 JS Brotli 与下方基准组相同，Portfolio 为 488,044 B，比下方基准组多 122 B。`gates.log`：12/12，Vitest 2,659 通过、44 跳过，子图 104 通过。`e2e.log`：69/69；CSP 三项、浏览器 30 组状态通过，三份 `frames-*.png` 各 40 帧。未在本节重跑独立分叉或数据库套件。

## 独立基准组 · 测量对象与对照

以下 A、B、C 及对应的验证结果均指 `recorded/` 基准构建，非上方 `handoff/` 构建。

- [Observed] WSL2 Linux，Node `26.15.1`、Next.js `16.5.3` 生产构建，`localhost:4175`；本地 Postgres `127.0.0.1:5432` 与 OutrunBackend worker `127.0.0.1:4176`。Playwright `1.66.1`、Chromium `161.0.8219.4`，每个浏览器样本独立 context。视口为桌面 1280×800、平板 860×900、手机 390×844，切签专项为 1280×840。
- [Observed] Ethereum Sepolia，`Outrun Test Verse` / `OUTRUN`，ID `21201900377685627201870686296653548393407006845559719198075463773915855199285`，`/memeverse/<id>` 与 `/zh/memeverse/<id>`。六次详情采样均为 `heroStage = locked`。真实页面采样不注入余额，不切换数据源。
- **公开页对照 A**：`main` 的 `2cd142d`，读取 `/tmp/outrun-baseline/compare.json` 的 `before-main`（摘录为 `main.json`），对比 `perf/architecture-refactor` 的生产构建（`809521a` 加工作区改动）。两组不是同时 A/B，不能排除外部服务、缓存、主机负载差异。
- **切签对照 B**：同一优化分支，比较显式点击排队和面板读取并发调整前后的构建。`before-clicks.jsonl` **不是** `main`；没有原版 Locked 页同口径的交互对照。
- **换户专项 C**：真实浏览器与生产 DApp，钱包事件及余额 RPC 由浏览器测试驱动控制，不是实户资产或真实签名。只在 C 和故障用例使用这些夹具。
- [Observed] 计时单位 ms，体积单位 B。下文记录见本地 `docs/audit/local-testnet-evidence/recorded/`，完整本轮输出在 `/tmp/od-verify-r3cjhX/`；B 的原始对照、独立复测及隔离集成日志在 `/tmp/od-followup-p5WdZY/`。不同构建不合并样本，小样本百分位不是生产 SLA。

## A · 匿名公开页

[Observed] `compare.json`。从 HTML 提取同源脚本 `src` 和样式表 `href`，按 URL 去重，逐文件取原始响应体并用 Node `brotliCompressSync` 压缩求和。下表顺序为 `main → 当前构建`，降幅为 `1 − 当前 / main`。同一页两种语言的脚本统计相同；两组各六条路由均为 HTTP 200。

| 路由（含 `/zh` 版本） | JS 个数 | JS 原始 | JS Brotli | 降幅 | HTML 原始 en | HTML 原始 zh |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `/` | 38 → 22 | 3,063,341 → 1,094,913 | 798,974 → 315,233 | 60.5% | 78,386 → 70,786 | 78,348 → 70,585 |
| `/portfolio` | 45 → 29 | 3,913,249 → 2,009,408 | 953,187 → 487,922 | 48.8% | 57,493 → 40,156 | 58,036 → 40,709 |
| `/memeverse/explore` | 40 → 23 | 3,119,779 → 1,151,330 | 816,117 → 332,048 | 59.3% | 64,367 → 57,163 | 64,920 → 57,378 |

[Observed] `routes.json`。每路先预热一次，再串行测 8 次服务端首字节；浏览器每路桌面独立测两次，每次的 FCP 与 LCP 恰好相同。当前 12 次均为 HTTP 200，无 `pageerror`。TTFB 的 p95 在这个样本量下是最大值。

| 页面 | main TTFB p50 / p95 | 当前 TTFB p50 / p95 | main FCP = LCP（两次） | 当前 FCP = LCP（两次） |
| --- | ---: | ---: | ---: | ---: |
| 首页 en | 20.43 / 25.57 | 10.43 / 21.51 | 220, 148 | 100, 100 |
| 首页 zh | 15.04 / 17.22 | 10.59 / 13.88 | 272, 248 | 172, 168 |
| Portfolio en | 16.50 / 22.75 | 9.53 / 12.29 | 132, 120 | 104, 104 |
| Portfolio zh | 15.29 / 19.02 | 8.82 / 12.14 | 156, 260 | 108, 100 |
| Explore en | 14.78 / 18.37 | 10.70 / 13.93 | 208, 236 | 92, 92 |
| Explore zh | 27.70 / 38.80 | 10.62 / 12.22 | 160, 148 | 124, 112 |

[Observed] 反例：中文首页另一构建的 TTFB p95 为 17.45，高于 `main` 的 17.22（`repeat-summary.json`）。静态 JS 不含后续钱包预热等异步资源；浏览器观察窗内英文首页资源 `transferBytes` 为 `1,120,431 / 1,470,453 → 1,151,702 / 1,151,702`，并非每个样本都下降。历史英文首页有一次 `hydrationMs = -2005`，剔除水合速度比较，不能用跨时钟的第三方请求时序证明首屏无干扰。

## 真实 Locked 详情

[Observed] `result.json`。服务重启后先请求一次英文详情：HTTP 200，首个 body 字节 **6,611.51**，总耗时 **6,612.10**，HTML **108,464 B**。未清空外部缓存或隔离同机负载；这是该进程的首次详情请求，不是上游全冷或平台冷启动。接着串行 12 次，按升序第 `ceil(p × n)` 个取数，**p50 299.25，p95 323.33**。未将重复请求直接记为某层缓存命中。独立复测组（Portfolio 冲突重试修正前，`repeat-summary.json`）：首次 5,644.10，暖 p50 330.71、p95 487.51，不据此归因。

[Observed] 服务端已暖，浏览器每视口、每语言一次。导航 TTFB 为 `responseStart − requestStart`，不同于上面的 Node 首个 body 字节。React 标记为 DOM 首次观测到 `__reactFiber$` 的代理值；再观察 1.5 秒采集绘制、布局偏移、长任务和资源，不代表整页水合或可交互时刻。

| 视口 / 语言 | TTFB | FCP = LCP | CLS | React 标记 | 资源 transferBytes | 长任务（次 / ms） |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 1280 / en | 338.4 | 476 | 0 | 496 | 1,776,261 | 1 / 53 |
| 1280 / zh | 299.1 | 436 | 0 | 460 | 1,783,032 | 1 / 52 |
| 860 / en | 278.8 | 392 | 0 | 435 | 1,783,934 | 0 / 0 |
| 860 / zh | 278.2 | 420 | 0 | 441 | 1,784,202 | 1 / 50 |
| 390 / en | 280.5 | 380 | 0 | 430 | 1,783,933 | 0 / 0 |
| 390 / zh | 279.8 | 388 | 0 | 432 | 1,784,208 | 0 / 0 |

[Observed] 六组均为 HTTP 200，页面和控制台错误为 0。同源脚本 31 个，原始 2,107,956 / Brotli 513,089；CSS 2 个，原始 306,189 / Brotli 36,857。窗口内观察到的第三方主机只有 `auth.privy.io`。不能按脚本减少量推算总传输费。

## B · 切签：选中反馈与内容可见分开测

[Observed] `before-clicks.jsonl`、`after-clicks.jsonl` 各 21 条，脚本记录的错误计数均为 0。每轮使用新 context、模拟 Save-Data 关闭空闲预取。冷点击表示**当前标签未预取**，不表示服务端无缓存。以最后一次 DOM `click()` 为零点，用页面内 `performance.now()` 和 `requestAnimationFrame` 观察选中面板节点、非隐藏且有子元素及正高度的首帧。后者是内容可见代理，不是 INP，也不能证明所有个人读数已经落地。

| 操作 | B 对照内容可见（3 次） | 当前内容可见（3 次） | 中位数 对照 → 当前 | 当前首帧反馈（3 次） |
| --- | ---: | ---: | ---: | ---: |
| DAO 冷点击 | 2462, 663, 1236 | 2136, 874, 224 | 1236 → 874 | 21, 6, 7 |
| DAO 悬停请求发出即点 | 1632, 232, 284 | 197, 186, 262 | 284 → 197 | 18, 14, 9 |
| 扫过 POL、Vault、Claim、DAO 后点 DAO | 1473, 489, 2794 | 381, 979, 461 | 1473 → 461 | 17, 10, 7 |
| 依次点击上述四签，间隔 45 ms | 3000, 841, 1480 | 723, 307, 741 | 1480 → 723 | 4, 3, 3 |
| DAO 已确认预取命中 | 13, 14, 12 | 15, 14, 13 | 13 → 14 | 10, 10, 10 |
| Vault 冷点击 | 231, 368, 225 | 866, 754, 427 | 231 → 754 | 12, 6, 6 |
| Claim 冷点击 | 240, 232, 215 | 872, 274, 204 | 232 → 274 | 7, 6, 7 |

- [Observed] 连点每轮的 POST 序列均从 `pol → vault → claim → dao` 变为 `pol → dao`；最后点击到 DAO 请求发出的中位数从 1,252 到 518。保留进行中的请求，未发的中间选择不再排队。扫签仍是 2 次请求，DAO 发出中位数从 287 到 204。
- [Observed] 命中须等预取响应 HTTP 200、响应体结束及两帧，再点击，验证无 loading、无第二个 POST。不得用固定等待秒数判命中。请求时点由驱动端单调时钟记录，内容帧由页面时钟记录，不混算两者的时间差。
- [Observed] 独立复测组 `repeat-clicks.jsonl`：连点也是 2 个请求，内容可见中位数 531；预取命中 12–13，Vault 最长 2,023，Claim 最长 1,108。不能挑最快的一组代表其他构建。
- [Inferred] B 中请求数减少与被放弃的中间目标不再发送一致（`components/verse/verse-tabs.tsx:287-305`；`tests/unit/verse-tabs-lazy.test.ts:428-451`）。每类只有 3 次，不能把时延变化全部归因于调度。当前 Vault、Claim 冷点击中位数均高于对照。

## C · 换账户：撤下旧值与展示新值分开测

[Observed] `switch-cookie.log`、`switch.log`。两种 cookie 条件各跑两语言 × 三视口。浏览器只读测试钱包触发 `accountsChanged`，ERC-20 `balanceOf` 按入参地址返回 111 或 222 UUSD；在换户后首个被拦截的浏览器 RPC 到达时，额外等 300 ms 才放行。用页面单调时钟逐帧检查地址、余额行、总额和空卡，直到新行与总额同时出现。各列为 6 次的最小值到最大值。

| 条件 | 旧值撤下 = 新地址出现 | 分区开始显示读数加载态 | 换户至新行与总额出现 | 放行至新行与总额出现 | 采样帧 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 允许写入账户 cookie | 11–19 | 11–19 | 357–365 | 37–43 | 133 |
| 拒绝写入账户 cookie | 10–12 | 270–1,942 | 603–2,275 | 30–44 | 326 |

[Observed] 459 个采样帧中，新地址与旧金额同框 0 次，切换中出现空卡 0 次。禁写 cookie 最慢样本的分区加载态在 1,942 ms 才出现；此前为连接过渡，不是数据已就绪。不能把 300 ms 的注入等待算成产品开销，也不能把放行后的耗时称作公网端到端延迟。

[Inferred] 换账户会重建 `PortfolioConnectRecovery`；没有 SSR 子树且 cookie 不可写时要经过 250 ms 同步窗口和返回公共输入的 Server Action，才挂载个人读数（`components/portfolio/portfolio-connect-handoff.tsx:81,128-156`、`components/portfolio/portfolio-connect-fallback.ts:21-35`）。这解释了额外等待路径，不能仅凭这些帧把 1,942 ms 全归给其中某个 getter。

## 正确性与验证边界

- [Observed] `gates.log`：12/12，Vitest 2,653 通过、44 跳过，子图 104 通过。`csp.log`：`separateNonces`、`singleOccurrence`、`domMatches` 通过。`e2e.log`：双语三视口 smoke + axe 69/69，不含独立钱包签名套件。
- [Observed] 44 个默认跳过项中 42 个在隔离环境另测通过：Sepolia Anvil 分叉的 Type-4 / 批处理 21、Vault 3；独立 Postgres 16 的索引仓库 18。见 `fork.log`、`vault-fork.log`、`metrics-test.log`。分叉写入不是公网交易；索引集成测试会重建表，禁止指向业务库。
- [Observed] `effects.log`：Verse 加载失败与重试、钱包分块超时与迟到、Portfolio 禁写 cookie 与换账户，三条流程 × 两种语言 × 三视口，18/18。`ledger.log`：余额悬挂 → 111 UUSD → 切账户撤下旧值 → RPC 失败 → 重试得到全零 → 唯一 Explore 入口，6/6。
- [Observed] `conflict-ui-red.log`：远端余额预筛为零、同链账本有 111 时，中英手机页点击重试均未发新预筛，6,500 ms 内未恢复。`conflict-ui.log`：三档双语 6/6 在重试后恢复 111，冲突链预筛只补发 1 次，另一条远端链预筛补发 0 次。这不是说其他账本读数也不刷新。见 `components/portfolio/cross-chain-balances.ts:209-220` 和 `tests/unit/portfolio-ledger-sharing.test.ts:427-465`。这些受控用例不计入 A、B 性能数据。
- [Observed] 30 组状态共 120 帧，检查 `frames-390.png`、`frames-860.png`、`frames-1280.png`；另有 `en-portfolio-mobile.png`、`zh-portfolio-mobile.png`、`en-dao-desktop.png`、`zh-dao-desktop.png`。单上下文视觉复核，不等于双独立评审。
- [Observed] 三条登记测试网的公开 Studio 查询 `preorderParticipations(first: 10, where: {amountInUAsset_gt: "0"})` 均返回 HTTP 200、无 GraphQL 错误、候选 0 条。这只说明本次查询未找到样本，不代表链上没有预购。
- [Unknown] `tests/unit/data/claim-center-net.test.ts` 两项需已结算且确有预购本金的测试网样本，验证非零预览还需未领额度。未以空账户替代。未验证完整真人 OAuth、浏览器钱包签名与公网 DVN 到账。Unlocked 需真实已解锁的公网 Verse，或与隔离分叉同步的子图；单独推进 Anvil 时间不会更新公网子图。
- [Unknown] 无生产 RUM、INP 分布、按量账单或同负载资源对照，不能由 A 的首屏字节或 B 的 POST 数推算 RPC CU、Graph、托管与带宽净成本。生产补测和回退见 [生产环境上线计划](production-deployment-plan.md)。

## 复测入口

在 DApp 根目录，从没有旧 `next start` 占用该构建目录的状态开始；只停止已确认归属的进程，构建完成再启动。不要在首次详情采样前打开页面或跑 smoke。

```bash
pnpm gates
node node_modules/next/dist/bin/next start -p 4175
```

另一个终端依次采样。`docs/audit/` 是本机忽略目录，采集包不随 Git 分发，跨机器复测需连同 `recorded/main.json` 一起保留。输出写入空目录，不覆盖对照；`compare.mjs` 先生成 `compare.json` 供 `route-times.mjs` 读取。测试驱动只向本机页面注入夹具，生产代码不读取采集包或测试结果。

```bash
D=docs/audit/local-testnet-evidence
OUTRUN_BENCH_OUT=$(mktemp -d)
export OUTRUN_BENCH_OUT
node "$D/baseline.mjs" > "$OUTRUN_BENCH_OUT/locked.log"
node "$D/compare.mjs"
node "$D/route-times.mjs"
node "$D/clicks.mjs" cold,hover,sweep,clicks,hit,vault,claim 3 > "$OUTRUN_BENCH_OUT/after-clicks.jsonl"
node "$D/switch-cookie.mjs" 1
node "$D/switch.mjs" 1
node "$D/verify-states.mjs" verse,wallet,portfolio 1280,860,390
node "$D/verify-ledger.mjs" 1280,860,390
node "$D/verify-conflict.mjs" 1280,860,390
node "$D/sheets.mjs"
E2E_BASE_URL=http://localhost:4175 pnpm test:e2e
node scripts/check-csp-policy.mjs --base-url http://localhost:4175 --path /memeverse/21201900377685627201870686296653548393407006845559719198075463773915855199285
```
