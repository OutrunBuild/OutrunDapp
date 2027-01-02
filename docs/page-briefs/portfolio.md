# Brief：`/portfolio`（统一资产与活动）

- surfaces.json ID：surface.portfolio；跨链功能并入本页——无独立 bridge 页，资产区行内 BridgeDialog 发起
- 依据：architecture §2/§5/§9；product-intent.md surface.portfolio；source.outrunbook.outstake-omnichain（跨链转账）、source.outrunbook.reference-participation-map:30-44（凭证兑付时间线）；asset-flows.md surface.usr/surface.cdp（就地展开）
- 信息优先级=四分区（分区结构的现行版）：①待办（保护期提醒+创世退款）②资产与跨链 ③仓位/储蓄/收益库 ④参与凭证；页头签名=标题+右上总资产 hero（与标题同排）、副标题下的 KPI 状态带

## 1. 用户任务

- 目标用户：P2/P4+全部参与者
- 用户任务：①看清持有什么、何时能兑付成什么 ②保护期内及时退出本金 ③页内领取创世退款（待办区内）④管理仓位与储蓄（surface.cdp/surface.usr 就地）⑤看多链余额（链集=部署链，按 deployments 动态）
- 完成定义：任一资产动作完成（领取/赎回/存取）
- 最重要的一个决策：**下一步处理哪项资产**（可行动区按截止时间排序，最紧急置顶）

## 2. 核心组件（四分区 + 页头签名）

| 分区 | 组件 |
|---|---|
| 页头签名 | KPI 状态带（`.pf-kpi`：待办/可领双芯片，摘要即导航、锚点滚动）；总资产 hero（`.pf-hero`：Total Assets 口径=钱包+跨链+储蓄+退款待领+参与凭证上翻，mono 主读数）；**位置**：总资产在页头右上、与标题同排（标签顶着标题上沿、数字贴着标题下沿，块高恰为一行标题），KPI 芯片按 1/4 内容栏宽（288px 下限）排在副标题下 |
| ①待办（置顶） | **只收两类，不是杂物堆**（收益库可取出→③收益库表「可取出」列；周期激励→Verse DAO 标签；LP 费→Verse 领取中心；退款可以进待办，但 UI 不得粗制滥造）：**其一，保护期提醒**——24 小时保护期倒计时卡（解锁后，genesis.md:43）。**判定**（探针 `protectionActionsFromLegs`）=链上 stage=Unlocked + 本钱包标准创世本金>0 且未在解锁后领取（`isRedeemed=false`，`redeemAuxiliaryLiquidity` 翻旗标，MemeverseLiquidityImpl.sol:664——退出的第一步；已领取=已介入退出，不再提醒）+ 窗口未关；**窗口起点=推进到 Unlocked 的那笔交易的区块时间**（genesis.md:59，struct 的计划 `unlockTime` 只是资格门槛）——读法=服务端动作 `readVerseUnlockedAt`（RPC ChangeStage 日志优先、子图 `VerseStageChange` 兜底，与锁定时间读法同构），终点=起点+24h；卡=铭牌/倒计时/剩余条/创世本金/「去退出」；全链（每条落地链各出卡），按截止时间升序；**出口规则**：卡上 symbol 与「去退出」→页内 `ProtectionExitDialog` 一键完整退出（用户上下文领取：`claimNormalYT` / `claimNormalFees` / `redeemAuxiliaryLiquidity` / `redeemYT` + approve + `MemeverseExitHelper.exitProtection`，原子批处理、单次确认；缺 pol 样本回落对应 Verse 领取中心深链 `?tab=claim&chain=<卡所在链>`）。**其二，创世退款**——Refund 阶段 verse 上本钱包未退的资金，一个 Data-surface 面板（`.pf-actions__panel`）排在保护期卡之下，没有卡时紧接标题；一行一个 (verse, chain)：链徽+symbol（深链 Verse 退款结算卡，带 `?chain=`）+ 分腿金额（普通资金/杠杆利息/预购资金）／合计+raise 资产／「领取」。**退款判定**（探针 `refundHoldingsFromLegs`）：launcher 两腿随一次性 `isRefunded` 退场；杠杆利息腿无任何视图暴露已领旗标（POLend claimFlags 私有），只由服务端动作 `readInterestRefundClaimed`（ClaimRefund/CreditRefunded 日志，按 verse+user 过滤）确认「未领」才武装，读失败=该腿不出。**退款出口**：「领取」→页内确认→签名→回执（`components/verse/refund-claim.tsx`，与 Verse 页退款结算卡同一套写面；写后只重读客户端探针）。KPI「待办」计数=保护期卡数+退款行数；两类皆无=整区连同页签、KPI 待办芯片不显示；**页签层的待办 wrap 常驻挂载**，不随行数归零卸载——领取后行退场、回执必须比行活得久 |
| ②资产与跨链 | uAsset 清单+Credit 清单（当前代仅 UUSD 族 crUUSD，落在 Ethereum Sepolia/Base Sepolia；链徽+法币折算）+ SY 独立持产行（未入仓位的抵押物）+ 不可跨链资产页脚行；行内铸造（Mint，`MintDialog`；弹窗内按方向说铸造 / 赎回）/Bridge 弹窗入口，移动端=整行 hit 层开底部操作面板；卡片铭牌行右端的跨链状态按钮（替代资产条数）+ 跨链状态弹窗（每笔一块，发送后自动弹出），行总额计入在途金额但行内不显示任何在途信息 |
| ③仓位/储蓄/收益库 | CDP 仓位表（Redeem 就地，surface.cdp——「无到期·无利息·无清算·随时可赎」glossary 口径）；USR 储蓄卡（surface.usr 存取+APY/份额）；收益库表（Stake 深链 `?tab=vault` 常驻、Withdraw 仅成熟赎回时并存） |
| ④参与凭证 | 按阶段分组（genesis/locked/unlocked）：内嵌面板+阶段顶线+台账行；创世行=参与额+截止注、锁定行=可领 YT+预计解锁日（创世截止+365d 固定锁期，MemeverseRegistrationLib.sol:14）；行尾深链 verse |

