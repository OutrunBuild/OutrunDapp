# Source Map — 合约/数据事实唯一引用登记

> 本文件是所有页面 brief 引用链上事实的**唯一登记处**：brief 只允许引用本表登记的 commit+路径+章节，不得凭记忆写 ABI、地址、函数签名或部署数值。

## 1. 基线 commit

| 仓库 | spec 基线 commit | 提交 subject |
|---|---|---|
| Memeverse | `6f026e152c83b9bc16e74d118d4575d0e4d7fc7c` | `docs: swap spec step order matches code - reserve floor before PSM allowance reset (gate:fast pass)` |
| OutStake | `ecc67c14d91884039a271452f5628fbd66bc4725` | `docs(deployment): wrapper tier mechanism is FOUNDRY_PROFILE=tN profiles (not --optimizer-runs CLI)` |
| OutrunBook | main `d8f167ff1a90e481df39ca390dac92a7e8abf0a8`（zh 分支 `9ee861d` 同步） | `docs(memeverse): document post-launch POL supply entries — mintPOLToken from Locked, redeemMemecoinLiquidity from Unlocked` |

> **复核口径**：Memeverse 与 OutStake 条目的行号引用以 §1 基线为准，行内 @ 提交优先。基线推进时，以「登记时点→基线」的变更文件清单与全部引用求交集：未变文件的引用成立，变更文件逐锚点重核。ABI 冻结来源以 `contracts/abi/v1-rc9/manifest.json` 的 `memeverseCommit`/`outstakeCommit` 为准；§1 是机制 spec 的行号复核基线，两者职责不同。

## 2. Kernel / CSP / 架构证据

| 证据 | 值/路径 | 校验 |
|---|---|---|
| ZeroDev Kernel V3.3 tag commit | `cd697c7e21715d015e0643af22310a99aa17433b`（`v3.3`） | `docs/architecture/kernel-v3.3-evidence.md`（sha256 `01e0ebc67c9e9662…`） |
| CSP origin 注册表 | `docs/security/csp-origins.json` | sha256 `c59317d8099c096d…`（当前 version 8：`runtimeOrigins` 登记监控项目 ingest 槽与 `/csp-report` 中转；`directives` 只含共享静态 infra 的 connect/frame/child 三组，环境 RPC/公开 graph origin 由 `proxy.ts` 从活动 public manifest 追加，其余指令以 `proxy.ts` 为唯一所有者；重算） |
| 唯一架构真相 | `docs/architecture.md` | sha256 `875d9e8cd1ecea6c…`（现行架构正文；重算） |
| Airdrop API 边界 | `docs/architecture.md` §9.3 | 浏览器只经 Dapp 服务端 `/api/airdrop/*` 访问 Airdrop API；`/airdrop` brief = `airdrop.md` |
| pnpm-lock | `pnpm-lock.yaml` | `docs/page-briefs/pnpm-lock.sha256`（重出=`scripts/write-file-hash.mjs`；CI=`check-lock-hash.mjs`） |
| ABI 冻结 manifest | `contracts/abi/v1-rc9/manifest.json`（41 份 ABI + 三链合约/codehash/Kernel） | sha256 `a3ce0e9a0107c633…`（CI=check-abi-manifest.mjs；版本目录取 `scripts/deployment-schema.mjs` 的 `CURRENT_ABI_VERSION`；重算） |
| deployments 链配置 | `deployments/testnet/{11155111,84532,421614}.json` | sha256 `38ed83492b1b1012…`(11155111)/`76d38a2fb92bc10f…`(84532)/`8292f5d4f7163edf…`(421614)（重算） |

上表在仓文件（CSP 注册表、architecture、ABI manifest、deployments）改动后，在同一改动里把对应哈希重算为工作树文件 sha256 的前 16 位（`sha256sum <file> | cut -c1-16`）；登记值与文件不一致即登记过期。

## 3. 引用规则（brief 强制）

1. 链上机制事实（函数、费率语义、状态机、金额关系）→ 只能引用本表登记的 commit 下的文件+章节；`sourceRef` = 仓库相对路径 + 章节/commit，禁止 `/home/...` 绝对路径。
2. 部署地址/ABI tuple：brief 一律不写；实装阶段由冻结 ABI/manifest 提供（brief 中标「依赖冻结 ABI/manifest 后确认」）。
3. OutrunBook：产品叙事以此为准；与合约 spec 冲突时机制以 spec 为准；冲突登记本文件 §6 对账区，Agent 不裁决。
4. 本表任何新增/变更 → brief 相应字段必须回溯核对。

## 4. Bootstrap owner

`package.json` / `pnpm-lock.yaml` / `pnpm-workspace.yaml` / `.node-version` / `.prettierrc.json` / `.prettierignore` / `scripts/{check-runtime,bootstrap-pnpm,pnpm-pin,write-file-hash}.mjs` 的所有权规则见 [`bootstrap-contract.md`](bootstrap-contract.md)。

## 5. 事实引用矩阵（路径均为各自仓库相对路径）

