# Brief：/airdrop（独立空投领取页）

- surfaces.json ID：surface.airdrop
- 依据：architecture §2、§9.3；source map 条目 `source.memeverse.credit-distributor`、`source.outrunbook.memeverse-genesis-credit`

## 1. 用户任务（该页存在的理由）

- 目标用户（引 OutrunBook audience）：Season 1 测试网空投地址持有者（EVM 与 Solana 资格来源）。
- 用户任务（来做什么，≤3 条，动词开头）：
  - 查询当前地址是否具备 Season 1 领取资格。
  - 选择并确认一条已启用的领取链，领取链上直接铸造的 crUUSD。
  - 将 Phantom 资格地址与 EVM 钱包绑定，并在 Ethereum Sepolia 领取凭证对应的 crUUSD。
- 完成定义（什么信号代表任务完成）：链上回执、`MerkleClaimed`/`VoucherClaimed` 事件与 `claimed`/`usedVoucher` 回读通过，且 Airdrop API 返回 finalized 已领取状态。
- 页面上最重要的一个用户决策：在已启用的领取链中选择一条，并确认该链的永久锁定。

## 2. 核心组件（页面由什么构成）

- 组件清单：
  - `AirdropClient`（`components/airdrop/airdrop-client.tsx`）：页面概览、EVM 资格与领取、Solana 资格与 Phantom 绑定、Voucher 列表与领取；使用组件契约 `components/design-system/contracts/pages.md` 中按钮与输入基元。
  - `OutrunShell`：产品壳与全局导航入口。
- 桌面布局（1440）：顶部概览卡 → EVM 资格与领取卡 → Solana 资格与绑定卡 → Voucher 列表卡。
- 移动布局（390）：同一顺序纵向堆叠。
- 密度依据（核心数据字段数 + 复杂操作数）：多链资格、绑定与两套领取流，密度分级 中。

## 3. 数据依赖（数据从哪里来；表格或行文皆可，降级行为与 sourceRef 必备）

| 数据 | 类型（RPC/Graph/交易/URL/本地） | 降级行为 | source map 引用 |
|---|---|---|---|
| Airdrop API config | Dapp 服务端 HTTP 代理 | 配置缺失或字段非法 → `state.data.error`（`CONFIG_MISMATCH`），禁用领取 | docs/architecture.md §9.3 |
| EVM 资格与链锁状态 | Dapp 服务端 HTTP 代理 | 请求失败 → `state.data.error`，保留重试 | docs/architecture.md §9.3 |
| Solana 资格与是否已绑定 | Dapp 服务端 HTTP 代理（公开只读） | 请求失败 → `state.data.error`，保留重试 | docs/architecture.md §9.3 |
| 钱包私有绑定与 Voucher 明细 | Dapp 服务端 HTTP 代理（钱包签名后查询） | 签名失效或请求失败 → 只显示错误，不公开明细 | docs/architecture.md §9.3 |
| 领取交易回执与事件回读 | 钱包 EIP-1193 provider | 未确认保持 `state.transaction.confirming`；回读失败可重试上报 | source.memeverse.credit-distributor |
| Phantom 连接与签名 | Wallet Standard | 未安装或拒绝 → 页面提示，不产生绑定 | source.outrunbook.memeverse-genesis-credit |

### req.airdrop.config-validation
顶层 Airdrop API schema 必须拒绝缺失字段、非 `crUUSD` 符号、非 18 位精度、非法状态枚举、非法 `capWei`，以及 `claimable=false` 但 `reasonCode` 为空的账号响应；`/airdrop` 仅渲染 `config.claimChains` 返回的链（`11155111` 与 `84532`）。

### req.airdrop.chain-scope
`/airdrop` 不显示 Arbitrum Sepolia、BSC Sepolia 或主网文案；目标链选择器只列出 `config.claimChains`，已锁定后不可改选。

### req.airdrop.merkle-flow
EVM 领取必须先切到目标链再签 EIP-712 `ClaimChainIntent`；后端返回 `MerkleClaim` 许可后调用 `claimMerkle(campaignId, amountWei, merkleProof, to, deadline, signature)`（`to == msg.sender`）；交易回执、`MerkleClaimed` 事件与 `claimed` 回读通过后才上报 txHash 并进入已领取只读状态。

### req.airdrop.solana-binding
Solana 绑定只支持 Phantom（Wallet Standard）；绑定消息使用固定 UTF-8 文本（`\n` 分隔、无尾换行），EVM 先 `personal_sign`、Phantom 再 `signMessage`，两枚签名与资格地址一致后才写入绑定；已绑定地址不可改绑或合并。