另有 GenesisCredit 余额行（uAsset 族计，跨 Verse 通用——genesis-credit.md:17；付息入口→选择目标 Verse：参与中 Verse 直达其参与面板，无则跳发现页）。

桌面：页头签名→四分区两列（仓位储蓄金库左/凭证右）。移动（≤54rem）：分区页签 deck（`.pf-deck`/`.pf-zone-tabs`，页签条吸顶、KPI 带让位角标）+台账行降档。密度=高（全站天花板之一，分区消化）。

## 3. 数据依赖

余额/授权/回执=**RPC 实时（永不降级为陈旧索引——§9/§16）**；聚合/凭证历史=Graph（state.data.index-lag 静默降级——数据稍旧无可见状态；可行动区不受影响——待办判定走 RPC）；倒计时=锚定快照剩余时间的展示型走秒（纯显示 tick，不触发重读）。

个人区活读（当前构建已接线）：资产/储蓄/CDP 仓位/总资产 hero 的钱包腿走**客户端钱包 provider 探针**（`components/portfolio/live-balances.ts`，每链一条共享运行按 账户+链 去重；Multicall3 分批 ≤50；写确认 nonce+结算窗重读），SSR getter 保持无账号空桩——个人数值不上 server 路径。全链口径（与 §6 state.wallet.wrong-network 一致）：行动分区（CDP/储蓄/金库/待办）带每条落地链的腿——每链一个共享探针走浏览器只读 RPC，`useAllChainLedger` 合并为全链面（`live-balances.ts`；链切换不重置不重读），行带链（待办/收益库行 `chainId`，CDP/储蓄行既有链字段），verse 链接带 `?chain=`；链绑定写操作按**行所在链**执行（CdpRedeem/UsrSavings 弹窗收 `chainId`，钱包静默跟随），余额腿取行所在链；**本页不显示 header 链选择器**：Mint 弹窗自带链芯片（每链 PSM 对/储备余额/可铸额度/Max 按所选链），Bridge From/To 独立选择并按 From 链执行，二者均在提交时让钱包静默跟随；Protection Exit 取卡片所在链。资产区跨链——其余部署链经 `lib/web3/browser-rpc.ts` 端点表公共 RPC（无凭证只读，每链多端点 failover+8s 超时）一发 Multicall3 预筛 uAsset/Credit 余额（`cross-chain-balances.ts`，TTL 30s+写 nonce bust，每链失败隔离），`mergeAssetRows` 把跨链腿并进同族资产行、总资产 hero 钱包腿同和，跨链腿计入全空门第三通道；Bridge 弹窗 open 期间经 `useCrossChainBalancesFor` 读全部可选链（含页面链）的 From 余额（与资产区共享 legs 缓存，`mergeBridgeBalances` 合并、base 腿恒优先，null 留 `--` 槽位、0 照渲）；Credit 行价=同族 uAsset 价；零余额行不渲染。CDP 枚举（提示驱动化）：subgraph `CdpPosition` 实体按 owner 给 (sp, positionId) 候选——终身仓位列表 desc 序（合约对部分赎回也 emit Redeem、仅全额赎回删仓，mapping 不按 redeem 关行；死仓位由验证腿 owner 过滤；新 SP 上线须先重部署 subgraph，部分索引覆盖会漏未覆盖 SP 的仓位）（`cdp-position-hints.ts` 客户端直查公共 Studio 端点，端点 SSR 下发；TTL 30s+写 nonce bust），探针 multicall `positions(id)` 重读+owner 过滤后接 CdpRedeemDialog 执行腿——渲染永不信任 graph；全表 sweep（SP idCounter() 扫 1..counter，全赎回 delete 仓位、表有洞，零 owner=已赎回≠表尾——按 owner 过滤不早停；16/轮 × ≤10 轮）降为 state.data.index-lag 回退（无端点/查询失败/提示全未命中已知 SP 时跑）；multicall 每 eth_call ≤50、超长顺序分块。结算 verse 探针：探针对每 verse 读 struct（阶段真源）+创世/预售腿；已结算 verse 读 vault 簇（份额/可领/5 深赎回队列/激励可领）+依赖轮 convertToAssets——VaultZone live 行（OSMK 实证：sOSMK 份额+待赎回队列）、待办区退款卡（周期激励归 Verse DAO 标签，不进待办）、KPI signal 行（claimableVerses 含 vault 可取 + 激励可领）全部 live 派生；参与凭证区 candidates 扩到全阶段（locked 行=参与额+unlockAt）。保护期 Exit 弹窗已在待办区接线（`protection-exit-dialog.tsx`，一键完整退出走 MemeverseExitHelper）。无链上读数时探针惰性，SSR 样本照常渲染。页级空态按账户隔离（`components/global/live-presence.ts`）：账本非钱包行、合并后的钱包资产、参与扫描与在途转账任一有数据即可展示；前三者均确认空且没有在途转账才展示 Explore。远端链逐链落地，余额预筛未到或失败时复用同账户该链的账本资产，不与预筛重复累加；两个读取对持仓有无不一致时不宣称全空。预筛为零而同链账本有资产、且页面没有可展示行时，显式重试会重查该链的冲突零值，不清其他链的预筛缓存。

