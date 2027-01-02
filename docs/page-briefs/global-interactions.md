# Brief：全局交互面（surface.global，非 URL 路由）

- surfaces.json ID：surface.global
- 依据：architecture §2（全局面句）/§5（链集/测试网）/§6（钱包）/§7（交易状态）/§9；product-intent.md §3

## 面板清单与规范

### 部署环境身份（environment，无切换控件）

- 环境是**部署实例身份**，不是站内模式：Production 构建 mainnet（apex 域名）；Staging 与 PR Preview 构建 testnet（`testnet.<domain>`）；`OUTRUN_ENVIRONMENT` 缺失/非法时构建失败（§5/§12）
- 站点不提供主网/测试网切换控件，不跨 origin 共享会话/草稿/签名：测试网与主网是两个 origin，隔离由浏览器 origin + chainId 绑定成立
- 测试网构建持续显示测试网标识（state.network.testnet）；主网站点不提供测试网入口链接
- 环境与钱包链独立（不改变 state.wallet.wrong-network 的页面链模型）

### surface.chain-selector 链选择器（钱包链切换）

- 链集=当前环境清单 `environments/<env>/network.json` 的链集（不写死；testnet=三测试链，mainnet=三主链）；切换=切页面链（`usePageChain`，钱包静默跟随），不写 URL、不切数据源（登记于 component-contract.md）；discovery 的 `?chain=` 过滤归该页自有下拉，与本选择器独立；跨链操作（Portfolio BridgeDialog）源/目标链独立于本选择器
- 不渲染面：首页、发现页、推荐页、设计系统页、法律文档页与访问受限页（`/terms`、`/privacy`、`/risk`、`/restricted`，纯展示/自有链过滤），以及 `/portfolio`（全链页；Bridge From/To、Mint 链芯片、行所在链写操作各自选链）
- 未部署内容（state.protocol.undeployed）在选择器中禁用+说明

### surface.wallet-selector 钱包选择器

- Privy 登录/连接/linked wallets/活动钱包选择（§6.2）；External/Embedded EOA 形态（§11.2）；能力检测未接线（§6.2 实现状态）
- 承载 state.wallet.disconnected/state.wallet.connecting 及连接错误态
- 登录选项列表下方展示 Clickwrap 提示（`.login__legal`），指向 `/terms`、`/privacy`、`/risk` 且新标签打开，不中断登录流程

### 全局写前合规确认门控

- 由 `Web3Providers` 挂载的 `ComplianceGateProvider` 单例弹窗（`ComplianceAckDialog`）承载 `state.compliance.unaccepted` → `state.compliance.prompting` → `state.compliance.accepted` 状态机，拦截全站所有链上写操作（`useTxConfirm` / `useTxCenter`、`components/airdrop/`）与客户端钱包签名（`components/referral/use-referral-code.ts`）
- 按条款版本号持久化至 `localStorage`（隐私模式内存保活，弹窗前重读支持多标签同步），取消确认时保留表单草稿且不触发钱包签名；详细需求见 [legal.md](legal.md)

### surface.transaction-center 交易中心

