# Source Map — 合约/数据事实唯一引用登记

> 本文件是所有页面 brief 引用链上事实的**唯一登记处**：brief 只允许引用本表登记的 commit+路径+章节，不得凭记忆写 ABI、地址、函数签名或部署数值。

## 1. 基线 commit

| 仓库 | 基线 commit | 提交 subject | 工作树 |
|---|---|---|---|
| Memeverse（`/home/azkrale/Web3Project/Memeverse`） | `6f026e1` | `docs: swap spec step order matches code - reserve floor before PSM allowance reset (gate:fast pass)` | — |
| OutStake（`/home/azkrale/Web3Project/OutStake`） | `ecc67c1` | `docs(deployment): wrapper tier mechanism is FOUNDRY_PROFILE=tN profiles (not --optimizer-runs CLI)`（部署机器轮收尾） | — |
| OutrunBook（`/home/azkrale/Web3Project/OutrunBook`） | main `d8f167f`（zh 分支 `9ee861d` 同步） | `docs(memeverse): document post-launch POL supply entries — mintPOLToken from Locked, redeemMemecoinLiquidity from Unlocked` | — |

> **复核注记**：M/S 条目及 brief 内全部带行号引用已按当前基线（Memeverse `782a672`、OutStake `0ab9782`、OutrunBook main `d8f167f`——内容与 `87d68d9` 相同，仅叠加重基线时的 GitBook 同步提交）完成行级复核：方法=两仓「登记时点→基线」变更文件清单 × 全部引用求交集，未变文件引用自动成立，变更文件逐锚点打印核对。OutStake 基线推进轮（ `37063aa`→`0ab9782`，用户裁决取实际 HEAD，登记见 architecture §25）：交集 = S1/S4/S8/S11 四文件，diff 仅为 §24 已登记的 PSM 收敛 USDC 单腿与 owner-only `setFeeRecipient` 规格化，S 条目引用的机制锚点（Genesis 双路径门、`stakeForGenesis` 唯一铸造入口、面值 1:1/tin-tout/stockCap/dust、Faucet 三 mock `addToken` 日限 1,000,000×1e18）原文成立，零漂移；Memeverse 基线未动（前轮 7 处行号锚点修正保持有效）。Memeverse 与 OutStake 基线推进轮（ `782a672`→`e327abb`、OutStake `0ab9782`→`ecc67c1`，用户裁定以 nonce-4 部署实况为准，登记见 architecture §26）：同法交集 = S10 `test/support/Faucet.sol` 与 S11 `script/deploy/OutstakeScript.s.sol`——Faucet 新增 credit-pot 面（`addHeldToken`/`claimHeld`/`batchClaimHeld`/`bootstrapGenesisCredit` 及 `InsufficientFaucetBalance`/`BootstrapAlreadyDone`/`HeldTokenTransferFailed`），S10 原 `claim`/`batchClaim`/`addToken`/`ClaimTooSoon`/`UnsupportedToken`/`InvalidDailyLimit` 锚点原文成立；S11 的 `_deployMockERC20` 部署 Faucet+三 mock 并 `addToken` 各登记 1,000,000×1e18 不变（credit 注池由部署编排层 `deploy-all.sh` 阶段 13 完成，非仓内脚本）；Memeverse 侧 M1–M15 零交集（区间未触及 `docs/spec/`，`src/` 仅 SwapRouter 构造器检查外移，无 M 条目直接引用该文件）。此后基线再推进时重跑同一方法。工作树列停用（裁定：真源仓工作树状态与前端无关，产物一律自冻结 commit 导出）。

## 2. Kernel / CSP / 架构证据

