# 设计决策日志（Stage-01）

> 人工决策记录：每条含决策语句（用户原话要点）、约束效力范围、证据引用。AI 不得代选、不得事后改写。

> 收录标准（2026-10-10 用户裁定，极简口径）：只登记仍生效、且无法从当前代码与设计系统文档直接恢复的裁定。过程轮次、像素微调、已被后续裁定取代或已完全落地于代码/文档的记录不入册；既有过程轮次已清除（git 历史可溯）。

> 清理（入册时顺手清）：每次有新决议入册，同一轮里列出「已完全落地于代码/文档、且全仓无引用」的旧条目，由用户逐条确认后删除。AI 只列候选，不代选、不自行删除。

## 2026-10-31 浏览器端公共 RPC 跨链余额读数（Bridge 显示面）

- **决策**（用户原话要点）：非当前链余额不需要服务端查，「用户浏览器端直接用公共 RPC 查也可以」，维护一个全链公共 RPC 端点列表；「一条链最好有多个 RPC 可用」；设计登记备主网——「以后主网的时候会换新的 RPC」。
- **2026-11-04 扩展与教训**：决议的通道从 Bridge 余额面扩展为全部页面链展示读数（页面链模型）；教训=**端点表必须与 `docs/security/csp-origins.json` connect-src 逐条对齐**——Ethereum Sepolia 的两个读端点漏登记，proxy 组出的 CSP 把请求全拦成 `Failed to fetch`（切到治理链页即报错刷屏）；drpc 免费档限流（400）淘汰，换 `1rpc.io/sepolia` 兜底；transport 关掉 `rank:true`（延迟排名会让限流端点反超可靠端点），改严格顺序+失败 failover。
- **效力范围**：
  - 仅限显示级读数（余额/行情类展示）。一切写操作仍走 `getActiveEip1193Provider()`（AGENTS.md §2.3 钱包双轨不动）；服务端 transport（`getPublicClient` 的 Alchemy/Infura）不动；`architecture.md` §5「公共 RPC 不进生产 fallback」继续有效——浏览器端点表是独立的显示面通道，不是服务端 fallback。
  - `chains.ts` 客户端配置 `rpc=null`（wallet-provider reads only）按本决议放开一条口子：新增独立的浏览器端点表模块承载端点，**禁止**把公共端点回填进 `OutrunChainConfig.rpc` 或任何服务端配置。
  - 端点表只装已部署链；未部署链无端点条目，读数天然 fail-closed（调用方降级为不显示）。
  - 新增 origin 必须过 CSP `connect-src` 登记（`docs/security/csp-origins.json` + `tests/unit/csp-registry.test.ts` 键集锁）。
  - 读数失败/超时降级为现有 `Balance: --` 槽位，禁止伪造零或占位数（§1.2 null 不渲染纪律）。
- **主网演进**：主网部署认证轮时**唯一改动点是浏览器端点表**——换带域名限制（referer allowlist）与用量上限的 key 端点（key 随浏览器 bundle 公开，必须靠域名限制收敛滥用面），或届时重审 server route；裸无主公共端点禁入主网。
- **证据**：`lib/web3/chains.ts:317-321`（assembleClientConfig rpc=null 及其注释）、`docs/architecture.md:195`、`lib/web3/public-client.ts`（服务端多链读数先例）、`docs/security/csp-origins.json`（connect-src 已登记公共 BSC 端点的先例）、`components/portfolio/live-balances.ts:991`（现余额探针只走钱包 provider 当前链）。

## 2026-10-31 文字错位回声单色档统一左上

- **决策**（用户原话要点）：四方向×四色 16 张样张（`echo-probe/`）比选后拍板「左上好看，就按这个方向统一，开干」。
- **效力范围**：
  - `--echo-yellow` / `--echo-magenta` / `--echo-magenta-px` 翻为左上（-x,-y），与既有 `--echo-cyan` / `--echo-success` 合流——全站单色文字回声唯一方向=左上。
  - `--echo-duo`（青左上+品红右下对角对）保留不随统一翻转：故障标题/弹窗标题的双通道分离即其表达内容。
  - chrome 线层回声（`.ax-echo-bar`、顶栏签名线品红下移+左移滞后、page-intro 底部回声线）是线长滞后几何，豁免同向。
  - 品牌 OR symbol 三层级联方向为右下（logo-spec §1）；文字回声方向经样张裁决刻意偏离，以本决议为准。
- **证据**：`components/design-system/tokens.css`（--echo-* 组及注释）、`echo-probe/`（16 样张+grid.png，临时比对材料，可删）。

## 2026-10-31 duo 错位量动态化（min(0.08em, 2px)，随字号自适应）

