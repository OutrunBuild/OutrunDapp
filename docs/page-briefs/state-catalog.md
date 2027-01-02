# State Catalog — 全状态目录（唯一状态词汇源）

> brief 禁止发明同义词或在其他文件重定义状态；所有页面 brief 引用本目录的规范名。
> 来源（architecture.md）：§1（15 态）、§6.2（账户九态子机）、§10/§15（业务边界）、§11.2（3 账户形态）。

## 使用规则（每个 brief 必须遵守）

页面适用范围统一见 state-coverage-matrix.md。Brief 只补充局部表现与例外，组件细分态按需引用。

- `rendered-here`：本页渲染该状态的可见布局（**必须跟括号布局说明**，哪怕五个字）
- `delegated`：由全局交互面承载（写明哪个面，如 surface.transaction-center 交易中心）
- 不适用写 `N/A(原因)`

只读页不渲染不适用的交易状态，但必须链接到全局交易中心/账户面的对应证据（brief 中写明链接目标）。

## A. 页面级全局状态（§1，15 态）

| # | 规范名 | 语义（用户可见结果） | 恢复动作 | aria-live | 主要承载面 |
|---|---|---|---|---|---|
| state.wallet.disconnected | `Disconnected` | 未连接钱包；只读内容可见，写操作入口引导连接 | 点击「连接钱包」→ 钱包选择器（GS） | polite（状态条） | 全局（钱包选择器）+ 各页 |
| state.wallet.connecting | `Connecting` | 显式点击后等待钱包岛或连接钱包；不得重复触发弹窗。意图加载中仍是 state.wallet.disconnected | 就绪开选择器；钱包岛加载失败或超时落 state.data.error，关闭回 state.wallet.disconnected 或重新加载 | polite | 顶栏 / 连接 CTA / 钱包选择器 |
| state.wallet.wrong-network | `Wrong network`（与 state.protocol.undeployed 叠加时 **state.protocol.undeployed 优先**：先引导到已部署链，再对齐钱包链） | 当前钱包链不在部署链集或与目标操作链不一致；**禁写**（写操作禁用并说明原因）。Launch 的判定口径：钱包链只需带 venue（`MemeverseRegistrationCenter` 或 `MemeverseRegistrarOmnichain`），治理链不参与提交链判定 | 用户切换钱包链（surface.chain-selector 链选择器，仅切钱包链） | assertive | 全局（各页写操作处） |
| state.account.connected-eoa | `Connected EOA` | 钱包已连接但本链未启用智能账户 | 发起 EIP-7702 启用（首次写操作前行内引导） | polite | 首次写操作（行内引导） |
| state.account.enabling | `Smart account enabling` | 智能账户启用流程中（对应 §6.2 Authorization requested/signed、Delegation pending） | 完成签名→待上链确认；失败给出重试与原因 | assertive（进行中提示） | 交易中心 |
| state.account.delegated | `Kernel delegated` | 本链已启用智能账户（Kernel V3.3）；写操作走 Type-4 | 无需恢复；启用与不兼容委托替换均由写操作行内承接，账户弹窗不展示委托状态或撤销入口 | polite | 各写操作（行内状态） |
| state.transaction.authorizing | `Authorization` | EIP-7702 authorization 签名请求呈现（外部钱包弹窗或 Privy embedded signer） | 用户签署/拒绝；拒绝→`User rejected` | assertive | 交易中心（前置步骤） |
| state.transaction.signing | `Signing` | 交易待签名（钱包内） | 用户签署/拒绝 | assertive | 交易中心 |
| state.transaction.submitting | `Submitting` | 已签名、广播提交中 | 自动流转；长时间无回执→重试查询入口 | polite | 交易中心 |
| state.transaction.confirming | `Confirming` | 链上确认中（含跨链源链确认，跨链操作在目标链最终事件前不得称完成） | 自动流转；可查看交易详情 | polite | 交易中心 |
| state.transaction.succeeded | `Success` | 操作成功；跨链操作=目标链最终事件后（区分源链回执） | 关闭/查看详情/回到发起页出口 | polite | 交易中心 + 发起页 toast |
| state.transaction.failed | `Failure` | 操作失败；展示解码后的错误与原因 | 按错误模型给出的恢复动作（重试/调整参数/反馈） | assertive | 交易中心 + 发起页 |
| state.data.loading | `Loading…` | 数据/页面加载中（骨架或占位，不假造数据） | 自动完成；超时→Error+重试 | polite | 各页 |
| state.data.empty | `Empty` | 数据为空（零余额/零仓位/零列表）；给行动指引而非空白 | 页面给出下一步动作（如「浏览 Verse」） | polite | 各页 |
| state.data.error | `Error` | 数据/页面错误（RPC 故障等）；说明出了什么问题 | 重试/切换 RPC 入口/反馈 | assertive | 各页 |

## B. 业务边界状态（§10/§15）

