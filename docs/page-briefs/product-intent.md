# Product Intent（定稿）— 7 路由 + 详情页五标签 + 4 嵌入动线 + 全局交互面

> 本文件为产品事实层（PRODUCT.md 只引用不复制）；与 glossary.md 共同构成 brief 的强制依据。
> 依据：OutrunBook（行级引用，路径相对 OutrunBook 根）× architecture.md §2；来源标识见 source-map.md，行号对应各自锁定版本；§ 指 architecture.md。

## 0. 受众基线（每条意图的目标用户都引自这里）

| 画像 | OB 引用 | 一句话 |
|---|---|---|
| P1 Memecoin 社区核心 | source.outrunbook.ecosystem-audience:5-14 | 要公平、抗 rug、社区掌权 |
| P2 DeFi 用户/收益农夫 | audience.md:16-25 | 生息资产要统一出口与多元用途 |
| P3 稳定币/uAsset 使用者 | audience.md:27-36 | 要稳定可跨链的价值媒介 |
| P4 杠杆/进阶玩家 | audience.md:38-47 | 用资本效率博早期份额，厌恶清算 |
| P5 Memecoin 发起人 | audience.md:49-58 | 一键多链公平启动 + 持续设施 |
| 风险三档 | source.outrunbook.ecosystem-playbooks:7-11 | 稳健（备 uAsset+普通创世）/平衡（杠杆+预购）/共建（买入+质押+DAO） |
| 专门角色 | playbooks.md:98-102；source.outrunbook.memeverse-lifecycle:71-75 | 发起人/LP/执行者（触发费分发） |
| 串联原则 | audience.md:60-62 | 一切流经 uAsset；双模块闭环 |

## 1. 页面路由（7）+ 详情页标签域

### surface.home `/` 产品落地页
- 目标用户：**陌生人/新访客**（3 秒懂这是什么+可信度判断）；回访用户经导航直接进内页
- 用户任务：看懂产品（双模块闭环）；判断可信度（营销指标）；按三档路径找到自己的入口；CTA 进产品
- 完成定义：点击 CTA 进入内页
- 页面结构：一句话定位 → 证据带（总锁定/已部署 Verse 数/累计参与地址——Graph 聚合）→ 双引擎卡 → 机制入门段 → 生命周期教育段 → 收尾 CTA（主 CTA→发现页创世视图=有意漏斗；文档外链）
- **无个性化、无用户摘要、无待办**（职责在 /portfolio 与发现页）

### surface.discovery `/memeverse/explore` 发现
- 目标用户：P1/P5（浏览与发起）；三档路径起点（playbooks.md:3）
- 用户任务：按生命周期/治理链/参与规模浏览、搜索、过滤 Verse
- 完成定义：进入目标 Verse 页
- 最重要的一个决策：**选哪个 Verse 参与**
- 机制依据：各链创世/推进/四池独立（source.outrunbook.memeverse-omnichain:9）；阶段推进需链上交易触发（source.outrunbook.memeverse-lifecycle:51）
- 阶段 tab=分组维度（创世中默认/锁定中/已解锁；不跨阶段混排，无「全部」视图）；排序/过滤项见 discovery brief

### surface.launch `/memeverse/launch` 创建（Consensus Launch）
- 目标用户：P5（发起人）
- 用户任务：设定规则（选链、创世时长 source.outrunbook.memeverse-lifecycle:22）、多链启动（无门槛无特权 source.outrunbook.memeverse-readme:25）、支付费用、跟踪跨链注册
- 完成定义：创世开启并进入阶段推进
- 最重要的一个决策：**治理链选哪条**（lifecycle.md:22、:36；治理链选择 omnichain.md:13）；次级：是否开快速创世（lifecycle.md:52-54）
- 信任面：365 天硬锁定（lifecycle.md:62）；协议保留创世判定前调参权限（lifecycle.md:77）

### surface.verse `/memeverse/[verseId]` Verse 详情单页（含五标签域）

**总览/参与（页面主体）**
- 目标用户：P1/P2/P4/P5 全参与；三档全覆盖
- 用户任务：看懂「当前阶段能做什么」——阶段×开放操作表（lifecycle.md:10-18：创世期参与/退款态领取/锁定期领 YT+加池+质押/解锁期赎回系列）；跟踪成功判定与关键时间
- 完成定义：完成任一阶段开放操作（参与/领取/退款）
- 最重要的一个决策：**以何种方式参与创世**（普通/杠杆/预购——参与面板两层决策）；成功判定双门槛独立（普通资金≥最低额度 或 杠杆利息≥最低额度，预购与债务本金不计入，lifecycle.md:35-49）
- Genesis 参与门挂载 surface.genesis-stake/surface.psm → 参与面板（直接参与/质押参与，双门可达时显选）