- **决策**（用户原话要点）：分档裁定后复审 22/20px 位点样张，裁定 verse ticker「也挺小的，可以用 0.08」，并要求「设置一个根据字体大小动态调整的 CSS」——取代同日早些的 ≥20px/≤18px 分档裁定（该条按收录标准移除，git 历史可溯）。
- **效力范围**：
  - `--echo-duo` 偏移=min(0.08em, 2px)，单 token 自适应，`--echo-duo-sm` 退役；全部 duo 位点（verse ticker / token strip / 登录 tagline / 账户弹窗标题 / 主池交易对 / Explore 卡 symbol / 四个一级页 h1）统一消费同一 token。
  - 实际偏移：18px≈1.44px、20px≈1.6px、22px≈1.76px、≥25px 钉 2px；四个 h1 静态层由 1.8–2.64px 收敛到 2px（回到 1–2px 回声契约的字面口径）。
  - 单色回声维持 1px 硬档体系，不随本决议分档。
- **证据**：`components/design-system/tokens.css`（--echo-duo min() 公式）、`echo-probe/render-duo.mjs`（四档自适应样张）。


## 2026-11-01 Swap 输出只认链上报价，废除线性换算回退

- **决策**（用户原话要点）：输入量小时数字看着对、输入量一大就离谱，「算出来的数量比池子里的代币数量还高几万亿倍」；Uniswap 的输出量不可能大于池子里有的量；「这东西从链上应该能够直接报价，能查出来的呀」。
- **效力范围**：
  - `components/verse/swap-panel.tsx` 的产出量三处（Buy 数量、最低到账、产出侧 ≈$ 回声）只取自 `quoteSwap` 报价；参考价×输入量的线性外推彻底退出显示面（它忽略池子深度，实测在 33,089 uAsset 的池子上报出 1.7e12）。
  - 无报价态（断连/读失败/刷新窗口）=输出槽 `--`（取价中仍为 pending spinner）、产出侧美元回声不渲染、CTA 锁「这笔交易无法报价/Unable to quote this trade」；报价失败与取价中在 CTA 文案上分开。
  - 参考换算保留但只服务 Rate 行的**单价**（1 sell ≈ N buy），不再乘输入量。
  - int128 上限（`MAX_SWAP_AMOUNT`，池腿计量：储备买按 PSM 18 位面值）在发请求前判掉，CTA 报「数量过大」；报价抛错在 dev 下打 `[swap] quote failed`（此前是空 catch，导致根因不可追）；同额报价在刷新失败时保留，不再闪空。
  - 取代 2026-10-27「无 live 报价=SSR 参考价线性换算回退」的旧裁定；待拍板项（是否改为服务端代报价给断连用户）不在本决议内。
- **证据**：`components/verse/swap-panel.tsx`（displayOut / minReceivedText / quoteUnavailable）、`components/global/copy.ts`（swapQuoteUnavailable）、`components/design-system/component-contract.md` §25 报价口径、`docs/design-system/components.md` 交易台持久区行；链上复核 `cast call MemeverseSwapRouter.quoteSwap`（大额输入被封顶在池子余额）。

## 2026-11-16 拉丁字体 vendored 本地化（next/font/local，去构建期 Google 依赖）

- **决策**（用户原话要点）：dev 机无代理导致 next/font/google 下载失败、整站静默退化成系统 fallback 字体（用户可见的事故截图）后，用户裁定「字体还和网络有关系？这不靠谱……有没有更好的解决方案」——构建期彻底不再依赖 Google。
- **效力范围**：
  - `components/design-system/fonts.ts` 改 `next/font/local`：6 个 latin woff2（Saira Condensed 600/700、IBM Plex Sans 单可变文件 400-700、IBM Plex Mono 400/500/600，共 ~95KB）提交进 `components/design-system/fonts/latin/`，字节等同此前 Google 下发的产物；SIL OFL 1.1 许可证随目录逐字分发。
  - tokens.css 三条字体栈及全部语义不变：family 真名、unicode-range 丢出行为、Noto Sans SC 兜底、display swap 策略、preload 仅 latin 面——访客端自始至终只从本站 origin 取字体，本决议移除的是构建机一侧的网络依赖（dev 失败曾静默退化、build 失败曾直接抛错卡死，`@next/font` loader `loader.js:150-170`）。
  - localFont 以导出标识符派生 face 族名（`sairaCondensed`），用 `declarations` 的 `font-family` 覆盖回真名 `Saira Condensed` 等——tokens.css 与全站字体栈的匹配依赖真名；next/font loader 要求参数为内联字面量，unicode-range 与 font-family 以字面量内联三份。
  - latin-ext / cyrillic / greek / vietnamese 子集不再 vendored：站内文案 en/zh 不消费这些面，越界字形照旧沿栈掉到 Noto/system-ui（与 Google 版 unicode-range 行为一致）。后续升级 family = 重取 css2 + 复跑 `scripts/vendor-latin-fonts.mjs`。
- **证据**：`components/design-system/fonts.ts`、`components/design-system/fonts/latin/`（README + OFL.*.txt）、`scripts/vendor-latin-fonts.mjs`；事故链实测（直连 fonts.googleapis.com 超时、无代理 dev server 退化为 Fallback 面、vendored 后无代理编译三族照常加载）。

