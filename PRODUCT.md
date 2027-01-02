# Outrun DApp 产品规格

> 状态：现行。本文件是产品范围的聚合入口，不复制各主题的真源内容；与真源冲突时以真源为准，并在同一次改动内修正本文件。

## 0. 真源与冲突处理

| 主题 | 真源 |
| --- | --- |
| 产品意图：用户任务、完成定义、关键决策、动线挂载 | `docs/page-briefs/product-intent.md` |
| 路由、全局交互面、嵌入动线登记 | `docs/page-briefs/surfaces.json` |
| 架构、账户模型、数据边界、验收门 | `docs/architecture.md` |
| 用户术语与双语文案 | `docs/page-briefs/glossary.md` |
| 链上事实：合约、ABI、部署 | `docs/page-briefs/source-map.md` |
| 视觉与设计系统 | `DESIGN.md`、`docs/design-system/README.md` |

- 冲突处理：叙事与用户解释以 OutrunBook 为准；机制是否被强制以合约入场校验为准（`AGENTS.md:19-36`）。
- 本仓内，`docs/architecture.md` 与 `docs/page-briefs/*` 高于本文件；登记冲突在同一改动内修正（`docs/page-briefs/README.md:3`）。
- 引用缩写：`OB:` = `~/Web3Project/OutrunBook/` 根。

## 1. 产品定义与范围

Outrun DApp 是 Memeverse 与 OutStake 的统一客户端。Memeverse 承担 Memecoin 的创建、交易、流动性与治理；OutStake 承担 uAsset 的发行、储蓄与仓位管理。OutStake 对终端用户隐藏：不设独立品牌页，uAsset 铸造与兑换、USR 储蓄、CDP 仓位赎回以嵌入动线进入 Memeverse 参与流程与 `/portfolio`（`docs/architecture.md:74`）。

| 维度 | 现行范围 |
| --- | --- |
| 路由 | 7 条产品路由、1 条内部工具页、4 条嵌入动线、1 个全局交互面（`docs/architecture.md:60-72`） |
| 详情页 | 单页承载五个标签域（§4） |
| 数据 | 唯一数据源为链上（RPC + 各链 subgraph）；页面经 `lib/data/site-data.ts` 取数，无第二数据源、构建开关或预置数据快照（`AGENTS.md:52`） |
| 语言 | en / zh；每页单语渲染，默认 en，zh 带 `/zh` 前缀（`docs/page-briefs/surfaces.json:2-10`） |
| 网络 | 环境=部署实例身份（Production mainnet / Staging·Preview testnet `testnet.<domain>`）；链集与地址以 `environments/<env>/network.json` 与 `deployments/<env>/*.json` 为唯一来源，不写死（`docs/page-briefs/global-interactions.md:8-12`） |
| 准入 | 创建 Verse 无门槛、无特权（`OB:memeverse/README.md:25`） |

## 2. 用户与任务

| 画像 | 核心任务 | 主要入口 |
| --- | --- | --- |
| P1 Memecoin 社区核心 | 公平启动、抗 rug、社区掌权 | `/memeverse/explore`、Verse 详情 |
| P2 DeFi 用户 / 收益农夫 | 生息资产的统一出口与多元用途 | 参与面板、`/portfolio` |
| P3 稳定币 / uAsset 使用者 | 稳定、可跨链的价值媒介 | PSM 动线、`/portfolio` |
| P4 杠杆 / 进阶玩家 | 用资本效率换取早期份额，无需清算 | 参与面板、POL / Vault 标签 |
| P5 Memecoin 发起人 | 一键多链公平启动与持续设施 | `/memeverse/launch` |

- 画像与任务逐条引自 `docs/page-briefs/product-intent.md:6-19`。
- 三档参与路径：稳健（uAsset + 普通创世）、平衡（杠杆 + 预购）、共建（买入 + 质押 + DAO）（`OB:ecosystem/playbooks.md:7-11`）。

## 3. 页面路由

