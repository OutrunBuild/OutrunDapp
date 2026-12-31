# Brief：`/memeverse/[verseId]`（Verse 详情单页）

- surfaces.json ID：surface.verse（动态 `[verseId]`，= 链上 uint256 verseId；非链上 ID 不进 URL）；asset-flows.md §0 为参与面板组件规范
- 依据：architecture §2/§7；source.memeverse.lifecycle lifecycle-details.md、source.memeverse.state-machines state-machines.md、source.outstake.router router-and-user-flows.md；source.outrunbook.memeverse-lifecycle、source.outrunbook.memeverse-genesis、source.outrunbook.memeverse-preorder、source.outrunbook.memeverse-four-pools；product-intent.md surface.verse
- 子规范：交易台+Liquidity 标签=[verse-trade.md](verse-trade.md)；POL+Yield Vault 标签=[verse-yield.md](verse-yield.md)；DAO 标签=[verse-governance.md](verse-governance.md)
- 实现：`components/verse/verse-page.tsx`（按阶段双形态）+ `components/verse/*`

## 1. 用户任务

- 目标用户：P1/P2/P4/P5 全画像（三档路径都汇聚于此页）
- 用户任务：①看懂「当前阶段能做什么」（阶段×开放操作表 lifecycle.md:10-18）②参与创世（普通/杠杆）或预购 ③退款/领取（对应阶段）④跟踪关键时间与成功判定；locked/unlocked 起交易与 POL/PT/YT/DAO 操作
- 完成定义：完成任一阶段开放操作（参与/领取/退款确认到账）
- 最重要的一个决策：**以何种方式参与**（普通/杠杆/预购——参与面板两层决策）

## 2. 核心组件（按阶段双形态）

**Genesis/Refund 态**：