## 2026-11-16 空态品牌锚方块删除（空态=标题+引导+行动）

- **决策**（用户原话要点）：Portfolio 空态上方凭空出现一个品红小方块，「完全不知道干啥」「没有任何品牌元素」，且记忆中此前没有——查明结论：文档一直写着空态含「品红描边小方块」，但 CSS 从未实现；工作区一处**未提交**改动补上了 `.empty-state::before`，导致全站空态突然长出方块。用户裁定「删掉」。
- **效力范围**：
  - `app/globals.css` 删除 `.empty-state::before` 整块（12px 方块 + 品红描边 + 扫描线纹理），空态回到「标题 + 一句引导 + 主行动」三件；受影响位点=一切 `.empty-state` 使用者（Portfolio 连接全空 `ExploreCta`、发现页无结果、Verse 未落地提示、路由兜底页信号语言之外的其余空态）。
  - 三处条文同步去掉方块，避免文档继续要求一个不存在的结构：`docs/design-system/patterns.md` §5 empty 行、`docs/design-system/components.md` §6 空态行、`components/design-system/component-contract.md` §10 结构行。
  - CRT 纹理自此没有空态落位；再引入需新决议，不得以「文档原本写着」为据直接补实现。
- **证据**：`git log -S 'empty-state::before' -- app/globals.css` 零命中（方块只存在于未提交工作区，任何历史提交都没有）；`components/global/connect-wallet-cta.tsx` 的 `ExploreCta` 复用 `.empty-state`（2026-10-15 提交 be39b09 引入该复用），故方块一补即全站可见。

## 2026-11-22 Portfolio 页全链化（数据不随链选择器变）

- **决策**（用户原话要点）：待办区只扫当前所选链，用户在默认链 Ethereum Sepolia 上找不到 Arbitrum Sepolia 上的创世退款（「哪儿呢？没有啊，显示在哪儿的退款？」）；追问是否把待办改跨链时，用户裁定「资产组合页不是全链的吗？资产组合页你的数据怎么他妈和链有什么关系啊」——资产组合页的数据与链选择器无关。
- **效力范围**：
  - 取代 2026-10-31「行动分区当链」口径（component-contract「当链口径」行、brief §3 当日修订段）；回归 brief 验收 A3「本页跨链只读」。参与区（2026-11-08 全链化）与资产区（2026-10-31 跨链）已是跨链，本决议补齐其余四区。
  - 读：CDP/储蓄/收益金库/待办四区行来自每条落地链——`useAllChainLedger` 每链一个共享探针（浏览器只读 RPC）并合并，行带链（待办/收益库行新增 `chainId`；CDP 行、储蓄卡既有链字段），verse 链接带 `?chain=`；链切换不重置、不重读。
  - 写：A3 的「写操作按链禁用」不再采用——链绑定写操作按**行所在链**执行（`CdpRedeemDialog`/`UsrSavingsDialog` 收行链，钱包静默跟随），余额腿取行所在链。链选择器在 Portfolio 页只剩 Convert 的作用链与 Bridge 的钱包侧 From 链两处作用。
  - 全链行链徽新增语义类 `.pf-row-chain`（基线修正 −2px 为 DOM 实测值），登记于 `docs/design-system/components.md` §6。
  - 不在本决议内：链选择器在其它页面的作用、资产区 Convert 的按链行为。
- **证据**：`components/portfolio/live-balances.ts`（`mergeChainLedgers`/`useAllChainLedger`）、`live-zones.tsx`、`action-zone.tsx`、`positions-zone.tsx`、`row-chain.tsx`、`portfolio-dialogs.tsx`（`executionChainOf`）；三链 Anvil fork 实测（账户在 Ethereum Sepolia 有收益库待办、Arbitrum Sepolia 有退款、Base Sepolia 有两个质押仓位）：默认链 Ethereum Sepolia 上连接后 1.7s 同时出两条链的待办（KPI「待办 2」），切换链选择器后数据不变；页面链为 Arbitrum 时对 Base 上的仓位赎回 1 UUSD，钱包被静默切到 Base、approve+redeem 均在 Base 落地、`positionDebt` 恰减 1。

## 2026-11-22 待办区只承载保护期提醒，退款成为专门的区域

