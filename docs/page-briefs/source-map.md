# Source Map — 合约/数据事实唯一引用登记

> 本文件是所有页面 brief 引用链上事实的**唯一登记处**：brief 只允许引用本表登记的 commit+路径+章节，不得凭记忆写 ABI、地址、函数签名或部署数值。

## 1. 基线 commit

| 仓库 | spec 基线 commit | 提交 subject |
|---|---|---|
| Memeverse（`/home/azkrale/Web3Project/Memeverse`） | `6f026e1` | `docs: swap spec step order matches code - reserve floor before PSM allowance reset (gate:fast pass)` |
| OutStake（`/home/azkrale/Web3Project/OutStake`） | `ecc67c1` | `docs(deployment): wrapper tier mechanism is FOUNDRY_PROFILE=tN profiles (not --optimizer-runs CLI)` |
| OutrunBook（`/home/azkrale/Web3Project/OutrunBook`） | main `d8f167f`（zh 分支 `9ee861d` 同步） | `docs(memeverse): document post-launch POL supply entries — mintPOLToken from Locked, redeemMemecoinLiquidity from Unlocked` |

> **复核口径**：M/S 条目的行号引用以 §1 基线为准。基线推进时，以「登记时点→基线」的变更文件清单与全部引用求交集：未变文件的引用成立，变更文件逐锚点重核。ABI 冻结来源以 `contracts/abi/v1-rc5/manifest.json` 的 `memeverseCommit`/`outstakeCommit` 为准；§1 是机制 spec 的行号复核基线，两者职责不同。

## 2. Kernel / CSP / 架构证据

| 证据 | 值/路径 | 校验 |
|---|---|---|
| ZeroDev Kernel V3.3 tag commit | `cd697c7e21715d015e0643af22310a99aa17433b`（`v3.3`） | `docs/architecture/kernel-v3.3-evidence.md`（sha256 `01e0ebc67c9e9662…`） |
| CSP origin 注册表 | `docs/security/csp-origins.json` | sha256 `4b236352fe87ab4f…`（当前 version 7：`runtimeOrigins` 登记监控项目 ingest 槽与 `/csp-report` 中转；`directives` 只含 `proxy.ts` 实际消费的 connect/frame/child 三组，其余指令以 `proxy.ts` 为唯一所有者；重算） |
| 唯一架构真相 | `docs/architecture.md` | sha256 `08dd68af6d0261de…`（现行架构正文；重算） |
| pnpm-lock | `pnpm-lock.yaml` | `docs/page-briefs/pnpm-lock.sha256`（重出=`scripts/write-file-hash.mjs`；CI=`check-lock-hash.mjs`） |
| ABI 冻结 manifest | `contracts/abi/v1-rc5/manifest.json`（38 份 ABI + 三链合约/codehash/Kernel） | sha256 `4f3ea8addc7e845c…`（CI=check-abi-manifest.mjs；版本目录取 `scripts/deployment-schema.mjs` 的 `CURRENT_ABI_VERSION`；重算） |
| deployments 链配置 | `deployments/{11155111,84532,421614}.json` | sha256 `46459a7b5727cb98…`(11155111)/`6bfd2fac4c67b57e…`(84532)/`3ee4d90edfccb45b…`(421614)（重算） |

上表在仓文件（CSP 注册表、architecture、ABI manifest、deployments）改动后，在同一改动里把对应哈希重算为工作树文件 sha256 的前 16 位（`sha256sum <file> | cut -c1-16`）；登记值与文件不一致即登记过期。

## 3. 引用规则（brief 强制）

1. 链上机制事实（函数、费率语义、状态机、金额关系）→ 只能引用本表登记的 commit 下的文件+章节；`sourceRef` = 仓库相对路径 + 章节/commit，禁止 `/home/...` 绝对路径。
2. 部署地址/ABI tuple：brief 一律不写；实装阶段由冻结 ABI/manifest 提供（brief 中标「依赖冻结 ABI/manifest 后确认」）。
3. OutrunBook：产品叙事以此为准；与合约 spec 冲突时机制以 spec 为准；冲突登记本文件 §6 对账区，Agent 不裁决。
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
| M5 | `docs/spec/swap/uniswap-v4.md` | 池/动态费率/LP 事实（R-04 Liquidity）；swap 四路径结算与协议费币腿规则本体（R-06 折扣落点的基准；referral 规则本体归 M16） |
| M6 | `docs/spec/verse/accounting.md` | Verse 记账、POL/PT/YT 份额（R-04 Vault） |
| M7 | `docs/spec/verse/lifecycle-details.md` | 生命周期/关键时间（R-02、R-04） |
| M8 | `docs/spec/verse/registration-details.md` | 注册参数/symbol 校验/费用（R-03，唯一来源） |
| M9 | `docs/spec/verse/state-machines.md` | Verse 状态机（R-02、R-04） |
| M10 | `docs/spec/governance/governance-yield-details.md` | 治理时钟 timestamp/提案/奖励（R-04 DAO、R-05 收益库待执行赎回） |
| M11 | `docs/spec/interoperation/interoperation-details.md` | 跨链消息/桥（GS-5 跨链消息详情、R-05 BridgeDialog） |
| M12 | `docs/spec/interoperation/layerzero-oapp-oft.md` | LayerZero OApp/OFT（GS-5、R-05） |
| M13 | `docs/spec/polend/genesis.md` | 杠杆 Genesis/payer-user 分离（R-04 Vault/参与面板） |
| M14 | `src/swap/MemeverseUniswapHookUpgradeable.sol` | Hook 行为（R-04 Liquidity）；基线 commit 的 referral 仍是旧机制（`claimRebate`/`pendingRebateOf`/`setReferrerRebateBps`）；删旧与按笔归因/Registry 记账在 Memeverse 工作区（未入 §1 基线；referral spec §13.2/§20；不登记行号） |
| M15 | `docs/GLOSSARY.md` | Referral 词条（Referrer/Referee/Binding/firstTradeAt/Rebate/Discount，正文均指向 M16 对应章节；Rebate in-kind 逐币累积不进国库=§8/§10、referrer=hookData 前 20 字节 packed=§3/§5；R-06）。基线 commit 的 GLOSSARY 仍是旧机制词条，M15 的现行词条在 Memeverse 工作区（未入 §1 基线） |
| M16 | `docs/spec/referral/README.md` | 推荐返佣唯一真源（R-06、R-04 Liquidity 分成说明）：绑定状态机 §4、按笔归因/首笔绑定/hookData §5、registrar §6、活跃/档位/epoch §7、分账/折扣/期限 §8、四路径资金流 §9、账本/领取 §10、按链独立（不含跨链同步）§11、Lens §12、接口/事件 §13/§14。当前为 Memeverse 工作区文件（未入 §1 基线 commit；合约已按现行规则实现并有测试覆盖）：引用只写 §章节、不写行号；随基线推进重核 |

