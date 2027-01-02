# 领域组件契约

> ⚠️ 本文所有**示例界面内容**（POL 字段、版面）仅为视觉演示，不代表产品 UI/UX；**可继承的是行为契约**（状态集/键盘/aria/文案规则/数字规则）。
> 约束：本契约只定义行为与状态，不接业务合约、不建 React 应用、不新增依赖。视觉全部引用 `components/design-system/tokens.css`（契约见 token-contract.md）。文案遵循消费化语言（无极客符号；机制词按 §2 术语表）。
> 通用状态集（每个组件按适用子集实现）：default / hover / focus / active / disabled / loading / error / empty。
> 通用规则：数字字段一律 `[data-numeric]`（小号默认等宽 + tabular-nums）；展示级金额（≥ `--text-lg`）用 `--font-num`（正文家族，默认 tabular）；focus=青 2px 外环全站唯一；图标=lucide 体系命名；reduced-motion 见 motion-and-a11y.md。
> 输出收账框 a11y（field-head 标签+只读 output 行，§17-§26 通用）：field 容器 `role="group"`+`aria-labelledby`（React `useId`），head 标签 span 挂同 id；各 `<output>` 带组合 `aria-label`（字段标签文案+代币符号，同输入框组合式先例）——模式补全（标签与数值行有程序化关联，读屏快捷导航/变更播报有名）；pol-split-merge 无输出区、pol-redeem-lp 走 dl dt/dd 语义，均不适用。正向断言层=`e2e/a11y.spec.ts`（路由表全页 axe 基线对比，不开弹窗）；弹窗态没有自动化断言，按 `docs/design-system/agent-workflow.md` §3.2 用 agent-browser 逐态核对。

## 分册索引

契约正文按域拆成五册，本章节表是唯一编号源：正文里的 `§N` 指本表编号，取全文请到对应分册。

