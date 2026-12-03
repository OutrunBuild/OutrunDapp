# 钱包双轨（MetaMask 与 Privy）

从根 `AGENTS.md` §2.3 拆出的完整机制与约束；红线速览（品牌分支禁令）留在 `AGENTS.md` §2.3。链交互问题默认先调 `viem-integration` Skill（`AGENTS.md` §5.2）。

两种连接方式、一条执行面；业务代码不得按钱包品牌分支（红线级）。

- **MetaMask（注入轨）**：EIP-6963 发现（`components/global/wallet-selector-dialog.tsx` 的 `useMetamaskProvider`）→ wagmi `injected` connector。
  - 持久化用第一方 marker `outrun:wallet-link`（`lib/web3/session-hint.ts`）；页面加载由 `components/global/injected-session-restore.tsx` 按 marker 重连（reconnect 先查 isAuthorized，不弹窗）。
  - 不用 wagmi 自带持久化的原因：Privy 的 wagmi 封装在 config 创建时即清空 wagmi 持久化连接，store 跨页不可用。
- **Privy（OAuth+内嵌轨）**：Google/X OAuth（headless `initOAuth`，`?privy_oauth_*` 回调由常挂的 `components/global/login-session-restore.tsx` 消费）→ 内嵌钱包经 `setActiveWallet` 链入 wagmi；会话存 Privy 自家 storage，不吃第一方 marker。
  - 硬规则：OAuth 跳转前必须写 `privy:headless_oauth` marker（SDK 回流 effect 的门；跳转会使弹窗内组件卸载）。
  - **不可达降级**：`auth.privy.io` 拉不到 app 配置时 SDK 置 `usePrivy().error` 且本页不再重试，`ready` 恒 false。判定收敛在 `lib/web3/privy-availability.ts`（`error` 即时降级，15s 启动预算只兜「既不 ready 也不报错」的挂起），`components/global/use-privy-availability.ts` 提供 `ready | booting | unavailable` 三态。`unavailable` 只收走 Privy 自己的入口（社交登录、内嵌钱包）：钱包按钮释放为可点 Login、弹窗给一行网络提示 + 重新加载，注入轨的恢复闸也放行（该路径不碰 Privy 服务器）。`InjectedSessionRestore` 仅在 `booting` 时等待，不得改回 `!ready`——否则 Privy 故障会连带锁死 MetaMask。
- **统一执行面**：两轨连接后 `use-account-center` 把 `connector.getProvider()` 注册进 `setActiveEip1193Provider`（`lib/web3/active-provider.ts`）；一切客户端链上读/写只走 `getActiveEip1193Provider()`，不感知品牌。
  - 能力差异不按品牌判定：直调 spec 走 `direct`，其余写入按连接轨道分派（`lib/web3/write-route.ts` 的 `walletKind`——内嵌 → Kernel type-4 会话，外部 → EIP-5792 `wallet_sendCalls`，无 `calls` 返回 unsupported），外部钱包的 5792 能力按笔经 `wallet_getCapabilities` 探测、方法缺失落 `wallet-unsupported`；`lib/web3/account.ts` 的 `resolveWriteCapability`（type-4/7702 主动能力闸）尚未接线，实现状态见 `docs/architecture.md` §6.2。禁止写品牌 if。
  - 存引用时必须绑定 request：Privy 内嵌 provider 的 request 在原型上读 this，解构即 TypeError。
  - **单实例缝**：AccountCenter 由 `AccountCenterProvider`（`components/global/account-center-provider.tsx`，web3-providers 两条分支内各挂一次）每树提供一份，`useAccountCenter` 只读 Context——7s 恢复预算、账户 cookie、provider 注册每树各跑一份；shell 外裸挂直接报错（单测经 AccountCenterProvider 包裹挂载）。
- **登出竞态**：`leave()` 先 `beginDisconnect()`（`lib/web3/disconnect-guard.ts`）再断全部 wagmi 连接 + Privy logout；两个自动回链 effect 都以该守卫为闸，否则断开会被旧会话「弹回」。Privy logout 仅在 `authenticated` 时调（MetaMask-only 会话调它会 400）。
- **换链（页面链模型）**：全站唯一的链概念 = **页面链**（`components/global/page-chain-provider.tsx`，localStorage `outrun:page-chain`，详情页镜像进 `?chain=`）。切链入口只有两个：导航栏链选择器（信息页不渲染）与详情页 hero 链图标；**钱包静默跟随页面链**（provider effect 探实链 ≠ 页面链即发 `wallet_switchEthereumChain`，对已添加链零弹窗；fire-and-forget，失败不阻塞页面）。交易提交前 `useEnsureExecutionChain`（`components/global/use-execution-chain.ts`）再做一次静默对齐兜底（钱包被用户在钱包侧手动切走的场景），失败如实报 `wrong-network` 错误——**站点没有任何用户可见的切链动作**。`switchChainAction` 保留为跟随/对齐的唯一执行 seam（wagmi connector 路径 + live 轮询确认，成功判定 = provider `eth_chainId` 读回目标，12×300ms 预算；wagmi 缓存滞后时补一发 connector 切换强制 emit）。wagmi 缓存 chainId 不再被任何页面/门控读取（wagmi 内部簿记除外）；provider-direct 切换（旧 `switchProviderChain`）与内嵌钱包链恢复器均已退役。对齐确认后把链交接给紧随其后的会话解析（`write-session.ts` 的 `handOffAlignedChain`：同 provider、`ALIGNED_HAND_OFF_TTL_MS` 内、取用即作废）——一次点击只读一次 `eth_chainId`；跨点击不缓存「已对齐」，错链闸门仍每次点击现读。
- **刷新恢复链**：`outrun:wallet-chain` 仅作 Privy `defaultChain` 的启动默认（`web3-providers` 每页冻结一次，减少启动后的跟随切换）；`switchChainAction` 成功后写入。**链恢复器已删**——钱包链不是站点状态，页面链的静默跟随与提交时对齐接管一切。外部钱包链归钱包所有，页面加载不改。
- **无 App ID 退化**：`NEXT_PUBLIC_PRIVY_APP_ID` 缺失（本地/测试环境）时 `PrivyProvider` 整层不挂载，wagmi hooks 停在 Disconnected，钱包 UI 走 harness 路径——本地截图因此不受钱包层影响。Privy 的 `useWallets` 在该树外每次渲染会打一条 `console.warn`（SDK 3.38.0 在 Provider 外固定 emit，不抛错），`useSign7702Authorization` 内部也转调它；**退化树里不得直接调用这两个 hook**，统一走 `components/global/use-privy-wallet.ts` 的 seam（无 App ID 时返回空表 / 抛错的授权桩）。既有三处直连在退化树之外：`account-menu.tsx`（`wallet-control.tsx:43` 的 `connected && isWeb3Configured()` 挂载闸）、`wallet-selector-dialog.tsx`（`:123` 早退闸）、`login-session-restore.tsx`（只挂 PrivyProvider 分支）；新增直连必须落在同类闸之内（`scripts/check-architecture-compliance.mjs` 规则 6 静态拦截组件直连）。