### 5.2 OutStake @ `ecc67c1`

| # | 路径 | 覆盖的 brief 事实 |
|---|---|---|
| S1 | `docs/spec/router/router-and-user-flows.md` | 用户流/Genesis 门（genesisByPSM/genesisByToken/genesisBySY/leveragedGenesisByPSM、SP.stakeForGenesis）（R-04、R-05、EF-1）；R-07 /faucet 生息资产去向口径（sUSDS/aUSDC 直接 stakeForGenesis 进创世、不经 UUSD） |
| S2 | `docs/spec/position/accounting.md` | CDP 记账/open-term（无 drawUAsset，partial redeem 唯一减借）（R-05、EF-1、EF-4） |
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
| S14 | `test/support/Faucet.sol` | 测试网水龙头（R-07）：`claim`/`batchClaim` 每注册代币 24h 冷却（`ClaimTooSoon`）、日限一次性全额 mint、错误面 `UnsupportedToken`/`ClaimTooSoon`/`InvalidDailyLimit` |
| S15 | `script/deploy/OutstakeScript.s.sol` | 测试网 mock 接线（R-07）：`_deployMockERC20` 部署 Faucet+MockUSDC/MockSUSDS/MockAUSDC（均 18-dec）并 `addToken` 各登记日限 1,000,000×1e18 |

### 5.3 OutrunBook @ main `d8f167f`（zh 分支 `9ee861d` 同步；产品叙事真相源）

| 层 | 文件/目录 |
|---|---|
| 意图层 | `vision.md`、`ecosystem/audience.md`、`ecosystem/business-model.md`、`ecosystem/flywheel.md`、`ecosystem/playbooks.md`、`.agents/skills/product-vision/`、`.agents/skills/user-personas/`、`.agents/skills/value-proposition/`、`.agents/skills/intended-vs-implemented/` |
| 模块层 memeverse/ | `genesis.md`、`preorder.md`、`lifecycle.md`、`four-pools.md`、`polend.md`、`pol-splitter.md`、`yt-flash-swap.md`、`hook.md`、`dao-governance.md`、`memecoin-staking.md`、`omnichain.md`、`genesis-credit.md`、`vs-pump-fun.md` |
| 模块层 outstake/ | `uasset.md`、`sy-adapters.md`、`psm.md`、`usr.md`、`router.md`、`staking-modes.md`、`omnichain.md` |
| 参考层 | `reference/glossary.md`、`reference/faq.md`、`reference/participation-map.md` |

引用规则：产品叙事以 OutrunBook 为准、机制以合约 spec 为准；冲突登记 §6 对账区，Agent 不裁决。

## 6. 对账区（叙事与机制张力登记，Agent 不裁决）

对账区登记叙事与机制的张力；现行口径直接落在本表之外：叙事侧=OutrunBook 当前基线，界面侧=各 brief。

| 张力 | 现状 | 处置 |
|---|---|---|
| 推荐返佣机制 | 真源为 M16（已批准的 Memeverse referral spec）；OutrunBook `memeverse/hook.md` 与本仓 briefs 的推荐返佣表述均以 M16 为准 | 引用 OutrunBook 分账叙事时按 spec 口径解释。 |
| spoke 发起注册的 native-drop 交付形态 | `MemeverseRegistrarOmnichain.sol:55-68` 注释称 drop 资助 center 链扇出（"the center-chain receive path can forward native value"）；LayerZero 官方文档（options 页）定义 receive-option value = lzReceive 的 msg.value；但 LayerZero 参考 executor 的 `nativeDropAndExecute302`（messagelib/contracts/Executor.sol:191-210）把 drop 以裸 call 送进 OApp **余额**、lzReceive msg.value=0；官方 Integration Checklist 亦警告 "it's not guaranteed the message will be delivered as expected"。**实测（测试网）**：drop 以 lzReceive msg.value 形态交付时全链路落地（EXP1：hub Registration 事件 + 扇出包发出）；不带 value 则 hub `InsufficientLzFee` revert（EXP2）。机制成立的前提 = 投递以 msg.value 形态交付 drop；测试网由 LayerZero 官方 DVN 自动投递，无需手动 relay，生产 executor 的实际投递策略未实测，主网前必须实测确认（参考实现另有 execute302 全传通道）。前端 drop 余量 = 报价 ×1.1（`lib/web3/registration-message.ts` 的 `REGISTRATION_VALUE_HEADROOM_*`，按实测报价漂移下调） | 生产 executor 投递策略未实测；主网前必须实测确认。 |