- **决策**（用户原话要点）：「待办的设计很奇怪，退款不是一个单独的区域吗……没必要什么东西都加在待办里面吧？照你这种设计，LP 手续费什么的，也都属于待办了，我需要最小成本的 UI，无论是用户交互成本还是性能成本。真正值得关注的是流动性保护期内提醒用户及时赎回资产，其他的都不是非常紧迫的。现有的待办区的 UI 也很丑」；被问到「退款是单独的区域」指哪一块——「资产主页，你没有退款区，用户怎么知道自己有没有退款啊？……待办根本就不是一个专门的区域，就算在待办里面放，但是待办的 UI 你把它设计得纯粹就是个临时的区域……设计得跟草稿一样」。
- **效力范围**：
  - Portfolio 待办区只承载 24 小时保护期提醒。此前登记在「逾期有后果」清单里的创世退款、收益库可取出、周期激励全部移出待办——它们没有截止时间，不是待办；brief ①待办行按此重写。
  - 新增专门的退款区（`components/portfolio/refund-zone.tsx`）：Refund 阶段 verse 上本钱包未退的资金，一行一个 (verse, chain)，凭证区之前；移动端归「已参与」页签。无可领整区不渲染。
  - 保护期提醒的检测此前从未接线（待办区从不产保护期卡），随本决议接上：链上 stage=Unlocked + 本钱包标准创世本金未在解锁后领取（`isRedeemed=false`）+ 窗口未关；窗口起点=推进到 Unlocked 的那笔交易的区块时间（genesis.md:59）。
  - **以下三项是 Agent 的判断，用户被问及三次未作答，可推翻**：退款区用台账行而不用卡片；保护期卡沿用既有告警卡语法、同卡统一 outline 按钮（弃「一主多静」）；退款在资产组合页内直接领取（少一次跳转，与参与凭证区的领取钮同一做法）。
  - 随之退役：待办区的收益库 signpost 卡与双领取面板（`.pf-claims`、`.pf-action[data-kind='vault']`、`__hero`、`__hint` 样式，`PortfolioActionKind` 的 incentive / vault-ready / refund 三个取值，`portfolio.action` 下的 8 个文案键）。收益库可取出仍在收益金库表的「可取出」列，激励仍在 Verse 领取中心。
  - 日志类链上事实（解锁时间、杠杆利息退款是否已领）改由服务端动作读取：凭据无关的浏览器 RPC 查不了无界 `eth_getLogs`（公共端点拒绝或限幅）。利息腿只在确认「未领」时武装，读失败不出该腿。
- **证据**：`components/portfolio/action-zone.tsx`、`refund-zone.tsx`、`live-balances.ts`（`protectionActionsFromLegs` / `refundHoldingsFromLegs`）、`components/verse/refund-claim.tsx`、`lib/data/verse-reads.ts`（`readVerseUnlockedAt` / `readInterestRefundClaimed`）；三链 Anvil fork 实测：默认链上待办区只有保护期卡、退款区独立成块，页内领取 6 秒出回执且行退场后回执仍在，Verse 页退款卡回归通过；DOM 实测桌面卡宽 1200 与内容区同宽、移动端无横向溢出。

## 2026-11-23 退款回到待办区，页头总资产回到标题同排

- **决策**（用户原话要点）：「我的意思是，退款可以做成待办，但是你设计的 UI 不能太粗制滥造」；「总资产，你的显示怎么和待办颗粒显示在同一行呢？这样很挤很丑，应该还是原来的位置呀」。
- **效力范围**：
  - 撤销上一条决议里的独立退款区：退款作为待办区的第二类内容，以 Data-surface 面板排在保护期卡之下，行内页内领取。待办区仍只收两类（保护期提醒、创世退款），收益库可取出与周期激励不进待办。
  - 页头：总资产读数回到页头右上、与标题同排，不再与 KPI 芯片同行。成因不是本轮改动：已提交版本的总资产带分配条与图例、块高横跨两行；工作区后来的改动去掉条与图例后块高缩成一行，却仍按底部对齐，于是掉到芯片那一行。KPI 芯片同时改为按内容宽度（128px 下限），此前在 1440 宽下各被拉到 490px。
  - 页签层的待办 wrap 改为常驻挂载。退款搬进待办区后，领取会使行退场；没有保护期卡时行数归零，待办区随之卸载，回执被一并带走（fork 实测）。待办页签仍随行数显隐。
  - 上一条决议里标注为 Agent 判断的三项，第 1 项（独立退款区用台账行）随独立区撤销作废；第 2 项（保护期卡样式与统一描边按钮）沿用；第 3 项（页内领取）沿用。
- **证据**：`components/portfolio/action-zone.tsx`（持有领取流、区块空返回之外渲染弹窗）、`refund-panel.tsx`、`portfolio-zone-tabs.tsx`（wrap 常驻）、`app/globals.css`（`.pf-hero` 顶部对齐与 2px 间距、`.pf-kpi` flex、`.pf-actions__panel`）。真实链连接态 DOM 实测（1440 / 1280 / 1024）：总资产块 y 88–130 与标题行完全重合，芯片各 128px；待办区显示「创世退款待领取 1」。Arbitrum Sepolia fork：页内领取两腿成功，6 秒后待办区已消失而回执仍开着，关闭后归零。

## 2026-11-23 KPI 芯片宽度：1/4 内容栏（288px 下限）

