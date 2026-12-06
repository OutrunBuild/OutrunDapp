---
title: Outrun DApp 前端架构规范
navLabel: 前端架构规范
category: Architecture
meta:
  contentType: Reference
---

# Outrun DApp 前端架构规范

| 字段     | 值                                              |
| -------- | ----------------------------------------------- |
| 状态     | Final                                           |
| 适用产品 | Memeverse + OutStake DApp                       |
| 目标网络 | Ethereum、Base、BNB Smart Chain，含主网与测试网 |
| 交付方式 | 高保真原型全量验收后，按业务模块完成生产交付    |
| 部署平台 | Vercel                                          |

本文档定义 Outrun 去中心化应用（DApp）的前端架构、账户模型、页面范围、数据边界和质量门槛。它是实现和验收的单一真相源。实现不得降低页面范围、绕过 EIP-7702 账户要求或用生产假数据替代真实链上数据。

## 主路径摘要

原型用 v0 Plus 与仓库设计 Skills 生成覆盖 7 条产品路由（另含 `/design-system` 工具页）、双语响应式、全状态的 Next.js 原型，验收前不进入业务开发。栈为 Next.js 16、React 19、TypeScript、Tailwind CSS、shadcn/ui、TanStack Query、wagmi 3、viem、Privy 和 Kernel V3.3。Privy 接入 embedded EOA 及 MetaMask、OKX Wallet、Coinbase Wallet、WalletConnect 外部 EOA（外部钱包支持面的实现状态见 §7、§31）。Memeverse 写操作由 EOA 发送 EIP-7702 Type-4，在 Kernel 中原子执行 `approval? → beginAccountSession → Router → endAccountSession`；gas 由用户支付。数据走直接 RPC 与六链 The Graph，ABI 从固定合约 commit 冻结；测试含 Vitest、Playwright、Anvil fork 和测试网，部署 Vercel。

## 1. 产品目标、术语与阶段门

本节固定产品目标、文档术语和进入业务开发前的 UI 验收门。

本文档使用以下术语：

- **UI**：User Interface，用户直接操作和查看的界面
- **EOA**：Externally Owned Account，由私钥直接控制的外部账户
- **EIP-7702**：允许 EOA 将执行委托给合约代码的 Ethereum Improvement Proposal
- **Type-4 transaction**：EIP-7702 `SET_CODE_TX_TYPE` 交易，携带 `authorizationList`
- **Delegation implementation**：被 EIP-7702 authorization 挂载到 EOA 的账户代码
- **Authorization**：授权 EOA 在指定 chainId 和 nonce 下委托给 implementation 的签名
- **RPC**：Remote Procedure Call，前端读取和提交链上请求的接口
- **ABI**：Application Binary Interface，前端调用合约的类型边界
- **RSC**：React Server Components，Next.js 服务端组件模型
- **CI**：Continuous Integration，由 GitHub Actions 执行的持续集成检查
- **MAU**：Monthly Active Users，Privy 计费使用的月活跃用户数
- **CU**：Compute Units，Alchemy 计量 RPC 用量的单位

Outrun DApp 提供 Memeverse 与 OutStake 的完整用户功能、全部核心页面和全部链上数据展示。产品采用中英双语、桌面优先的响应式设计，同时完整支持移动端。

业务逻辑和合约集成开始前，必须先完成覆盖全部页面的高保真 UI 原型并通过产品验收。原型必须满足以下条件：

- 覆盖本文档定义的全部路由和全局交互面。
- 提供 1280×800 桌面、860×900 平板与 390×844 移动视图（三档视口口径，对齐实况，见 §25）。
- 同时提供中文和英文内容，禁止只验证一种语言后推断另一种语言可用。
- 覆盖未连接、连接中、错误网络、普通 EOA、智能账户启用中、已启用智能账户、授权、签名、提交、确认、成功、失败、Loading…、Empty 和 Error 状态。
- 所有主流程可点击完成，禁止静态拼图、空按钮、占位页面和 lorem 文本。
- 数据只有一条路径：链上（RPC + 各链 subgraph）。不存在第二数据源、构建开关或数据快照；页面统一经 `lib/data/site-data.ts` 取数，客户端组件经 `lib/data` 的在册面（`'use server'` action 模块与 client-safe 纯模块，名单以 `eslint.config.mjs` 的 allowlist 为准）取数。
- 每轮设计反馈维护“本轮关闭的差异项”。连续两轮没有有效关闭差异时，停止生成并进入人工对齐。

原型载体是可运行的 Next.js 应用。验收通过的原型代码直接成为生产 UI 层，避免重新翻译设计稿。设计真相固定在 `PRODUCT.md`、`DESIGN.md`、设计 token、页面 brief、桌面截图和移动截图中。

原型设计固定使用 v0 Plus 与 Coding Agent。Coding Agent 必须应用仓库内 `frontend-design`、`impeccable`、`web-design-guidelines` 和 `vercel-react-best-practices`：v0 生成同一应用内的视觉方向和全页面代码，`frontend-design` 固定品牌视觉，`impeccable` 管理设计文档与成品质量，`web-design-guidelines` 检查可访问性和交互，`vercel-react-best-practices` 约束生产 React 实现。

## 2. 信息架构与页面清单

URL 方案：zh 路径带 `/zh` 前缀；en 为无前缀 canonical（`proxy.ts` 内部 rewrite 到 `/en/**`，应用树只有 `app/[locale]`）。表中的 `/` 代表落地页（en canonical `/`、zh `/zh`）。外部直连 `/en/**` 由 `proxy.ts` 307 收敛到无前缀 canonical（x-locale 防伪造守卫，非兼容跳转；307 防浏览器缓存，URL 冻结后换 301；legacy `/launch` 无路由、随未匹配路径落 `app/not-found.tsx` 兜底页；`/memeverse` 段根 307 到 `/memeverse/explore`——裸段根落 404 会让钱包 SDK 读不到当前 URL 的 COOP 头）。语言切换走 `components/global/routes.ts` 的 `localePath`，禁止手拼 `/${locale}`。共 7 条产品路由；另有 `/design-system` 设计系统工具页（内部，不进导航）与 4 条嵌入型资产动线（组件级，非路由）。动态段 `[verseId]` = 链上 uint256 verseId。

| 路由                    | 页面职责         | 核心功能与数据                                                                        |
| ----------------------- | ---------------- | ------------------------------------------------------------------------------------- |
| `/`                     | 产品落地页       | Hero 定位（双模块闭环）、营销口径指标证据带、双引擎卡、机制入门与生命周期教育、进入产品 CTA；无个性化摘要 |
| `/memeverse/explore`    | Memeverse 发现   | Verse 列表（阶段 tab：创世中默认/锁定中/已解锁，不跨阶段混排）、阶段内排序、治理链/资产族/创世模式过滤、搜索、参与规模 |
| `/memeverse/launch`     | 创建 Memeverse   | 注册参数、symbol 校验、多链选择、费用报价、提交和跨链注册状态                         |
| `/memeverse/[verseId]`  | Verse 详情单页   | 头卡+判定面板（双门槛/Fast Genesis）+参与面板（Genesis/Preorder/退款/领取）+交易台持久区（统计条/K 线/Swap）+五标签 `?tab=liquidity\|pol\|vault\|dao\|claim`（流动性与 LP、POL 铸造/赎回与拆合、收益库赎回、DAO 治理、领取中心；DAO 的提案创建/执行外置 Cactus（原 Tally）外链卡，站内不建创建表单；阶段推进/费分发/治理结算均为 permissionless 手动触发，无 keeper） |
| `/portfolio`            | 统一资产与活动   | 六链余额、uAsset/SY 资产（行内跨链 BridgeDialog/面值兑换/存入储蓄入口）、CDP 仓位与债务赎回（open-term，`redeem` 唯一减借）、USR 储蓄（suToken）、GenesisCredit、Genesis/POL/PT/YT 凭证、待领取项、跨链在途/滞留提醒（跨链发起并入本页，v1 无独立 bridge 页；交易历史归全局交易中心） |
| `/referral`             | 推荐返佣         | 邀请链接（/ref/短码样式）、返佣 KPI（累计/待领/人数/费率）、逐币种领取、分账说明（65/25/10）、流水与朋友表 |
| `/faucet`               | 测试网水龙头     | 三 mock 代币领取（逐 token 24h 冷却/批量）、Get UUSD（PSM 面值 1:1）、生息资产直达创世入口 |

全局交互面包含主网/测试网模式、链选择器（钱包链切换）、钱包选择器、交易中心、跨链消息详情、通知中心和中英文切换。跨链消息详情由交易中心承载；通知中心 v1 延后——待办提醒由 `/portfolio` 可行动区与操作完成 toast 承接（条目保留供后续版本）。全局交互面与页面一并进入高保真验收。

> **产品裁定**：OutStake 模块与品牌对最终用户隐藏，用户仅通过参与 Memeverse 间接使用 OutStake 能力。据此 `/outstake`、`/outstake/[market]`、`/positions` 三条路由撤出页面清单：uAsset 获取（创世质押铸造、PSM 面值兑换）、USR 储蓄、仓位管理与债务赎回作为**嵌入型资产动线**进入 Memeverse 参与流程与 `/portfolio`，以组件级 brief 定义，不设独立品牌页面。导航与文案不得出现 OutStake 字样；uAsset、suToken 等可作为用户资产命名，SY、CDP、PSM、Kernel 等机制词汇仅必要时出现且须经术语表定稿。后续路由演进：详情页四子路由（trade/yield/stake/governance）并入单页标签区（裁定）；创建/发现页并入 `/memeverse/*` 域（裁定）；跨链功能并入 `/portfolio`、无独立 bridge 页（裁定）；新增 `/referral`与 `/faucet`。

## 3. 前端技术栈

| 层                                   | 组件                               | 固定版本                           | 用途                                                                                                                                                             |
| ------------------------------------ | ---------------------------------- | ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Runtime                              | Node.js                            | 24.20.0（本地/CI）；24.x（Vercel） | 本地与 CI 精确使用 Krypton LTS `24.20.0`；Vercel 使用受支持的 `24.x` 并记录实际 patch                                                                            |
| Package manager                      | pnpm                               | 11.24.0                            | 严格依赖解析和高效缓存                                                                                                                                           |
| Toolchain bootstrap                  | Corepack                           | 0.34.5                             | 显式固定版本并固定 pnpm 版本；不依赖 Node 安装包中的默认版本                                                                                                     |
| Framework                            | Next.js                            | 16.4.6                             | App Router、React Server Components、服务端数据聚合和 Vercel 原生部署                                                                                            |
| UI runtime                           | React                              | 19.2.8                             | 页面和交互组件                                                                                                                                                   |
| React types                          | `@types/react`、`@types/react-dom` | 19.2.18 / 19.2.5                   | React 19 类型声明，Testing Library 必填 peer                                                                                                                     |
| Node types                           | `@types/node`                      | 24.13.3                            | Node.js 24 类型声明，Next.js/Vitest 构建支持                                                                                                                     |
| Language                             | TypeScript                         | 7.0.2                              | Go 原生编译器，`typescript7` alias 暴露的 `tsc` CLI 负责类型检查；满足 `wagmi 3.7.7` 的 TypeScript peer `>=5.9.3` 与 `viem 2.55.10` 的 TypeScript peer `>=5.0.4` |
| Language（lint 侧）                  | `vendor/typescript-bridge`（内含 `@typescript/typescript6`） | 6.0.2 | TypeScript 7 过渡期的本地桥包；普通包名 `typescript` 经 `link:` 指向该包：`main` 转发 `@typescript/typescript6` Compiler API 供 typescript-eslint，`bin/tsc` 调用 `typescript7` 的 TS 7 CLI |
| Lint                                 | ESLint + typescript-eslint         | 10.9.1 / 8.68.0                    | typed linting；`typescript` alias 满足 typescript-eslint peer `typescript >=4.8.4 <6.1.0`                                                                        |
| Formatting                           | Prettier                           | 3.9.6                              | `format:check` 的唯一格式化实现，配置归仓库                                                                                                                      |
| Styling                              | Tailwind CSS                       | 4.3.3                              | token 驱动的响应式样式                                                                                                                                           |
| CSS build support                    | PostCSS + `@tailwindcss/postcss`   | 8.5.26 / 4.3.3                     | Tailwind CSS 4 的 Next.js/PostCSS 构建支持                                                                                                                       |
| Components                           | shadcn/ui                          | 4.19.0                             | 可访问性基础组件，源码归仓库                                                                                                                                     |
| Component primitives runtime         | `@base-ui/react`                   | 1.5.0                              | shadcn base 变体组件的渲染原语（本仓 ui 组件经它渲染，非 radix）                                                                                                 |
| Icons                                | lucide-react                       | 1.37.0                             | 统一图标系统                                                                                                                                                     |
| Charting                             | lightweight-charts                 | 5.2.1                              | Verse 详情页 K 线交易台（candle-chart），客户端渲染不进 RSC 树                                                                                                    |
| Async state                          | TanStack Query                     | 5.102.8                            | RPC、GraphQL、交易和缓存状态                                                                                                                                     |
| Validation                           | Zod                                | 4.6.7                              | 配置、部署 manifest、表单和 API 边界校验                                                                                                                         |
| Ethereum state                       | wagmi                              | 3.7.7                              | 钱包连接、账户、网络和 React 链状态                                                                                                                              |
| Ethereum client                      | viem                               | 2.55.10                            | RPC、ABI、带 `authorizationList` 的 Type-4 交易、直接交易 simulation 和 EIP-7702                                                                                 |
| Wallet platform                      | `@privy-io/react-auth`             | 3.38.0                             | embedded EOA、外部钱包连接、登录、活动钱包选择和 EIP-7702 authorization                                                                                          |
| wagmi bridge                         | `@privy-io/wagmi`                  | 4.0.16                             | 同步 Privy embedded/external connectors 与 wagmi 状态                                                                                                            |
| Delegation implementation            | ZeroDev Kernel V3.3                | 合约版本 `0.3.3`                   | EIP-7702 delegated EOA 的直接 `execute` 原子调用代码                                                                                                             |
| Kernel ABI/encoder                   | Kernel V3.3 ABI + viem             | 合约版本 `0.3.3`                   | 从固定 Kernel tag 提取 ABI，用 viem 编码默认回退型 ERC-7579 batch                                                                                                |
| Indexing CLI                         | `@graphprotocol/graph-cli`         | 0.98.1                             | 六链 subgraph 构建与发布                                                                                                                                         |
| Indexing mappings                     | `@graphprotocol/graph-ts`          | 0.38.2                             | subgraph AssemblyScript 映射运行库；以 pnpm workspace 子包安装在 `subgraph/`（`pnpm-workspace.yaml packages` 列入），不进根依赖、不进生产构建（user ruling）        |
| Unit tests                           | Vitest                             | 4.1.12                             | 领域、数据适配器和组件单测                                                                                                                                       |
| Test transform                       | vite                               | 8.2.6                              | Vitest 4 必填 peer（`^6 \| ^7 \| ^8`），测试转译与模块解析，不进入生产构建 |
| UI tests                             | Testing Library                    | 16.3.3                             | 语义化组件行为测试                                                                                                                                               |
| Testing Library peer                 | `@testing-library/dom`             | 10.4.1                             | `@testing-library/react` 16.3.3 必填 peer `^10.0.0`                                                                                                              |
| Test DOM environment                 | jsdom                              | 30.0.1                             | 组件测试 DOM 环境                                                                                                                                                |
| End-to-end tests                     | Playwright                         | 1.62.1                             | 双语、响应式冒烟、axe 扫描与门控的钱包交易流程套件                                                                                                                      |
| Accessibility scan                   | `@axe-core/playwright`             | 4.13.0                             | Playwright e2e 内嵌 axe 无障碍扫描（`pnpm test:e2e` 的组成部分）                                                                                                 |
| Ethereum Virtual Machine integration | Foundry/Anvil                      | 1.8.5                              | 与合约仓一致的本地链和 fork 测试                                                                                                                                 |

shadcn 组件复制件依赖四个随附样式工具——`class-variance-authority 0.7.1`、`clsx 2.1.1`、`tailwind-merge 3.3.1`、`tw-animate-css 1.4.0`（variant 组合、类名合并与入场动画；版本证据见 §18）。