渲染边界：RSC 提供公共输入与四分区组件树；钱包个人读数与每卡片操作在客户端完成，surface.usr/surface.cdp 就地展开复用动线组件。

连接过渡（`components/portfolio/portfolio-connect-handoff.tsx`）：无账号 cookie 时服务端只返回公共壳（页头+连接 CTA），不读个人 getter、不序列化个人子树；客户端连接后、cookie-gated `router.refresh()` 落地前显示 state.data.loading loading 骨架（不显示空态 CTA）；cookie 缺失时同一格式补写并刷新一次，cookie 不可写或刷新未落地时经 server action `loadPortfolioConnectedView` 按需返回同一 connected view（仅公共输入，个人数值仍由账户键客户端探针读取；强制挂载分区 deck 以让各 zone 自隐藏），失败显示 state.data.error 错误+重试。同语言、连续连接期间换账户，已知 cookie 不可写时下一轮事件循环即复查，不重复等待 250 ms；已挂载的 fallback 仅复用公共输入，按新地址重建分区、探针、弹窗与空态并继续刷新公共输入；断开、换语言、SSR 接管或刷新失败后不保留该 fallback。公共输入重新下发同一组候选时只共享本轮未完成的参与扫描；聚焦、显式重试、领取后刷新与候选变化均重新读取。