| ID | 路由 | 职责 | 规格 |
| --- | --- | --- | --- |
| surface.home | `/` | 落地页：定位、链上营销指标证据带、双引擎卡、机制与生命周期教育、CTA；无个性化摘要 | `docs/page-briefs/home.md` |
| surface.discovery | `/memeverse/explore` | Verse 列表按生命周期阶段分组（创世中默认、锁定中、已解锁），阶段内排序、链 / 资产族 / 创世模式过滤、搜索；不跨阶段混排，无「全部」与「退款」标签 | `docs/page-briefs/memeverse-discovery.md` |
| surface.launch | `/memeverse/launch` | Consensus Launch 注册：参数、symbol 校验、多链选择、费用报价、提交与跨链注册状态 | `docs/page-briefs/memeverse-create.md` |
| surface.verse | `/memeverse/[verseId]` | 详情单页；五标签 liquidity/pol/vault/dao/claim：头卡与成功判定、参与面板、交易台持久区 | `docs/page-briefs/verse-overview.md`、`verse-trade.md`、`verse-yield.md`、`verse-governance.md` |
| surface.portfolio | `/portfolio` | 统一资产与活动：全链余额、uAsset / SY 资产、CDP 仓位与债务赎回、USR 储蓄、GenesisCredit 与 POL/PT/YT 凭证、待领取项、跨链在途与滞留；跨链发起就地 `BridgeDialog` | `docs/page-briefs/portfolio.md` |
| surface.referral | `/referral` | 推荐返佣：邀请链接、返佣 KPI、逐币种领取、绑定与档位让利分账、流水 | `components/design-system/contracts/pages.md` §32 |
| surface.faucet | `/faucet` | 测试网水龙头：三 mock 代币 24 小时冷却领取、Get UUSD（PSM 面值 1:1）、生息资产直达创世 | `components/design-system/contracts/pages.md` §34 |
| surface.design-system | `/design-system` | 设计系统活体回归面；不进导航 | `components/design-system/showcase.tsx` |

- 职责与数据依赖逐条登记在 `docs/page-briefs/surfaces.json:14-227`；页面动线与决策点见 `docs/page-briefs/product-intent.md:21-103`。
- 动态段 `[verseId]` 为链上 `uint256` verseId；外部直连 `/en/**` 由 `proxy.ts` 307 收敛到无前缀 canonical（`docs/page-briefs/surfaces.json:2-10`）。

## 4. 详情页标签域

| 标签 | 域 | 核心动作 | 关键约束 |
| --- | --- | --- | --- |
| `liquidity` | 交易与流动性 | Swap、加池铸 POL、领取 LP 费 | 动态费率；参考价不等于保证成交；LP 分成恒 65/35，推荐让利只从协议份额切（source-map source.memeverse.referral） |
| `pol` | 杠杆创世 | 付息放大创世份额、POL 铸造与赎回、split/merge、YT Flash Swap | 损失上限为利息；无清算、无预言机；创世失败利息全额退；完整退出一键原子完成（Portfolio 保护期 Exit 弹窗，覆盖 genesis.md:60-73 全部动作），须在 24 小时保护窗内完成 |
| `vault` | 收益库 | 解锁期赎回系列 | 兑换与赎回口径以组件契约为准 |
| `dao` | 治理 | 查看国库、触发结算、领取周期激励 | 提案列表与站内投票当前不提供；治理工具形态待定（Cactus 弃用中，工具入口保持禁用）；周期与划拨比例读链显示实际值 |
| `claim` | 领取 | 领取 YT、辅助池分成、LP 费、预购已解锁份额；触发费用结算 | 已解锁预购份额须主动领取；领到 LP/POL/PT/YT 不等于完成本金退出；结算触发可选自付跨链费换 0.25% 执行奖励 |

- 业务口径见 `docs/page-briefs/product-intent.md:43-81`；界面用词见 `docs/page-briefs/glossary.md`。

## 5. 嵌入型资产动线

| ID | 动线 | 机制口径 | 挂载 |
| --- | --- | --- | --- |
| surface.genesis-stake | 创世质押铸 uAsset | 存入生息资产按面值铸出 uAsset，抵押继续生息；无利息、无清算、无到期 | 参与面板、`/portfolio` |
| surface.psm | PSM 面值兑换 | 储备资产与 uAsset 1:1 双向兑换，即换即结清；费率约 0.1%，上限 1%，以界面显示为准 | 参与面板、`/portfolio`、`/faucet` |
| surface.usr | USR 储蓄 | uAsset 存入得 suToken，份额价格随族利率增长；随存随取；族利率未激活时存取照常、份额不增值 | `/portfolio` |
| surface.cdp | CDP 仓位赎回 | 按比例双腿赎回销债并取回抵押；全赎为归还等值 uAsset；唯一减借路径，无增借入口 | `/portfolio` |

- 目标用户、完成定义与状态面见 `docs/page-briefs/product-intent.md:105-134`。

## 6. 全局交互面