- **决策**（用户原话要点）：「代领可领的卡片，这类卡片有多少？只有这两种吗？如果就这两个的话，它卡片宽度是不是有点太太短了？」——确认只有「待办」「可领」两项后，宽度判定为过短。
- **效力范围**：
  - `.pf-kpi a` 的 `min-inline-size` 由 128px 改为 288px（= 1200px 内容栏的 1/4）。芯片解剖不变（色点 + 大写标签 + 等宽计数、两行左锚）。
  - 现存量 = 两项：待办（保护期提醒 + 退款行总数）、可领（有可领的 verse 数）；`danger` 色调 CSS 保留但无使用方，两值皆 0 整条不渲染。
  - 四档对比（现状 128 / 176 / 等分 ≈590 / 288）；**288 为 Agent 判断，用户在选项上未作答，可推翻**。
- **证据**：`components/portfolio/live-zones.tsx:217`（signalItems 仅两项）、`app/globals.css`（`.pf-kpi a` min-inline-size 与注释）、`components/global/copy.ts`（`portfolio.signals` 键）。

## 2026-11-23 确认领取弹窗：错位字体给被支付的代币（UUSD），memecoin symbol 不进退款确认

- **决策**（用户原话要点）：截图指出「应该代币 symbols 错位字体，你怎么前面的文案变成错位字体了，还有那个黑色的 RGAS3 小芯片也没任何意义」；在初版把 verse symbol 放到台头后再次否决——「我说的是 USD 这个代币 symbol 要用错外字体，那个咪咪康的 symbol，你他妈写的有什么意义？这领的他妈根本就不是 memecoin 啊」。
- **效力范围**：
  - `TxConfirmDialog` ledger 审阅的语音归属：`ax-ticker` 只落在被支付的代币——腿=代币 symbol 时行键走 ticker（领取中心/水龙头流不变），腿=类名标签（退款：普通资金/预购）时行键走正文语音 `.claim-confirm__key`，金额单位走 `.claim-confirm__unit`（`ax-ticker`、`--text-md`、`--space-2` 左距、nowrap，与回执行同构）。
  - 退款确认不出现 verse 的 memecoin symbol：nameplate 铭牌芯片与台头 symbol 槽都不用于退款（领取的是 raise uAsset）。`RefundClaimDialogs` 只收 `raiseAsset`。
  - 撤销同日早些的初版做法（台头放 verse symbol、`RefundClaimDialogs` 收 `symbol`）。
- **证据**：`components/global/tx-confirm-dialog.tsx`（ledger `symbol`/`label` 腿行键）、`components/verse/refund-claim.tsx`（`claim-confirm__unit`）、`app/globals.css`（`.claim-confirm__unit` / `.claim-confirm__key`）、`tests/unit/web3/tx-confirm.test.ts`（类名标签不带 ticker、单位带 ticker）；浏览器截图 zh/en × 390/1440 复验。

## 2026-11-23 数字字体分层：展示级金额用 IBM Plex Sans，等宽字体留给地址与小号表格

- **决策**（用户原话要点）：K 线价格数字突然「变丑」后核查——此前一直是离线构建机锁死系统回退字体，字体本地化（2026-11-16）后 IBM Plex Mono 首次真正上线，用户面对真身提出「一般金额用什么样的字体更好看一点？」；调研后给出三方案，用户选 A（「安A座」＝按 A 做）：大号金额改 body 字体，小号表格与地址保留 mono。
- **效力范围**：
  - 新增数字角色 token `--font-num: var(--font-body)`（`components/design-system/tokens.css` 字体角色块）：仅展示级金额/数量读数（字号 ≥ `--text-lg` 20px）消费。IBM Plex Sans 默认数字即 tabular lining（实测 48px/600 下 `1111` 与 `0000` 同宽 115.2px），防跳动能力不依赖 OpenType 特性。
  - 迁移位点（`app/globals.css` 共 12 处）：`.token-strip__price`（K 线价格行，含货币符与涨跌幅继承）、`.claim-card__amount`、`.threshold-panel__intro dd`、`.liquidity-panel__overview dd`、`.pf-hero__value`、`.pf-card__hero`、`.pf-asset-row__total`、`.pf-participation-row__amount`、`.refund-settle__participations dd`（连同 `__total` 子块）、`.dao-fund-pop__hero-main strong`、`.tx-success__paid > span:last-child`、`.economy-card__signal > strong`（24px 退款信号）。
  - 保留 `--font-data`（IBM Plex Mono）不动：地址/合约（`.token-strip__copy`、`.tx-hash__value`、`.ref-tx__mono`）、时间戳（`.pf-action__clock`、`.pf-participation-row__date`）、小号表格与标签（< 20px 的一切数字）、输入控件（`.numeric-input`、swap 输入框）、设计系统字体示例（`.ds-type-data`）。
  - `[data-numeric]` 基础规则保持 mono——小号数字的默认不变；展示级槽位靠语义类显式覆盖为 `--font-num`。
  - 硬约束条文同步：「数字一律等宽 + tabular-nums」改为「数字一律 tabular-nums；展示级金额与正文同族，等宽字体管辖地址/哈希/时间戳/小号表格」，落点 `docs/design-system/README.md` 口号与 §3 第 5 条、`DESIGN.md` §3 数字行、`foundations.md` §2 字体表、`token-contract.md` 第 2 条。
  - 曾经的候选被否：Saira Condensed 做价格——实测数字为比例宽度（`1111` 59.52 / `0000` 91.58，差 54%），实时价格会横向跳动，禁入动态读数；Inter 一类引入新字体——`DESIGN.md` 既已排除默认 Inter，且新增字重文件违背三家族统一。
  - **已知残留（同日已解决，见下条）**：`fmtPrice` 的下标数字（`0.0₄` 的 U+2080–2089）不在任何自托管字体内——三款 latin 与 Noto Sans CJK 源字体（44810 字形）均无该码位，中文子集也补不进（`pyftsubset` 对源缺失码位静默丢弃，实测产物字形数不变）；该单字符回落 platform font，改字体前后一致，非本次引入。