### req.airdrop.server-boundary
浏览器只访问同仓 `/api/airdrop/*` 服务端路由；`AIRDROP_API_URL`、`AIRDROP_API_TOKEN`、`AIRDROP_APP_DOMAIN`、`BACKEND_CF_ACCESS_CLIENT_ID`、`BACKEND_CF_ACCESS_CLIENT_SECRET` 仅存在于服务端环境变量，上游请求同时携带 `CF-Access-Client-Id`/`CF-Access-Client-Secret` 与 `Authorization: Bearer`；服务端错误透传稳定错误码与 `x-request-id`，不暴露上游 URL、token 或堆栈。公开账户与 Solana 查询不返回绑定地址或 Voucher；EVM 钱包签 `AirdropAccountLookup` 后调用 `POST /api/airdrop/accounts/vouchers`，Phantom 签固定文本后调用 `POST /api/airdrop/solana/lookup`，短时签名绑定查询身份且不落日志。

### req.airdrop.rate-limit
所有 `/api/airdrop/*` 路由按可信客户端地址共享 `airdrop:ip:<ip>` 桶，并叠加按读写分离的全局桶 `airdrop:global:read` 与 `airdrop:global:write`；默认 60 次/分钟/地址、1200 次/分钟/全局桶。公开读流量不能耗尽写请求的全局额度。配置 Upstash Redis 时跨实例共享桶，Redis 不可用时写路由与私有查询返回 503，公开只读路由降级为进程内限流。只有显式 `AIRDROP_TRUST_CLOUDFLARE=true` 才信任 `cf-connecting-ip`。

## 4. URL 状态（什么进地址栏）

- 路径参数 / 查询参数 / hash（各自的合法值与默认值）：路由 `/airdrop`（zh `/zh/airdrop`）；无查询参数。
- 分享/回链语义：回链进入同一页面，钱包连接状态由全局账户壳恢复。

## 5. 文案键（zh/en）

| 键 | zh | en | glossary 术语引用 |
|---|---|---|---|
| airdrop.title | Season 1 空投领取 | Season 1 Airdrop | glossary Airdrop |
| airdrop.sub | 1 crUUSD = 1 Credit。当前仅开放 Ethereum Sepolia 与 Base Sepolia。 | 1 crUUSD = 1 Credit. Only Ethereum Sepolia and Base Sepolia are open now. | crUUSD |
| airdrop.claimMerkle | 领取 crUUSD | Claim crUUSD | crUUSD |
| airdrop.solanaTitle | Solana 资格（Phantom） | Solana Eligibility (Phantom) | Phantom |
| airdrop.voucherTitle | 领取凭证 | Vouchers | Voucher |
| airdrop.confirmChain | 确认领取链 | Confirm claim chain | 领取链锁定 |

## 6. 状态表现（适用范围见 state-coverage-matrix.md）

| 状态（规范名） | 标注（rendered-here / delegated / N/A(原因)） | 本页可见布局/链接目标（rendered-here 必填） |
|---|---|---|
| state.wallet.disconnected | rendered-here | 登录入口与只读查询输入框；未连接钱包不发起领取 |
| state.wallet.wrong-network | rendered-here | 领取前阻止签名并提示切换钱包网络 |
| state.data.loading | rendered-here | 配置、资格与交易确认占位 |
| state.data.empty | rendered-here | 无资格、无绑定或无 Voucher 空态 |
| state.data.error | rendered-here | 错误说明、稳定错误码 `data-error-code` 与重试 |
| state.protocol.paused | rendered-here | 活动/池暂停时禁用领取并说明 |
| state.protocol.undeployed | rendered-here | 快照未激活时显示不可领取 |
| state.transaction.signing | rendered-here | 钱包签名中 |
| state.transaction.submitting | rendered-here | 交易提交中 |
| state.transaction.confirming | rendered-here | 等待回执与 finalized 上报，保留 txHash 与重试对账 |
| state.transaction.succeeded | rendered-here | 已领取只读结果（链、txHash） |
| state.transaction.failed | rendered-here | 失败说明与可恢复动作 |
| state.transaction.rejected | rendered-here | 钱包拒绝提示，可重新开始 |
| state.account.external-eoa | delegated(surface.wallet-selector) | 全局钱包选择器 |
| state.account.embedded-eoa | delegated(surface.wallet-selector) | 全局钱包选择器 |
| state.account.connected-eoa | N/A(本页为 EOA 直调领取，无智能账户启用步骤) | — |
| state.account.enabling | N/A(本页不走智能账户) | — |
| state.account.delegated | N/A(本页不走智能账户) | — |
| state.account.unsupported-delegation | N/A(本页不走智能账户) | — |
| state.transaction.authorizing | N/A(本页不走 EIP-7702) | — |
| state.data.index-lag | N/A(本页不读取 Graph 索引) | — |
| state.data.index-unavailable | N/A(本页不读取 Graph 索引) | — |

