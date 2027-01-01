# Brief：Verse 详情页 · 交易台 + Liquidity 标签（Swap 与流动性）

- surfaces.json ID：surface.verse 子规范（`/memeverse/[verseId]` 单页；父规范=[verse-overview.md](verse-overview.md)）；分层语气：允许交易台密度
- 依据：architecture §2/§6/§7；source.memeverse.swap-flow swap-flow.md、source.memeverse.swap-integration swap-integration.md、source.memeverse.permit2 permit2.md、source.memeverse.yt-flash-swap yt-flash-swap.md（仅交易语境）、source.memeverse.uniswap-v4 uniswap-v4.md、source.memeverse.hook MemeverseUniswapHookUpgradeable.sol、source.memeverse.referral referral spec（推荐返佣规则真源）；source.outrunbook.memeverse-hook
- 落位：Swap/K 线/统计条=单页交易台持久区（locked/unlocked 态）；流动性=同页 Liquidity 标签（四池=真源口径）；实现 `components/verse/verse-trade-desk.tsx`


## 1. 用户任务

- 目标用户：P3（结算）、P1（买入）、LP 角色（lifecycle.md:71）
- 用户任务：①Swap（uAsset↔Memecoin/POL/PT，meme 腿各走自动池）②加减流动性（铸 POL 做 LP）③看懂动态费率与开池衰减期、LP 收益 ④查看 LP 费用/返佣
- 完成定义：成交确认（到账）；或流动性建立/移除确认
- 最重要的一个决策：**是否接受当前费率成交**（回归均衡付基础费；制造波动承担动态费——hook.md:39-40）

## 2. 核心组件

| 组件 | 职责 |
|---|---|
| Swap 面板 | 方向切换（uAsset↔Memecoin/POL/PT）/金额/报价（参考价+预估到账+费率预估）；**报价≠保证成交**提示（yt-flash-swap.md §5.5：报价只保证历史快照精确，不保证未来成交——spec 口径） |
| 费率说明气泡 | Swap 面板保持单行 `Fee rate` 显示本次交易实际成交费率（含推荐折扣后的净费率；储备腿合并 PSM 面值兑换费，不拆三层数字）。标签旁常驻 ⊙ 提示气泡（`InfoTip`）：主池（Memecoin/uAsset）常态解释动态费率及均衡回归豁免（「让价格回归均衡的交易仅付基础费」——机制词 EWVWAP 不上 UI），辅助池（POL/uAsset、PT/uAsset）说明静态基础费率；处于开池衰减期（链上读 `poolLaunchTimestamp` + `defaultLaunchFeeConfig`，默认 50%→1%/15 分钟，hook.md:59）时气泡内额外说明开池衰减期与链上起止费率/时长 |
| 滑点与下限 | **分语境预填默认值**（常态 0.5%；开池衰减期预填更高默认——低默认会连环 revert），可改；最低到账数量+截止时间（未设拒绝执行）保留。**口径：费率不额外吃滑点**——费在输入侧一次扣除、报价即费后到账量、无 fee-on-fee（swap-flow.md:49-66 一次选费+费后 delta 结算；uniswap-v4.md:70），滑点阈值作用于费后报价，覆盖的是报价→执行间的价格漂移与动态费状态漂移（动态费=per-address/per-pool state，重入防护即为此——swap-flow.md:159,243） |
| 快捷金额 | Max 按钮（余额全部快捷填入）；不设 Half 快捷按钮 |
| 流动性面板 | **四池选择器**（主池 Memecoin/uAsset 默认；POL/uAsset、PT/uAsset、PT/POL 可选）+ 加池/移除（Router `addLiquidity/removeLiquidity`，池无关，min 保护+deadline——source.memeverse.uniswap-v4/source.memeverse.hook：`beforeAddLiquidityLogic` 仅要求经 Router，不限池）；LP 份额与累计费用（费用领取=Hook `claimFeesCore` 执行入口；余额预览=Router `previewClaimableFees` 只读——swap-integration.md:189-196）；分成说明 LP 恒 65/35（推荐让利只从协议份额切——source-map source.memeverse.referral） |
| 推荐返佣 | 链接携带与归因：`web3-providers` 全局捕获 `?ref=`/`/ref/`（支持 8 位短码经 `/api/referral/resolve/[code]` 异步解析与 `0x` 地址直写）入 `localStorage`，`verse-share` 分享优先附带 `?ref=<CODE>`（无短码回退 `?ref=<address>`），未绑定时 `swap-live-quote` 经 `quoteSwapWithReferrer` 报价（降级 `quoteSwap`）；推荐折扣直接折算进单行实付 `Fee rate`（不单独展示折扣或返佣归属行），并经 `encodeReferralHookData` 透传 v1 `hookData`；绑定状态与返佣明细在 `/referral`（surface.referral）查看，完整机制与短码契约见 `components/design-system/contracts/pages.md` §32 |
| 代币统计条 | 市值/流动性/24h 成交量/持有人数/总供应（Graph+主池价计算）——memecoin 交易信任信号 |
| 合约地址 | CA 地址+复制按钮（图表区下方） |
| K 线图 | Memecoin/uAsset 主池价格 K 线（OHLC）：`OutrunBackend` 独立 `candle` lane 每 30s 按 `swapKey` 键集分页与整分钟边界回扫拉取 Subgraph 主池 `PoolSwap`，单事务对账写入 `verse_candle_1m`（30 天滚窗）与 `verse_candle_1h`（永久归档，含 `uasset_decimals`），经 `CandleRepository`（有界倒序索引扫描、步长对齐 `before`、规范化 `limit`、只返回真实非空桶）+ `GET /api/verses/[chainId]/[verseId]/candles` 分页提供；7 档粒度切换（`1m/5m/15m/1h/4h/1d/1w`，初始粒度按开池时长自适应 `<6h→1m` / `6h-3d→15m` / `>3d→1h`）+ 向左滚动服务端分页；保护窗 `[unlockedAt, +24h)` 由 SSR 权威下发并以 `ProtectionWindowPrimitive` 二分插值半透明竖带标注；每 10s 浏览器只读 RPC 通过 `series.update()` 增量刷新当前最后一根蜡烛并每 30s 静默合并服务端权威尾桶（`prefers-reduced-motion` 与活跃保护窗内停用）；无数据时不渲染蜡烛 |
| 池信息卡 | 四池概览（TVL/24h 量）；**池卡 APR=7 天 LP 费用年化**：子图 lp 费用 7 天窗口逐池逐币求和（`getPoolLpFeesSince`，币对发现池、5 分钟桶化窗口沿金库 APR 同惯例；读取=小时桶实体 `PoolFeeHourData` 优先（索引时聚合、O(窗口) 行），子图未部署该实体时自动回退窗口内 `PoolFee(kind=lp)` 原始事件分页（O(事件)、25 页上限），实体部署后不再使用该回退）÷ 本池 TVL（两侧同 uAsset 计价，无需 USD 样本）×365/7（`poolFeeApr7d`）；窗口无费用=诚实 0%，子图失败/池无行=槽位不渲染；币价不可得=整槽 null（部分费用和不得冒充 APR）；分子=LP 实得份额（费用 65/35 分账中 LP 恒得 65%——source-map source.memeverse.referral），非毛费用；窗口内费用按当前池价折算（市场通行近似，子图无逐事件 USD 计价）；24h 量仍空槽（等索引化 PoolSwap 历史） |