### 5.1 Memeverse

| # | 路径 | 覆盖的 brief 事实 |
|---|---|---|
| source.memeverse.swap-flow | `docs/spec/swap/swap-flow.md` | 普通_swap 流程、account session 事实、PSM 储备卖出资金流 `swapExactInToReserve`（surface.verse 交易台、surface.global/账户子机） |
| source.memeverse.swap-integration | `docs/spec/swap/swap-integration.md` | swap 集成边界；§3.4 储备腿入口 `swapExactInToReserve`（exact-in、PSM 双绑定、两份 floor、无新事件）（surface.verse 交易台） |
| source.memeverse.permit2 | `docs/spec/swap/permit2.md` | Permit2 授权流（surface.verse 交易台；界面只说「授权」） |
| source.memeverse.yt-flash-swap | `docs/spec/swap/yt-flash-swap.md` | YT Flash Swap（surface.verse 交易台、surface.verse Vault） |
| source.memeverse.uniswap-v4 | `docs/spec/swap/uniswap-v4.md` | 池/动态费率/LP 事实（surface.verse Liquidity）；swap 四路径结算与协议费币腿规则本体（surface.referral 折扣落点的基准；referral 规则本体归 source.memeverse.referral） |
| source.memeverse.accounting | `docs/spec/verse/accounting.md` | Verse 记账、POL/PT/YT 份额（surface.verse Vault） |
| source.memeverse.lifecycle | `docs/spec/verse/lifecycle-details.md` | 生命周期/关键时间（surface.discovery、surface.verse） |
| source.memeverse.registration | `docs/spec/verse/registration-details.md` | 注册参数/symbol 校验/费用（surface.launch，唯一来源） |
| source.memeverse.state-machines | `docs/spec/verse/state-machines.md` | Verse 状态机（surface.discovery、surface.verse） |
| source.memeverse.governance | `docs/spec/governance/governance-yield-details.md` | 治理时钟 timestamp/提案/奖励（surface.verse DAO、surface.portfolio 收益库待执行赎回） |
| source.memeverse.interoperation | `docs/spec/interoperation/interoperation-details.md` | 跨链消息/桥（surface.message-details 跨链消息详情、surface.portfolio BridgeDialog） |
| source.memeverse.layerzero | `docs/spec/interoperation/layerzero-oapp-oft.md` | LayerZero OApp/OFT（surface.message-details、surface.portfolio） |
| source.memeverse.genesis | `docs/spec/polend/genesis.md` | 杠杆 Genesis/payer-user 分离（surface.verse Vault/参与面板） |
| source.memeverse.credit-distributor | `src/credit/GenesisCreditDistributor.sol` @ `4da2f96f9162c50101825bec55f8283ee4590258` | Season 1 空投领取合约：`claimMerkle`/`claimVoucher`、`claimed`/`usedVoucher` 回读、`MerkleClaimed`/`VoucherClaimed` 事件（surface.airdrop） |
| source.memeverse.exit-helper | `src/verse/MemeverseExitHelper.sol` @ `1748e9439f6d249ba34b9ff107c4942000ee1187` | 保护期一键退出外围：拉取三辅助池 LP/PT/POL、撤池、PT/POL 兑付与端到端最小输出；POL 先授权 Launcher proxy 烧销、零预览 PT dust 退回调用者（surface.portfolio 保护期 Exit） |
| source.memeverse.hook | `src/swap/MemeverseUniswapHookUpgradeable.sol` | Hook 行为（surface.verse Liquidity）；§1 基线 commit `6f026e15` 含旧 referral 机制，而 `v1-rc8` 已部署合约已删旧入口并按 `source.memeverse.referral` §13.2/§20 对接 Registry 记账与按笔归因（不登记行号） |
| source.memeverse.glossary | `docs/GLOSSARY.md` @ `6a56824f31495c4ea9646be17953d389fb040046` | Referral 词条（Referrer/Referee/Binding/firstTradeAt/Rebate/Discount，正文均指向 source.memeverse.referral 对应章节；Rebate in-kind 逐币累积不进国库=§8/§10、v1 推荐信封 `abi.encodePacked(uint8(1), referrer)`=§3/§5.1；surface.referral）。词条与推荐返佣规格共用行内基线 |
| source.memeverse.referral | `docs/spec/referral/README.md` @ `6a56824f31495c4ea9646be17953d389fb040046` | 推荐返佣唯一真源（surface.referral、surface.verse Liquidity 分成说明）：绑定状态机 §4、按笔归因/首笔绑定/v1 `hookData` 信封 §5、registrar §6、活跃/档位/epoch §7、分账/折扣/期限 §8、四路径资金流 §9、账本/领取 §10、按链独立（不含跨链同步）§11、Lens §12、接口/事件 §13/§14。该项使用行内独立规格基线，合约实现单独核验 |

### 5.2 OutStake