| 证据 | 值/路径 | 校验 |
|---|---|---|
| ZeroDev Kernel V3.3 tag commit | `cd697c7e21715d015e0643af22310a99aa17433b`（`v3.3`） | `docs/architecture/kernel-v3.3-evidence.md`（sha256 `01e0ebc67c9e9662…`） |
| CSP origin 注册表 | `docs/security/csp-origins.json` | sha256 `4b236352fe87ab4f…`（v7：runtimeOrigins 加回监控项目 ingest 槽与 /csp-report 中转登记，version 6 的 sentry 槽移除已由本版取代；v6：runtimeOrigins 移除未接线的 sentry 登记槽；v5：移除退役 BSC Testnet 的两个 RPC origin；v4：`directives` 收缩为 proxy 实际消费的三组 connect/frame/child，其余指令以 `proxy.ts` 为唯一所有者；v3 曾增 BSC dataseed origin，Origin 先登记再放行 §14；重算） |
| 唯一架构真相 | `docs/architecture.md` | sha256 `8a8188cee67eb443…`（§14 nonce 消费面登记（站点代码不输出内联脚本、不再读 `x-nonce`）轮；§14 `default-src` 下发与指令取值锁轮；§14 style-src 取值登记与取值锁轮；§14 COOP 落地与响应头锁轮；§13 监控接线轮：实现状态改为已接线、地址不发送与 CSP 同源中转口径；§12/§33 CSP nonce 证明进 CI 轮；§13 监控面实现状态化与 Sentry 依赖移除轮；§15 移除监控接入门项；§41 测试网 Stake 来源收到水龙头覆盖范围；§40 subgraph 三网重部署 + 钱包边界套件对齐实况轮；§37 nonce-8 地址切换 + ABI v1-rc4 轮 + subgraph 守卫轮 + §12 审计闸与 pre-push 两项检查登记；§2/§5/§14 退役链与段根跳转现行态更正；重算） |
| pnpm-lock | `pnpm-lock.yaml` | `docs/page-briefs/pnpm-lock.sha256`（重出=`scripts/write-file-hash.mjs`；CI=`check-lock-hash.mjs`） |
| ABI 冻结 manifest（阶段 4） | `contracts/abi/v1-rc5/manifest.json`（38 份 ABI + 三链合约/codehash/Kernel） | sha256 `4f3ea8addc7e845c…`（CI=check-abi-manifest.mjs；版本目录取 `scripts/deployment-schema.mjs` 的 `CURRENT_ABI_VERSION`；`v1-rc/`、`v1-rc2/`、`v1-rc3/` 已按 §36 口径移除；重算） |
| deployments 链配置（阶段 4） | `deployments/{11155111,84532,421614}.json` | sha256 `46459a7b5727cb98…`(11155111)/`6bfd2fac4c67b57e…`(84532)/`3ee4d90edfccb45b…`(421614)（nonce-9；重算） |

上表在仓文件（CSP 注册表、architecture、ABI manifest、deployments）改动后，在同一改动里把对应哈希重算为工作树文件 sha256 的前 16 位（`sha256sum <file> | cut -c1-16`）；登记值与文件不一致即登记过期。

## 3. 引用规则（brief 强制）

1. 链上机制事实（函数、费率语义、状态机、金额关系）→ 只能引用本表登记的 commit 下的文件+章节；`sourceRef` = 仓库相对路径 + 章节/commit，禁止 `/home/...` 绝对路径。
2. 部署地址/ABI tuple：brief 一律不写；实装阶段由冻结 ABI/manifest 提供（brief 中标「依赖冻结 ABI/manifest 后确认」）。
3. OutrunBook：产品叙事以此为准；与合约 spec 冲突时机制以 spec 为准、冲突登记 architecture §20/§21 流程处理，Agent 不裁决。
4. 本表任何新增/变更 → brief 相应字段必须回溯核对。

## 4. Bootstrap owner

`package.json` / `pnpm-lock.yaml` / `pnpm-workspace.yaml` / `.node-version` / `.prettierrc.json` / `.prettierignore` / `scripts/{check-runtime,bootstrap-pnpm,write-file-hash}.mjs` 的所有权规则见 [`bootstrap-contract.md`](bootstrap-contract.md)。

## 5. 事实引用矩阵（路径均为各自仓库相对路径）

### 5.1 Memeverse @ `6f026e1`