| ID | 交互面 | 现行形态 |
| --- | --- | --- |
| 部署环境身份（非交互） | 主网 / 测试网 | 环境由部署 origin/构建身份决定，无站内切换控件；链选择器列当前环境清单链集；测试网环境持续显示测试网标识 |
| surface.chain-selector | 链选择器 | 切换页面链，钱包静默跟随；不写 URL、不切数据源；信息页不渲染 |
| surface.wallet-selector | 钱包选择器 | Privy 连接、活动账户选择；承载连接与错误态（能力检测未接线） |
| surface.transaction-center | 交易中心 | 逻辑承载面；当前由各流程动作弹窗 `ActionDialogShell` 与三步状态条 `TxStatus` 实现，无独立面板 |
| surface.message-details | 跨链消息详情 | 纯转账两阶段（发送、到账），质押类三阶段（发送、到账、落位）；各阶段独立成败；滞留态提供恢复路径 |
| surface.notifications | 通知中心 | 当前不实现；待办由 `/portfolio` 可行动区与操作完成 toast 承接 |
| surface.locale-switcher | 语言切换 | `/{locale}` 路径切换；保留当前路径与查询参数，整页单语 |

- 面板清单与状态承载见 `docs/page-briefs/global-interactions.md:8-44`。
- 跨链重试仅允许用户钱包自付的开放 `lzReceive` 调用；禁止赞助或服务端中继（`AGENTS.md:97`）。

## 7. 数据、状态与执行契约

- **单一数据源**：页面经 `lib/data/site-data.ts` 取数；客户端组件只用 `lib/data` 的在册面，可用面以 `eslint.config.mjs` 白名单为准。不存在链下第二数据源、构建开关或数据快照（`AGENTS.md:52`）。
- **缺失值**：未读到的字段为 `null`，禁止以 `0` 或近似值顶替。null 槽默认整槽不渲染；仅经济体卡信号区与首页 KPI 带允许 `unavailable` 结构性占位（`AGENTS.md:54`）。
- **跨链聚合**：累计募集、参与人数、市值、供应量为可读链的部分和；单链读取失败时跳过该链，不将整槽置 `null`（`AGENTS.md:55`）。
- **可用性**：数据不可得不得构成禁用功能或交白屏的理由；只降级链上确实不存在的字段（`AGENTS.md:56`）。
- **状态覆盖**：状态词汇以 `docs/page-briefs/state-catalog.md` 为准；每个状态在页面 brief 标注 `rendered-here`、`delegated` 或 `N/A`；异步状态映射见 `components/design-system/state-matrix.md`（`docs/page-briefs/README.md:8`）。
- **链上执行**：Memeverse 写操作以 EIP-7702 Type-4 在 Kernel 中原子执行 `approval? → beginAccountSession → Router → endAccountSession`，gas 由用户自付；batch 内任一调用失败整笔回滚（`docs/architecture.md:23`、`docs/architecture.md:273`）。
- **术语与文案**：用户侧术语以 `docs/page-briefs/glossary.md` 为准，不得新造同义词；Kernel、session、PSM、CDP、SY 等机制词不进界面，Permit2 统一称「授权」（`docs/page-briefs/glossary.md:3-4`）。

## 8. 质量门槛

- 日常：`pnpm typecheck && pnpm lint && pnpm test`；交付前：`pnpm gates`（`AGENTS.md:5-11`）。
- UI 变更在真实浏览器中按受影响状态截图，zh 与 en 各一轮，覆盖 loading、pending、success、error、empty；过完整性与品质两道闸（`AGENTS.md:64-69`）。
- `pnpm test:e2e` 仅做冒烟与 axe，不判设计品质，不覆盖弹窗与瞬态，不能替代人工验收（`AGENTS.md:69`）。
- 设计硬约束见 `docs/design-system/README.md:36-47`；token、组件与文案规则见 `docs/design-system/`。

## 9. 非目标

- 独立 OutStake 品牌页，以及 `/outstake`、`/outstake/[market]`、`/positions`、`/bridge`、`/account` 路由（`docs/architecture.md:74`）。
- 通知中心；待办提醒由 `/portfolio` 可行动区与操作完成 toast 承接（`docs/page-briefs/global-interactions.md:37-39`）。
- DAO 提案创建与执行（治理工具形态待定，Cactus 弃用中）；提案列表与站内投票当前不提供（`docs/page-briefs/product-intent.md:70`）。
- POLend 代付入口；合约保留 `genesisUser` 能力，前端不提供（`docs/page-briefs/product-intent.md:66`）。
- 赞助或服务端中继的跨链重试；仅允许用户自付的开放 `lzReceive` 调用（`AGENTS.md:97`）。
- 第二数据源、预置数据或构建开关；阶段推进、费分发与治理结算均为 permissionless 手动触发，无 keeper（`AGENTS.md:52`、`docs/architecture.md:67`）。