| 章节 | 组件 / 面 | 分册 |
| --- | --- | --- |
| §1 | AmountInput（金额输入） | [`primitives.md`](contracts/primitives.md) |
| §2 | AssetSelector（资产选择） | [`primitives.md`](contracts/primitives.md) |
| §3 | ChainSelector（链选择） | [`primitives.md`](contracts/primitives.md) |
| §4 | TokenPair（代币对展示） | [`primitives.md`](contracts/primitives.md) |
| §5 | VerseStage（生命周期阶段） | [`primitives.md`](contracts/primitives.md) |
| §6 | PositionTable（仓位表） | [`primitives.md`](contracts/primitives.md) |
| §7 | ActionDialogShell（动作弹窗确认） | [`global.md`](contracts/global.md) |
| §8 | TransactionStatus（交易中心状态） | [`global.md`](contracts/global.md) |
| §9 | AccountCapability（账户能力） | [`primitives.md`](contracts/primitives.md) |
| §10 | EmptyState（空态） | [`primitives.md`](contracts/primitives.md) |
| §11 | LifecycleTabs（生命周期导航 · 已落地） | [`verse.md`](contracts/verse.md) |
| §12 | EconomyCard（经济体卡 · 已落地） | [`verse.md`](contracts/verse.md) |
| §13 | PageIntro / SectionHeading（页面结构原子 · 已落地） | [`primitives.md`](contracts/primitives.md) |
| §14 | ParticipationPanel（创世参与面板 · 已落地） | [`verse.md`](contracts/verse.md) |
| §15 | CurrentAction（当前行动卡 · 已落地） | [`verse.md`](contracts/verse.md) |
| §16 | CreateForm（创建 Memeverse 表单 · 已落地） | [`pages.md`](contracts/pages.md) |
| §17 | PolMintDialog（Mint POL 弹窗 · 已落地） | [`verse.md`](contracts/verse.md) |
| §18 | VaultActions（Yield Vault 操作卡 · 已落地） | [`verse.md`](contracts/verse.md) |
| §19 | PT/YT 双生井（`.pol-twin` · 已落地） | [`verse.md`](contracts/verse.md) |
| §20 | PolSplitMergeDialog（Split/Merge 操作弹窗 · 已落地） | [`verse.md`](contracts/verse.md) |
| §21 | PolRedeemPtYtDialog（Redeem PT/YT 操作弹窗 · 已落地） | [`verse.md`](contracts/verse.md) |
| §22 | PoolAddLiquidityDialog（Add Liquidity 弹窗 · 已落地） | [`verse.md`](contracts/verse.md) |
| §23 | PolRedeemLpDialog（Redeem POL 弹窗 · 已落地） | [`verse.md`](contracts/verse.md) |
| §24 | PoolRemoveLiquidityDialog（Remove Liquidity 弹窗 · 已落地） | [`verse.md`](contracts/verse.md) |
| §25 | SwapPanel 代币选择（Swap 卡双侧可选 · 已落地） | [`verse.md`](contracts/verse.md) |
| §26 | PolFlashSwapDialog（Flash Swap 弹窗 · 已落地） | [`verse.md`](contracts/verse.md) |
| §27 | 链接钮（链接渲染的按钮 · 已落地） | [`global.md`](contracts/global.md) |
| §28 | DaoFundDialog（DAO 资金明细弹窗族 · 已落地） | [`verse.md`](contracts/verse.md) |
| §29 | PortfolioZoneTabs（移动端分区页签 · 已落地） | [`portfolio.md`](contracts/portfolio.md) |
| §30 | AssetActionsSheet（资产底部操作面板 · 已落地） | [`portfolio.md`](contracts/portfolio.md) |
| §31 | VerseShare（Verse 分享组+弹窗 · 已落地） | [`verse.md`](contracts/verse.md) |
| §32 | Referral 页（/referral 推荐返佣） | [`pages.md`](contracts/pages.md) |
| §33 | UserDataGate（用户数据闸门） | [`global.md`](contracts/global.md) |
| §34 | Faucet 页（/faucet 测试网水龙头） | [`pages.md`](contracts/pages.md) |
| §35 | ProtectionExitDialog（保护窗 Exit 弹窗） | [`verse.md`](contracts/verse.md) |
| §36 | LoginDialog（登录弹窗 · 已落地） | [`global.md`](contracts/global.md) |
| §37 | 写链路基建（components/global/ · lib/web3/） | [`global.md`](contracts/global.md) |
| §38 | ClaimCenter（领取中心 · 第五签） | [`global.md`](contracts/global.md) |
| §39 | ui 原语 data-binding 契约（components/ui/*.tsx） | [`primitives.md`](contracts/primitives.md) |
| §40 | PolBalanceLive（POL 卡余额活读） | [`verse.md`](contracts/verse.md) |
| §41 | POL 卡市场价 gauge 读数（null 槽位） | [`verse.md`](contracts/verse.md) |
| §42 | PortfolioLiveZone（portfolio 个人区活读 · 已落地） | [`portfolio.md`](contracts/portfolio.md) |
| §43 | Portfolio 代币 symbol ticker 语音（组合页 symbol 错位） | [`portfolio.md`](contracts/portfolio.md) |
| §44 | Verse 未注册链空态（`verse-unlanded-notice`） | [`verse.md`](contracts/verse.md) |
| §45 | Verse 详情页视角链（?chain= + 页面链镜像件） | [`verse.md`](contracts/verse.md) |
| §46 | PendingDeployment（Yield Vault / DAO 未部署空态） | [`verse.md`](contracts/verse.md) |
| §47 | PoolPositionProvider 三件套（池卡 池/我的 双面切换） | [`verse.md`](contracts/verse.md) |
| §48 | CrossChainTransfers（跨链转账状态） | [`global.md`](contracts/global.md) |
| §49 | Verse 详情页数据源不可读态（未命中分流） | [`verse.md`](contracts/verse.md) |
| §50 | ComplianceAckDialog（合规确认弹窗 · 全局写前门控） | [`global.md`](contracts/global.md) |