| # | 路径 | 覆盖的 brief 事实 |
|---|---|---|
| M1 | `docs/spec/swap/swap-flow.md` | 普通_swap 流程、account session 事实、PSM 储备卖出资金流 `swapExactInToReserve`（R-04 交易台、GS-01/账户子机） |
| M2 | `docs/spec/swap/swap-integration.md` | swap 集成边界；§3.4 储备腿入口 `swapExactInToReserve`（exact-in、PSM 双绑定、两份 floor、无新事件）（R-04 交易台） |
| M3 | `docs/spec/swap/permit2.md` | Permit2 授权流（R-04 交易台；界面只说「授权」） |
| M4 | `docs/spec/swap/yt-flash-swap.md` | YT Flash Swap（R-04 交易台、R-04 Vault） |
| M5 | `docs/spec/swap/uniswap-v4.md` | 池/动态费率/LP 事实（R-04 Liquidity）；referral 规则：单层无绑定/自推荐合法/按链独立（:106，R-06） |
| M6 | `docs/spec/verse/accounting.md` | Verse 记账、POL/PT/YT 份额（R-04 Vault） |
| M7 | `docs/spec/verse/lifecycle-details.md` | 生命周期/关键时间（R-02、R-04） |
| M8 | `docs/spec/verse/registration-details.md` | 注册参数/symbol 校验/费用（R-03，唯一来源） |
| M9 | `docs/spec/verse/state-machines.md` | Verse 状态机（R-02、R-04） |
| M10 | `docs/spec/governance/governance-yield-details.md` | 治理时钟 timestamp/提案/奖励（R-04 DAO、R-05 收益库待执行赎回） |
| M11 | `docs/spec/interoperation/interoperation-details.md` | 跨链消息/桥（GS-5 跨链消息详情、R-05 BridgeDialog） |
| M12 | `docs/spec/interoperation/layerzero-oapp-oft.md` | LayerZero OApp/OFT（GS-5、R-05） |
| M13 | `docs/spec/polend/genesis.md` | 杠杆 Genesis/payer-user 分离（R-04 Vault/参与面板） |
| M14 | `src/swap/MemeverseUniswapHookUpgradeable.sol` | Hook 行为（R-04 Liquidity）；referral：`claimRebate`/`pendingRebateOf`/`setReferrerRebateBps`（:895-943、R-06） |
| M15 | `docs/GLOSSARY.md` | Referral rebate 定义（Rebate in-kind/逐币累积不进国库 :34；referrer=`encodePacked` 前 20 字节打包 :33；R-06） |

### 5.2 OutStake @ `ecc67c1`

| # | 路径 | 覆盖的 brief 事实 |
|---|---|---|
| S1 | `docs/spec/router/router-and-user-flows.md` | 用户流/Genesis 门（genesisByPSM/genesisByToken/genesisBySY/leveragedGenesisByPSM、SP.stakeForGenesis）（R-04、R-05、EF-1）；R-07 /faucet 生息资产去向口径（sUSDS/aUSDC 直接 stakeForGenesis 进创世、不经 UUSD） |
| S2 | `docs/spec/position/accounting.md` | CDP 记账/open-term（drawUAsset 已删除，partial redeem 唯一减借）（R-05、EF-1、EF-4） |
| S3 | `docs/spec/position/state-machines.md` | 仓位状态机/赎回（R-05、EF-4） |
| S4 | `docs/spec/protocol.md` | 协议总貌（R-05） |
| S5 | `docs/spec/common-foundations.md` | 共同基础（金额/份额域约定） |
| S6 | `docs/spec/yield/yield-adapters.md` | SY 适配器（EF-1、EF-4） |
| S7 | `docs/spec/yield/oracles-and-integrations.md` | 预言机（R-05） |
| S8 | `docs/spec/psm/peg-stability-module.md` | PSM 面值兑换/tin-tout/stockCap/dust（EF-2、R-05）；R-07 /faucet Get UUSD 弹窗机制口径（UUSD 唯一获取路径） |
| S9 | `docs/spec/usr/usr-vaults.md` | USR 金库/suToken/usrRate/accrualIndex（EF-3、R-05） |
| S10 | `src/assets/omnichain/OutrunOFTUpgradeable.sol` | uAsset OFT 口径：send/quoteSend/endpoint、源链销毁与目标链铸造（T10 到账判据） |
| S11 | `docs/spec/common-foundations.md`（OFT 小节） | OFT 共同基础：endpoint id、消息选项、销毁量口径（T10） |
| S12 | LayerZero protocol lib `MessagingChannel.sol` / `EndpointV2.sol`（commit `9c741e7`） | `lazyInboundNonce`、`inboundPayloadHash` 与 `PacketSent` 头部布局（T10 双读数判据） |
| S13 | devtools `OAppSenderUpgradeable.sol` / `OFTCoreUpgradeable.sol`（commit `128b6978`） | OFT 发送与 compose 口径（T10 / P4） |
| S10 | `test/support/Faucet.sol` | 测试网水龙头（R-07）：`claim`/`batchClaim` 每注册代币 24h 冷却（`ClaimTooSoon`）、日限一次性全额 mint、错误面 `UnsupportedToken`/`ClaimTooSoon`/`InvalidDailyLimit` |
| S11 | `script/deploy/OutstakeScript.s.sol` | 测试网 mock 接线（R-07）：`_deployMockERC20` 部署 Faucet+MockUSDC/MockSUSDS/MockAUSDC（均 18-dec）并 `addToken` 各登记日限 1,000,000×1e18 |