**交易台+Liquidity 标签（`?tab=liquidity`）**
- 目标用户：P3（结算）、P1（买入）、LP 角色（lifecycle.md:71）
- 用户任务：公开交易（Swap）；加池铸 POL 赚手续费；看懂动态费率与开池衰减期
- 完成定义：成交/流动性建立；报价纪律——参考价≠保证成交（source.outrunbook.memeverse-yt-flash-swap:71）
- 最重要的一个决策：**是否接受当前动态费率成交**——回归均衡交易付基础费，制造波动交易承担动态费（source.outrunbook.memeverse-hook:39-40）；开池 50%→1% 15 分钟衰减（:46-56）
- 前置：智能账户门槛（hook.md:73）；界面只说「授权」（Permit2 不上 UI）
- LP 分成恒 65/35；这一笔有推荐人时（swap 带了有效推荐人地址，或用户已绑定）从协议费切档位让利（推荐返佣＋被推荐人折扣——source-map source.memeverse.referral）

**POL+Yield Vault 标签（`?tab=pol|vault`，收益域）**
- 目标用户：P4（杠杆/进阶）＋平衡档（playbooks.md:53）
- 用户任务：杠杆创世（付息放大份额 source.outrunbook.memeverse-polend:7）；split/merge（锁定期内，source.outrunbook.memeverse-pol-splitter:9-16）；YT Flash Swap（买入=精确到量非花光预算 yt-flash-swap.md:66）；解锁期赎回系列；POL Mint（locked 起）/Redeem（unlocked 起）
- 完成定义：**一键完整退出**（Portfolio 保护期 Exit 弹窗，覆盖 source.outrunbook.memeverse-genesis:60-73 全部动作）——领到 LP/POL/PT/YT ≠ 完成 uAsset 本金退出；24 小时保护窗内完成
- 最重要的一个决策：**付息资产选 uAsset 还是创世积分**（份额等价，利息去向不同：国库 vs 销毁，polend.md:11-16,42-44）
- 风险边界必须呈现：损失上限=利息；无清算无预言机；创世失败利息全额退（playbooks.md:63）；利率=一次性比例非年化（polend.md:24-28）
- POLend payer/user：前端 UI 不做代付入口（合约 `genesisUser` 能力保留，前端不提供入口）

**DAO 标签（`?tab=dao`，治理域）**
- 目标用户：共建档
- 用户任务：触发结算/领取周期激励；查看国库（提案列表/站内投票当前不提供；治理工具形态待定——Cactus 弃用中、入口保持禁用）
- 完成定义：投票生效 + 激励领取（逾期并入国库不补发 dao-governance.md:51）
- 最重要的一个决策：**对提案投什么票**；治理合约类提案需超级多数（:65）
- 时间口径：周期时长读链显示实际配置值+倒计时（OB 的 90 天是示例）；激励周期非投票期；启动期不能提案（:66）；gas 提示（:55）

**Claim 标签（`?tab=claim`，领取域）**
- 目标用户：持有可领权益的参与者——稳健档的标准创世参与者（领初始 YT 与辅助池分成，lifecycle.md:69）、平衡档的杠杆参与者（领杠杆 YT，:70）与预购参与者（线性解锁逐段领，:74）、LP（领累计 LP 费，:73）；执行者为专门角色（触发费分发，:75）
- 用户任务：集中领取各类权益——YT、辅助池分成、LP 费、预购已解锁部分（lifecycle.md:15，均 From Locked）；触发费用结算（:75）；这些用户上下文领取腿是一键完整退出批次的前置步骤（genesis.md:66-71）
- 完成定义：可领权益到账（领取交易确认）。已解锁的预购份额不会自动进钱包，须本人发起领取（preorder.md:45）；领到 LP/POL/PT/YT ≠ 完成本金退出（genesis.md:73）
- 最重要的一个决策：**是否由自己触发费用结算**——非治理链触发需自付跨链费，换主池 uAsset 费 0.25% 的执行激励（现值，lifecycle.md:75）；契约把跨链费与执行激励做成结算池费卡上的两行供用户比较（components/design-system/contracts/global.md §38）
- 机制依据：领取入口 external、按地址记已领（MemeverseLauncherUpgradeable.sol:421 claimNormalYT、:444 claimNormalFees；MemeverseUniswapHookUpgradeable.sol:648 claimFeesCore）；费用结算触发面 redeemAndDistributeFees(verseId, rewardReceiver)（MemeverseLauncherUpgradeable.sol:542，执行激励 :548，费率 :102）；行为契约=components/design-system/contracts/global.md §38