| # | 规范名 | 语义 | 恢复动作 | aria-live |
|---|---|---|---|---|
| state.protocol.paused | `Paused` | 目标池/模块暂停（合约暂停位）；写操作禁用并说明 | 等待恢复；可查看只读信息 | assertive（进入页面时） |
| state.protocol.undeployed | `Undeployed` | 目标合约在当前链未部署（结构化 `undeployed`，禁零地址/占位符，architecture §5） | 引导切换到已部署链或提示不可用 | assertive |
| state.data.index-lag | `Index lag >120s` | Graph 索引落后超过 120 秒；静默降级（聚合历史数据稍旧，无用户可见状态——§9 口径） | **余额/授权/回执仍以 RPC 为准**（§9/§16）；自动重查 | –（无用户可见面） |
| state.transaction.rejected | `User rejected` | 用户在钱包拒签/拒绝 authorization；非错误，回发起页 | 回到发起步骤保留草稿参数（除非切换环境清空） | polite |
| state.data.index-unavailable | Index unavailable | 链缺少子图端点，发现页保留该链选项并禁用 | 选择可索引链 | – |

## C. 账户形态（§11.2 账户形态口径，3 形态）

> 形态是测试与展示维度的账户来源标注，与 §6.2 状态机正交。

| # | 规范名 | 语义 | 备注 |
|---|---|---|---|
| state.account.external-eoa | `External EOA` | 外部钱包 EOA（MetaMask 等）；authorization 由钱包 provider 签 | 能力不满足→保留读取+提示升级钱包（§6.2） |
| state.account.embedded-eoa | `Embedded EOA` | Privy embedded EOA；Privy signer 完成签名；用户主动选择的独立账户入口 | §6.2 |
| state.account.unsupported-delegation | `Unsupported delegation` | code `0xef0100` 开头但 implementation 不匹配；须先替换 delegation | §6.2/§6.5；只读保留 |

## 跨链消息

| 标识 | 可观察语义 |
|---|---|
| state.message.transit | 已发送，等待目标链到账 |
| state.message.delayed | 仍在途，等待时间超过慢速阈值 |
| state.message.stuck | 仍未到账，进入需处理状态 |
| state.message.untracked | 暂时无法从回执取得跟踪信息 |
| state.message.arrived | 已确认目标链到账，进入最近到账记录 |

## D. 账户九态子机（§6.2，逐字；架构层状态模型）

`Disconnected → Connected EOA → Authorization requested → Authorization signed → Delegation pending → Kernel delegated`；异常分支：`Unsupported delegation`、`Delegation replacement pending`、`Delegation revoked`。

- `state.account.enabling Smart account enabling` 展开为 `Authorization requested/signed + Delegation pending` 三步；`state.transaction.authorizing Authorization` 对应签名请求呈现。账户九态语境用子机名，其他页用目录规范名。
- 当前无独立账户页：state.account.connected-eoa/state.account.enabling/state.account.delegated 由首次写操作行内引导与交易流程弹窗承载；九态子机作为架构与执行层内部模型保留，账户弹窗保持轻量化，不展示逐链 delegation 矩阵、实现地址、codehash 或撤销入口。
- UI 不得把「Swap 失败」解释为「智能账户未启用」（授权生效与执行失败独立，§6.3）。

## 组件细分状态

| 标识 | 语义 |
|---|---|
| state.account.changing-delegation | 替换或撤销委托中 |
| state.transaction.preparing | 交易预检中 |
| state.transaction.simulating | 模拟交易中 |
| state.transaction.reverted | 交易回滚 |
| state.transaction.replaced | 交易被替换或取消 |
| state.transaction.source-confirmed | 跨链源腿已确认，目标链待确认 |
| state.transaction.insufficient-gas | 签名前余额不足以支付 gas |
| state.action.preparing | 用户操作至确认弹窗就绪 |
| state.page.navigating | 站内导航进行中 |
| state.page.result | 页面级结果与后续操作 |
| state.network.testnet | 部署环境身份=testnet 的持久标识（构建身份驱动、无切换控件） |
| state.create.logo-uploading | token logo 上传中（裁剪确认后；预览已展示，Launch 仍禁用，显示「上传中」） |
| state.create.logo-uploaded | token logo 已持久化到 R2，返回的 HTTPS URL 作为注册 uri（Launch 解锁、报价重算） |
| state.create.logo-upload-failed | token logo 上传失败（R2 配置/上游/限流/超时 fail-closed）；保留裁剪 blob，Launch 仍禁用，失败态提供重试 |
| state.compliance.unaccepted | 当前条款版本尚未确认（首次写/签或条款版本升级后），链上写与钱包签名被门控拦截 |
| state.compliance.prompting | 合规确认弹窗打开（等待用户勾选两项必选确认并提交，并发请求复用同一待决弹窗） |
| state.compliance.accepted | 当前条款版本已确认（写入 localStorage 或隐私模式内存保活），后续写/签自动放行 |

## Airdrop 页面状态

`/airdrop` 复用上面的全局状态名；页面特有失败通过 `data-error-code` 暴露 Airdrop API 稳定错误码（如 `CHAIN_LOCK_CONFLICT`、`TX_PENDING`、`VOUCHER_ALREADY_USED`），不扩展全局状态枚举。

## 与视觉/组件层的关系

- `components/design-system/state-matrix.md` 使用同一标识描述组件表现。提交与确认可共享展示，失败可细分为回滚或交易替换。
- 跨页可观察性由 `state-coverage-matrix.md` 统一证明（页面级状态至少一个可观察承载面）。