`viem` 固定为 `2.55.10`，因为 `@privy-io/wagmi 4.0.16` 当前将其声明为精确 peer 版本。依赖升级必须先通过 peer 依赖、六链 EIP-7702 和完整交易回归测试。

TypeScript 采用双编译器布局：package manager 以 `typescript7: npm:typescript@7.0.2` 安装主编译器；普通包名 `typescript` 经 `link:./vendor/typescript-bridge` 指向本地桥包（`pnpm-workspace.yaml` 的 `packages` 同时列入根 package 与该桥包目录）。桥包 `main` 转发 `@typescript/typescript6@6.0.2` 的 Compiler API——typescript-eslint 通过普通包名加载的就是这份 TS 6 API，不能解析主 TS 7 包；桥包 `bin/tsc` 经绝对 `file://` 路径调用 `typescript7` 的 TS 7 CLI，`pnpm exec tsc` 与 `next build` 均经它执行类型检查。不得直接修改桥包，也不得用 `typescript` 包的程序化 API 书写 TS 7 语法。`@typescript/typescript6@6.0.2` 内部依赖 `@typescript/old: npm:typescript@^6`，因此根目录 `pnpm-workspace.yaml` 必须以 `overrides` 将 `@typescript/old` 固定为 `npm:typescript@6.0.2`，禁止解析到其他 6.x patch。package manager 必须同时锁定 `typescript7` alias、桥包内两个精确依赖和该 override；运行 `pnpm exec tsc --version` 必须输出 `Version 7.0.2`，typed-lint 自检 `node -p "require('typescript').version"` 必须输出 `6.0.2`。tsconfig 必须清理 TS 6 起废弃的选项（`baseUrl`、`target: es5`、`moduleResolution: node` 等），它们在 TS 7 中是硬错误。TS 7.1 提供稳定程序化 API 且 typescript-eslint 完成适配后，才可提出撤销双编译器的架构变更。

Next.js 16 production build 必须在 `next.config.ts` 显式保持 `experimental.useTypeScriptCli: true`，让 `next build` 调用项目 `.bin/tsc`（`vendor/typescript-bridge` 的 bin，转发 `typescript7` 的 TS 7 CLI）；禁止设置 `useTypeScriptCli: false` 或 `typescript.ignoreBuildErrors: true`。因此 Next build 与独立 `pnpm exec tsc --noEmit` 使用同一个 TS 7 编译器，普通包名 `typescript` 的 TS 6 API 只供 typescript-eslint typed lint 使用。

Node.js `24.20.0` 是发布的最新稳定 LTS 版本（代号 Krypton）。本地和 GitHub Actions 必须通过根目录 `.node-version` 精确使用该 patch；Vercel 官方按 `24.x` 选择并自动滚动 patch，因此 Vercel 构建必须记录实际 `process.version`，不能声称其始终运行 `24.20.0`。所有环境仍必须校验 Corepack `0.34.5`，再执行 `corepack enable` 和 `corepack install --global pnpm@11.24.0`；Node.js 25+ 环境必须显式安装 Corepack，不能假设其随 Node 分发。Vercel 必须以 custom Install Command `node scripts/bootstrap-pnpm.mjs` 覆盖平台默认安装：该无依赖脚本在读取 lockfile 前用 npm `--ignore-scripts` 安装/校验 `corepack@0.34.5`，激活 `pnpm@11.24.0`，再执行 frozen install；不得把安装后的 Corepack 检查误当作安装前版本证据。统一检查入口为 `node scripts/check-runtime.mjs --strict`（本地/CI）和 `node scripts/check-runtime.mjs --vercel --require-package`（Vercel）。

## 4. 应用结构与状态边界

代码按产品能力组织，不按页面堆叠网络请求：

```text
app/                 路由、布局、RSC 和页面组合
components/          通用 UI（ui/、design-system/）、跨页共享（global/，含写链路基建 hooks）与领域组件（verse/home/discovery/create/portfolio/referral/faucet）
lib/web3/            chain、RPC、wagmi、Privy、Kernel 和交易生命周期
lib/data/            RPC/Graph repository、query key 和 ViewModel 映射
contracts/abi/       冻结 ABI
deployments/         按 chainId 管理的部署 manifest
subgraph/            事件索引 schema、mapping 和 data source template
tests/               unit、integration、e2e 和 visual
```

仓库根目录的运行时控制文件为 `.node-version`、`pnpm-workspace.yaml`、`.prettierrc.json`、`.prettierignore`、`scripts/bootstrap-pnpm.mjs` 和 `scripts/check-runtime.mjs`；它们与 `package.json` 的 `engines`/`packageManager` 字段共同构成可执行的环境与安全策略契约，不属于业务模块目录。`pnpm-workspace.yaml` 必须包含当前根 package、subgraph 与双编译器桥包（`packages: ['.', 'subgraph', 'vendor/typescript-bridge']`）并将 `@typescript/old` override 固定为 `npm:typescript@6.0.2`。

状态所有权固定如下：

- URL 保存 locale、筛选、排序、分页、Verse 和 market 标识（discovery 的 `?chain=` 属该页自有筛选参数；header 链选择器不写 URL）。
- TanStack Query 保存 RPC、GraphQL、交易回执和异步服务状态。
- wagmi 保存钱包连接、活动账户和钱包链。
- Privy 保存用户会话、linked wallets 和 embedded wallet 状态。
- 表单草稿和弹窗状态保留在最近组件，不增加全局状态库。
- 合约原始返回值先映射为领域 ViewModel，页面不得直接依赖复杂 ABI tuple。

默认使用 React Server Components。由于第 14 节固定每请求 CSP nonce，所有页面按请求动态渲染；RSC 仍用于服务端组合和数据边界，但不得启用静态导出、ISR 或 PPR。钱包、输入、authorization、Type-4 simulation、交易和实时状态是边界清晰的 Client Components。服务端不得访问外部钱包 provider；客户端不得持有 Privy secret、Graph deploy key 或 RPC 管理密钥。

## 5. 网络与部署配置

| 环境    | 网络                    |  chainId |
| ------- | ----------------------- | -------: |
| Mainnet | Ethereum                |        1 |
| Mainnet | Base                    |     8453 |
| Mainnet | BNB Smart Chain         |       56 |
| Testnet | Arbitrum Sepolia        |   421614 |
| Testnet | Base Sepolia            |    84532 |
| Testnet | Ethereum Sepolia        | 11155111 |

（链集以 `lib/web3/chains.ts` 的注册表为准；Ethereum Sepolia(11155111) 同时是注册中心 hub 链。BNB Smart Chain Testnet(97) 已退役，不再有部署与子图配置。）

每条链只有一个受 Zod 校验的配置对象，至少包含：

```text
chainId
environment
rpc.primary
rpc.fallback
explorer
layerZeroEid
finalityPolicy
contracts
deploymentBlock
abiVersion
implementationCodehashes
kernel7702Implementation
kernel7702Codehash
eip7702TxType
authorizationPolicy
gasPaymentPolicy
subgraphEndpoint
features
```

RPC 使用 Alchemy 主端点和 Infura fallback。公共 RPC 只用于本地开发，不进入生产 fallback。viem 使用有健康排名的 fallback transport 和 multicall；所有端点均设置域名限制、用量上限和告警。

生产域名默认只显示三条主网。测试网由明确的 Testnet 模式开启，并持续显示测试网标识。切换主网/测试网会清空当前交易草稿和目标链，禁止跨环境复用签名或报价。

未连接用户可以查看任意支持链；写操作要求钱包或智能账户处于目标链。header 链选择器仅切换钱包链、不写 URL（用户裁定）；应用只在用户点击确认后请求切链，不自动切换钱包网络。

合约地址只来自 `deployments/{chainId}.json`。未部署地址使用结构化 `undeployed` 状态，禁止零地址或占位地址进入生产构建。构建阶段校验地址、ABI 版本、部署块、实现 codehash 和代理实现。

六条链统一由当前 EOA 自己签署并广播交易；首次启用时 authorization 与执行 calldata 放在同一 Type-4 交易中（`eip7702TxType` 固定为 `0x04`），已 delegated 账户的后续交易为不含 `authorizationList` 的普通 type-2 自执行交易（EIP-7702 要求 Type-4 必须携带非空 `authorizationList`，空表单为非法构造、被所有交易池拒绝，见 §28）。gas 由当前 EOA 支付。

六条链的 Kernel V3.3 implementation 地址均为 `0xd6CEDDe84be40893d153Be9d467CD6aD37875b28`。链上基线如下，runtime bytecode 大小均为 24,469 bytes：

|  chainId | runtime codehash                                                     |    核验区块 |
| -------: | -------------------------------------------------------------------- | ----------: |
|        1 | `0xd748c6060679ccb34583963e5edc21299e4c6723e7c7a80561d255861ed209b7` |  25,862,260 |
|     8453 | `0xe5b56d82025d2358308f77833fe29c3856b1a7a0f7a4b9f86b1fd77da3e3b4fb` |  50,616,719 |
|       56 | `0xcad500ade34248a6e7e84f6594cbbe31391fa26910527c9d131e39e42e75cc63` | 118,803,721 |
| 11155111 | `0x1cacd781072bcb657a6306afd074049f35d0a9d7f50eccda9b12bdd00c636995` |  11,593,138 |
|    84532 | `0x0b7b78a4c39a523ebfc23394a547dffd0b9eb0276740e8ce59b6b87287ded3af` |  46,127,248 |
|   421614 | `0xbf56eb9abfca858cf7aef8c86b97b93fe776547de7793b0dc25d801ae26fc9ac` | 318,790,661 |

（421614 行为发布认证轮公共 RPC 实测值（runtime 24,469 bytes 与其余链一致；84532 当轮复核逐字节一致）。）

Kernel 地址和 ABI 的外部来源固定为 `docs/architecture/kernel-v3.3-evidence.md` 登记的 ZeroDev `v3.3` tag commit `cd697c7e21715d015e0643af22310a99aa17433b`；该文件是 §19 两个业务合约仓之外的唯一外部合约来源。表中 codehash 是本地链上观察值，不声称由上游源码发布；阶段 4/发布认证必须按该文件的 `cast chain-id`、`cast code`、`cast codehash` 命令逐链重读并写入 manifest，未重读或不匹配时保持只读。

每条链只有在发布时重新证明 EIP-7702 已激活、Kernel V3.3 implementation 地址及逐链 runtime codehash 匹配、chain-specific authorization 生效、带 `authorizationList` 的完整 Type-4 simulation 成功且真实 session Swap 成功后，才可开启写操作。不得替换为测试 mock；证据不完整时该链保持只读。

## 6. 钱包与 EIP-7702 账户模型

### 6.1 账户原则

普通 EOA 不能直接执行 Memeverse Swap。Swap、Permit2 Swap 和 YT Flash Swap 必须由有代码的账户在同一原子执行帧内完成：

```text
Hook.beginAccountSession()
Router action
Hook.endAccountSession()
```

产品的标准执行账户是 EIP-7702 delegated EOA。用户地址、资产和既有授权保持不变，账户代码逐链委托给 ZeroDev Kernel V3.3。前端只允许 codehash 与部署 manifest 匹配的 Kernel V3.3 delegation 进入 Memeverse 交易；交易直接由活动 EOA 以 Type-4 格式发送。

### 6.2 账户来源

Privy 同时提供以下账户入口：

- 外部 EOA：MetaMask、OKX Wallet、Coinbase Wallet，以及通过 WalletConnect 或 EIP-6963 发现的兼容 EVM 钱包（实现状态见 §7、§31）。
- Privy embedded EOA：邮箱、社交账号或无兼容外部钱包的用户。

Privy 负责登录、连接、linked wallets 和活动钱包选择。`useSign7702Authorization` 按活动钱包地址请求 authorization；外部钱包由自身 provider 展示并确认签名，embedded EOA 由 Privy signer 完成签名。wagmi 读取 Privy connector 暴露的活动 EIP-1193 provider，viem WalletClient 使用同一 provider 发送带 `authorizationList` 的 Type-4 交易。

外部 EOA 直接在原地址启用 delegation，不创建新账户、不迁移资产。Kernel 只作为挂载到该 EOA 的执行代码。每个钱包品牌和版本必须通过 authorization 签名与 Type-4 发送能力检测；能力不满足时保留读取功能并提示升级钱包，Privy embedded EOA 作为用户主动选择的独立账户入口。

> **实现状态**：能力门未接线——纯函数 `resolveWriteCapability`（按 §6.5 站位分档，`lib/web3/account.ts`）与九态机已就位并有单测，但 `AccountCenter` 不投影能力结果，CTA 门控只看 `connected`/`chainSupported`，运行时仅有 session 写路径的 provider 能力兜底（`lib/web3/tx-executor.ts` 遇 `isMethodUnavailable` 上报 `reportProviderLimitation`）；「提示升级钱包」文案随公开面收缩移除（`components/global/copy.ts` wallet.account）。主动探测与 UI 接线为待拍板项（裁决：先收缩公开面，接线另立项）。

连接钱包不等于启用智能账户。账户状态固定为：

```text
Disconnected
Connected EOA
Authorization requested
Authorization signed
Delegation pending
Kernel delegated
Unsupported delegation
Delegation replacement pending
Delegation revoked
```

### 6.3 Kernel V3.3 执行

Kernel V3.3 是唯一生产 EIP-7702 delegate implementation。Kernel ABI 固定到 `v3.3` tag；本地 encoder 使用 viem `encodeFunctionData` 与 `encodeAbiParameters` 生成 `execute(ExecMode,bytes)` calldata。`ExecMode` 固定为 `CALLTYPE_BATCH = 0x01`、`EXECTYPE_DEFAULT = 0x00`，batch 固定编码为 `Execution(address target,uint256 value,bytes callData)[]`。

Memeverse 交易使用 Kernel 默认原子 batch，调用顺序固定为：

```text
可选 token approval / Permit2 approval
Hook.beginAccountSession
MemeverseSwapRouter.swap / swapWithPermit2 / YTFlashSwapRouter action
Hook.endAccountSession
```

禁止使用 Kernel `TRY_EXEC`。任一调用失败必须使整个 batch 回退。Router 看到的 `msg.sender`、Hook 记录的 active principal、token payer、Permit2 owner、费用归属地址和输出账户必须是同一个 delegated EOA 地址。

EIP-7702 delegation 启用和首笔 Swap 是两个独立的用户可见状态。授权处理可能在后续执行失败时仍然生效，因此 UI 不得把“Swap 失败”解释为“智能账户未启用”。账户页必须显示当前链 delegation、实现地址、codehash、启用交易和撤销/替换入口。

authorization 使用当前目标 chainId，禁止使用 `chainId = 0` 的通用授权。六条链分别维护 delegation 状态和实现 codehash。

所有经 Kernel 执行的 Memeverse 写操作先冻结报价与 manifest，再以 Kernel `execute` 的默认 revert-on-failure 模式编码同一 atomic callData。禁止对 `MemeverseSwapRouter.swap`、`swapWithPermit2` 或 `YTFlashSwapRouter` 单独调用 viem `simulateContract`，因为脱离 Kernel session batch 时 Hook 没有 active account session；应模拟最终交易的完整执行上下文。首次 delegation 的 Type-4 交易携带 chain-specific authorization，`to` 固定为用户 EOA 地址，calldata 为 Kernel 的 `execute` batch；已 delegated 账户的后续交易为不含 `authorizationList` 的普通 type-2 自执行交易（§28）。

直接交易准备固定遵循：读取当前 EOA pending transaction nonce `N` 和 chainId → 生成 Kernel `execute` batch callData → 如未 delegated，以当前链、Kernel 地址和 authorization nonce `N + 1` 调用 Privy `useSign7702Authorization`，并显式传入活动钱包地址 → 以 transaction nonce `N`、`authorizationList` 和 `to = EOA` 构造自执行 Type-4 交易（已 delegated 时不携带 `authorizationList`，即普通 type-2）→ 用 `publicClient.simulateContract` 在 EOA 地址上携带相同字段模拟最终 Kernel batch → 用户确认后由同一钱包签署并广播完全相同的交易字段。`N + 1` 是 signer 与 Type-4 transaction sender 为同一 EOA 时的协议要求；使用 viem 原生 authorization signer 时等价配置为 `executor: 'self'`。simulation 与广播之间 EOA nonce、chainId、authorization、报价、slippage、deadline、callData、manifest 或账户代码变化时必须重新构造和模拟。Kernel `TRY_EXEC` 禁止使用；任何嵌套 revert data 统一解码到交易错误模型并显示恢复动作。