### surface.portfolio `/portfolio` 统一资产与活动
- 目标用户：P2/P4（多凭证持仓管理）＋全部参与者
- 用户任务：看清「持有什么、何时能兑付成什么」；执行赎回/领取/赎回申请；管理 CDP 仓位（surface.cdp）与 USR（surface.usr）；uAsset 跨链（BridgeDialog 就地发起，无独立 bridge 页）
- 完成定义：任一资产动作完成（领取/赎回/存取）
- 最重要的一个决策：**下一步处理哪项资产**（凭证兑付时间线 = 凭证分区信息模型，source.outrunbook.reference-participation-map:30-44）
- **三分区**：①可行动（待领取/待执行赎回/保护窗倒计时/跨链在途滞留提醒）②仓位与储蓄（CDP 赎回+USR 存取就地展开；资产区 uAsset 行内「存入储蓄/面值兑换/跨链」快捷入口）③凭证（POL/PT/YT 按兑付时间线分组）；**无跨链历史区、无交易历史区**（交易历史归全局交易中心）

### surface.referral `/referral` 推荐返佣
- 目标用户：全部用户（推荐人视角）
- 用户任务：看返佣 KPI（累计收益/待领/朋友数/档位）；按当前档位调节被推荐人折扣分账（`setReferrerDiscountBps`）；逐币种领取待领返佣；看懂绑定、让利分账与返佣流水/朋友表；通过零 Gas EIP-712 签名生成 8 位 Crockford Base32 永久短码（`<origin>/ref/<CODE>`，由 OutrunBackend PostgreSQL 持久化并每日异地灾备至 R2，未建码时不提供分享链接（先签名建码），链接只承载短码、任何入口都不接受钱包地址，`/ref/<code>` 落地重定向至 `?ref=<CODE>`，由客户端捕获解析并在该链未绑定时的 swap 透传 v1 `hookData`）
- 完成定义：claimRebate 到账（逐币 pull，无批量；领取入口在 Registry）
- 最重要的一个决策：**领哪个币种的待领返佣**（以及如何分配档位让利给被推荐人折扣）
- 机制依据（source-map source.memeverse.referral，Memeverse referral spec）：每一笔公开 swap 按交易数据（hookData）携带的 v1 推荐信封（`abi.encodePacked(uint8(1), referrer)`）有效推荐人地址归因，没带有效地址才用绑定；绑定只在该链首次公开 swap 写入一次、之后任何路径不改（另有 registrar 预绑，关系按链独立；合约没有跨链通道，用户在其它链的绑定靠前端在该链的首笔 swap 带上邀请链接里的推荐人地址）；档位由推荐人的活跃被推荐人数决定（30 天 epoch，T2=15 人、T3=50 人），总让利为总费的 5%/10%/15%；推荐人把让利的一部分设为被推荐人折扣（下限 0/2.5%/5%），其余为推荐返佣；LP 恒 65%、总费率不降；返佣 730 天、折扣 365 天，从被推荐人该链首笔起算；in-kind 逐币种累积不进国库；PT/POL 不参与。前端与 subgraph 对接 `MemeverseReferralRegistry`（客户端直读档位/活跃人数/分账/待领并直调 `claimRebate`/`setReferrerDiscountBps`，subgraph 索引 Registry 事件经 `/api/referral-history` 渲染返佣流水与朋友表，数据依赖见 `surfaces.json` `surface.referral`）
- 行为契约：components/design-system/contracts/pages.md §32（含 `/ref/<code>` 落地重定向、全局 ref 捕获与 swap 侧报价/hookData 透传）

### surface.faucet `/faucet` 测试网水龙头
- 目标用户：测试网参与者
- 用户任务：领三 mock 代币（逐 token 24h 冷却 claim/batchClaim——Faucet.sol `ClaimTooSoon`、日限一次性全额 mint）；Get UUSD（PSM 面值 1:1 双向、tin/tout 费率）；生息资产（sUSDS/aUSDC）直达创世（不经 UUSD——唯一铸造入口 SP.stakeForGenesis，router-and-user-flows §4）
- 完成定义：mock 代币/UUSD 到账
- 行为契约：components/design-system/contracts/pages.md §34；batchClaim 前端只传可领集合（任一冷却中整笔回滚）