桌面：Swap+K 线左（大）+池信息右；流动性 Tab 切换。移动：Tab（Swap/流动性/池信息）纵排，K 线 390px 折叠展开。密度=高（全站密度天花板之一，交易台密度允许）。

## 3. 数据依赖

报价=RPC（quoter，客户端实时；失效重报）；费率预估与开池衰减窗口=Hook 读链（`quoteSwap` / `quoteSwapWithReferrer` 实付费率 + `poolLaunchTimestamp` 与 `defaultLaunchFeeConfig` 衰减窗，参数 owner 可调，**不写死默认值**——显示读链值）；池数据/K 线 OHLC/历史=Graph（RSC+state.data.index-lag 静默降级：K 线隐藏陈旧历史段、不假造蜡烛；粒度「同步中」标记=粒度可用性提示，非 state.data.index-lag 状态）；LP 份额/费用=RPC（实时）；返佣/折扣=Registry 读链（`referrerOf` 校验未绑定态）+ `MemeverseUniswapHookLens.quoteSwapWithReferrer` 报价（降级 `quoteSwap`），折扣直接折算进单行实付 `Fee rate`。

渲染边界：Swap/流动性表单=Client 岛；池信息 RSC。全部写操作经 Kernel 原子 batch（§6.3 固定顺序：approval→beginAccountSession→swap/swapWithPermit2→endAccountSession）；**会话由前端自动包裹、对用户不可见**（source.outrunbook.memeverse-hook:73）——无显式 session UI，但需呈现「交易以智能账户原子执行」的信任说明。

## 4. URL 状态

交易台=详情页持久区（locked/unlocked 态自动可见）；流动性=`?tab=liquidity`；`?ref=<CODE>|<address>`（推荐短码或地址全局捕获入 `localStorage`，分享自动附带；不做表单金额/币种预填查询参数）；分享还原 tab。

