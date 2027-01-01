# Brief：Verse 详情页 · DAO 标签（DAO 治理）

- surfaces.json ID：surface.verse 子规范（`/memeverse/[verseId]` 单页标签 `?tab=dao`；父规范=[verse-overview.md](verse-overview.md)）；治理工具形态待定（不提供提案创建/执行/浏览/投票）；本标签保留周期结算/激励/国库+链上状态回显
- 依据：architecture §2；source.memeverse.governance governance-yield-details.md（周期语义/treasury ledger/permissionless finalize）；source.outrunbook.memeverse-dao-governance:31-109
- 落位：不含提案列表与站内投票（提案/投票当前不提供）；治理工具形态待定（中性禁用芯片，无 Cactus 品牌/外链）；周期激励/国库/领取窗口口径见下；实现 `components/verse/verse-tab-panels.tsx`（DaoPanel——现役=周期计数卡+激励+国库+工具入口芯片，无提案列表；账户级读数与领取由 `components/verse/dao-account-live.tsx` 按账户读链/直写，可领芯片点开逐币明细弹窗）


## 1. 用户任务

- 目标用户：共建档
- 用户任务：①浏览/搜索提案（未实装——现役仅 proposalCount 计数）②投票（当前未实装）③触发周期结算 ④领取周期激励 ⑤查看国库；提案创建/执行/站内投票当前不提供（治理工具形态待定）
- 完成定义：投票上链；或激励领取到账
- 最重要的一个决策：**对提案投什么票**（治理合约类提案门槛更高——dao-governance.md:65）

## 2. 核心组件

| 组件 | 职责 |
|---|---|
| 治理概览卡 | 周期号+周期结束时间（绝对时间戳）；周期时长行不渲染（周期时长=合约常量，当前固定 90 天——读链口径，文案不硬编码）；活跃受托地址芯片（`Active delegates/活跃受托地址`）口径=当前持有票权的受托地址数（delegated shares > 0 的去重 delegatee，自委托计入；数据来自子图 `VaultVoteStats.activeDelegateCount`，由 vault 份额 Transfer 与 `DelegateChanged` 共同维护），仅当有真实全局计数时渲染（无数据源/未索引退 null→槽位不占位，不伪造 `--`；实测 0 照常显示 0），标签旁 ⊙ 气泡=`delegatesNote`；四芯片顺序 活跃受托地址 / Proposals / Total voting power / 治理工具待定 |
| 提案列表（未实装规范项） | 状态过滤（活跃/通过/否决/已执行——spec：queue 未实现、无队列期，投票期结束即终局，governance-yield-details.md:377）；治理类标记（超级多数门槛徽章）；法定人数进度（票权基数含未委托份额——governance-yield-details.md:35） |
| 提案详情（未实装规范项） | 内容+当前票数（赞成/反对/弃权）+投票截止+执行状态；投票操作（赞/反/弃） |
| 周期激励卡 | 结算状态（是否有人触发过 `finalize`——**permissionless**，source.memeverse.governance §周期语义：任何人可调，窗口≥CYCLE_DURATION）；「窗口过后未领并入国库不补发」（:51）与领取窗口口径收在可领奖励行的 ⊙ 气泡 `claimWindowNoteDated` 中（带当前周期结束日期，缺日期退回 `claimWindowNote`），不另起卡底注脚；我的可领份额（`getClaimableReward(account)` 账户级读链 + 直写 `claimReward()`；芯片点开可领明细弹窗，逐币显示奖励池按票数份额折算的明细，底部 CTA 同一直写）；当期我的票数/个人预计可领（`getUserVotesCount(account, cycleId)` + 按 finalize 规则推导） |
| 治理工具卡（待定） | **治理工具形态待定**：中性芯片（标签 `Governance tool/治理`、禁用按钮 `Pending/待定`、气泡说明治理方式待定），不接发行门槛引导或外链、无 Cactus 品牌；提案列表/站内投票当前不提供 |
| 国库卡 | 资产列表+余额（Governor 托管；ledger 守恒 G=T+R 语义不露出，仅展示资产） |

桌面：概览顶+提案列表左/激励+国库右。移动：纵排。密度=中。

## 3. 数据依赖

提案/票数/委托状态=RPC 实时；历史提案/激励记录=Graph（state.data.index-lag 降级）；周期参数=读链（CYCLE_DURATION 合约常量）；国库余额=RPC。

## 4. URL 状态

`?tab=dao` 之外无 dao 专属查询参数；`?proposal={id}` 提案详情直达=未实装规范项（无提案列表）。

## 5. 文案键

gov.tallyCard/tallyEnter/tallyNote（中性治理工具待定芯片，禁用）/ gov.finalize（触发结算——任何人可触发）/ gov.finalizeNote / gov.claimWindowNote（当前周期内可领上一周期奖励；结算时未领部分并入国库，不再补发）/ gov.claimWindowNoteDated（带当前周期结束日期的可领窗口说明，缺日期时退回 claimWindowNote）/ gov.claimableDetailsTitle（可领奖励明细弹窗标题）。超级多数/法定人数说明与 gas 提示=提案列表与投票实装时随键补齐（现役面板不渲染）。

## 6. 全状态标注

state.wallet.disconnected rendered-here（只读完整）；state.wallet.wrong-network rendered-here（投票/领取禁用）；state.account.connected-eoa rendered-here；账户启用、授权与交易状态（见状态矩阵） delegated（交易中心）；state.data.loading rendered-here；state.data.empty rendered-here（无提案：「启动期」或「暂无提案」+说明）；state.data.error rendered-here；state.protocol.paused rendered-here（governor 暂停）；state.protocol.undeployed rendered-here（非治理链访问→引导切换/跨链信息）；state.data.index-lag rendered-here（历史降级）；state.transaction.rejected rendered-here。

## 7. 可点击主流程（写操作——已接 useTxCenter 真实写路径；提案浏览/投票未实装）

触发结算（`finalizeCurrentCycle`）→激励可领→领取到账（`claimReward`，§29 直写）；结算/领取均为治理链 permissive 入口，钱包提交前静默对齐治理链。提案浏览/投票/创建/执行当前不提供（治理工具形态待定）。

## 8. 错误恢复

无票权（未委托）：票权来自 Memecoin 收益库份额的委托（同链质押卡随批次写入委托；跨链到账份额的委托未接线）；领取无可领份额（合约 `NoRewardsToClaim`）：领取钮在已知零额时禁用、读数失败不禁用（由链裁决）；领取窗口已过：说明并入国库（不补发）；gas 不足：原生代币提示。

## 9. 视觉证据

DESIGN.md 四轴；提案状态=徽章系统（线性时间线）；票数条形对比（赞成/反对）；零 glow；tabular-nums。

## 10. 数据场景

`normal`/`paused`（governance 暂停）/`undeployed`（非治理链）/`index-lag`（历史降级）/`user-rejected`；启动期=verse 部署后初期（governor 读链状态）。