- **证据**：`components/design-system/tokens.css`（`--font-num` 定义）、`app/globals.css`（12 处槽位的 `font-family` 与 tabular 声明）、调研来源 [Butterick's Practical Typography — alternate figures](https://practicaltypography.com/alternate-figures.html)、[Microsoft Typography — figures](https://learn.microsoft.com/en-us/typography/develop/character-design-standards/figures)、产品实测（Uniswap `'Basel'`/`'Inter'`、DexScreener `system-ui`，均非 mono 做大价格）、字体实测（fontTools hmtx 十个数字同宽 600 units；浏览器 canvas measureText 48px/600）。

## 2026-11-23 价格下标零改 DOM 渲染（PriceValue），Unicode 下标只留字符串路径

- **决策**（用户原话要点）：追问「标准做法是什么」并裁定「开始优化」——把 DOM 上的下标零从 Unicode 字符换成同家族数字缩小下移；依据是 Uniswap `SubscriptZeroPrice` 的源码实证（DOM 用 `0.7em` + `top 3–5px` 的普通数字，Unicode 下标只出现在 canvas/纯字符串路径 `subscriptNotation.ts`）。
- **效力范围**：
  - `components/global/amount-format.ts` 新增 `priceSegments(value)`：`{kind:'plain',text}` 或 `{kind:'subscript',zeros,digits}`；`fmtPrice` 改为基于它拼字符串，输出与既往逐字节一致（`tests/unit/amount-format.test.ts` 锁定）。
  - 新增 `components/global/price-value.tsx`（`PriceValue`）：DOM 价格读数，subscript 段渲染 `0.0` + `<span class="price-sub">{zeros}</span>` + 有效数字；字形全部来自正文家族。
  - `.price-sub`（`app/globals.css`）：`font-size: .62em`、`line-height: 1`、`position: relative; top: .22em`、`margin-inline: .04em .02em`——em 相对，22px 价格 hero 与 11px 蜡烛图图例共用同一档，无需分档。
  - 迁移 DOM 消费点：`.token-strip__price`（`verse-trade-desk` SplitPrice）、蜡烛图图例 OHLC/MA 五处（`candle-chart`）。
  - 保留字符串路径：`fmtPrice` 继续服务 canvas/图表轴、aria、复制与句内嵌（`pol-flash-swap-dialog` 的 `≈ $…` 模板）。
  - 结果：DOM 里不再出现 U+2080–2089，下标数字随设计字体渲染，跨平台一致；字符串场景的 platform fallback 接受（不影响布局，仅小字号字符形微差）。
  - 可访问性（评审后补）：样式化数字 run 自身 textContent 是错误数值（`0.0₄42` 读作 "0.042"），故视觉 run 标 `aria-hidden`，前面加 `.sr-only` 兄弟节点携带展开小数（`0.000042` + NBSP）——读屏与页内查找得到真实值；选中复制得到「完整形 NBSP 视觉形」两段，完整形在前可解析。Uniswap 未处理此面（只给 hover tooltip），本仓按无障碍优先。
- **证据**：`components/global/price-value.tsx`、`components/global/amount-format.ts`（`priceSegments`/`fmtPrice`）、`app/globals.css`（`.price-sub`）、`components/verse/verse-trade-desk.tsx`、`components/verse/candle-chart.tsx`、`tests/unit/amount-format.test.ts`、`tests/unit/price-value.test.ts`（SSR 断言：无下标码位、sr-only 携带展开值）；对照 [Uniswap SubscriptZeroPrice.tsx](https://github.com/Uniswap/interface/blob/main/apps/web/src/components/SubscriptZeroPrice.tsx)（styled run，非 Unicode 下标）与 [subscriptNotation.ts](https://github.com/Uniswap/interface/blob/main/packages/utilities/src/format/subscriptNotation.ts)（字符串路径）。

## 2026-11-23 Portfolio 页不显示链选择器；Bridge/Convert 各自选链

- **决策**（用户原话要点）：header 链选择器选 Base 后，跨链功能 From 选 Arbitrum Sepolia 无法发送；「资产组合页不是全链的吗？在资产组合页应该不显示链选择器，不在 header 上显示。」
- **效力范围**：
  - `/portfolio` 加入 `ChainSelectorDialog` 不渲染面（与首页/发现/推荐/设计系统并列，理由不同：本页数据全链，链绑定动作各自选链）。其余页面的选择器作用不变。
  - 取代 2026-11-22 决议「链选择器在 Portfolio 页只剩 Convert 的作用链与 Bridge 的钱包侧 From 链」：页面链不再为任何 Portfolio 动作定链。
  - Bridge：From 链独立选择；就绪只要求真实已连接会话；预览报价走所选源链的浏览器只读 RPC；执行链、`expectedChainId`、`writeScope` 均取 From 链，提交前 `ensureExecutionChain` 让钱包静默跟随。`bridgeExecutionReady` 不再比较页面链。
  - Convert：弹窗新增链芯片，每链 PSM 对/储备余额/可铸额度/Max 按所选链；`usePsmSwap` 收可选目标链（Faucet 不传，仍随页面链）；切链清空金额；确认窗列 Chain。
  - Protection Exit：上下文带行链，报价与执行取 `context.chainId ?? 页面链`；上下文键改为 `verse.id:chainId`，同一 verse 的多链卡片不再互相覆盖。
  - 数据侧不动：全链读仍由 `useAllChainLedger` 每链探针合并，无第二数据源。
- **证据**：`components/global/chain-selector-dialog.tsx`（隐藏面）、`components/portfolio/portfolio-dialogs.tsx`（`bridgeExecutionReady`、Bridge From 执行链、Convert 链芯片）、`components/global/use-psm-swap.ts`（目标链参数）、`components/portfolio/live-zones.tsx` / `assets-zone.tsx`（每链 PSM/储备映射）、`components/portfolio/protection-exit-dialog.tsx`（行链）、`tests/unit/portfolio-bridge-dialog.test.ts`（页面链 Base + From Arbitrum → `ensureExecutionChain(421614)` 且 send spec 全部 421614）。
- **2026-11-28 更名**（用户裁定）：资产区 PSM 弹窗定名铸造（Mint）——UI 文案 2026-11-27 已改，本轮内部名跟随：`ConvertDialog` → `MintDialog`，文案键 `convert*` 按方向改为 `mint*` / `redeem*`；本条与 2026-11-22 条目里的 Convert 均指该弹窗。创世参与表单 Direct 路线说明同步铸造口径（`copy.verse.directHelp*`，`conversionFee` → `directMintFee`）。

## 2026-11-23 跨链弹窗关闭即清空输入

- **决策**（用户原话要点）：跨链窗口输入数字后关闭再打开，旧输入仍在；「关闭窗口后，输入框应该重置才对啊」。
- **效力范围**：
  - BridgeDialog 关闭（✕ / Esc / 遮罩）时清空 `amount` 与 `resolveFailed`；From/To 链选择保留（重开不重新吸附页面链）。
  - 确认成功后的清空沿用 `useClearOnConfirmed`；报价行随 `bridgeOpen=false` / 金额清空由既有 effect 退场。
  - 同页 Convert / CDP 赎回 / USR 存取 / 保护期 Exit 与 Faucet 兑换弹窗本次未改，仍只在确认后清空。
- **证据**：`components/portfolio/portfolio-dialogs.tsx` BridgeDialog `onOpenChange`；`tests/unit/portfolio-bridge-dialog.test.ts`「clears the typed amount when the dialog is closed and reopened」。

## 2026-12-02 组合页仓位行 hover 回声入 token（`--echo-duo-px`）

- **决策**（登记，非新裁定）：凭证区仓位行（`.pf-participation-row[data-kind='position']`）hover/focus-within 时 symbol 回声放大，行为已由 component-contract §29 裁定（「数据符号错位回声放大，不改底色亮度」）；放大态的偏移此前手写在 `app/globals.css` 消费位，未立 token、未登记数值（F-P2-002）。本轮把已落地值原样登记为 `--echo-duo-px`——用户裁定的是「放大」行为，具体数值（青 −2px/−1px、品红 +2px/+1px）为当轮实现值，未经单独裁定；改数只动 token 一处。
- **效力范围**：
  - `--echo-duo-px`：duo 构成的固定像素档（青左上 + 品红右下，x 取 2px 回声带上限、y 守 1px 硬档，偏移在 1–2px 契约带内）。`--echo-duo`（min(0.08em, 2px) 随字号自适应）与其余五个单色档不变。
  - 「duo 为唯一双向对」改为「双向仅 duo 一族两档」；单色回声仍统一左上。
  - 唯一消费位=`app/globals.css` 仓位行 hover/focus-within 的 `.ax-ticker`（`text-shadow: var(--echo-duo-px)`），像素等值替换，无视觉变化。
- **证据**：`components/design-system/tokens.css`（`--echo-*` 块）、`components/design-system/token-contract.md`（`--echo-{…}` 条目）、`components/design-system/component-contract.md` §43 例外行、`app/globals.css`（`.pf-participation-row[data-kind='position']:hover .ax-ticker`）、`tests/unit/echo-tokens.test.ts`（`--echo-duo-px` 构成断言 + `globals.css` 消费侧只允许 `var(--echo-*)`/`none`）。

## 2026-12-02 lib 底座不得导入 components 桶；claim-slots 迁 lib/web3

- **决策**（用户裁定「修」）：`lib/data/onchain-source.ts:62` 导入 `@/components/verse/claim-slots`（F-P1-003，全仓唯一 lib→components 边）——数据层经 f31afd5（2026-11-28）就地复用领取中心的 ERC-7201 存储槽公式，属事故性继承而非刻意选址（引入 commit 无选址记录，闸门对本方向不设检查）。本轮把 `claim-slots.ts` 迁至 `lib/web3/`（存储布局属合约接口知识，与 `abis.ts` 同类：跨侧共享的合约知识沉 lib/web3），并登记方向口径：**底座目录（lib/）不得从 UI 桶（components/）导入；跨侧共享的合约知识放 lib/web3，只留 components→lib 方向**。代码内已有先例自觉遵守该方向：`lib/web3/flash-route.ts:22` 为避免 lib→components 导入而结构性复刻 `SwapQuote`。
- **效力范围**：
  - `lib/web3/claim-slots.ts`：模块本体原样迁移，无内容改动；4 个 importer 换径（`lib/data/onchain-source.ts`、`components/verse/claim-center.tsx`、`tests/unit/claim-slots.test.ts`、`tests/unit/data/claim-center-net.test.ts`）+ claim-center 与 net 测试两处自述注释同步。
  - 方向口径适用于全仓后续改动；eslint 数据边界闸（components→`@/lib/data`）与本条互补、方向不同；方向治理以本决议为准，暂不新增闸门（合规脚本对目录布局保持 advisory）。
- **证据**：`lib/web3/claim-slots.ts`（迁移后模块）、`lib/data/onchain-source.ts:62`、`components/verse/claim-center.tsx:77/:92`、`tests/unit/claim-slots.test.ts:16`、`tests/unit/data/claim-center-net.test.ts:19/:91`、`components/design-system/component-contract.md:559`（机制提及改指新址）、`lib/web3/flash-route.ts:22-23`（方向惯例先例）、`docs/review/findings.jsonl` F-P1-003。

## 2026-12-05 卡片签名表面「雨夜材质」以代码为准收进视觉定稿

- **决策**（用户裁定「以代码为准，所有的文档里有过时的全部都清理干净」）：`DESIGN.md` 的表面分层没有收录卡片签名表面「雨夜材质」，而材质已由 db9b7d7 落在产品卡与 Portfolio 数据面上（F-P2-006）。以代码为准，文档向代码对齐，不改任何样式。
- **效力范围**：
  - `DESIGN.md` §3.1 新增「卡片签名表面（雨夜材质）」：两层伪元素（湿边方向描边 / 卡面=表面 + 顶缘青光渗 + 品红 135° 角洗 + 噪点镀膜）、卡体 `isolation` 成层、外投影悬浮；产品卡 hover 通电，Portfolio 面板与卡只取静态档。
  - `DESIGN.md` §3.1 的 Signal panel、Data surface 两条按现状改写：挂材质的产品卡以湿边替代 1px 青 tinted 描边；Data surface 的「中性边框」收窄为内部线条，容器挂材质静态档。
  - `DESIGN.md` §7 负面清单：「渐变禁作背景」改为与 `token-contract.md` §2 渐变禁令同口径——依据=签名纹理、已登记材质、分层管辖放行的渐变；按钮默认装饰与日落渐变仍禁。
  - `components/design-system/token-contract.md` §2 渐变禁令的例外由封闭白名单（仅 tokens.css `.ax-*` 签名层）改为指针式三类：签名纹理层、`components.md` 与 `component-contract.md` 已登记的材质与光效、品红分层管辖第 ② ③ 层已允许的面填充与渐变时刻；三类之外新增材质先登记再落地。
- **证据**：`app/globals.css`（`.trade-chart` / `.swap-panel` / `.pol-mint` / `.verse-tabs` / `.pf-panel` / `.pf-card` 的伪元素组与 hover 档）；`docs/design-system/components.md`（材质逐参数登记）；`components/design-system/component-contract.md`（弹窗壳契约）；`docs/review/fix-log/F-P2-006+F-P2-008.md`。