### 5.3 OutrunBook @ main `d8f167f`（zh 分支 `9ee861d` 同步；产品叙事真相源）

| 层 | 文件/目录 |
|---|---|
| 意图层 | `vision.md`、`ecosystem/audience.md`、`ecosystem/business-model.md`、`ecosystem/flywheel.md`、`ecosystem/playbooks.md`、`.agents/skills/product-vision/`、`.agents/skills/user-personas/`、`.agents/skills/value-proposition/`、`.agents/skills/intended-vs-implemented/` |
| 模块层 memeverse/ | `genesis.md`、`preorder.md`、`lifecycle.md`、`four-pools.md`、`polend.md`、`pol-splitter.md`、`yt-flash-swap.md`、`hook.md`、`dao-governance.md`、`memecoin-staking.md`、`omnichain.md`、`genesis-credit.md`、`vs-pump-fun.md` |
| 模块层 outstake/ | `uasset.md`、`sy-adapters.md`、`psm.md`、`usr.md`、`router.md`、`staking-modes.md`、`omnichain.md` |
| 参考层 | `reference/glossary.md`、`reference/faq.md`、`reference/participation-map.md` |

引用规则：产品叙事以 OutrunBook 为准、机制以合约 spec 为准；冲突登记 §6 对账区不裁决（architecture §20/§21）。

## 6. 对账区（叙事与机制张力登记，Agent 不裁决）

当前无未决项。已解决项的现行口径直接落在本表之外：叙事侧=OutrunBook 当前基线，界面侧=各 brief 与 `docs/design/decision-log.md`。

| spoke 发起注册的 native-drop 交付形态 | `MemeverseRegistrarOmnichain.sol:55-68` 注释称 drop 资助 center 链扇出（"the center-chain receive path can forward native value"）；LayerZero 官方文档（options 页）定义 receive-option value = lzReceive 的 msg.value；但 LayerZero 参考 executor 的 `nativeDropAndExecute302`（messagelib/contracts/Executor.sol:191-210）把 drop 以裸 call 送进 OApp **余额**、lzReceive msg.value=0；官方 Integration Checklist 亦警告 "it's not guaranteed the message will be delivered as expected"。**实测（测试网）**：drop 以 lzReceive msg.value 形态交付时全链路落地（EXP1：hub Registration 事件 + 扇出包发出）；不带 value 则 hub `InsufficientLzFee` revert（EXP2）。机制成立的前提 = 投递以 msg.value 形态交付 drop；测试网由 LayerZero 官方 DVN 自动投递，无需手动 relay，生产 executor 的实际投递策略未实测（参考实现另有 execute302 全传通道）——主网前需实测确认。前端 drop 余量 = 报价 ×1.1（`lib/web3/registration-message.ts` 的 `REGISTRATION_VALUE_HEADROOM_*`，按实测报价漂移下调） | 登记待决：生产 executor 投递策略实测（主网前置项） |