### 6.4 Gas 支付

Type-4 交易由活动 EOA 支付目标链原生 gas。交易中心在签名前显示预计 gas、原生币余额和不足时的补充入口；余额不足时禁止请求 authorization 和交易签名。

### 6.5 账户能力检测

前端按以下顺序判断：

1. `eth_getCode` 为空：普通 EOA，Memeverse 交易前必须启用 7702。
2. 代码以 `0xef0100` 开头，implementation 与 manifest 匹配：Kernel delegated，可执行 Swap。
3. 代码以 `0xef0100` 开头但 implementation 不匹配：Unsupported delegation，先替换 delegation。
4. 其他非空代码：允许连接和读取；Memeverse Swap 默认禁用，不自动推断兼容性。

§6.2 的钱包能力门只挡仍需 7702 动作的站位：plain EOA / 不支持的委托在 provider 缺 authorization 签名或 Type-4 发送能力时落 blocked-readonly 并提示升级钱包；已委托（Kernel delegated）账户的后续写为普通 type-2 自执行（§6.3/§28），不受两项 7702 能力约束、保持可执行。

报价和 Type-4 simulation 必须使用最终执行账户作为 `account`、交易 sender 和 trader。账户状态、钱包地址或链发生变化时，已有报价和 simulation 立即失效。

## 7. 钱包与交易 UX

钱包 UI 由 shadcn/ui 和 wagmi/Privy hooks 实现，保持 Outrun 视觉系统，不使用第三方默认 modal 作为产品界面。

钱包列表顺序固定为：

1. 当前浏览器通过 EIP-6963 发现的 MetaMask、OKX Wallet、Coinbase Wallet 和其他已安装 EVM 钱包。
2. WalletConnect。
3. 创建或恢复 Privy embedded wallet。

同一钱包按 provider UUID/RDNS 去重。发现具体钱包后不再显示笼统的 “Injected Wallet”。连接必须由用户动作触发；页面加载只允许恢复用户此前授权的会话，禁止自动弹窗、自动请求账户或自动签名。

> **实现状态**：发现组与 WalletConnect 行未实现——登录面只有 X / Google / MetaMask 三行（`components/global/wallet-selector-dialog.tsx:324-328`），EIP-6963 发现收窄为 MetaMask 单钱包（同文件 `:87`）。清理与待裁定事项见 §31。

所有写操作使用统一交易中心，状态固定为：

```text
Preparing…
Preflighting…
Awaiting authorization…
Simulating Type-4 transaction…
Awaiting transaction signature…
Submitted
Confirming…
Confirmed
Reverted
Replaced
Cancelled
```

每笔交易在签名前显示目标链、活动账户、目标合约、函数语义、输入、最小输出、费用、gas 支付方和授权变化，并按执行账户进入对应 simulation 路径。

直接 EOA 合约写入使用 viem `simulateContract`，但免审阅的简单直调（无输出、无费用、无授权变化的直接 EOA 写，如 Faucet 领取）例外：点击直进钱包确认弹框，不做站内模拟——必败交易由钱包自身预检拦截（确认框内警告或拒发），强签后链上 revert 的代价为微量测试网 gas（用户裁定：站内进度/错误 UI 删除后，模拟结果已无站内消费方）。Kernel 写入使用第 6.3 节定义的完整 Type-4 pipeline：首次 delegation 先签 authorization，再以相同 `authorizationList` 模拟 EOA 地址上的 Kernel batch，最后签署并广播相同交易；已 delegated 账户跳过 authorization。任何 simulation 失败都禁止发送，并将解析后的 ABI custom error 或基础设施错误显示在交易中心。

跨链操作在源链确认后保持 Message pending，直到目标链事件确认。拿到源链交易 hash 不等于跨链完成。站内的到账判据（`lazyInboundNonce` + `inboundPayloadHash` 双读数）与状态承载见 `components/design-system/component-contract.md` §48。

## 8. 合约并行开发与 ABI 冻结

设计阶段允许 Memeverse 和 OutStake 合约继续开发，前端只依赖领域 ViewModel（`lib/data/domain.ts`），读数经 onchain adapter 进入。

高保真原型通过后，从固定合约 commit 导出前端 ABI release candidate：

```text
contracts/abi/<abiVersion>/*.json
contracts/abi/<abiVersion>/manifest.json
```

`<abiVersion>` 由 `scripts/deployment-schema.mjs` 的 `CURRENT_ABI_VERSION` 决定（取值随该常量，本节不重复登记）；当前发布目录为 `v1-rc4/`，被取代的 RC 目录按 §36 口径移除。

manifest 记录：

- Memeverse commit。
- OutStake commit。
- 合约名称和 ABI SHA256。
- ABI 版本。
- 每链代理地址和实现地址。
- 部署块和部署交易。
- runtime codehash。
- Kernel V3.3 implementation 地址和 codehash。

ABI RC 冻结后部署 Arbitrum Sepolia、Base Sepolia 和 Ethereum Sepolia。前端合约集成只使用冻结 ABI 和真实测试网地址。冻结后的 ABI 语义变化必须提升 ABI 版本、更新 manifest、重新部署受影响测试网实例并完成全量回归。

主网发布前将 ABI 冻结为 `v1`。生产前端保留旧 ABI 直到对应旧代理和用户交易全部完成，禁止原地覆盖 ABI 文件。

## 9. 链上数据架构

数据按用途分成两条路径。取数纪律：每个数值只有一个权威来源与统一取数入口；真数据接入后不允许同一数值保留 样本 与推导双路径并行维护。

### 9.1 直接 RPC

viem 直接读取以下数据：

- 余额、allowance、nonce 和 EIP-7702 code。
- 当前仓位、汇率、容量、暂停状态和报价。
- simulation、gas、交易回执和跨链即时状态。
- 与当前用户和当前页面直接相关的 bounded multicall。

### 9.2 The Graph Studio/Network

每条链部署一个 subgraph。主网使用 Graph Network 查询端点，测试网使用 Studio 查询端点。subgraph 负责：

- Verse 注册、生命周期和列表。
- Genesis、Preorder、退款、领取和参与历史。
- OutStake 仓位事件和用户活动。
- Swap、流动性、费用、推荐返佣和 YT Flash Swap 历史。
- Staking、治理提案、投票、周期奖励和国库活动。
- LayerZero 发送和接收事件索引。

Memeverse 动态部署的 Memecoin、POL、PT、YT、YieldVault 和 Governor 使用 subgraph data source template。每个实体主键包含 chainId 和链上唯一标识，禁止跨链仅用地址作为主键。

发现页排序列表与首页跨链聚合基数的主读取路径是 Postgres 排名表：`verse_totals` 存 verse 级全链聚合值，`verse_metrics` 只存逐链排序键与卡片数值——两者都是链上读数的派生索引，可由 backfill 从链上重建、不持有独立口径，冲突以链上/子图为准。读取经 Next.js 服务端 repository（`lib/data/metrics-repository.ts`）完成，前面有 10 s 页缓存、last-good 页缓存和请求去重；subgraph 只承担关键词搜索（≤1000 行窗口）、卡片展示字段补齐与降级档。降级阶梯为 db → graph（仅关键词搜索）→ live（仅列表第 1 页 24 行）→ none：除坏输入（SQLSTATE 22xxx）与语句超时外的数据库失败首次即开熔断、等待 30 s 后放行恰好一个探针；语句超时（`statement_timeout`，SQLSTATE 57014）只降级当页，连续 3 次且期间没有语句完成才同样开熔断（auto 闸门读除外：它是每页的第一条语句，读不通即降级，不再逐次重试）；游标页的扫描量以同一个 5 s 超时为界（游标边界带服务端 HMAC 签名，未签发的边界按首页处理，多实例共用 `CURSOR_SECRET` 或同一个 `DATABASE_URL`），回填未完成或心跳陈旧时同样闸住 db 档；各档静默降级（不显示用户可见状态，结构化日志记 `{source, reason, ageMs}`），判定与配置口径以代码读取点为准（`lib/data/metrics-repository.ts` 的 `OUTRUN_METRICS_MODE`/`DATABASE_URL`/`METRICS_STALE_MS`、`lib/data/recompute.ts` 的 `RECOMPUTE_TOKEN`）。浏览器只查询当前用户必须实时读取的数据。页面同时读取 Graph `_meta.block.number` 和 RPC 最新安全块。subgraph 索引落后时同样静默降级（聚合历史数据稍旧，不显示用户可见状态）；余额、授权、账户代码和交易最终结果始终以 RPC 为准。（「显示同步状态」横幅已撤除）

## 10. UI 与可访问性标准

- 设计系统以 token 管理颜色、字体、间距、边框、阴影、层级和 motion。
- shadcn 组件复制进仓库后，只通过 token 和明确 variant 扩展。
- 领域组件至少包含 AmountInput、AssetSelector、ChainSelector、ActionDialogShell、TransactionStatus、AccountCapability、PositionTable、VerseStage、TokenPair 和 EmptyState。
- 所有按钮、输入、弹窗、菜单、表格和通知可使用键盘操作，并具有可见 focus state。
- 图标按钮具有可访问名称；装饰图标对辅助技术隐藏。
- 异步状态通过 `aria-live` 宣布；错误显示在操作附近并提供恢复动作。
- 所有 motion 尊重 `prefers-reduced-motion`。
- 表格数字使用 tabular numerals；地址、hash、symbol 和长文本支持截断及复制。
- 中文和英文不使用同一固定字符宽度推断布局；两种语言分别进行溢出测试。
- 页面必须处理零余额、零仓位、未部署、暂停、RPC 故障和用户拒签。（索引延迟为静默降级，不列为用户可见状态）

## 11. 测试体系

### 11.1 单元与组件测试

- 领域金额、单位换算、slippage、deadline、链配置和 ViewModel 映射使用 Vitest。
- 表单、账户状态、错误信息、键盘操作和双语渲染使用 Testing Library。
- RPC、Graph、Privy、Kernel encoder 和 external-wallet provider adapter 通过接口级 mock 测试，不 mock 领域规则。

### 11.2 浏览器测试

Playwright 只跑 Chromium，两套配置都不自建构建、未进 CI，指向一个已在运行的测试网服务。

- `pnpm test:e2e`（`playwright.config.ts`，`E2E_BASE_URL` 指向运行中的链上服务）：三档视口（1280×800 桌面、860×900 平板、390×844 移动）× 中英文路由表。冒烟（`e2e/smoke.spec.ts`）验每条路由返回成功、外壳渲染、无未捕获的客户端错误、客户端水合真实提交，以及 not-found 边界与发现卡跳转详情；axe（`e2e/a11y.spec.ts`）做全量 WCAG 2.0/2.1 A+AA 扫描——面为中英文路由表加活发现的 verse 详情页（verseId 是链上活数据，pin 死的 id 失效后会静默扫 not-found DOM，故从发现卡活链接进入，测试网无 verse 时显式 skip），对照 `e2e/a11y-baseline.json`，新增违规或节点数上升即失败。没有像素基线，不断言任何链上数值。
- 钱包边界套件（`playwright.wallet.config.ts`，`WALLET_E2E=1` + Anvil fork + `VERSE_ID` 门控）：真实页面经注入的外部 EOA 形态钱包走完整参与矩阵，batch 在 fork 上执行，钱包侧与链侧双向断言（`e2e/wallet-participation.spec.ts`）。页面不直接访问 fork：钱包 JSON-RPC 经注入 shim 的 Node 桥转发，被 fork 链的浏览器 RPC 读数（余额、额度、授权）由请求路由改答 fork；`VERSE_ID` 须是已部署子图索引、且在 fork 链上仍处 Genesis 的 verse，服务须跑在 `http://localhost:3000`，fork 上游须能在整套运行期间提供归档状态读数（约束见配置头注释）。
- 账户形态口径为未连接、外部 EOA、embedded EOA、Kernel delegated、unsupported delegation。e2e 覆盖前两种（冒烟与 axe 在未连接状态下跑，钱包套件驱动外部 EOA）；其余形态由 `tests/unit/web3` 的接口级单测与 §11.3 的 fork 套件覆盖。
- 弹窗、瞬态、交互态、视觉验收与溢出检查不在 e2e，交付前用 `agent-browser` 人工截图自查（`docs/design-system/agent-workflow.md` §3.2）。

### 11.3 EVM 集成测试

Anvil fork 集成套件（`tests/integration/`，Foundry `1.8.5` 的 `anvil` + `cast`）一次只跑一条链，链由 `TEST_CHAIN_ID` 指定，取值为 Ethereum Sepolia、Base Sepolia、Arbitrum Sepolia 之一；没有 `ANVIL_URL` 时整组跳过，`VERSE_ID` 为空时创世与 verse 流跳过，需要钉死链状态时在 fork 命令上加 `--fork-block-number`。覆盖：

- `type4-session`：chain 与 Kernel 认证对照 manifest；faucet 给 burner 出资、PSM 铸出 uAsset、USR 接收 session 存款；创世 session 的 N/N+1 nonce、链专属授权、`to=self` 与字节一致的广播；内层腿 revert 时整个 batch 原子失败；batch 模拟失败即 fail-closed、不发送。
- `batch-execution`：参与矩阵在 fork 上落地并消耗授权——普通与杠杆创世 × 预购的单腿与组合腿（uAsset / Psm / Stake 支付、POLend 计息腿、PSM 储备计息腿），同币种授权合并，Stake 创世开仓 CDP，PSM 代付预购页签。
- `metrics-repository`：真实 Postgres 上的指标仓储读写（`DATABASE_URL_TEST` 门控，与链无关）。

Kernel `execute` batch 编排、delegation 替换与撤销、principal / payer 一致性与 Swap 路径不在 fork 套件里，由 `tests/unit/web3` 的接口级单测覆盖。

没有自动化的真实测试网套件：上链实证按轮次人工执行并登记在修订记录（如 §28）。fork 套件在 ABI、chain、账户、Privy、external wallet、EIP-7702、Kernel、交易、subgraph 或 `deployments/` 变更以及发布候选上必跑一次，普通样式 PR 不跑；命令见 AGENTS.md §9.3。

## 12. 持续集成、部署与环境

GitHub Actions 是唯一 CI。所有 PR 必须通过：

- 依赖锁文件一致性与已知漏洞检查。
- TypeScript 类型检查（TS 7 `tsc`）、lint（typescript-eslint，类型信息来自 `@typescript/typescript6`）、格式和生产构建。
- 单元与组件测试。
- Playwright 桌面/移动与中文/英文。
- ABI/manifest schema、SHA256、地址和 codehash 校验。

运行时和包管理器绑定是机器可执行契约：根目录 `.node-version` 必须为 `24.20.0`；`pnpm-workspace.yaml` 必须包含根 package 与 `vendor/typescript-bridge` 并固定 `@typescript/old: npm:typescript@6.0.2` override；前端 `package.json` 必须包含 `engines.node: "24.x"`、`engines.pnpm: "11.24.0"` 和 `packageManager: "pnpm@11.24.0"`。本地与 GitHub Actions 使用 `actions/setup-node@v4` 的 `node-version-file: .node-version`，随后校验 Corepack `0.34.5`、pnpm `11.24.0`，并运行 `node scripts/check-runtime.mjs --strict`。Vercel 项目 Node.js 设置固定为 `24.x`，`vercel.json` 的 `installCommand` 固定为 `node scripts/bootstrap-pnpm.mjs`；该脚本安装并验证 Corepack `0.34.5` 后才允许 `pnpm install --frozen-lockfile`。`ENABLE_EXPERIMENTAL_COREPACK=1` 可保留为平台兼容开关，但不作为 Corepack patch 证据。构建前仍运行 `node scripts/check-runtime.mjs --vercel --require-package` 和 `pnpm --version`；Vercel 自动更新同一 major 的 Node patch，实际版本和 bootstrap 输出必须写入构建证据。

格式门禁固定使用 Prettier `3.9.6` 和仓库根目录 `.prettierrc.json`，命令为 `pnpm exec prettier --check .`；不得以缺少 `format:check` script 或只运行 ESLint 代替格式检查。

