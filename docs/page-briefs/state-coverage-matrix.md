# State Coverage Matrix — 全状态 × 承载面交叉证明

> 图例：●=rendered-here（本页渲染可见布局）；○=delegated（全局面承载，本页可触发，括注承载面）；–=N/A。
> 每个页面级状态至少一个 ●；验收抽查建议行加粗（Wrong network/Kernel delegated/Index lag/User rejected）。
> 列=`/[verseId]` 含交易台与五标签（Liquidity/POL/Vault/DAO/Claim）。

## 矩阵

| 状态 | / | /memeverse/explore | /memeverse/launch | /memeverse/[verseId] | /portfolio | /referral | /faucet | /airdrop | /terms | /privacy | /risk | /restricted | GS |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| state.wallet.disconnected Disconnected | ● | ● | ● | ● | ● | ● | ● | ● | ● | ● | ● | – | ●(surface.wallet-selector) |
| state.wallet.connecting Connecting | ○ | ○ | ○ | ○ | ○ | ○ | ○ | ○ | ○ | ○ | ○ | – | ●(surface.wallet-selector) |
| **state.wallet.wrong-network Wrong network** | – | – | ● | ● | ● | ● | ● | ● | – | – | – | – | ●(surface.chain-selector) |
| state.account.connected-eoa Connected EOA | – | – | ○ | ●（三分支行内引导） | ●（EF 首次写） | ○ | ○ | – | – | – | – | – | ○ |
| state.account.enabling Smart enabling（surface.transaction-center 主承载；九态展开=架构层内部子机，账户面不展开） | – | – | ○ | ○ | ○ | ○ | ○ | – | – | – | – | – | ●(surface.transaction-center) |
| **state.account.delegated Kernel delegated** | – | ○ | ○ | ○ | ○ | ○ | ○ | – | – | – | – | – | ●（各写操作行内状态） |
| state.transaction.authorizing Authorization | – | – | ○ | ○ | ○ | ○ | ○ | – | – | – | – | – | ●(surface.transaction-center) |
| state.transaction.signing、state.transaction.submitting、state.transaction.confirming、state.transaction.succeeded、state.transaction.failed 交易状态 | – | – | ○ | ○ | ○ | ○ | ○ | ●（claimMerkle/claimVoucher 直调与 pending） | – | – | – | – | ●(surface.transaction-center：动作弹窗 + AccountDialog 最近交易 + 顶栏在途指示) |
| state.message.transit、state.message.delayed、state.message.stuck、state.message.untracked、state.message.arrived 跨链消息 | – | – | – | – | ●（卡片按钮 + 状态弹窗） | – | – | – | – | – | – | – | ○(surface.message-details) |
| state.data.loading Loading… | ●（导航 CTA busy 面） | ● | ● | ● | ● | ● | ● | ● | – | – | – | – | ○ |
| state.data.empty Empty | ● | ● | – | ● | ● | ●（无推荐记录空态） | ●（无可领） | ●（无资格/无绑定/无 Voucher） | – | – | – | – | – |
| state.data.error Error | ● | ● | ● | ● | ● | ● | ● | ● | ● | ● | ● | ● | ○ |
| state.protocol.paused Paused | – | – | – | ● | ● | – | ●（PSM 暂停传导） | ● | – | – | – | – | – |
| state.data.index-unavailable Index unavailable | – | ●（过滤项禁用） | – | – | – | – | – | – | – | – | – | – | – |
| state.protocol.undeployed Undeployed | – | – | ●（链不可选） | ● | ● | ○ | ● | ●（快照未激活） | – | – | – | – | ●(surface.chain-selector) |
| **state.data.index-lag Index lag >120s** | ●（静默——指标数据稍旧） | ● | ●（注册状态查询降级） | ● | ● | ○（流水 Graph 降级） | – | – | – | – | – | – | ○ |
| state.transaction.rejected User rejected | – | – | ● | ● | ● | ● | ● | ● | – | – | – | – | ●(surface.transaction-center 草稿) |
| state.account.external-eoa External EOA | – | – | ○ | ○ | ○ | ○ | ○ | ○ | – | – | – | – | ●(surface.wallet-selector) |
| state.account.embedded-eoa Embedded EOA | – | – | ○ | ○ | ○ | ○ | ○ | ○ | – | – | – | – | ●(surface.wallet-selector) |
| state.account.unsupported-delegation Unsupported delegation | – | – | ○ | ●（state.account.connected-eoa 语境三分支：先替换行内引导） | ○ | ○ | ○ | – | – | – | – | – | – |

无冲突检查：同一状态跨页语义一致（state.wallet.wrong-network=禁写+切换引导；state.data.index-lag=静默降级（无可见状态）且余额/授权/回执恒 RPC；state.transaction.rejected=草稿保留；环境由部署 origin 固定（无站内切换，独立 origin 部署））；state.account.enabling 九态展开为架构层词汇（state-catalog §D），页面与组件共享 state-catalog 中的标识。

## 验收抽查行（可观察动作→期望结果）

- **state.wallet.wrong-network Wrong network**：verse 详情页持错链点「参与」→ 按钮禁用+原因说明+切换引导；期望：无签名请求发出。
- **state.account.delegated Kernel delegated**：已启用链发起写操作 → 行内已启用状态、不再请求 authorization；期望：交易直接走 Type-4。
- **state.data.index-lag Index lag >120s**：/portfolio 断 Graph 或落后>120s → 聚合区静默降级（历史数据稍旧、无「同步中」类可见状态），余额/待办（RPC）照常显示且数值不变；期望：无陈旧索引判定成功的路径。
- **state.transaction.rejected User rejected**：/memeverse/launch 提交时拒签 → 回表单，已填字段保留；期望：无错误弹窗定性为失败（拒签非错误）。