- **交易状态统一承载=各流程动作弹窗（ActionDialogShell / TxConfirmDialog / TxProgressDialog / TxSuccessDialog）+ 账户弹窗内嵌「最近交易」（`AccountDialog` → `TxActivityList`）+ 顶栏账户钮在途指示（`AccountMenu`）**（不设独立重型交易中心面板；账户面不展开 7702 九态、委托矩阵、codehash 或撤销入口；state.transaction.authorizing、交易签名至终态（见状态矩阵）与 state.account.enabling 均由动作弹窗承接）：报价冻结→确认→签名→提交→确认→成功/失败；**签名前显示预计 gas（EIP-1559 三档 slow/market/fast，Chainlink nativeUsdFeed 估价）、原生币余额与不足补充入口；余额不足禁止请求 authorization 与签名**（§6.4）
- 最近交易活动（`AccountDialog`）：按钱包地址隔离保存在浏览器本地（每地址最多保留 20 条已结算记录，在途记录不因上限淘汰；跨标签页合并；刷新后对带哈希的在途记录自动对账回执；签名前用户拒签不记为失败）；每条仅展示用户可理解的语义——操作名、可选简明摘要、链徽与链名、三态结果（进行中/已确认/失败+可读错误原因）、相对时间与区块浏览器链接；支持清空已完成历史（保留在途项）。有在途交易时顶栏钱包按钮原地切换为定宽在途提示并在下拉菜单「账户」项显示实时计数徽章。
- 交易卡类型（UI 名）：批量交易（机制：Kernel batch）/ 首次启用+交易（机制：Type-4 带授权列表）/ 跨链发送 / **直签单笔（EOA 免审阅直发钱包——`routeWrite` 按钱包分派：内嵌钱包 Kernel type-4、外部钱包 EIP-5792 `wallet_sendCalls`）**。跨链纯转账在途阶段由 Portfolio 跨链状态弹窗承载（surface.message-details）。
- 错误模型：嵌套 revert 统一解码到恢复动作（§6.3）；「Swap 失败≠智能账户未启用」（§6.3）
- 草稿纪律：拒签保留表单草稿（state.transaction.rejected）；环境切换不存在（独立 origin 部署）

### surface.message-details 跨链消息详情（承载于 surface.transaction-center）

- 跨链阶段组件规范（与 Portfolio BridgeDialog 同源复用）：纯转账两阶段/质押类三阶段（见 surface.transaction-center）；各阶段独立成败；滞留态=「已发出未到账，资金不丢」+恢复路径按类型：纯转账=LayerZero 消息重试（自动推进，无 compose 帧、不适用 settlePendingCompose——interoperation-details.md:56,93）+「请求重试」手动入口（stored payload 的 retry 交易由用户付费发起——实装细节随 ABI 冻结）；质押类=手动恢复（settlePendingCompose，接收人可调——source.memeverse.interoperation §4.3）
- 实装去向：Bridge 纯转账的在途状态落在资产卡片铭牌行的跨链状态按钮 + 跨链状态弹窗（`components/design-system/contracts/global.md` §48），本节的阶段组件不再单独落地。

### surface.notifications 通知中心（**当前不提供**）

- 待办提醒由 Portfolio ①可行动区 + 操作完成 toast 承接。

### surface.locale-switcher 中英文切换

- `/{locale}` 路径切换（zh/en，默认 en）；切换保留当前页面路径与查询参数；语言状态进 URL 非 cookie（可分享）；切换后整页单语渲染

> surface.transaction-center 状态流转已接 `useTxCenter` 真实写路径（Kernel type-4 直签 + EIP-1559 gas 三档 + 免审阅直发），并以轻量形态落地于各流程动作弹窗、`AccountDialog` 最近交易与顶栏在途指示，不设独立交易中心面板。

## 状态承载汇总

state.wallet.disconnected/state.wallet.connecting→surface.wallet-selector；state.wallet.wrong-network→surface.chain-selector 联动各页写操作；state.transaction.authorizing、交易签名至终态（见状态矩阵）→surface.transaction-center；跨链三阶段→surface.message-details；state.transaction.rejected→surface.transaction-center 草稿纪律。各页面 rendered-here 状态见各 brief §6；交叉可观察性由 [state-coverage-matrix.md](state-coverage-matrix.md) 统一证明。

### req.page.error-recovery

错误卡以 alert 宣告，重试每次点击调用一次。上报失败仍保留恢复入口，普通 404 卡保持中性。

## 数据场景

`normal`/`tx-failure`/`user-rejected`/`wrong-network`；交易全状态推进与卡型以各交易流程的实际状态为准；gas 不足拦截=surface.transaction-center 签名前规则（实装验证）；环境由部署 origin 固定（无站内切换）/locale 切换保路径=部署环境身份/surface.locale-switcher 行为规则（e2e 断言）。