涉及 ABI、chain、account、Privy、external wallet、EIP-7702、Kernel、交易或 subgraph 的变更增加 Anvil fork 套件，必跑一次，触发清单与命令见 AGENTS.md §9.3；真实测试网实证按轮次人工执行并登记（如 §28）。

机器闸门为 `.githooks` + GitHub Actions 双轨。`.githooks` 已入库（`git config core.hooksPath .githooks` 挂载）：pre-commit 对 staged blob 跑 prettier 与 eslint（staged-blob 语义，`--no-verify` 绕过后须补跑全量）；pre-push 跑全仓 typecheck 与 vitest 全量（vitest 内含全部契约门禁 checker，清单见 `tests/unit/contract-gates.test.ts`）；pre-push 先按推送区间做两项检查（`scripts/push-range-checks.sh`）：命中 `lib/web3/`、`contracts/abi/`、`deployments/`、`subgraph/`、`tests/integration/`、`pnpm-lock.yaml` 时打印 AGENTS.md §9.3 的命令，并在终端交互下要求确认（无终端时只提醒不拦截）；命中依赖面（lockfile、`pnpm-workspace.yaml`、审计登记册、闸脚本）时先跑生产依赖审计闸，闸失败即中止推送（需要 npm audit 端点，故只在相关时跑）。CI 现状为上列契约的先导子集：typecheck、lint、format、vitest、冻结清单完整性、ABI manifest 校验（`scripts/check-abi-manifest.mjs`）、子图 matchstick 套件（`pnpm test:subgraph`）、生产依赖审计闸（`scripts/check-dependency-audit.mjs`，登记册 `docs/security/accepted-advisories.json`，口径见 `docs/engineering/dependency-audit.md`）与 §14 的 CSP nonce 证明（独立 job `csp-nonce`：`pnpm build` → `next start` 预览 → `scripts/check-csp-policy.mjs` 自证加三判据，Chromium 经 Playwright 安装；构建失败同样使该 job 失败；构建之后复跑 `scripts/check-architecture-compliance.mjs`——客户端 bundle 泄漏闸依赖构建产物，`gates` job 的 vitest 先于构建、在那里恒为 deferred，只在这个 job 有实效）已接线（lint 存量债已清偿、阻断已恢复，见 §25）；Playwright e2e 套件原型期走本地 `pnpm test:e2e`，未进 CI。

Vercel 环境固定为：

| 环境       | 网络             | 用途                                                           |
| ---------- | ---------------- | -------------------------------------------------------------- |
| Preview    | 测试网           | PR 视觉和功能验收                                              |
| Staging    | 三条测试网       | 真实合约、Privy embedded/external wallet、Kernel 和 Graph 集成 |
| Production | 三条主网         | 用户生产流量                                                   |

生产部署只从受保护主分支产生。阶段 3 原型验收可使用本地可运行预览或 v0 URL 完成；Vercel Preview 可作为补充证据，不是阶段 3 阶段门的必要条件。模块和 PR 的部署验收在需要时使用 Vercel Preview。生产环境变量与 Preview、Staging 完全隔离。Vercel 的 Node 版本按 `24.x` 运行并记录实际 patch，不将 Vercel 平台的自动 patch 更新误写为本地 `24.20.0`。

每个生产部署记录应用 commit、依赖锁文件 hash、ABI 版本和部署 manifest hash。前端故障通过 Vercel 回滚到最近兼容部署；回滚目标必须兼容当前链上代理和 Kernel codehash。没有兼容构建时，应用进入只读维护模式并停止所有写操作。

## 13. 监控与运维信号

> **实现状态**：已接线（`@sentry/nextjs` 11.23.0）。初始化在 `instrumentation.ts`（服务端）与 `instrumentation-client.ts`（浏览器）；未配置 `NEXT_PUBLIC_SENTRY_DSN` 时 SDK 不启动、不发任何数据。出口只有一个：`lib/monitoring/sanitize-event.ts` 按白名单重建事件，SDK 层同时关掉全部 `dataCollection` 采集并把 integrations 收敛到错误捕获必需项。各调用点的埋点尚未落地，见下文「未落地」。

Sentry 记录脱敏后的：

- 页面、RSC、route handler 和 hydration 错误。
- RPC provider、chainId、方法类别、延迟和失败类型。
- Privy 连接和 authorization 阶段，不记录签名、token 或完整用户数据。
- Privy、external-wallet provider、EIP-7702 authorization、阶段、延迟和失败类型。
- Type-4 transaction simulation、签名、提交、确认、revert 和 replacement。
- Graph 查询错误与索引延迟。

监控阈值固定为：

- RPC 5 分钟错误率超过 1% 或 p95 超过 2 秒告警。
- Graph 索引落后时静默降级（聚合数据稍旧），不做用户可见展示。
- Type-4 transaction Pending 超过 2 分钟提示用户，超过 10 分钟触发运维告警。
- Privy、Alchemy、Infura、Graph 和 Vercel 用量达到 70% 预警、90% 高优先级告警。
- Kernel implementation、Memeverse/OutStake 代理实现、peer、暂停和 rate-limit 配置发生未登记变化时立即告警。

Sentry 中的钱包地址不发送：出口清洗把 `0x` 地址、交易哈希与签名替换为占位符，比哈希化更严。只有用户主动复制或进入区块浏览器时展示完整地址。Session Replay 默认关闭且未安装。

CSP 违规报告走同源中转：浏览器的 `report-to` / `report-uri` 指向本站 `/csp-report`，服务端把每个 URL 剥到只剩路径（查询串与 fragment 全部丢弃，覆盖 Privy OAuth 回跳参数与检索词），只保留违规指令、行列号与有界样本，再转发到项目的 security 端点。没有 DSN 时该路由接受后丢弃。

未落地：本节的 RPC、Privy、Type-4、Graph 埋点和告警阈值仍是规格——当前只覆盖页面/RSC/route handler/hydration 错误、进程级未捕获异常与未处理拒绝，以及 CSP 违规。

## 14. 安全约束

- Privy app secret、Graph deploy key 和部署私钥只能存在于服务端密钥存储；外部钱包密钥永远不进入应用或服务端。
- 浏览器中的 public project ID 必须配置域名和用量限制。
- 前端只信任 manifest 登记的代理、实现、Hook、Router、Permit2 和 Kernel 地址。
- EIP-7702 authorization 前展示目标 implementation、chainId 和权限含义。
- Kernel implementation codehash 不匹配时禁止 Swap，不提供“仍然继续”入口。
- Kernel V3.3 implementation、Privy signer、external-wallet provider、直接 Type-4 encoding、Memeverse account session 的精确生产组合必须在主网上线前通过独立安全审查。审查对象固定到 commit、包版本、implementation 地址和 codehash。
- ZeroDev 发布新 Kernel implementation 时，前端不得自动接受。新实现必须建立新 manifest 版本、完成独立安全审查，并由用户明确签署新的 delegation。
- delegation 使用 chain-specific authorization，禁止默认 universal authorization。
- Type-4 交易固定由活动 EOA 支付原生 gas；余额不足时禁止进入签名阶段。
- 所有写操作先 simulation；免审阅的简单直调（直接 EOA 写）例外——不做站内 eth_call，失败面=钱包自身预检与链上 revert（用户裁定）。Kernel 路径按第 6.3 节标准 Type-4 pipeline 执行，禁止脱离 session batch 模拟 Router。账户、链、EOA nonce、authorization、报价、callData 或 deployment manifest 变化时重新准备；签名后任一交易字段变化必须废弃签名。
- Approval 默认使用精确额度；只有用户明确选择时才允许无限授权，并提供撤销入口。
- 内容安全策略（Content Security Policy，CSP）使用 Next.js App Router 的每请求 nonce 模式。Next.js 16 `proxy.ts` 必须用 Web Crypto 为每次请求生成独立高熵 nonce，将同一 nonce 写入 request 的 `x-nonce`、request CSP header 和 response CSP header；`script-src` 固定包含 `'self'`、`'nonce-<request-value>'`、`'strict-dynamic'` 与已登记的 Cloudflare challenge origin，生产环境禁止 `'unsafe-inline'`/`'unsafe-eval'`。Next.js 从 request CSP 自动为 framework/page scripts 附 nonce；站点代码不输出内联脚本，目前没有读取 `x-nonce` 的消费方。Nonce 页面全部动态渲染，明确放弃静态优化、ISR、PPR 和默认 Edge CDN 页面缓存；这一安全取舍不得在实现阶段改回静态模式或 SRI。
- `style-src` 的取值固定为 `'self' 'unsafe-inline'`、不带 nonce：`'unsafe-inline'` 与 nonce/hash 在同一条 style source list 里不能并存，而十余处 React `style` 内联值与 base-ui Positioner 的定位变量都落在 nonce 管不到的属性面，属性面只能由 `'unsafe-inline'` 放行；元素面的内联 `<style>`（如 `components/design-system/font-preload.tsx` 的 CJK `@font-face`、`react-easy-crop` 在创建页裁切弹窗里的运行时注入）要放行就得给 nonce，而响应头因此出现第二个 nonce，与本节「response CSP 中恰有一个 nonce」的判据冲突。拆 `style-src-elem`/`style-src-attr` 能保住属性面，但要付老引擎回落账：不支持这两条指令的引擎回落到 `style-src`，写严则属性样式全丢、写宽则对它们等于没收紧，收益只剩元素面。nonce 只在 `proxy.ts` 组装的 `script-src` 上，`csp-origins.json` 的 `noncePolicy.directive` 是登记字段、不驱动运行时。该取值的任何变化须同轮改本句与 `tests/unit/csp-registry.test.ts` 的取值锁；变化若引入 nonce，还要同轮改该文件的 nonce 计数断言与 `scripts/check-csp-policy.mjs` 判据 2。
- CSP 的 origin 注册表是 `docs/security/csp-origins.json`，`directives` **只承载三组**被 `proxy.ts` 消费的指令：`frame-src`/`child-src` 允许 `auth.privy.io`、WalletConnect verify 域名和 Cloudflare challenge；`connect-src` 允许 Privy auth/RPC、WalletConnect relay/explorer、`'self'`、浏览器读通道 RPC origin（`lib/web3/browser-rpc.ts` 的端点表；`tests/unit/csp-registry.test.ts` 双向派生锁——端点 origin 必须登记，登记的 RPC origin 不得超出端点表）以及客户端子图 origin `api.studio.thegraph.com`。注册表的 `runtimeOrigins` 只登记运行时来源，不参与 `directives` 生成：监控项目的 ingest origin 在请求时从 DSN 解析并追加进 `connect-src`（`tests/unit/csp-registry.test.ts` 锁响应侧），CSP 上报指向本站 `/csp-report`。其余指令（`default-src`/`script-src`/`style-src`/`img-src`/`font-src`/`object-src`/`base-uri`/`form-action`/`frame-ancestors`/`report-to`/`report-uri`）以 `proxy.ts` 为唯一所有者，禁止在 JSON 里另写一份（两份取值曾出现 `font-src` 不一致且 JSON 侧从不生效）。六条链的服务端 RPC 与 Graph endpoint 不进浏览器策略（读数走服务端，钱包 provider 自带 RPC），浏览器侧读数只走上述公共读通道；Vercel/其他分析域名默认不加入，启用前必须先在该文件登记 origin 并重新审查。`default-src` 固定为 `'self'`：兜住 header 未点名的取数指令（manifest、media、prefetch 等），未列指令默认同源而非不受约束；当前每个有消费面的指令都已显式列出，它不改变现状，`worker-src` 仍回落到显式的 `child-src`。`worker-src`/`manifest-src` 未下发，首个 Worker/manifest 消费面落地时再补；补齐前不得在 JSON 里保留这两项造成"已配置"的错觉。`proxy.ts` 所有的指令取值（`script-src` 的 nonce 以占位符归一，上报地址取无部署变量时 `http://localhost` 请求的源）与三组注册表指令在响应侧的 token 序列都由 `tests/unit/csp-registry.test.ts` 锁定，上报组的两个响应头同轮锁定，取值变化须同轮改该测试。JSON 的 `noncePolicy`/`version`/`runtimeOrigins` 为登记性字段：`noncePolicy.minimumEncodedLength` 是 nonce 形状下界的单一来源、由 `check-csp-policy.mjs` 消费，其余字段仅登记不设运行时消费，`version` 作收缩轮次标记与 `docs/page-briefs/source-map.md` 的 sha256 登记呼应。禁止未登记的 bare `*` 或任意第三方脚本源。CI 必须对两次独立 production 请求证明 nonce 形状有效且互不相同、response CSP 中恰有一个 nonce，并用 Playwright 证明每个可执行 `<script>` 的 DOM `nonce` 与该响应一致；只校验 JSON、只发 `Content-Security-Policy-Report-Only` 或复用 nonce 均失败。
- 响应头隔离由 `next.config.ts` 的 `headers()` 统一声明，`tests/unit/response-headers.test.ts` 锁值：`X-Frame-Options: DENY` 配 `frame-ancestors 'none'`，`Cross-Origin-Opener-Policy: same-origin-allow-popups` 阻断 opener 引用（XS-Leaks 与跨窗导航）。`Cross-Origin-Resource-Policy: same-origin` 拒绝其他源的 no-cors 资源加载（存在性探测、热链字体与图片）：全站资源只被同源消费，导航不受该头约束，故不设路径例外；出现跨源消费方时，仅为对应路径在 `/(.*)` 规则之后追加取值不同的规则（同键后者覆盖）。COOP **不得改为 `same-origin`**：Coinbase Wallet SDK 读该头，取值恰为 `same-origin` 时拒绝工作；`same-origin-allow-popups` 保留站内钱包 popup。取值经真 MetaMask 13.60.0 实测：账户连接、`outrun_account` cookie 与单个 Privy iframe 均不受影响。框架自身发出的两个响应头去向固定：`X-Powered-By` 由顶层 `poweredByHeader: false` 关闭（Next 在渲染出口写入，`headers()` 规则先应用、覆盖会被后写盖掉，故不设头规则）；`X-Middleware-Rewrite` 是 `proxy.ts` 调 `NextResponse.rewrite` 的传输头，自托管服务端把它原样下发、应用层没有删除通道（头规则在中间件之前应用，proxy 内删除会让路由退化成 `x-middleware-refresh` 空响应），属已知残留，消除只能在 CDN 或反向代理层剥离，Vercel 生产是否已剥离须在部署环境实测确认；不得为此改动 rewrite 结构。
- 前端不得根据 `tx.origin`、URL 地址或客户端参数推断链上权限。

## 15. 模块完成标准

模块只有同时满足以下条件才可上线：

- 对应页面达到已验收高保真设计，桌面和移动无布局重叠或文本溢出。
- 中文和英文内容完整。
- 只使用真实测试网/主网数据，生产路径无 样本。
- 正常、Loading…、Empty、Error、暂停、错误网络和拒签状态完整。
- 写操作包含正确执行上下文的 Type-4 simulation、交易审阅、明确 authorization/transaction 签名阶段和最终结果。
- ABI、地址、codehash 和起始块来自冻结 manifest。
- 单元、组件、Playwright、Anvil fork 和适用的真实测试网人工实证通过。
- 页面没有占位文案、未实现按钮或隐藏的核心功能。

在全页面高保真原型已通过的前提下，生产模块按以下边界独立交付：

1. 应用壳、账户、网络和 Portfolio。
2. 资产动线（uAsset 铸造、PSM 兑换、USR 储蓄、仓位赎回的内嵌流程）与跨链。
3. Memeverse 发现、创建、详情、Genesis 和 Preorder。
4. Memeverse Swap、流动性和 7702 session。
5. POLend、POL/PT/YT 和 YT Flash Swap。
6. Staking、DAO 治理和奖励。

每个已上线模块均为最终质量，不存在半成品上线状态。

## 16. 生产风险与处置