## 7. 可点击主流程（怎么点通）

1. 页面加载 `GET /api/airdrop/config`（服务端代理 Airdrop API `/v1/airdrop/config`）。
2. 输入或连接 EVM 地址 → `GET /api/airdrop/accounts/:evmAddress` → 显示金额、档位、推荐链与已领取状态。
3. 选择目标链 → 点击「确认领取链」→ 钱包切链 → 签 `ClaimChainIntent` → `POST /api/airdrop/merkle/authorizations` → 调用 `claimMerkle` → 回执/事件/`claimed` 回读 → `POST /api/airdrop/merkle/claims` → 刷新为已领取只读。
4. 连接 Phantom（仅 Wallet Standard）→ 查询 Solana 公开资格（不返回任何绑定状态）→ 连接 EVM 钱包 → EVM `personal_sign` + Phantom `signMessage` → `POST /api/airdrop/solana/bindings`。验证绑定状态时 Phantom 签固定文本 → `POST /api/airdrop/solana/lookup` → 展示私有绑定与 Voucher 明细。
5. EVM 钱包签 `AirdropAccountLookup` → `POST /api/airdrop/accounts/vouchers` → 仅在钱包验证通过后展示该 EVM 地址已绑定的 Solana Voucher。
6. 在 Ethereum Sepolia 对单张 Voucher 签 `VoucherAuthorizationIntent` → `POST /api/airdrop/vouchers/authorizations` → `claimVoucher` → 回执/事件/`usedVoucher` 回读 → `POST /api/airdrop/vouchers/claims` → 刷新凭证状态。

对可独立改变的关键行为给出「前置条件 → 事件 → 可观察结果」：

- 前置条件：只读查询地址与连接钱包不一致 → 事件：点击领取 → 可观察结果：领取按钮禁用并提示切换钱包，不发起签名。
- 前置条件：目标链已锁定 → 事件：页面展示锁定链 → 可观察结果：不提供改链入口，只允许同链重试。
- 前置条件：回执已确认但上报返回 `TX_PENDING` → 事件：展示 pending → 可观察结果：保留 txHash 与重试对账入口。
- 前置条件：Phantom 未安装或用户拒绝签名 → 事件：连接/绑定动作 → 可观察结果：显示不可用或取消提示，不写入绑定。

## 8. 错误恢复（失败如何恢复）

- 拒绝签名：显示 `state.transaction.rejected`，保留选择并允许重新发起。
- 错误网络：显示 `state.wallet.wrong-network`，不发交易；通过钱包切链后重试。
- 链锁冲突（`CHAIN_LOCK_CONFLICT`）：不提供换链重试，显示已锁链与只读信息。
- 已领取（`ALREADY_CLAIMED`）：刷新账号为已领取只读。
- 许可过期/重放：重新生成 nonce/deadline 后重试同链请求。
- 后端/配置不可用（`SIGNER_UNAVAILABLE`、`RPC_UNAVAILABLE`、`CONFIG_MISMATCH`）：显示暂不可领取与重试，不降级为无签名领取。
- 上报 `TX_PENDING`：保持 pending 并保留重试对账入口。

## 9. 视觉证据（长什么样）

- 视觉依据：DESIGN.md 四轴、tokens.css token 名、`components/design-system/contracts/pages.md` 的 `pf-panel`/`page-intro` 与 `components/ui` 基元。
- 禁止：自定义收款地址输入、跨链桥/自动桥按钮、Arbitrum/BSC/主网领取链、30/60 天窗口文案。

## 10. 数据场景（用什么数据验证）

- 使用 `Operation/fixtures/testnet-v1` 共享样例与本地 mock API：EVM 三个地址（`0xf39f…` 10 crUUSD / `0x7099…` 50 crUUSD / `0x3c44…` 100 crUUSD）与 Solana 地址 `FAe4…`。
- 动态路由示例路径：`/airdrop`、`/zh/airdrop`。