## 2. 嵌入型资产动线（4，非路由）

### surface.genesis-stake 创世质押铸 uAsset（CDP 门）
- 目标用户：P2（生息资产持有者）＋稳健档
- 用户任务：存生息资产按面值铸 uAsset（1 ETH 生息资产→1 UETH，source.outrunbook.outstake-staking-modes:7-9）；抵押继续生息、敞口自留（:3）
- 完成定义：uAsset 进入创世（一步为正典：参与面板内铸造/兑换原子直进创世=合约门机制 source.outrunbook.outstake-router:5-12；非创世语境两步天然存在）
- 最重要的一个决策：**走 CDP 门还是 PSM 门**（按持有物，faq.md:35-36）
- 三无承诺：无利息、无清算、无到期（staking-modes.md:12-15）；赎出资产≠存入资产（sy-adapters 警告 source.outrunbook.outstake-sy-adapters:33）

### surface.psm PSM 面值兑换
- 目标用户：P3（把 uAsset 当稳定币用）＋只有储备资产者
- 用户任务：USDC/USDT↔UUSD、ETH↔UETH、BNB↔UBNB 面值双向兑换（source.outrunbook.outstake-psm:7-12）；换完即结清无仓位
- 完成定义：到账（报价与执行一致 psm.md:22）
- 最重要的一个决策：**兑换方向与数量**（费率各约 0.1%、可调上限 1%，:21）
- 用途：备创世资金/日常换汇/回锚套利（:26-28）；「不产生收益，是面值进出通道」flywheel.md:46
- 挂载：surface.verse 参与面板（直进创世）/surface.portfolio Portfolio 行内入口/surface.faucet faucet Get UUSD

### surface.usr USR 储蓄
- 目标用户：P2（闲置 uAsset 生息）
- 用户任务：存 uAsset 得 suToken 份额，份额价随族利率增长（source.outrunbook.outstake-usr:3-11）；随存随取
- 完成定义：份额到账/取回到账
- 最重要的一个决策：**存哪个金库**（三族）
- 状态面：usrRate=0 未激活时存取照常不增值（:17）；预算不足利息暂停、已累积不变（:20）；禁止直接转账进金库地址（:20）
- 完整形态：三金库存取+份额/利率+未激活态照常显示

### surface.cdp CDP 仓位管理与债务赎回
- 目标用户：经 CDP 门参与的用户（仓位售后）
- 用户任务：按比例双腿赎回销债取回抵押生息资产（全赎=归还等值 uAsset；部分赎回按比例销债、剩余仓位存续——source.outstake.state-machines state-machines.md:32-40 `redeem(positionId, syRedeemed, receiver, …)`；OB 叙事 staking-modes.md:24-29）；**无增借入口（合约无 drawUAsset，source.outstake.accounting accounting.md:50）**
- 完成定义：生息资产到账、仓位结清
- 最重要的一个决策：**赎出资产选什么**（适配器矩阵，staking-modes.md:27）
- 联动约束：经 CDP 门创世的仓位，赎回需另行持有等值 uAsset（source.outrunbook.outstake-router:29）；跨链出去的 uAsset 需先桥回（:17）

## 3. 全局交互面（surface.global，非路由）

- 交易中心：承载 state.transaction.authorizing、交易签名至终态（见状态矩阵） 交易状态 + 报价/滑点纪律（router.md:20-23 预览非保证、设最低到账保护线）
- 跨链消息详情：三阶段状态机（发送/到账/落位 omnichain.md:31-43）+ 滞留手动恢复（:34）+ 份额 vs 裸币核验（:51）→ 归交易中心
- 通知中心：当前不提供——待办提醒由 Portfolio ①可行动区 + 操作完成 toast 承接
- 部署环境身份（由部署 origin 决定）、链选择器（钱包链切换）、钱包选择器、locale 切换：意图以 architecture §2/§5/§6 为准 + 治理链概念（omnichain.md:13）为链感知语境（对齐 component-contract.md「链感知」口径）
- 语言政策基线：「专有词保留英文，解释用中文」（source.outrunbook.reference-glossary:3）+ 分层语气