| 风险                                  | 触发条件                                                            | 监控信号                                            | 预案                                                                                         |
| ------------------------------------- | ------------------------------------------------------------------- | --------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| 某链不满足 EIP-7702/Kernel 发布条件   | hardfork、implementation 或 codehash 任一验证失败                   | chain certification CI 失败、codehash 告警          | 该链保持只读；恢复已审查的逐链基线并重新完成全链认证后才能开启写操作                         |
| 外部钱包不能签 EIP-7702 authorization | provider 不暴露签名能力、返回不支持或连续拒绝                       | wallet RDNS/版本维度的 capability 失败率            | 保留读取功能并提示升级钱包；用户主动选择 Privy embedded EOA 时，单独展示新账户地址和入金流程 |
| Type-4 simulation 与提交状态漂移      | EOA nonce、authorization、报价、deadline、callData 或 manifest 变化 | 签名交易字段与提交前重算字段不一致、revert 错误上升 | 废弃旧结果，重建 authorization、Type-4 交易并重新 simulation                                 |
| ABI 或链上实现漂移                    | 代理实现、runtime codehash、ABI hash 与 manifest 不一致             | 构建校验或运行时完整性告警                          | 立即关闭受影响写操作并进入只读；发布匹配的新 manifest 与兼容前端                             |
| Graph 索引延迟或查询中断              | 安全块落后超过 120 秒或查询错误率超过 1%                            | `_meta.block.number` 差值、Graph 错误率             | 静默降级（聚合历史数据稍旧，无用户可见状态）；余额、授权和交易结果改用 RPC，禁止用陈旧索引判定交易成功 |
| 跨链消息长时间未完成                  | 源链已确认但目标链事件超过协议预期窗口                              | message age、源/目标链事件差异                      | 保留 Message pending，提供源链 hash 与消息标识；禁止重复发起同一业务动作                     |
| Kernel/Privy/SDK 出现高危漏洞         | 官方安全公告、独立审查发现或依赖漏洞扫描命中                        | 安全订阅、CI advisory                                | 关闭全部相关写操作，维持只读；固定修复版本、重新审查并要求不兼容 delegation 显式替换         |

## 17. 成本基线

价格以官方页面为准，不含链上 gas、税费和超额用量。

| 组件                     |                                        基线成本 |
| ------------------------ | ----------------------------------------------: |
| v0 Plus                  |                   原型期 $30/月，原型验收后取消 |
| Vercel Pro               |                                          $20/月 |
| Privy                    | 0 至 499 MAU 为 $0；500 至 2,499 MAU 为 $299/月 |
| Alchemy                  |                               30M CU/月免费档起 |
| Infura                   |                          免费档作为 fallback 起 |
| The Graph Studio/Network |                         100,000 查询/月免费档起 |
| GitHub Actions           |            公共仓免费；私有仓按 GitHub 账户额度 |

原型期固定平台成本为 $50/月。主网上线后的最低固定平台成本为 $20/月（Vercel Pro，Type-4 交易由用户支付 gas）；Privy、RPC、Graph 和 CI 超额费用按实际流量增加。

## 18. 版本与维护证据