参与凭证的聚焦重读按 30s 节流合并（快速切窗/标签页不重复扫全链）；领取弹窗打开时对一次性 YT / 预购腿按当前 calldata 现测，已消耗腿剔除并触发重扫，交易前不会因旧列表装入已领调用。

## 4. URL 状态

无分区 URL 参数；深链走 `#pf-*` 页内锚点（KPI 芯片/待办卡目标）与移动端分区页签；节点只是导航——点击后滚动到分区即清掉 hash（目标分区结构上不存在，如待办为 0 时也清），直接带 `#pf-*` 打开则在挂载后清理；凭证区可领筛选是组件内状态，不读取 `?claimable=1`；金库深链=`?tab=vault&action=withdraw`（落 verse 详情页）。

## 5. 文案键

`portfolio.action.deadlineWithin`（Ends in {t}，倒计时徽章）/ `refund.nameplate/cta`（待办区退款面板的铭牌与按钮）/ `positions.cdpRedeem`（仓位行赎回）/ `savings.apy`（储蓄利率）——键集以 copy.ts `portfolio.*` 现状为准。

## 6. 全状态标注

state.wallet.disconnected rendered-here（引导连接后显示个性化分区）；state.wallet.wrong-network not-rendered（本页不显示链选择器；读全链、写操作按行/所选链执行，钱包静默跟随）；state.account.connected-eoa rendered-here（surface.usr/surface.cdp 首次写）、账户启用、授权与交易状态（见状态矩阵） delegated（交易中心）；state.data.loading rendered-here（连接过渡及尚无行、个人读数未决时复用骨架）；state.data.empty rendered-here（确认全空才显示唯一 Explore 入口；隐藏空页签条，保留探针）；state.data.error rendered-here（无行且读取失败→内联错误+重试）；state.protocol.paused rendered-here（仓位/金库暂停→对应操作禁用）；state.protocol.undeployed rendered-here（某链未部署→该链余额区标注）；state.data.index-lag rendered-here（聚合降级横幅+余额照常）；state.transaction.rejected rendered-here。

## 7. 可点击主流程（写操作——已接 useTxCenter 真实写路径）

保护期卡「去退出」→页内 `ProtectionExitDialog` 一键完整退出（用户上下文领取 + MemeverseExitHelper，原子批处理）→确认→执行→回执；缺上下文回落对应 Verse 领取中心（带链）；待办区退款行「领取」→页内确认→签名→回执（`components/verse/refund-claim.tsx`）；surface.cdp 仓位赎回=保护期 Exit 弹窗（就地多步向导）→确认→执行→仓位刷新；surface.usr 存取与 Mint/Bridge 弹窗同走动作弹窗确认（ActionDialogShell）→钱包；凭证卡→跳转对应页操作。

## 8. 错误恢复

某链 RPC 失败：先展示可读链的行，不以零补缺失值；探针结束后仍无可展示行且读取失败，复用页内 `role=alert` 与重试，重试只触发个人探针，不重载 RSC 或重置钱包。Graph 降级：余额/待办走 RPC，CDP 提示不可用时回退有界扫描。连接过渡 fallback 读取失败时重试连接过渡。

## 9. 视觉证据

DESIGN.md 四轴；待办卡=最高视觉权重（截止时间色阶：normal→warning→danger）；凭证时间线=线性分组；PositionTable/EmptyState 契约。

## 10. 数据场景

`normal`/`zero-balance`/`zero-position`/`index-lag`（聚合降级+RPC 照常）/`rpc-fail`（单链错误隔离）/`paused`/`user-rejected`；保护期/激励临期倒计时由链上时间字段驱动。