## 5. 文案键

swap.rate-note（报价为参考价，不保证成交）/ swapFeeTipDynamic（动态费率：推动价格回归均衡的交易只收基础费，加剧波动或大幅冲击价格的交易费率会随之上调）/ swapFeeTipStatic（基础费率：该池不启用动态加费，常态下按基础费率收取）/ swapFeeTipOpening（开池衰减期：按链上起止费率与衰减时长说明）/ lp.split（LP 费恒分成 65/35；一笔 swap 有推荐人时协议费内含推荐返佣与被推荐人折扣——glossary「推荐返佣」）/ approve.label（授权——界面只说「授权/授权扣取」，机制注记见 §2 与 glossary D 节）/ atomic.tx（一笔原子交易完成，失败整体回退）。

## 6. 全状态标注

state.wallet.disconnected rendered-here（报价可看不可交易）；state.wallet.wrong-network rendered-here（错链禁交易）；state.account.connected-eoa rendered-here（智能账户门槛——hook.md:73；**三分支**：普通 EOA→启用引导；implementation 不匹配→「先替换」行内引导；已启用→直付）；state.account.enabling、state.account.delegated、state.transaction.authorizing delegated；交易签名至终态（见状态矩阵） delegated（交易中心：报价→审阅→状态中心全流程）；state.data.loading rendered-here（报价/池数据骨架）；state.data.empty rendered-here（零余额输入态+获取入口**按阶段指向**：创世期→参与面板资产入口；锁定/解锁期→Portfolio 面值兑换与跨链）；state.data.error rendered-here（报价失败重试）；state.protocol.paused rendered-here（**保护期=交易时间门控**（publicSwapResumeTime），非合约暂停位：窗口内 Swap 禁用+说明；**移除流动性与赎回保持开放**；**加池保守禁用**〔spec 留有产品口子——state-machines:62-63〕；真正的 hook/launcher Pausable 暂停位另列文案「协议暂停」——genesis.md:45-48，六步退出第 2 步依赖此通道，不得一并禁用）；state.protocol.undeployed rendered-here；state.data.index-lag rendered-here（历史/深度降级，交易不依赖）；state.transaction.rejected rendered-here（回面板草稿保留）。

## 7. 可点击主流程

> 阶段前置降级（URL 直达）：Verse 在创世/退款态时无公开市场——交易台/标签不渲染，页面呈 Genesis 态组件+引导（四池在达标时才建立）。（写操作——Swap/流动性已接 useTxCenter 真实写路径，type-4 直签 + EIP-1559）

1. Swap：选方向→输金额→报价刷新→设滑点下限→确认卡（到账预估）→钱包签名→确认→成交到账视图
2. 流动性：加池（双资产输入+比例校验）→审阅→执行→POL 到账；移除：输份额→预览底层→执行
3. 失败示例必测：滑点保护触发 revert、拒签、错链禁写

## 8. 错误恢复

报价过期（nonce/状态变化）：自动重报+提示重新确认（§6.3 simulation 与广播间变化必须重构重签）；滑点不足：明示实际差额+调整重试；池暂停：说明保护期窗口与恢复时间；余额不足：获取入口。

## 9. 视觉证据

DESIGN.md 四轴；交易台密度=P4 受众页；数字全部 tabular-nums、等宽仅数据字段；费率行旁常驻 ⊙ 提示气泡解释动态费率（开池衰减期追加衰减期说明），不拆三层明细数字、不单列推荐折扣行；TokenPair/AmountInput/ActionDialogShell 契约。

## 10. 数据场景

`normal`/`zero-balance`/`wrong-network`/`paused`/`tx-failure`（slippage revert）/`index-lag`（K 线历史段降级）；

### req.swap.fee-tooltip

Swap 面板 `Fee rate` 行标签旁常驻 ⊙ 提示气泡（`InfoTip`）：主池（Memecoin/uAsset）常态显示动态费率说明，辅助池（POL/uAsset、PT/uAsset）常态显示静态基础费率说明；链上 `poolLaunchTimestamp` + `defaultLaunchFeeConfig` 指示处于开池衰减期内时追加衰减期说明（数值取链上读数，不硬编码），窗口过期后自动恢复常态说明。

### req.swap.effective-fee-rate

Swap 面板仅保留单行 `Fee rate` 展示本次交易扣除推荐折扣后的实际成交费率（uAsset 直连与 PSM 储备腿均按净费率折算），不渲染独立的「推荐折扣」明细行；推荐归因 `hookData` 与 `quoteSwapWithReferrer` 报价链路保持生效。