- v0 是持续交付 SaaS，没有公开语义版本号：[changelog](https://v0.dev/changelog)、[pricing](https://v0.dev/pricing)。
- 本地 `frontend-design` 没有声明语义版本，固定 SHA256 `1608ea77fbb6fc30d13a97d12cfa8ebf31358d40f0dd97beed24829d6b3f45dd`：[本地指令](../.agents/skills/frontend-design/SKILL.md)、[上游](https://github.com/anthropics/skills)。
- 本地 `impeccable 4.1.2`：[本地指令](../.agents/skills/impeccable/SKILL.md)、[上游](https://github.com/pbakaus/impeccable)。
- 本地 `web-design-guidelines 1.0.0` 与 `vercel-react-best-practices 1.0.0`：[Web guidelines](../.agents/skills/web-design-guidelines/SKILL.md)、[React guidelines](../.agents/skills/vercel-react-best-practices/SKILL.md)、[上游](https://github.com/vercel-labs/agent-skills)。
- Node.js `24.20.0`（Krypton，LTS；npm `11.19.0`；Linux x64 tarball SHA256 `855d581f8a4eb1a8117e3426de25fe02770592febcfb31369aee1ffbfee9e8ec`）：[release index](https://nodejs.org/dist/index.json)。
- Corepack `0.34.5`（Node.js 25+ 不再随 Node 分发，需显式安装）：[distribution policy](https://github.com/nodejs/node/blob/main/doc/contributing/distribution.md)、[npm](https://www.npmjs.com/package/corepack/v/0.34.5)。
- pnpm `11.24.0`：[npm](https://www.npmjs.com/package/pnpm/v/11.24.0)、[releases](https://github.com/pnpm/pnpm/releases)。
- `@types/node 24.13.3`：[npm](https://www.npmjs.com/package/@types/node/v/24.13.3)。
- PostCSS `8.5.26` 与 `@tailwindcss/postcss 4.3.3`：[PostCSS npm](https://www.npmjs.com/package/postcss/v/8.5.26)、[Tailwind PostCSS npm](https://www.npmjs.com/package/@tailwindcss/postcss/v/4.3.3)。
- Next.js `16.4.6`：[release](https://github.com/vercel/next.js/releases/tag/v16.4.6)。
- React `19.2.8`：[release](https://github.com/facebook/react/releases/tag/v19.2.8)。
- TypeScript `7.0.2`：[npm](https://www.npmjs.com/package/typescript/v/7.0.2)、[repository](https://github.com/microsoft/TypeScript)、[7.0 公告](https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/)；主编译器 alias 为 `typescript7: npm:typescript@7.0.2`。普通包名 `typescript` 经 `link:` 指向本地桥包 `vendor/typescript-bridge`：`main` 转发 [兼容包 npm](https://www.npmjs.com/package/@typescript/typescript6/v/6.0.2) `@typescript/typescript6@6.0.2` 的 API，`bin/tsc` 调用 TS 7 CLI；该兼容包声明 `@typescript/old: npm:typescript@^6`，由 `pnpm-workspace.yaml` override 精确解析为 `typescript@6.0.2`。TypeScript 7 尚无稳定程序化 API，故 typescript-eslint 保持 TypeScript 6 API 进程隔离。
- Tailwind CSS `4.3.3`：[release](https://github.com/tailwindlabs/tailwindcss/releases/tag/v4.3.3)。
- shadcn `4.19.0`：[release](https://github.com/shadcn-ui/ui/releases/tag/shadcn%404.19.0)。
- `@base-ui/react 1.5.0`：[npm](https://www.npmjs.com/package/@base-ui/react/v/1.5.0)。
- shadcn 随附样式工具 `class-variance-authority 0.7.1`、`clsx 2.1.1`、`tailwind-merge 3.3.1`、`tw-animate-css 1.4.0`：[cva npm](https://www.npmjs.com/package/class-variance-authority/v/0.7.1)、[clsx npm](https://www.npmjs.com/package/clsx/v/2.1.1)、[tailwind-merge npm](https://www.npmjs.com/package/tailwind-merge/v/3.3.1)、[tw-animate-css npm](https://www.npmjs.com/package/tw-animate-css/v/1.4.0)。
- lucide-react `1.37.0`：[npm](https://www.npmjs.com/package/lucide-react/v/1.37.0)、[repository](https://github.com/lucide-icons/lucide)。
- lightweight-charts `5.2.1`：[npm](https://www.npmjs.com/package/lightweight-charts/v/5.2.1)、[repository](https://github.com/tradingview/lightweight-charts)。
- TanStack Query `5.102.8`：[npm](https://www.npmjs.com/package/@tanstack/react-query/v/5.102.8)、[repository](https://github.com/TanStack/query)。
- Zod `4.6.7`：[npm](https://www.npmjs.com/package/zod/v/4.6.7)、[repository](https://github.com/colinhacks/zod)。
- wagmi `3.7.7`：[release](https://github.com/wevm/wagmi/releases/tag/wagmi%403.7.7)。
- viem `2.55.10`：[release](https://github.com/wevm/viem/releases/tag/viem%402.55.10)、[EIP-7702 Type-4 transaction](https://viem.sh/docs/eip7702/sending-transactions)、[authorization simulation](https://viem.sh/docs/contract/simulateContract)；项目在 `2.56.x` 持续维护，当前因 Privy peer 固定旧 patch。
- Privy `@privy-io/react-auth 3.38.0`、`@privy-io/wagmi 4.0.16`：[React SDK](https://www.npmjs.com/package/@privy-io/react-auth/v/3.38.0)、[wagmi bridge](https://www.npmjs.com/package/@privy-io/wagmi/v/4.0.16)、[EIP-7702 authorization](https://docs.privy.io/wallets/using-wallets/ethereum/sign-7702-authorization)、[外部钱包配置](https://docs.privy.io/wallets/connectors/setup/configuring-external-connector-wallets)、[wagmi integration](https://docs.privy.io/wallets/connectors/ethereum/integrations/wagmi)、[定价](https://www.privy.io/pricing)。
- ZeroDev Kernel V3.3：[固定 tag](https://github.com/zerodevapp/kernel/tree/v3.3)、[`execute` 访问边界](https://github.com/zerodevapp/kernel/blob/v3.3/src/Kernel.sol#L330)、[batch 与失败语义](https://github.com/zerodevapp/kernel/blob/v3.3/src/utils/ExecLib.sol)、[Kernel 地址](https://github.com/zerodevapp/kernel/tree/v3.3#addresses)。
- The Graph CLI `0.98.1`：[release](https://github.com/graphprotocol/graph-tooling/releases/tag/%40graphprotocol%2Fgraph-cli%400.98.1)、[Studio](https://thegraph.com/docs/en/subgraphs/providers/subgraph-studio/introduction/)。
- Playwright `1.62.1`：[release](https://github.com/microsoft/playwright/releases/tag/v1.62.1)。
- `@axe-core/playwright 4.13.0`：[npm](https://www.npmjs.com/package/@axe-core/playwright/v/4.13.0)。
- Vitest `4.1.12`：[release](https://github.com/vitest-dev/vitest/releases/tag/v4.1.12)。
- Testing Library `16.3.3`：[release](https://github.com/testing-library/react-testing-library/releases/tag/v16.3.3)。
- vite `8.2.6`：[npm](https://www.npmjs.com/package/vite/v/8.2.6)、[repository](https://github.com/vitejs/vite)。
- `@testing-library/dom 10.4.1`：[npm](https://www.npmjs.com/package/@testing-library/dom/v/10.4.1)。
- jsdom `30.0.1`：[npm](https://www.npmjs.com/package/jsdom/v/30.0.1)。
- `@types/react 19.2.18`、`@types/react-dom 19.2.5`：[npm](https://www.npmjs.com/package/@types/react/v/19.2.18)、[npm](https://www.npmjs.com/package/@types/react-dom/v/19.2.5)。
- ESLint `10.9.1`、typescript-eslint `8.68.0`：[ESLint](https://www.npmjs.com/package/eslint/v/10.9.1)、[typescript-eslint](https://www.npmjs.com/package/typescript-eslint/v/8.68.0)、[repository](https://github.com/typescript-eslint/typescript-eslint)。
- Prettier `3.9.6`：[npm](https://www.npmjs.com/package/prettier/v/3.9.6)、[repository](https://github.com/prettier/prettier)。
- Foundry `1.8.5`：[release](https://github.com/foundry-rs/foundry/releases/tag/v1.8.5)，与 Memeverse/OutStake CI 固定版本一致。
- Vercel Node.js 版本与 Corepack 配置：[Node.js versions](https://vercel.com/docs/functions/runtimes/node-js/node-js-versions)、[build Corepack](https://vercel.com/docs/builds/configure-a-build#corepack)。
- Next.js App Router nonce CSP 与动态渲染代价：[Content Security Policy guide](https://nextjs.org/docs/app/guides/content-security-policy)；Vercel custom Install Command：[package managers](https://vercel.com/docs/package-managers)、[`vercel.json` installCommand](https://vercel.com/docs/project-configuration/vercel-json#installcommand)。
- Next.js 16 TypeScript 7 build 使用项目本地 `tsc` CLI：[Using TypeScript 7](https://nextjs.org/docs/pages/api-reference/config/typescript#using-typescript-7)、[`useTypeScriptCli`](https://nextjs.org/docs/app/api-reference/config/next-config-js/useTypeScriptCli)。
- Privy CSP：[implementation guide](https://docs.privy.io/security/implementation-guide/content-security-policy)；WalletConnect CSP：[official guide](https://github.com/walletconnect/walletconnect-docs/blob/main/docs/advanced/security/content-security-policy.md)。
- ZeroDev Kernel V3.3 外部合约证据：`docs/architecture/kernel-v3.3-evidence.md`、[v3.3 tag](https://github.com/zerodevapp/kernel/tree/v3.3)。
- Node.js 24 兼容性核验：Next.js `16.4.6` requires `>=20.9.0`；TypeScript `7.0.2` requires `>=16.20.0`；ESLint `10.9.1` supports `>=24`；vite `8.2.6` supports `>=22.12.0`；Vitest `4.1.12` supports `>=24.0.0`；Playwright `1.62.1` requires `>=20`；`@graphprotocol/graph-cli 0.98.1` requires `>=20.18.1`。阶段 3 必须在 Node `24.20.0` 下完成 frozen install、typecheck、lint、format、test 和 production build，未执行不视为兼容性已证明。
- Alchemy、Infura、Vercel 和 GitHub Actions 托管服务没有可固定的语义版本号：[Alchemy pricing](https://www.alchemy.com/pricing)、[Infura pricing](https://www.infura.io/pricing)、[Vercel pricing](https://vercel.com/pricing)、[GitHub Actions billing](https://docs.github.com/en/billing/managing-billing-for-your-products/managing-billing-for-github-actions/about-billing-for-github-actions)。

证据分类：上列版本、兼容性、网络支持和价格均来自项目官方 release、npm、源码仓或服务官方文档（vite、Vitest 两项另行复核）；本文不把无法版本化核验的社区讨论声明为社区共识。框架分层、原型载体、逐链基础设施映射、Type-4 simulation 边界和交付门属于架构独立判断，置信度高；月成本仅代表当前公开价格，未来账单预测置信度中，发布前必须按实际 MAU 和用量复核。

## 19. 本地真相源

前端实现以以下本地仓库为产品和合约真相源：

- Memeverse：`/home/azkrale/Web3Project/Memeverse`，基线 commit `e327abbdb682c2a505f2c6a93af02019d08bfd92`（部署机器轮：tier 快照选择/VERIFY 默认关/hook 批次；自 `782a672` 推进，见 §26）。
- OutStake：`/home/azkrale/Web3Project/OutStake`，基线 commit `ecc67c14d91884039a271452f5628fbd66bc4725`（部署机器轮：tier profile 机制/Faucet merkle credit pot（`709a2cb`）；自 `0ab97820` 推进，见 §26）。
- 用户产品文档：`/home/azkrale/Web3Project/OutrunBook`。
- ZeroDev Kernel：外部依赖固定到 `v3.3` tag commit `cd697c7e21715d015e0643af22310a99aa17433b`，证据与逐链复核命令见 `docs/architecture/kernel-v3.3-evidence.md`。

账户 session 的规范事实来自 Memeverse `docs/spec/swap/swap-flow.md`、`docs/spec/swap/swap-integration.md`、`docs/spec/swap/permit2.md`、`docs/spec/swap/yt-flash-swap.md` 和 `src/swap/MemeverseUniswapHookUpgradeable.sol`。合约仓基线变化时，必须同步更新本文档、ABI manifest 和相关测试证据。

## 20. 协议基线修订记录

基线自 §19 初版以来经历一次协议级修订。本节按「基线变化必须同步」规则记录事实面；页面级产品决策（入口归属、呈现方式）不在此裁决，统一走阶段 2 产品意图锚定的决策清单。

- 新基线：Memeverse `3cdb8046380bf1af8ae57a04be5e92c086834567`、OutStake `73c9b1637c4953dad99fb702cf0c4fbda3150997`。
- OutStake 新增用户可触面，机制事实以下列 spec 为准：PSM（`docs/spec/psm/peg-stability-module.md`：面值 1:1 双向兑换 USDC/USDT↔UUSD、ETH↔UETH、BNB↔UBNB，`tin`/`tout` 上线默认各 0.1%，`stockCap` 存量上限，dust 域 quote 返 0 不可执行，储备枯竭关闭面值退出）；USR 储蓄金库（`docs/spec/usr/usr-vaults.md`：ERC4626，三族 suETH/suUSD/suBNB，族利率 `usrRate` 按秒计息、上线默认 0 未激活，份额价 `accrualIndex` 单调不降、封顶钳制）。
- OutStake 仓位重构为 open-term CDP：无到期概念；uAsset 面值铸造唯一入口是 `stakeForGenesis`（SP 抵押为用户自有生息 SY），router 侧 `stakeFromToken`/`stakeFromSY` 已随 v1 删除；genesis 经 router 双路径门（PSM 门 `genesisByPSM` 与 CDP 门，见 `docs/spec/router/router-and-user-flows.md`）。
- Memeverse：治理时钟由区块高改为 timestamp（`docs/spec/events.md`、`docs/spec/governance/governance-yield-details.md`）；POLend 杠杆 Genesis 条目增加 user 参数实现 payer/user 分离，并暴露 `marketUAsset` getter。
- §2 依据产品裁定完成 IA 修订：三条 OutStake 路由撤出页面清单（14 → 11），资产动线内嵌进 Memeverse 参与流程与 `/portfolio`；阶段 2 决策清单首项相应改为资产动线的嵌入位置与呈现（参与流程节点、Portfolio 信息架构、动线内 PSM/储蓄的露出方式），其后依次为：USR 是否进入 v1、Genesis 双路径（PSM 门/CDP 门/杠杆门）的用户呈现、治理周期时间口径展示、POLend payer/user 呈现。
- OutrunBook 与合约仓同步推进中（Git 仓库，`outstake/psm.md`、`outstake/usr.md` 已覆盖新表面）：产品叙事以 OutrunBook 为准，机制争议以合约 spec 为准；两者冲突时登记进阶段 2 对账区，不阻塞阶段推进。阶段 1 信息复杂度地图与阶段 2 产品意图提取在执行时核对 OutrunBook 当时基线。

## 21. 架构修订记录

用户于阶段 2 执行中授权一次架构修订窗口（会话裁决「基线+默认en」「我代改」），本节记录事实面；已有 handoff 按 §19 规则判 superseded，阶段 1 审批证据以 v1.1.0 重新生成并重新签字。

- OutStake 基线自 `73c9b1637c4953dad99fb702cf0c4fbda3150997` 推进到 `731541109f058e6df1dc042d8fa65b8221e12bcb`（两个 commit `d56939f`/`7315411` 均已在 origin/main）。经只读核验：`73c9b163..7315411` 的 diff 仅触及 `script/harness/slither-baseline.json` 与 `test/upgradeable/SYAdaptersUpgradeable.t.sol`，不触及 `docs/spec/` 与 `src/`，合约 spec 事实无差异。
- §2 默认 locale 由 `/zh` 修订为 `/en`：单语言页面经 `/{locale}` 切换、默认英文。产品语义（页面单语、切换而非双语混排）以此为据。
- /portfolio 职责修订（用户于阶段 2 产品拍板会裁决）：撤下「跨链消息和交易历史」——跨链仅保留在途/滞留提醒并深链 `/bridge`；交易历史归全局交易中心。页面信息分区定为：可行动（待领取/待执行赎回/保护窗倒计时/跨链在途提醒）、仓位与储蓄（CDP 赎回+USR 存取）、凭证（POL/PT/YT 按兑付时间线分组）。
- `/` 定位修订（同会话裁决）：首页=产品落地页（介绍/三档路径/营销指标/资产说明/CTA），非生态总览仪表页；个性化摘要职责移除（发现页与 /portfolio 承接）；发现页采用阶段 tab（创世中默认/锁定中/已解锁/全部）+阶段内排序+过滤（治理链/资产族），阶段为分组维度不跨阶段混排。
- R-07 路由更名（同会话裁决，11E 签字前）：`/memeverse/[verseId]/pol` → `/memeverse/[verseId]/yield`，页面职责名「收益（Yield）」——earn/vault 弃用（vault 与 Memeverse 收益库 YieldVault 撞词）、leverage 覆盖不全（拆合/赎回非杠杆）；§4 的 `features/pol` 为代码能力目录名，不随路由更名。阶段 1 冻结证据与历史决议行中的「/pol」为当时事实，不回改。

## 22. 架构修订记录

用户裁决（会话内拍板「A，按最佳实践，能保留的尽量保留」）：语言切换零副作用——切换 locale 不重置任何会话内状态。外部 URL 语义不变（方案 C：zh 带 `/zh` 前缀、en 无前缀、`/` 依 cookie 307、旧地址 307 收敛）；本节只登记内部实现事实：

- locale 路由内部统一（`proxy.ts`）：`/zh/**` 与无前缀形态一律内部 rewrite 到 `/en/**` 路由树（`[locale]` 段内部恒为 `en`），跨语言客户端软导航命中同键段缓存、页面树不重挂载（组件 state 全保）。展示语言由 proxy 写入 `x-locale` 请求头下传。（原登记「生产环境 rewrite 目标会二次进入 proxy，首跳 `x-locale` 不得覆写、en 分支带已设跳过守卫」——实证该重入不成立、守卫系死代码，已删，见 §23。）
- 页面渲染语言改从 `lib/locale.ts getDisplayLocale()`（读 `x-locale`，缺失回退 `en`）取得，不再读 `params.locale`；7 个页面与 home `generateMetadata` 同步切换。
- 语言切换导航（`components/global/locale-menu.tsx`）：软导航 `router.push` 后紧跟 `router.refresh()` 强制应用新语言载荷（路由树两侧同键时 push 拿不到新载荷——这是统一内部树的代价，refresh 保留组件 state）；popstate 对账（URL 前缀 vs 壳层 `lang` 不一致则 refresh）修正返回/前进的语言错配。首页例外走整页跳转：`/` 依 cookie 307，push+refresh 与预取缓存交错会漂到内部 canonical `/en`，首页无会话内状态可保，取确定性。对端链接在菜单挂载时预取（消除下拉初开即点的预取竞速整页刷新回退）；首页对端 href（`/`、`/zh`）不预取（307 跟随会污染预取缓存）。
- 事实依据（生产预览实测）：跨 `[locale]` 段值变化的软导航必然重挂载页面子树（Next.js App Router 客户端缓存按段值索引），为本次修订前「切语言重置全站状态」的根因；模块级状态（如 `mock-wallet`）不受影响，故钱包在软导航下存活。

## 23. 架构修订记录

x-locale 头伪造面封堵与「rewrite 二次进入」实证修正（P0-1 裁决→修复→fix-review 全链，护栏 `tests/unit/proxy-locale.test.ts`）：

- **rewrite 不二次进入 proxy（实证推翻 §22 原登记）**：生产构建（Next 16.3.3，`NEXT_DIST_DIR` 隔离插桩）实测每次外部请求 proxy 恰调用一次——`/zh` 单次调用即渲染中文，rewrite 修改头经 `x-middleware-request-*` 机制直达渲染，不重跑 middleware。原 `/en` 分支「已设跳过守卫」对内部流程系死代码，已删。
- **无前缀分支无条件写 `x-locale: en`**：原条件写入把客户端预置头当内部首跳信号，伪造 `x-locale: zh` 直访 canonical URL 渲染中文（实测复现），违反「URL 前缀仍是语言唯一真源」；内部 rewrite 目标恒为 `/en/**` 不会命中该分支，无条件覆写对合法流零影响。
- **旧 `/en/**` 直达 307 收敛到无前缀**（原「暂保持可达」提前收敛）：该分支只剩外部请求，`/en/**` → 剥前缀 307（query 保真；307 防浏览器缓存，上线换 301）。伪造头直达渲染面随入口消失而封死；站内无 `/en` 链接、e2e 无 `/en` 用例，零存量依赖。

## 24. 架构修订记录

对账勘误 + 基线同步轮；用户裁定 handoff 机制退役、决策登记转极简口径：

- 双编译器桥：`typescript` 经 `link:` 指向 `vendor/typescript-bridge`（`73f80ce`），§3/§4/§12/§18 按实装改写，`@typescript/old` override 不变。
- 基线推进：Memeverse `3cdb8046` → `782a6721`、OutStake `7315411` → `81e53ac6`（各 22 commits，均触及 `src/` 与 `docs/spec/`）。OutStake PSM 收敛单实例单储备（USDC↔UUSD、ETH↔UETH、BNB↔UBNB，UUSD 撤 USDT 腿——§20「USDC/USDT↔UUSD」以本条为准）、新增 owner-only `setFeeRecipient`、部署面新增 Arbitrum Sepolia（前端 §5 六链不自动跟随——该口径撤销，见 §26）；Memeverse 所有权基座 never-renounceable、Router 构造 fail-closed 守卫、POL 赎回单源化、spec 新增 POL 名义价值展示推导。swap session 机制与 §19 引用的 spec 文件不变；§2 `/faucet` 的 USDC 兑换口径与新拓扑一致；`source-map.md` 逐文件登记按其自身注记另行重跑复核。
- 勘误：§16 Graph 行对齐静默降级；§4 移除未建的 `check-csp-policy.mjs`。
- handoff 机制退役（用户裁定）；`check-handoff-integrity.mjs` 零接线，物理删除并入下一次 freeze 清单重生成轮（清单另有 2 条已提交漂移待收敛）。

## 25. 架构修订记录（对账裁决轮）

- OutStake 基线自 `81e53ac6` 推进到 `0ab97820f7f563be94aae7298d7712105f25877f`（用户裁决：取实际 HEAD）。区间 4 commits（`b18e3cd` idempotent CREATE3 部署与 mocksy/mocksp 批次拆分、`9165167` 单点部署日志与 impl-slot 续跑守卫、`e951520` setFeeRecipient 规格化、`0ab9782` 部署批次记录）均为部署面与 docs 变更；`37063aa→0ab9782` 区间内 `src/psm` 的两处语义变更（PSM 收敛 USDC 单腿、owner-only `setFeeRecipient`）已由 §24 先行登记。`source-map.md` 基线行同步推进并按其注记方法重跑复核（变更 × 引用交集 = S1/S4/S8/S11 四文件，锚点零漂移）。
- 真源仓工作树的未提交修改不作为前端侧登记或管理对象（用户裁定：与前端无关）；阶段 4 起一切合约产物一律自冻结 commit 导出（`git archive` / 独立 worktree），不读取工作树状态。
- CI lint 门恢复阻断（用户裁决「现在就摘掉」）：存量 11 处 lint 债已随重构清零（实测 `pnpm lint` 零问题），ci.yml 移除 `continue-on-error`，lint 回归红线拦截；§12 现状句同步改写。
- e2e/视觉基线视口口径对齐实况（用户裁定「一切以最新代码优先」）：§1/§11.2 的「1440px 桌面 + 390px 移动」改为已冻结的三档 1280×800 / 860×900 / 390×844（DPR 固定 1）；不新增 1440 档。
- §3/§18 补登记 `@base-ui/react 1.5.0`（shadcn base 变体组件原语运行时，本仓 12 个 `components/ui` 组件的渲染依赖）及四个随附样式工具（cva/clsx/tailwind-merge/tw-animate-css）——既成事实补录，非新增依赖。
- 冻结清单收敛（用户裁定「清单和文档如果有问题就处理」）：`docs/design/final-artifacts.sha256` 重生成（漂移已核为有意改动，含 `.prettierignore` 增 `test-results/`）；阶段 2 遗留的 `docs/page-briefs/freeze-artifacts.sha256` 及其失修生成脚本 `write-stage02-freeze-manifest.mjs` 废弃删除（防篡改统一由 CI 在用的 final-artifacts 清单承担；brief/样本 覆盖面如需并入，阶段 8 CI 轮处理）；`check-handoff-integrity.mjs` 按 §24 既定裁定物理删除并移出清单生成范围。

## 26. 架构修订记录（nonce-4 部署实况对齐轮）

用户裁定（会话内两条）：冻结基线取实际部署构建源（最新 HEAD）、测试网链集与部署实况对齐。事实面：

- 基线推进：Memeverse `782a672` → `e327abbdb682c2a505f2c6a93af02019d08bfd92`、OutStake `0ab97820` → `ecc67c14d91884039a271452f5628fbd66bc4725`（部署机器轮 commit，nonce-4 部署战役期间落入）。区间核对：OutStake `src/` 零变更（仅 `test/support/Faucet.sol` 扩面 + 部署脚本/docs）；Memeverse 仅 `src/swap/MemeverseSwapRouter.sol` 构造器 fail-closed 检查外移至部署脚本（公开函数面不变），`docs/spec/` 两仓零变更。出处锚定：broadcast `run-latest.json` 的 `commit` 字段记录实际构建源=Memeverse `796bcc6`、OutStake `aa1cdb5`；两者至各自 HEAD 的增量（`script/deploy.sh`、`script/ops/*.sh`、docs）不触及 `src/` 与 `test/support/`，即**部署合约源码与冻结基线 HEAD 等同**。source-map §1 同步并按其注记方法复核（交集=S10/S11 的 Faucet 部署面扩面，原锚点成立，补充 `addHeldToken`/`claimHeld`/`batchClaimHeld`/`bootstrapGenesisCredit` credit-pot 面）。
- 测试网链集变更（撤销 §24「Arbitrum Sepolia 前端不跟随/不部署/不进 manifest」口径）：Ethereum Sepolia(11155111) 撤出、Arbitrum Sepolia(421614) 进入；测试网三链 = 421614/84532/97，主网三链（1/8453/56）不变。§5 表与 Kernel 表注记已同步；421614 的 Kernel runtime codehash 无历史观察值，发布认证轮链上实测回填（实测即基线），实测前该链按 §5 只读门处理。
- 阶段 4 步骤 7（三测试网部署）由用户在会话外经 `/home/azkrale/Web3Project/deploy-all.sh` 完成（nonce-4，chains=bsc_testnet/base_sepolia/arbitrum_sepolia）；部署记录权威源=两仓 `broadcast/**/run-latest.json`（地址/tx/块号）、`/home/azkrale/Web3Project/DEPLOYED-ADDRESSES.md`（生成物地址表）与 `deploy-all.log`。

## 27. 架构修订记录（YTFlashSwapRouter 补部署登记轮）

MemeverseYTFlashSwapRouter 三测试网补部署（阶段 4「未部署」遗留清偿；用户会话外完成）：

- 部署事实（broadcast `MemeverseScript.s.sol/{421614,84532,97}/run-1791973812~4064664.json`）：CREATE3 同址 `0x7024B5325E9A84aF01a092C0f3b82aF6bBa722BC`；tx 421614=`0xefb7140e…95637`/块 319059915、84532=`0xd4e66d84…5aa56`/块 48102821、97=`0xf858da9c…bd541`/块 136726282，三链 receipt status=1。
- 溯源：broadcast `commit` 字段=`e327abb`（=冻结基线）；批次脚本增量（Memeverse `21ad8b3`/`6b75944`）仅 `script/`、`src/` 零改动——部署合约源码与冻结基线等同，`memeverseCommit` 不动。验证链：主树 `forge inspect bytecode`（源码同基线）= broadcast init code 前缀（构造参数=UniswapV4PoolManager/MemeverseUniswapHook/POLSplitter，逐链登记核对一致）；三链 runtime 链上实测 codehash 全等 `0x5db7231d5d4bee45931c5ac27ae0ce7b1019f1eaca46b4a649f9b0d9480e9f2d`（无链相关 immutable，与 SwapRouter 逐链分码不同）。
- 登记：manifest `chains.*.contracts.MemeverseYTFlashSwapRouter` undeployed→deployed + `deployments/{421614,84532,97}.json` contracts 表补址；check-abi-manifest 全绿（schema/SHA256/EIP-55/交叉一致）；source-map §2 哈希同步。功能归属既有 `swap` 特性开关，无新增 flag。

## 28. 架构修订记录（已委托账户交易形态修复轮）

阶段 6 交易管线的一个非法构造被定位并修复：`prepareType4` 对已 delegated 账户产出「空 `authorizationList` 的 Type-4」——EIP-7702 规范明确要求 Type-4 必须携带至少一张 authorization（空表单为非法构造），所有执行客户端的交易池均直接拒收。

- 实证（真实测试网，dev 账户实测）：Arbitrum Sepolia 拒收（`EIP-7702 transaction with empty auth list`）、Base Sepolia 拒收（`no items in authorization list for EIP7702 transaction`，reth 系错误原文）；带授权的 Type-4 两链均上链成功（421614 `0x1f6d757d…`、84532 `0x01f5a8cc…`）；**不含 `authorizationList` 的普通 type-2 自执行交易两链均上链成功**（421614 `0x165eb5ac…`、84532 `0x8e47a3b9…`）。BSC Testnet 未复测——type-2 为基础交易形态，无链特定风险。
- 修复：`lib/web3/type4-pipeline.ts` 已 delegated 分支不再构造空表单，`authorizationList` 字段缺省即普通 type-2；`viem-type4-adapter.ts` 发送与模拟分支同步（无表单=不传字段）；集成套件的 same-kernel refreshAuth 变通删除，deposit 发送改走管线的天然 type-2 形态。
- 影响面收敛：N+1 授权 nonce 纪律仅存在于未 delegated 账户的首笔交易；审阅面板「授权变化」字段在后续交易自然显示「—」；§5/§6.3 相关条文按本记录口径改写。
- 历史勘误：十月集成套件在 anvil 上撞见的「空表单被拒」当时被误登记为 anvil 缺陷并附「真实客户端应会接受」的未验证猜想，本轮真网实测证伪——anvil 行为正确，管线构造非法。教训登记：症状归因链不得以未验证猜想代替规范原文核对。

## 29. 架构修订记录（简单直调免审阅轮）

用户裁定（消费产品视角：审阅面板的技术项——活动账户、目标合约、函数语义、技术输入、授权变化——消费者看不懂；钱包弹框已展示 To/网络/费用，站内不重复展示；简单直调如 Faucet 领水无输出/费用/授权变化，九项面板全是噪音）：

- §7「每笔交易签名前显示九项」修订为按交易定制：简单直调（Faucet claim/batchClaim 这类无输出、无费用、无授权变化的直接 EOA 写）跳过站内审阅面板，点 Claim 直进钱包确认弹框；复杂交易（创世/参与/Swap/POL/治理等）保留审阅面板。审阅面板本身是按交易定制的 UI，不是全站写死的九项。
- 直调仍受 §14 约束：同字段 eth_call 模拟先行（`use-tx-center` direct 分支）、签名后字段变化废弃。余额不由站内重复校验——空账户过不了钱包自己的预检（节点在 mempool 前拒收，无任何花费）。免的是站内确认 UI 与重复校验，不是模拟。
- 验收第 5/6 步同步改写：有审阅面板的交易抄面板核钱包弹框；直调交易只核钱包弹框 To/网络。
- 补充（Get UUSD，用户裁定）：PSM 面值兑换弹窗自带 Rate/Fee/You receive/Mint capacity left 四行、无滑点/deadline，站内审阅卡同样删除；该流仍需 approval+mint 同批，故走无面板的 `executeSession`，不是 direct。Portfolio Mint 弹窗不受影响，仍保留审阅面板。
- 三轮补充（钱包路由，用户指出 MetaMask 本身支持 EIP-7702）：`use-tx-center` 的执行入口收口为 `executeByWallet` 单一分派（决策体抽到 `lib/web3/write-route.ts`），`confirm`/`executeSession`/`executeDirect` 全部经它：direct 直调 → Privy 内嵌钱包 Kernel type-4（`useSign7702Authorization` 的 `secp256k1_sign` 仅内嵌钱包可用）→ 外部钱包 EIP-5792 `wallet_sendCalls`（spec 携带 `calls` 时；钱包在自己的弹窗内完成 7702 升级，dapp 不签 authorization）→ 无 `calls` 的 spec 返回 `unsupported`（`wallet-unsupported` 状态，不伪装成用户取消）。执行管线抽到 `lib/web3/tx-executor.ts`（端口注入、无 React/Privy 依赖）；`session-actions` 的 `buildSessionWrite` 同时产出 5792 `calls` 与 Kernel `calldata`，全部 Router 弹窗（Swap/POL/池/金库/创建/参与/Portfolio 桥/保护窗）共用，外部钱包无需逐弹窗适配。`wallet_getCapabilities` 探测失败只影响该笔，不标脏全局 provider capability；`wallet_getCallsStatus` 参数为 `[batchId]`、状态按规范数字码解析（100/200/400/500/600），轮询超时保持 Confirming…（pending），不判取消；`begin/reset` 递增 run 代际，旧异步续写不得写入新流程。
- 二轮补充（直调免模拟，用户裁定「必败交易为什么不是钱包自己模拟」）：免审阅的直接 EOA 写连站内 eth_call 也删除——点击直进钱包弹框，必败交易由钱包自身预检拦截（MetaMask 等在确认框内红色警告；强签则链上 revert、烧微量测试网 gas）。领取流站内进度/错误 UI 删除后，模拟结果（`simulation-failed`/`errorKind`）已无站内消费方，保留只剩弹窗前固定 RPC 往返与必败时无声失败两个负面效果。§7 直调句与 §14「所有写操作先 simulation」按此加简单直调例外；`use-tx-center` direct 分支事件链原样保留（`simulation-ok` 仅作状态推进，无链上读）。Get UUSD 的 session/type-4 管线不受影响——授权管线与 §6.4 gas 闸门需要自身模拟。
- 四轮补充（审阅面板全席废除，用户裁定「弹窗即审阅，不能 Review 两次」）：上条「复杂交易保留审阅面板」作废——TxReviewPanel 站内审阅站全站删除（组件/CSS/`startReview`/`cancelReview`/`confirm` API 一并退役），所有 Router 弹窗（参与/Swap/四池/POL/金库/创建/Portfolio）与直调统一走「动作弹窗 Confirm → `executeSession`/`executeDirect` → 钱包弹框」单段审阅；钱包弹框是技术细节的唯一展示位（To/网络/费用/数据），站内不再镜像。§7 审阅九项条款至此整体退役。

## 30. 架构修订记录（PSM 储备腿交换 + ABI v1-rc2 轮）

用户裁定（产品口径：交换卡保持 exact-in；USDC 是 UUSD 的 PSM 输入腿，需要能在交换卡上直接买卖，不是只列一行灰色的「暂不可交易」）：

- 合约侧（Memeverse `6f026e1`）新增 `MemeverseSwapRouter.swapExactInToReserve(...)`：单笔内完成 memecoin→uAsset 的内部 exact-input swap 与外部 PSM 赎回（uAsset→储备 token）。它在任何资金移动前校验 `psm.uAsset()` 与 `psm.reserveToken()` 双绑定，swap 输出落在 Router 自身并用余额差赎回（隔离 Router 上既有的同类代币尘埃），两份 floor（`minUAssetOut` / `minReserveOut`）承载滑点，入口带 transient 重入锁，不发业务事件。OutStake 零改动。
- 买入方向不新增合约入口：`approve reserve→PSM → PSM.mint → approve uAsset→router → swap(exact-in)` 由一批完成，因为 `quoteMint` 是 1:1 减费的确定性输出，后续 swap 的 `amountIn` 是静态值。`buildSessionBatch` 因此增加 `preActions`（approvals → preActions → begin → Router → end）。
- ABI 版本从 `v1-rc` 升到 `v1-rc2`：`contracts/abi/v1-rc/` 整目录冻结不动，`v1-rc2/` 是完整新快照（38 个文件，只有 `MemeverseSwapRouter.json` 变化）。`scripts/deployment-schema.mjs` 导出 `ABI_VERSIONS` 与 `CURRENT_ABI_VERSION`，五个生成/校验脚本（`export-abi` / `check-abi-manifest` / `gen-subgraph-config` / `generate-deployment-artifacts` / 对应 样本）全部改为从该常量取版本，不再硬编码目录名；应用侧只有 `lib/web3/abis.ts` 一个文件知道目录。`deployments/*.json` 的 `abiVersion` 同步为 `v1-rc2`。
- 报价层：`resolveSwapQuoteContext` 区分池腿（memecoin↔uAsset）与卡片腿（储备选中时是 USDC），`SwapQuoteValue` 增加 `cardDecimalsIn/Out` 与可选 `psm` 段（`uAssetAmount` / `psmAmountIn` / `psmAmountOut` / `feeInInput`）。PSM 报价直接读 `quoteMint`/`quoteRedeem`，不读 `tin`/`tout` 固定值。
- 费用呈现：只保留 `swapFee` 一行，语义改为「本次交易按输入币计的总成本」。Router 费取 `quoteSwap` 的 `estimatedLpFeeAmount` + `estimatedProtocolFeeAmount`（协议费在输出侧时按本笔汇率折回输入币），PSM 费取两端报价差再折成输入币，两者相加后除以输入额。uAsset 直连时 PSM 项为 0，行值退化为原行为。
- 执行层：新增 `components/verse/swap-plan.ts`（纯函数，可单测）把三种批次形状钉死——uAsset 直连、储备买入（mint→swap）、储备卖出（Router 单调用）；`swap-panel` 只负责读 allowance 与组装 `WriteSpec`。
- 失败面：`decodeNestedRevert` 新增 `psm-cap-exceeded` / `token-transfer-failed` / `psm-dust` / `reserve-leg-unavailable` 四类，文案中英各四条；这四类都在 `tx-copy.ts` 映射，不会落到通用「未知错误」。`SafeERC20FailedOperation` 同时覆盖「用户余额/授权不足（mint 从用户拉币）」与「池子储备不足（redeem 从池子付币）」，选择器无法区分，因此只报「代币转账失败」并给出余额/授权恢复动作，不冒充「池子储备不足」。
- 部署：三链已重部署 `swaprouter` 批，Router 同址 `0x416315158C6779DCbAFc14869FF55921D30DE7fa`、Lens `0x350D7b9096Ba127B22189e78953272fb708E1f80`，nonce 为 256-bit 随机值（记录见 `DEPLOYMENT.md` §1「局部换代」）。只换这两个合约：uAsset/PSM/launcher/hook/POLend/SP 仍是 nonce-4 地址。launcher 的 `memeverseSwapRouter` 与 hook 的 `poolInitializer` 已重指向新 Router。（勘误：上述两个地址已被后续 v1-rc3 重部署取代，现为 Router `0x57F1C66F2F05022e1E6F9EA4264a1EeE2615D8F4`、Lens `0x404d1b819E76c34c4C307963347F666537B9D330`，三链一致，见 `deployments/*.json`。）
- 链上验证：用 BSC 上真实 OSMK verse（`52837714424155436352242994144496188832833587031649586216523996295503828439311`）跑 fork 测试，两个方向都通过——卖出 100 OSMK → 0.003181 USDC（返回值=实际到账，Router 零 uAsset 残留）；买入 10 USDC → 9.99 UUSD（0.1% 费）→ 307.46 OSMK（无 UUSD 残留）。测试同时暴露两条前端必须满足的前置条件：hook 要求 `beginAccountSession` 的调用方有代码（EIP-7702 委托或部署账户），且 swap 必须在 session 窗口内——这正是 `buildSessionWrite` 的 `swapSession: true` 路径。

## 31. 架构修订记录（钱包列表死模块清理轮）

§7 钱包列表的发现组与 WalletConnect 行从未接线，原实现 `lib/web3/wallets.ts`（`orderWalletOptions` / `WalletListEntry` / `DiscoveredWallet` + 5 条单测）自 `f04daec` 引入起生产零消费——唯一 importer 是它自己的单测；登录弹窗只渲染 X / Google / MetaMask 三行（`components/global/wallet-selector-dialog.tsx:324-328`），EIP-6963 发现收窄为 MetaMask 单钱包（同文件 `:87`），全仓无 WalletConnect 集成。本轮删除该模块与其单测，未实现状态由 §7 的实现状态行承载（唯一更新位），`components/design-system/component-contract.md` §9 触发行同步加指针。

- 未做接线：§7 第 1 项（多钱包发现组）与 `AGENTS.md` §2.3「两种连接方式（MetaMask 与 Privy）」的冲突未对账裁定，裁定前不按 §7 接线；接线时以 §7 条文为规格重写实现与测试。
- §6.2 与主路径摘要仍按 Privy 账户能力描述外部 EOA 支持面，其实现状态以 §7 为准。

## 32. 架构修订记录（CSP origin 注册表收敛轮）

`docs/security/csp-origins.json` 与 `proxy.ts` 曾各写一份指令值：JSON 承载 14 条，proxy 只 join `connect-src`/`frame-src`/`child-src` 三组，其余 11 条硬编码在 `cspHeader()` 里从未被读取——`font-src` 因此长期两值并存（JSON `'self'` / header `'self' data:`），而 proxy 注释又指示"新 origin 先登记 JSON"，按该指示改 `script-src`/`style-src`/`img-src`/`font-src` 会静默不生效。本轮把 JSON 收缩为被消费的三组（version 3→4），并钉死唯一所有者：origin 三组归 JSON，其余指令归 `proxy.ts`（§14 同步改写）。最终 header 逐字节不变（三个 `join()` 输入未动，`data:` 一直由 proxy 自带）；`tests/unit/csp-registry.test.ts` 锁住「注册表键集 == 被消费键集」。

- 指令缺口：该轮未下发 `default-src`/`worker-src`/`manifest-src`；现状见 §14——`default-src 'self'` 已下发，`worker-src`/`manifest-src` 仍待首个消费面落地时补（同源 Worker 继续被显式的 `child-src` 拦截）。
- 相邻修正：§14 的「根 locale layout」改为「根 layout（`app/layout.tsx`）」——仓库只有根 layout，不存在 `app/[locale]/layout.tsx`。
- 前端面（非架构级，仅登记）：6 个深页补页级 metadata（title 复用既有页面标题键、详情页按 verse 名动态取），根 `<html lang>` 改由 `getDisplayLocale()` 派生。

## 33. 架构修订记录（check-csp-policy 建成补录轮）

登记滞后补录：`check-csp-policy.mjs` 已随 `f04daec`建成入仓，自带 `--self-test` 本地自证——§24 勘误「§4 移除未建的 `check-csp-policy.mjs`」的「未建」表述就此翻旧（脚本现已建成，按 §25「既成事实补录」）。运行面两种跑法：`node scripts/check-csp-policy.mjs --base-url http://localhost:4175 [--path /]`（验收生产构建，脚本自带三条判据，非零退出即失败）与 `node scripts/check-csp-policy.mjs --self-test`（本地自证）；CI 接线见 §12 的 `csp-nonce` job。

## 34. 架构修订记录（B1-ADJ-P3-005/006 裁决修复轮）

两条 CSP 配置面 finding 经 adjudicate standard 三层裁决（3 sampler + coverage-diff，均 TRUE/high）后收口：

- B1-ADJ-P3-006（阈值漂移）：`check-csp-policy.mjs` 的 nonce 形状下界不再硬编码 20，改为从 `csp-origins.json` 的 `noncePolicy.minimumEncodedLength` 读取并加正整数守卫——脚本注释所述阈值来源自此为真，改 JSON 即时生效；脚本头注声明取舍：阈值源自工作区注册表、校验对象是部署产物，树/构建偏斜只影响形状下界、不影响 origin 裁决（header 仍是唯一策略面）。`noncePolicy` 其余字段、`version`、`runtimeOrigins` 按 §14 明示为登记性字段，不设运行时消费。
- B1-ADJ-P3-005（指令缺口）：`default-src 'self'` 已下发（未列取数指令默认同源），`worker-src`/`manifest-src` 维持不下发，补齐推迟至首个 Worker/manifest/media 消费面落地；`tests/unit/csp-registry.test.ts` 追加 header 指令全集反向断言——`cspHeader()` 必须精确输出指令全集且 `default-src` 取值锁为 `'self'`，未按触发轮纪律的静默增删即刻失败（此前仅锁 nonce/strict-dynamic 与 JSON 三组键集，无全集锁）。补齐前禁止把 `worker-src`/`manifest-src` 写回 JSON 的纪律不变（§14 措辞 + 注册表键集锁双轨强制）。

## 35. 架构修订记录（品红小字号禁令放宽轮）

B6-FR-P3-002（首页生命周期段 14px 品红信号标题与「正文与小字号全层禁用」字面冲突，复核 UNPROVEN 待拍板）经用户裁定收口：品红三层管辖保留，删除「正文与小字号全层禁用」统一禁令——阶段色等数据语义文本不再受字号下限约束，StageBadge 14px locked 品红与生命周期段 14px 信号标题同口径合法；品牌铬层回声纪律（1–2px 线/徽章/≥20px 大字或图形）与「不与黄/青争语义」不变。同步口径：README §3.4 第 4 条删禁令句；token-contract §2.3 第 3 条删「正文与小字号禁用（对比 5.19~5.89:1 档）」；tokens.css `--accent-echo` 注释、globals.css 生命周期段注释与 verse-lifecycle-tokens.test.ts 头注改为陈述本组件阶段色范围（测试断言不变，12px meta/node 中性化继续锁定）。

## 36. 架构修订记录（单一数据源收口 + ABI v1-rc3 轮）

fixture 第二数据源整体退场：删除 `fixtures/**`、`lib/data/{fixture-repository,source-flag,source-resolver}.ts`、`scripts/` 下的 fixture 生成与边界脚本、`next.config.ts` 的 `OUTRUN_DATA_SOURCE` 构建别名以及 `dev:fixture`/`build:fixture`；页面与领域组件统一经 `lib/data/site-data.ts` 取数，测试用 `tests/support/verse.ts` 这类显式样本工厂构造行（§1、§8、§9 与 AGENTS/页面 brief 同步改写）。e2e 随之收缩为「测试网冒烟 + axe」：`e2e/visual.spec.ts` 与像素基线删除，`e2e/smoke.spec.ts` 承接路由冒烟，弹窗态覆盖移交 `agent-browser` 人工验收。

ABI 版本从 `v1-rc2` 升到 `v1-rc3`（Memeverse `3aaa71668ab8001e75b2cbbe0a15200c8ed38e42`、OutStake `4326369266c1cdee4c7fc78820f038f5b0091e59`、Kernel `cd697c7e21715d015e0643af22310a99aa17433b`）：`contracts/abi/v1-rc3/` 为 38 份 ABI + manifest，三链 `deployments/*.json` 的 `abiVersion` 同步为 `v1-rc3` 并随重部署更新地址与 codehash。本轮同时改变目录保留口径：`v1-rc/` 与 `v1-rc2/` 不再随树保留（§30 的「整目录冻结不动」只描述该轮做法，对之后的 RC 轮不再适用），被取代目录的移除条件是该版本已被 `deployments/*.json` 整体取代、且 git 历史保留原字节；回滚依据为 git 历史 + manifest 的 `abiVersion`/commit 登记。`ABI_VERSIONS` 仍保留历史版本名，使以旧版本号记录的产物可解析。§8 的发布目录表述同步为 `v1-rc3/`；主网 `v1` 冻结后的保留纪律（§8「生产前端保留旧 ABI」）不受本轮影响。

## 37. 架构修订记录（nonce-8 地址切换 + ABI v1-rc4 轮 + subgraph 守卫轮）

合约整体换代到 nonce-8（Ethereum/Base/Arbitrum Sepolia，CENTER_CHAIN=sepolia）后，前端产物按 §2.2/§36 流程整体重生成。要点：

- ABI 版本从 `v1-rc3` 升到 `v1-rc4`（Memeverse `bf272713c5504ce75394f44023397d60d6b6427d`、OutStake `9ff17a7a7f11903ee828f26bae11873c8ec524c5`、Kernel 引脚不变）：`contracts/abi/v1-rc4/` 为 38 份 ABI + manifest。38 份中 36 份与 rc3 字节一致；语义变化仅两处——registrar 本轮换代为 UUPS 形态，`MemeverseRegistrarOmnichain.json` 由 `MemeverseRegistrarOmnichainUpgradeable.json` 取代（新增 upgradeToAndCall/proxiableUUID/initialize 与升级守卫错误面），`MemeverseRegistrationCenterUpgradeable.json` 增加 `lzDecodeParam(bytes)` 与 5 参 `RegistrationFailed`（纯增量，前端与 subgraph 均无既有消费点）。`v1-rc3/` 已按 §36 口径移除。
- `deployments/{11155111,84532,421614}.json` 全量指向 nonce-8 地址（deploymentBlock 12057870/54093157/325761454），`abiVersion=v1-rc4`；`lib/web3/abis.ts` 26 个 import 同步切目录并随 registrar 改名。
- subgraph 三网（`outrun-eth-sepolia`/`outrun-base-sepolia`/`outrun-arbitrum-sepolia`）以 v1.9 重部署，yaml 由 `gen-subgraph-config.mjs` 从新 deployments 重生成。本轮修复两处映射缺陷：(1) 部署清单实例键曾被 sweep 的 `(impl)` 实现行污染（`OutrunPSM.UBNB) (impl` 类垃圾键，进而生成引用不存在 handler 的 datasource，会在首个 CDP 事件处冻结索引）——generator 的实例过滤器现在排除 `(impl)` 行；(2) StakingPosition 家族改为按链映射文件（eth `src/outstake-eth.ts`：UETH/UUSD/aUSDC/sUSDS；base `src/outstake-base.ts`：aUSDC/aUSDC(AaveV3)/sUSDS；arb 共享 `src/outstake.ts`：aUSDC/sUSDS；BSC slisBNB 先例不变），并在 `gen-subgraph-config.mjs` 增加 fail-closed 守卫：任何 datasource 引用的 handler 未被其映射文件 export 时直接拒绝生成 yaml。
- 运行时参数随换代同步：interop `oftReceiveGasLimit/omnichainStakingGasLimit` = 450000/1250000、launcher `oftReceiveGasLimit/yieldDispatcherGasLimit` = 500000/500000（测试网升级后 115k/135k 预算会令 executor 投递 OOG；见 Memeverse 仓 docs/operations.md gas 表）。

## 38. 架构修订记录（测试体系文档对齐实况轮）

§11 按「现状说明」口径改写（用户裁定：按现状改写），正文只描述已存在的套件：

- §11.2：e2e 现状为 Chromium 单浏览器、三档视口 × 中英文路由的冒烟 + axe，无像素基线、不自建构建、未进 CI；补登记门控的钱包边界套件；账户形态清单保留为口径，e2e 只覆盖未连接与外部 EOA；弹窗、瞬态、交互态、视觉与溢出检查移交 `agent-browser` 人工自查（承 §36）。
- §11.3：fork 套件的链改为 Ethereum / Base / Arbitrum Sepolia（BSC 已随 AGENTS.md §9.2 弃用），细目按 `tests/integration` 现有用例重列；「真实三链测试套件」并无自动化，改为按轮次人工实证（如 §28），必跑触发条件指向 AGENTS.md §9.3。
- §12 / §15：「所有 PR 必须通过」清单删去已废除的「视觉测试」；「真实测试网套件」改为与 §11.3 同口径——fork 套件必跑一次、触发清单与命令见 AGENTS.md §9.3，真实测试网实证按轮次人工登记；§15 完成标准同词。
- §1 / §3：「三档=已冻结视觉基线口径」改为「三档视口口径」；技术栈表 Playwright 行去掉「视觉」，改为冒烟、axe 扫描与门控的钱包套件；axe 行的 `check:e2e` 改为 `pnpm test:e2e`（仓库没有 `check:e2e` 脚本）。

## 39. 架构修订记录（subgraph 测试覆盖与映射保真轮）

matchstick 套件从只覆盖少数模块扩到覆盖全部被 manifest 接线的 handler 模块，并修掉两处映射缺陷：

- 覆盖地板：`scripts/check-subgraph-test-coverage.mjs`（`pnpm check:subgraph-tests`，入 vitest contract gates）要求两层：每个被 `subgraph/subgraph*.yaml` 接线且导出 handler 的 `subgraph/src` 模块被至少一个 matchstick 测试直接 import；且 manifest 列出的每个 `handler:` 必须被 import 该模块的套件文件（测试或 helpers.ts）点名——模块级 import 挡不住「往已被 import 的模块里新加 handler」，曾放行 15 个零调用的 handler。带理由的 pending 登记走 `subgraph/tests/coverage-pending.json`，指向未接线 handler 的 stale 行即 FAIL。套件统一经 `subgraph/tests/helpers.ts` 的 `begin()` 钉网络名（hub = `sepolia`），不再落在 matchstick 默认的 `mainnet`；`pnpm test:subgraph` 进 CI（§12）。
- network → chainId 映射：hub 在役网络名 `sepolia` 自 bnb-testnet 改名起在 `subgraph/src/utils.ts` 一直没有分支，实体 id 前缀退化为 `sepolia-…`、数值 chainId 为 0，与前端 `<chainId>-…` 的读法失配；现补 `sepolia → 11155111`。双表耦合改由机器闸守住：`scripts/check-subgraph-network-mapping.mjs`（`pnpm check:subgraph-networks`，入 vitest contract gates）要求生成器 `NETWORKS` 与 `utils.ts` 的 `chainId()`/`chainIdInt()` 分支双向一致、各 manifest 的 `network:` 已声明；`gen-subgraph-config.mjs` 写 yaml 前以内存中的 `NETWORKS` 跑同一比较，不一致即拒绝生成。
- `GovernanceCycle` 行的 `startTime`：`handleCycleFinalized` 原先整行重建并把 `startTime` 写 0，销毁 `CycleStarted` 写入的真实起点；现改为 load-or-create，已有行只更新 finalize 携带的字段。cycle 1 的 `CycleStarted` 在代理部署器的 `initialize()` 内发射、早于激励器模板创建，永不被索引，故该行在 finalize 时才出生，其起点取自合约 `cycleInfo` 视图（映射内合约调用的既有先例：`participation-polend.ts` 的 `getLeveragedDebtInfo`）。
- 映射变更须重部署三网子图后才在索引数据里生效（重部署见 §40）。

## 40. 架构修订记录（subgraph 三网重部署 + 钱包边界套件对齐实况轮）

三网子图以 v1.10 重部署到 Graph Studio——slug `outrun-eth-sepolia` / `outrun-base-sepolia` / `outrun-arbitrum-sepolia`，即站点 `SUBGRAPH_ENDPOINT_*` 指向的三个 subgraph——§39 的映射修复与 `schema.graphql` 现行字段自此在索引数据里生效：

- 此前线上版本落后于仓库 schema：没有 `Verse.totalLeveragedDebt`，带该字段的 `VerseDetail` 与列表查询整条被拒，发现页与详情页落到 load-failed。重部署后三网列表/详情查询通过，实体 id 前缀 hub / base / arbitrum 分别为 `11155111-…` / `84532-…` / `421614-…`，`_meta.hasIndexingErrors` 为 false 且块高追平链头；冒烟 + axe e2e 全过（修复前「发现卡跳转详情」三视口失败）。
- 部署目标以站点端点为准：§37 登记的 slug `outrun-eth` 并不存在（Studio 回 `Subgraph not found`），手抄 slug 会漂移。
- 钱包边界套件（§11.2）此前从未在现行产品上跑通，对齐下列实况后整套 28 例通过。`connect()` 假定必须手点 Login → MetaMask；注入 shim 对 `eth_accounts` 恒答 burner，页面的授权会话恢复会自行落地账户 chip，页头 Login 占位只是被禁用随后被替换——helper 改为先等恢复，仅页头 Login 可点时才驱动对话框。
- 同上：不带 `?chain=` 的 verse 地址渲染治理链视图，而套件 fork 与断言的是 `CHAIN_ID`——导航统一固定 `?chain=${CHAIN_ID}`。
- 同上：表单的余额、额度与授权读数走浏览器 RPC 端点而非钱包，fork 上的 burner 余额对页面不可见——`lib/web3/browser-rpc.ts` 增 `browserRpcUrls(chainId)`，套件把被 fork 链的端点请求改答 fork。
- 同上：Stake 路由的 yield source 由部署表里的 SP 实例生成，表单默认取第一项；测试网只保留水龙头能发资产的来源，故 hub 的 Ethena SP 已从部署表移除（见 §41）。套件因此改为显式选 `aUSDC` / `sUSDS`，两例走水龙头 USDC 路径。终态与门控文案在套件里是字面量且已漂移——改为取 `getCopy('en')`；「外网钱包」门控等的站内确认窗对外部钱包并不存在（仅 embedded 有）——改为断言工作台 CTA。
- 同上：终态与门控文案在套件里是字面量且已漂移——改为取 `getCopy('en')`；「外网钱包」门控等的站内确认窗对外部钱包并不存在（仅 embedded 有）——改为断言工作台 CTA。
- 同上：冷 fork 首次触碰某合约时要从上游懒加载状态，可超过 viem 默认的 10 秒 RPC 超时，页面会落到「Network unavailable」——套件的 fork 客户端放宽超时。
- 环境约束登记在 `playwright.wallet.config.ts` 头注释：服务须跑在 `http://localhost:3000`（Next dev 资源对 `allowedDevOrigins` 之外的源跨域拒绝，`127.0.0.1` 页面不水合；Privy 只允许已注册源嵌入 iframe）；fork 上游须在整套运行期间提供归档状态读数（publicnode 的 `eth_getProof` 只服务距链头几十块以内的状态）；`VERSE_ID` 须是已部署子图索引、且在 fork 链上仍处 Genesis 的 verse。

## 41. 架构修订记录（测试网 Stake 来源收到水龙头覆盖范围）

测试网的 Stake 路由只列水龙头能发资产的生息来源——用户裁定；主网没有水龙头，不适用：

- hub 的 `OutrunStakingPosition.UUSD`（绑 `OutrunStakedUSDeSY`，可存 sUSDe / USDe）从 `deployments/11155111.json` 与 `contracts/abi/v1-rc4/manifest.json` 一并移除。水龙头对这两个资产限额为 0，测试网上没有任何自助获取途径；移除前该 SP 的 `SynthSupply` 为 0、`idCounter` 为 0，没有用户头寸受影响。
- 移除在数据面完成，不是 UI 过滤：`deployments` 与 manifest 双向一致（`check-abi-manifest.mjs` ④），`gen-subgraph-config.mjs` 从部署表重新生成三份 yaml，hub 的 `StakingPositionUusd` datasource 随之消失，`subgraph/src/outstake-eth.ts` 的三条 handler 一并删除。hub 子图以 v1.11 重部署。
- 副作用：Stake 路由的 yield source 从三项（UUSD / aUSDC / sUSDS）变成两项（`aUSDC` / `sUSDS`）；uAsset 名为 `UUSD` 的那个误导性来源标签随之消失，剩余两项的标签本来就是生息资产名，语义一致。
- 链上合约与 `OutrunStakedUSDeSY` 部署不变（不可删、不在本仓管辖）；本仓不再有它们的地址与索引入口。

## 42. 架构修订记录（监控接线轮）

把 §13 的监控规格接上，落地范围限于「页面/RSC/route handler/hydration 错误 + 进程级未捕获异常与未处理拒绝 + CSP 违规」：

- 依赖 `@sentry/nextjs` 11.23.0 重新进入运行时依赖（`scripts/check-architecture-compliance.mjs` 的版本白名单同步登记，精确 pin）。安装带入的 `yaml@2.8.1` 有 `GHSA-48c2-rrv3-qjmp`（修复线 ≥2.8.3），三个消费方都把版本钉死在 2.8.1，按依赖审计规则走 `pnpm-workspace.yaml` 的 `overrides`（`yaml@>=2 <2.8.3: 2.8.4`），下界保住 cosmiconfig 的 `yaml@1`；不登记为已接受。
- 出口收敛：`lib/monitoring/sanitize-event.ts` 按白名单重建事件；`lib/monitoring/sdk-options.ts` 把 integrations 改成「按名保留」的允许列表（浏览器 7 项、服务端 6 项，SDK 以后新增的默认项默认不装），并把 v11 的 `dataCollection` 十二条默认采集逐项关掉（cookie、请求头、请求体、URL 查询参数、局部变量、源码上下文等）。
- 初始化：`instrumentation.ts` 的 `register` 与 `onRequestError`、`instrumentation-client.ts`；`app/error.tsx` 与 `app/global-error.tsx` 的 `console.error` 换成 `captureException`。未配置 DSN 时 SDK 不启动。
- 服务端读非 public 的 `SENTRY_DSN` 优先、`NEXT_PUBLIC_SENTRY_DSN` 兜底：`NEXT_PUBLIC_*` 在构建期被内联进两份 bundle，但不在部署平台的进程环境里，换值就得重建；非 public 名是运行时配置，换 DSN 不需要重建。
- CSP 违规同源中转：`/csp-report` route handler 把每个 URL 剥到只剩路径再转发到项目 security 端点，`proxy.ts` 下发 `report-to` / `report-uri` 与 `Reporting-Endpoints` / `Report-To`；注册表 `directives` 仍只承载三组，运行时来源记在 `runtimeOrigins`。
- 未覆盖：§13 的 RPC、Privy、Type-4、Graph 埋点与全部告警阈值；这些仍是规格。