| 组件 | 职责 |
|---|---|
| Verse 头卡 | 名称/symbol/阶段徽章（VerseStage）+ Fast Genesis 徽章（fastGenesis 创世 verse）/治理链；无时间读数（创世截止时间承载=推进钮倒计时，见 EndGenesisButton） |
| 黄昏区（截止后、推进触发前） | 链上阶段仍为 Genesis、参与仍合法且**计入达标判定**（合约只查 stage 不查 endTime——MemeverseLaunchImpl.sol:159-183）；UI 承载=EndGenesisButton 可用性（`end-genesis-button.tsx`：截止一过任何人可触发——达标→锁定、未达标→退款，Fast 且门槛达标可提前触发；gated 态附展示型剩余时间 tick）；参与面板保持可用（仍在创世阶段即产品逻辑，不禁止参与） |
| 判定面板（threshold-panel） | 双门槛进度条：普通资金与杠杆利息**独立**判断（预购与债务本金不计入，lifecycle.md:35-49）；最低成功额度；**Fast Genesis 状态行**（fastGenesis 创世 verse 专属）：未达标=「任一门槛达标即可提前结束创世，无需等到截止时间」；达标=青色 `verse.fastGenesisReachedLine`（单键整句，标点归 locale 字典；未达标=`verse.fastGenesisNote`，state-machines:33-35/lifecycle.md:52-54） |
| 当前操作卡（action-panel） | 当前阶段开放的操作集（创世期：参与+预购；退款态：退款领取——按 source.memeverse.state-machines 状态机门控，**读链判定不前端硬编码**）；`data-stage` 阶段色 |
| 参与面板 | **完整规范见 [asset-flows.md](asset-flows.md#0-共享组件参与面板surfacegenesis-stakesurfacepsm-的载体挂-surfaceverse-详情页) §0**（普通创世默认+杠杆切换+预购分配器；直接参与/质押参与）——本页为 surface.genesis-stake/surface.psm 挂载节点 |
| 统计面板（stats-panel，仅创世态挂载——locked/unlocked 的指标面由交易台承载） | 全链筹集（omniRaised 跨链合计）/参与地址（omni 合计）/预计市值（`marketCapUsd`：Σ 各落地链按自身阶段贡献（uAsset 计）后 × 当前 uAsset 美元价——创世链=((normal+杠杆本金)×7/10+preorder)，杠杆本金=POLend `getTotalLeveragedDebt`（利息×1e18÷利率），不是杠杆利息、已部署链=本链代币供应×本链主池价、退款链=0（链上定义为 0 而非 null）；任一链缺价或缺供应时该链贡献缺失→合计其余可读链（部分和）；全部链不可读、或 uAsset 美元价读不到时不渲染该槽；与发现卡共用同一推导，`MC:` 标签为 Explore 卡头格式）/你的参与（零参与=未参与文案）；截止时间只落推进钮倒计时（分钟级，<72h 黄/<24h 红） |
| 触发费分发 | **permissionless 入口**（锁定期起）：任何人触发手续费分发、获执行奖励（主池 uAsset 费 0.25% 当前默认——lifecycle.md:75/playbooks.md:102）；显示可触发状态+预估奖励+手续费提示 |
| 触发阶段推进 | **permissionless 入口**：阶段推进需链上交易触发、不随时间自动发生（lifecycle.md:51/state-machines:69）——显示当前可推进阶段+触发按钮（手续费由触发者承担；到点未触发则后续操作阻塞，此入口即出口） |
| 四池概览 | 主池（Memecoin/uAsset）+三辅助池；资金流向 70/30 与 POL 2:3:2、PT 1:2（four-pools.md:22-23）；剩余资金去向不展示 |
| 领取/退款中心 | **已落地为第五签 Claim Center**（tab 形态、确认弹窗一步、未连接不渲染徽章、四行一次做全；第五签常驻——未连接/读数中/首轮失败/个人卡全空一律显示签）：锁定期起领取项（预购线性解锁可领量、创世 YT、辅助池分成、LP 费——LP 扩为四池聚合：主池+辅助池 POL/uAsset、PT/uAsset、PT/POL 按币归并一张卡，一次领取带全部有待领费的池 key）集中第五签，`?tab=claim` 深链；契约见 component-contract §38；退款领取（每地址一次；POLend 杠杆退款领受益人、普通/预购退款领领取人——无代付下两者同为本账户）仍在退款态 `.refund-settle` 整区，与领取中心阶段互斥不共面 |
| 链部署状态（跨阶段，身份行内联） | `components/verse/verse-chains-row.tsx`：未上线的链（治理链与 Spoke 同规则，治理链徽章并入同一状态面）在**链图标右上角**带一个小转圈（同 `.tx-status` 三步条 spinner），该链上线后转圈消失；只要仍有链在注册，点击**图标或「Spoke chains」文案**弹出逐链状态面板（注册中 / 已上线），全部上线后恢复为普通标签（不可点）。数据源同 Launch 弹窗（各链 launcher `getStageByVerseId`，revert=未落地；`omnichainIds` 是注册请求、不是落地证据）；RSC 首读后客户端 5s 轮询（3 分钟后 15s、10 分钟后 30s；隐藏暂停，恢复即查），落地即停；`omnichainIds` 为空不渲染角标也不可弹窗（链上数据无该字段→普通图标）。 |

**Locked/Unlocked 态**：交易台持久区（`VerseTradeDesk`，规范见 verse-trade.md）+ 五标签（`VerseTabs`，白名单 `liquidity|pol|vault|dao|claim`——components/global/routes.ts `VERSE_TAB_KEYS`；第五签=领取中心，`ClaimCenterProvider` 包住标签区共享一次 entitlements 读）。标签按需加载：首屏只读取并渲染当前签（默认 Liquidity 或 `?tab=` 深链目标）的面板；其余标签经 `/api/verse-tab` 独立 fetch 按需读取数据并在客户端渲染面板，首屏完成且首屏不慢（FCP ≤2.5s）、非 Save-Data/2G 时按 `liquidity→pol→vault→dao→claim` 顺序空闲预取（跳过当前签），否则仅 hover/focus/touchstart 意图预取或点击时读取；意图预取与显式点击并行发出、不互相排队，仅最新选中签可见，回到已缓存签不用等。服务端校验渲染链和阶段后，当前签专用读数与交易、POL 并发，失败不重复取数；页面内存缓存按页面作用域（locale/verse/渲染链/stage）清理；写确认不卸载当前面板（数据可见写 nonce 由面板内客户端探针自行重读），服务端新渲染落地时丢弃非当前缓存并原位刷新当前隐藏面板（保留弹窗/输入/成功回执）；账号变化不重建面板（隐藏面板服务端数据账户无关，个人数值由账户键客户端探针读取）。加载时面板根 `aria-busy`，状态行在忙碌区外；读取失败隐藏旧面板及其 portal 弹窗，保留草稿和回执，显示不可用文案、再次点击标签重试，成功后才恢复显示；数据真正缺失仍走各面板既有的 PendingDeployment/空槽语义。

桌面：头卡+判定横排 → 参与面板左/操作右 → 统计横排。移动：头部→判定→参与面板→操作→折叠。密度=高（T2 上限内）。

## 3. 数据依赖

Verse 元数据/阶段=RPC（阶段变更需链上交易触发——lifecycle.md:51，前端不自动推断）；阈值进度=服务端 Graph/链上配置（stale-while-revalidate 缓存，`chainAggregates` 逐链行——页面渲染链在 verse 落地集内时即时值来自客户端探针）；写后刷新=双层管线（确认后 VerseLiveProvider 探针定向重读 + spec `writeScope`→`refreshVerseAfterWrite` 服务端收敛；参与地址=omni 逐链去重合计）；参与面板数据=asset-flows §0；领取资格=RPC（每地址状态）；时间读数=绝对时间戳。state.data.index-lag 降级不影响阶段判定（以 RPC 为准）。

## 4. URL 状态

### req.verse.tab-fallback

路径参数 `[verseId]`；查询参数 `?tab=liquidity|pol|vault|dao|claim`（白名单外回落 liquidity）+ `?action=withdraw`（vault 标签初始视图）+ `?chain=`（**视角链**：命中落地集即该链副本，未注册链=空态+switch 按钮[目标=治理链，治理链未落地则第一落地链]，不静默回落治理链；无参=治理链 canonical；全局页面链的详情页镜像，钱包静默跟随页面链）；`#participate` 锚点（参与面板直达，可分享）。

## 5. 文案键

阶段徽章=VerseStage 契约（`copy.common.stages`）；successTitle/successBody（双门槛判定说明）；verse.fastGenesis/fastGenesisNote/fastGenesisReachedLine（Fast Genesis 徽章与判定面板状态行，glossary B）；verse.metricsTitle/genesisEnds/participantsLabel/estMarketCap/yourParticipation/notParticipating（统计面板）；participate.*（见 asset-flows）；protection（保护期短标签+详情展开——OB 原句 genesis.md:37,58）；refundAction（每地址一次，退给受益人）。

## 6. 全状态标注

state.wallet.disconnected rendered-here（只读完整；参与面板引导连接）；state.wallet.connecting delegated-to-global-surface（钱包选择器）；state.wallet.wrong-network rendered-here（错链禁写：参与/领取禁用+说明）；state.account.connected-eoa rendered-here（首次写前启用引导；**三分支**：code 为空→启用引导；code 非空但 implementation 不匹配→「检测到其他应用的启用，需先替换」行内引导；已启用→直付）；账户启用、授权与交易状态（见状态矩阵） delegated（交易中心；参与/领取交易状态）；state.data.loading rendered-here（阶段/进度骨架）；state.data.empty rendered-here（未参与→统计面板「未参与」文案+入口；退款态无记录→说明）；state.data.error rendered-here（数据失败重试）；state.protocol.paused rendered-here（Verse 暂停位/池暂停→写操作禁用）；state.protocol.undeployed rendered-here（该 Verse 未在当前钱包链部署→引导切换链）；state.data.index-lag rendered-here（静默降级，阶段以 RPC）；state.transaction.rejected rendered-here（回面板草稿保留）。

## 7. 可点击主流程（写操作——已接 useTxCenter 真实写路径，type-4 直签 + EIP-1559）

1. 创世期：参与面板（普通/杠杆+预购分配）→确认卡→钱包签名→确认→份额到账视图（写后探针+中央层刷新；出口=本页确认态）
2. 退款态：退款卡→确认→到账（每地址一次守卫）
3. 锁定期起：领取项逐个/批量领取；进入五标签（liquidity=公开交易/加减池、pol=拆分/闪电兑换/GenesisCredit 付息、vault=收益库质押、dao=治理、claim=领取中心）
4. 解锁期：赎回系列入口（vault=收益库取回；保护期完整退出=Portfolio 的保护期 Exit 弹窗——见 verse-yield.md 职责划分）

## 8. 错误恢复

阶段数据失败：以 RPC 兜底显示+重试；参与失败：错误解码+恢复动作（重试/调参）；领取失败：资格校验提示（未到窗口/已领取）；错链：禁写+切换引导。隐藏标签读取失败：面板显示不可用文案（`copy.verse.unavailable`），再次点击该标签重试，不冒充空态/未部署。

## 9. 视觉证据

DESIGN.md 四轴；阶段徽章+倒计时=VerseStage 契约；双门槛进度条零 glow、tabular-nums；参与面板切换=echo-confirm 候选（杠杆面板形态变化）；时间线线性（禁旋转/3D）。

## 10. 数据场景

`normal`/`zero-balance`/`paused`/`undeployed`/`wrong-network`/`user-rejected`/`index-lag`；Fast Genesis 筛选按链上 `fastGenesis` 创建参数。