| # | 路径 | 覆盖的 brief 事实 |
|---|---|---|
| source.outstake.router | `docs/spec/router/router-and-user-flows.md` | 用户流/Genesis 门（genesisByPSM/genesisByToken/genesisBySY/leveragedGenesisByPSM、SP.stakeForGenesis）（surface.verse、surface.portfolio、surface.genesis-stake）；surface.faucet /faucet 生息资产去向口径（sUSDS/aUSDC 直接 stakeForGenesis 进创世、不经 UUSD） |
| source.outstake.accounting | `docs/spec/position/accounting.md` | CDP 记账/open-term（无 drawUAsset，partial redeem 唯一减借）（surface.portfolio、surface.genesis-stake、surface.cdp） |
| source.outstake.state-machines | `docs/spec/position/state-machines.md` | 仓位状态机/赎回（surface.portfolio、surface.cdp） |
| source.outstake.protocol | `docs/spec/protocol.md` | 协议总貌（surface.portfolio） |
| source.outstake.foundations | `docs/spec/common-foundations.md` | 共同基础（金额/份额域约定） |
| source.outstake.adapters | `docs/spec/yield/yield-adapters.md` | SY 适配器（surface.genesis-stake、surface.cdp） |
| source.outstake.oracles | `docs/spec/yield/oracles-and-integrations.md` | 预言机（surface.portfolio） |
| source.outstake.psm | `docs/spec/psm/peg-stability-module.md` | PSM 面值兑换/tin-tout/stockCap/dust（surface.psm、surface.portfolio）；surface.faucet /faucet Get UUSD 弹窗机制口径（UUSD 唯一获取路径） |
| source.outstake.usr | `docs/spec/usr/usr-vaults.md` | USR 金库/suToken/usrRate/accrualIndex（surface.usr、surface.portfolio） |
| source.outstake.oft | `src/assets/omnichain/OutrunOFTUpgradeable.sol` | uAsset OFT 口径：send/quoteSend/endpoint、源链销毁与目标链铸造（surface.portfolio，state.message.arrived 到账判据） |
| source.outstake.oft-foundations | `docs/spec/common-foundations.md`（OFT 小节） | OFT 共同基础：endpoint id、消息选项、销毁量口径（surface.portfolio，surface.message-details） |
| source.outstake.layerzero-protocol | `lib/layerzerolabs/lz-evm-protocol-v2` `MessagingChannel.sol` / `EndpointV2.sol` | `lazyInboundNonce`、`inboundPayloadHash` 与 `PacketSent` 头部布局（state.message.arrived 双读数判据） |
| source.outstake.layerzero-devtools | `lib/layerzerolabs/devtools` `OAppSenderUpgradeable.sol` / `OFTCoreUpgradeable.sol` | OFT 发送与 compose 口径（state.transaction.source-confirmed / P4） |
| source.outstake.faucet | `test/support/Faucet.sol` | 测试网水龙头（surface.faucet）：`claim`/`batchClaim` 每注册代币 24h 冷却（`ClaimTooSoon`）、日限一次性全额 mint、错误面 `UnsupportedToken`/`ClaimTooSoon`/`InvalidDailyLimit` |
| source.outstake.deploy | `script/deploy/OutstakeScript.s.sol` | 测试网 mock 接线（surface.faucet）：`_deployMockERC20` 部署 Faucet+MockUSDC/MockSUSDS/MockAUSDC（均 18-dec）并 `addToken` 各登记日限 1,000,000×1e18 |

### 5.3 OutrunBook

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
| 推荐返佣机制 | 真源为 source.memeverse.referral（已批准的 Memeverse referral spec）；OutrunBook `memeverse/hook.md` 与本仓 briefs 的推荐返佣表述均以 source.memeverse.referral 为准 | 引用 OutrunBook 分账叙事时按 spec 口径解释。 |
| spoke 发起注册的 native-drop 交付形态 | `MemeverseRegistrarOmnichain.sol:55-68` 注释称 drop 资助 center 链扇出（"the center-chain receive path can forward native value"）；LayerZero 官方文档（options 页）定义 receive-option value = lzReceive 的 msg.value；但 LayerZero 参考 executor 的 `nativeDropAndExecute302`（messagelib/contracts/Executor.sol:191-210）把 drop 以裸 call 送进 OApp **余额**、lzReceive msg.value=0；官方 Integration Checklist 亦警告 "it's not guaranteed the message will be delivered as expected"。**实测（测试网）**：drop 以 lzReceive msg.value 形态交付时全链路落地（EXP1：hub Registration 事件 + 扇出包发出）；不带 value 则 hub `InsufficientLzFee` revert（EXP2）。机制成立的前提 = 投递以 msg.value 形态交付 drop；测试网由 LayerZero 官方 DVN 自动投递，无需手动 relay，生产 executor 的实际投递策略未实测，主网前必须实测确认（参考实现另有 execute302 全传通道）。前端 drop 余量 = 报价 ×1.1（`lib/web3/registration-message.ts` 的 `REGISTRATION_VALUE_HEADROOM_*`，按实测报价漂移下调） | 生产 executor 投递策略未实测；主网前必须实测确认。 |
