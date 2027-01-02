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
| 交付方式 | 按业务模块独立交付；每个模块达到 §15 上线标准后发布 |
| 部署平台 | Vercel（生产、Preview、Staging）；Cloudflare + Dapp VPS 为自托管迁移目标 |

本文档定义 Outrun 去中心化应用（DApp）的前端架构、账户模型、页面范围、数据边界和质量门槛。它是实现和验收的单一真相源。实现不得降低页面范围、绕过 EIP-7702 账户要求或用生产假数据替代真实链上数据。

## 主路径摘要

应用覆盖 8 条产品路由（另含 `/design-system` 工具页）、双语响应式与全部页面状态，栈为 Next.js 16、React 19、TypeScript、Tailwind CSS、shadcn/ui、TanStack Query、wagmi 3、viem、Privy 和 Kernel V3.3。Privy 接入 embedded EOA 及外部 EOA；目标外部钱包为 MetaMask、OKX Wallet、Coinbase Wallet、WalletConnect，当前实现仅 MetaMask 单钱包（外部钱包支持面的实现状态见 §7）。Memeverse 写操作由 EOA 发送 EIP-7702 Type-4，在 Kernel 中原子执行 `approval? → beginAccountSession → Router → endAccountSession`；gas 由用户支付。数据走直接 RPC、六链 The Graph、OutrunBackend 只读指标 API，以及仅 `/airdrop` 使用的 Airdrop API（§9.2、§9.3）；ABI 从固定合约 commit 冻结，测试含 Vitest、Playwright、Anvil fork 和测试网，生产前端部署在 Vercel，后端服务通过 Cloudflare Tunnel + Access 仅供 Vercel 服务端访问。

## 1. 产品目标与术语

本节固定产品目标与文档术语。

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

UI 验收必须满足以下条件：

- 覆盖本文档定义的全部路由和全局交互面。
- 提供 1280×800 桌面、860×900 平板与 390×844 移动视图（三档视口口径）。
- 同时提供中文和英文内容，禁止只验证一种语言后推断另一种语言可用。
- 覆盖未连接、连接中、错误网络、普通 EOA、智能账户启用中、已启用智能账户、授权、签名、提交、确认、成功、失败、Loading…、Empty 和 Error 状态。
- 所有主流程可点击完成，禁止静态拼图、空按钮、占位页面和 lorem 文本。
- 指标与 verse 页面只有链上数据路径（RPC + 各链 subgraph），统一经 `lib/data/site-data.ts` 取数，客户端组件经 `lib/data` 的在册面（`'use server'` action 模块与 client-safe 纯模块，名单以 `eslint.config.mjs` 的 allowlist 为准）取数。不存在通用第二数据源、构建开关或静态快照；例外限于三条同仓服务端路由：`/api/airdrop/*` 读取 Airdrop API（§9.3），`/api/upload/logo` 把创建页裁剪后的 token logo 写入 R2 并返回其 HTTPS URL 作为注册 `uri`（§9.4），`/api/referral/*` 代理 OutrunBackend Referral Short-Code API 读写永久短码映射（§9.5）。
- 设计真相固定在 `PRODUCT.md`、`DESIGN.md`、设计 token、页面 brief 与组件契约中。

Coding Agent 必须应用仓库内 `frontend-design`、`impeccable`、`web-design-guidelines` 和 `vercel-react-best-practices`：`frontend-design` 固定品牌视觉，`impeccable` 管理设计文档与成品质量，`web-design-guidelines` 检查可访问性和交互，`vercel-react-best-practices` 约束生产 React 实现。

## 2. 信息架构与页面清单

URL 方案：zh 路径带 `/zh` 前缀；en 为无前缀 canonical（`proxy.ts` 内部 rewrite 到 `/en/**`，应用树只有 `app/[locale]`）。表中的 `/` 代表落地页（en canonical `/`、zh `/zh`）。外部直连 `/en/**` 由 `proxy.ts` 307 收敛到无前缀 canonical（x-locale 防伪造守卫；307 防浏览器缓存）；`/launch` 无路由，随未匹配路径落 `app/not-found.tsx` 兜底页；`/memeverse` 段根 307 到 `/memeverse/explore`——裸段根落 404 会让钱包 SDK 读不到当前 URL 的 COOP 头。语言切换走 `components/global/routes.ts` 的 `localePath`，禁止手拼 `/${locale}`。共 8 条产品路由；另有 `/design-system` 设计系统工具页（内部，不进导航）与 4 条嵌入型资产动线（组件级，非路由）。动态段 `[verseId]` = 链上 uint256 verseId。

| 路由                    | 页面职责         | 核心功能与数据                                                                        |
| ----------------------- | ---------------- | ------------------------------------------------------------------------------------- |
| `/`                     | 产品落地页       | Hero 定位（双模块闭环）、营销口径指标证据带、双引擎卡、机制入门与生命周期教育、进入产品 CTA；无个性化摘要 |
| `/memeverse/explore`    | Memeverse 发现   | Verse 列表（阶段 tab：创世中默认/锁定中/已解锁，不跨阶段混排）、阶段内排序、治理链/资产族/创世模式过滤、搜索、参与规模 |
| `/memeverse/launch`     | 创建 Memeverse   | 注册参数、symbol 校验、多链选择、费用报价、提交和跨链注册状态                         |
| `/memeverse/[verseId]`  | Verse 详情单页   | 头卡+判定面板（双门槛/Fast Genesis）+参与面板（Genesis/Preorder/退款/领取）+交易台持久区（统计条/K 线/Swap）+五标签 `?tab=liquidity\|pol\|vault\|dao\|claim`（流动性与 LP、POL 铸造/赎回与拆合、收益库赎回、DAO 治理、领取中心；DAO 治理工具形态待定（Cactus 弃用中，站内不建创建表单；提案列表/站内投票当前不提供；周期结算与激励领取链上直写）；阶段推进/费分发/治理结算均为 permissionless 手动触发，无 keeper） |
| `/portfolio`            | 统一资产与活动   | 六链余额、uAsset/SY 资产（行内跨链 BridgeDialog/面值兑换/存入储蓄入口）、CDP 仓位与债务赎回（open-term，`redeem` 唯一减借）、USR 储蓄（suToken）、GenesisCredit、Genesis/POL/PT/YT 凭证、待领取项、跨链在途/滞留提醒（跨链发起并入本页，无独立 bridge 页；交易历史归全局交易中心） |
| `/referral`             | 推荐返佣         | 邀请链接（/ref/短码样式）、返佣 KPI（累计/待领/人数/档位）、逐币种领取、绑定与让利分账说明、流水与朋友表 |
| `/faucet`               | 测试网水龙头     | 三 mock 代币领取（逐 token 24h 冷却/批量）、Get UUSD（PSM 面值 1:1）、生息资产直达创世入口 |
| `/airdrop`              | Season 1 空投领取 | EVM 资格查询、领取链确认与永久链锁、EIP-712 选链意图与 `claimMerkle`；Phantom 资格查询、EVM + Phantom 双签绑定、Voucher 授权与 `claimVoucher`；只展示 Airdrop API 启用的 11155111/84532 测试网领取链 |

全局交互面包含部署环境身份（无站内切换）、链选择器（钱包链切换）、钱包选择器、交易中心、跨链消息详情、通知中心和中英文切换。跨链消息详情由交易中心承载；通知中心当前不提供——待办提醒由 `/portfolio` 可行动区与操作完成 toast 承接。全局交互面与页面一并进入 UI 验收。

> **OutStake 呈现边界**：OutStake 模块与品牌对最终用户隐藏；用户通过参与 Memeverse 间接使用 OutStake 能力。因此不存在 `/outstake`、`/outstake/[market]`、`/positions` 路由：uAsset 获取（创世质押铸造、PSM 面值兑换）、USR 储蓄、仓位管理与债务赎回作为**嵌入型资产动线**进入 Memeverse 参与流程与 `/portfolio`，以组件级 brief 定义，不设独立品牌页面。导航与文案不得出现 OutStake 字样；uAsset、suToken 等可作为用户资产命名，SY、CDP、PSM、Kernel 等机制词汇仅必要时出现且须经术语表定稿。路由形态固定为：详情页五标签承载 trade/yield/stake/governance；创建与发现归 `/memeverse/*`；跨链归 `/portfolio`，无独立 bridge 页；`/referral` 与 `/faucet` 为产品路由。

## 3. 前端技术栈

| 层                                   | 组件                               | 固定版本                           | 用途                                                                                                                                                             |
| ------------------------------------ | ---------------------------------- | ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Runtime                              | Node.js                            | 26.15.1（本地/CI/自托管 VPS）；26.x（Vercel） | 本地、CI 与自托管 VPS 使用精确 patch `26.15.1`；Vercel 使用平台支持的 `26.x` 并记录实际 patch                                               |
| Package manager                      | pnpm                               | 12.30.1                            | 严格依赖解析和高效缓存                                                                                                                                           |
| Toolchain bootstrap                  | pnpm 全局安装（npm `-g --ignore-scripts`） | 12.30.1                            | Node 26 不再分发 Corepack；CI/bootstrap 全局安装钉住的 pnpm，pnpm 12 自管版本（`packageManager` + lockfile `packageManagerDependencies`）                        |
| Framework                            | Next.js                            | 16.5.3                             | App Router、React Server Components、服务端数据聚合；Vercel 与自托管 Node runtime（`next start`）双目标                                                            |
| UI runtime                           | React                              | 19.3.1                             | 页面和交互组件                                                                                                                                                   |
| React types                          | `@types/react`、`@types/react-dom` | 19.3.4 / 19.3.0                   | React 19 类型声明，Testing Library 必填 peer                                                                                                                     |
| Node types                           | `@types/node`                      | 26.6.12                            | Node.js 26 类型声明，Next.js/Vitest 构建支持                                                                                                                     |
| Language                             | TypeScript                         | 7.1.2                              | Go 原生编译器，`typescript7` alias 暴露的 `tsc` CLI 负责类型检查；满足 `wagmi 3.7.12` 的 TypeScript peer `>=5.9.3` 与 `viem 2.58.14` 的 TypeScript peer `>=5.0.4` |
| Language（lint 侧）                  | `vendor/typescript-bridge`（内含 `@typescript/typescript6`） | 6.0.3 | 双编译器桥包（`@typescript/typescript6 6.0.2` 转封，其 `@typescript/old` 固定为 `typescript 6.0.3`）；普通包名 `typescript` 经 `link:` 指向该包：`main` 转发 Compiler API 供 typescript-eslint，`bin/tsc` 调用 `typescript7` 的 TS 7 CLI |
| Lint                                 | ESLint + typescript-eslint         | 10.17.0 / 8.76.0                   | typed linting；`typescript` alias 满足 typescript-eslint peer `typescript >=4.8.4 <6.1.0`                                                                        |
| Formatting                           | Prettier                           | 3.10.3                             | `format:check` 的唯一格式化实现，配置归仓库                                                                                                                      |
| Styling                              | Tailwind CSS                       | 4.3.5                              | token 驱动的响应式样式                                                                                                                                           |
| CSS build support                    | PostCSS + `@tailwindcss/postcss`   | 8.5.35 / 4.3.5                     | Tailwind CSS 4 的 Next.js/PostCSS 构建支持                                                                                                                       |
| Components                           | shadcn/ui                          | 4.19.0 定制快照（`cn` 导入对齐 4.24.1） | 可访问性基础组件，源码归仓库；CLI 不在 package.json，非依赖升级对象；15 个组件的上游 4.19.0→4.24.1 差异仅为 `cn` 导入，已迁移到 `cn` 包（组件本体为仓库定制版，不从 CLI 覆盖） |
| Component primitives runtime         | `@base-ui/react`                   | 1.10.0                             | shadcn base 变体组件的渲染原语（本仓 ui 组件经它渲染，非 radix）                                                                                                 |
| Icons                                | lucide-react                       | 1.94.0                             | 统一图标系统                                                                                                                                                     |
| Charting                             | lightweight-charts                 | 5.4.0                              | Verse 详情页 K 线交易台（candle-chart），客户端渲染不进 RSC 树                                                                                                    |
| Async state                          | TanStack Query                     | 5.108.8                            | RPC、GraphQL、交易和缓存状态                                                                                                                                     |
| Validation                           | Zod                                | 4.6.7                              | 表单和 API 等边界校验；公共链配置与部署 manifest 见 §5                                                                                                                         |
| Ethereum state                       | wagmi                              | 3.7.12                             | 钱包连接、账户、网络和 React 链状态                                                                                                                              |
| Ethereum client                      | viem                               | 2.58.14                            | RPC、ABI、带 `authorizationList` 的 Type-4 交易、viem `call()` 模拟和 EIP-7702                                                                                 |
| Wallet platform                      | `@privy-io/react-auth`             | 3.53.1                             | embedded EOA、外部钱包连接、登录、活动钱包选择和 EIP-7702 authorization                                                                                          |
| wagmi bridge                         | `@privy-io/wagmi`                  | 4.0.20                             | 同步 Privy embedded/external connectors 与 wagmi 状态                                                                                                            |
| Privy Solana peer resolution         | `@solana/kit`、`@solana-program/system`、`@solana-program/token` | 5.5.1 / 0.10.0 / 0.9.0 | Privy 3.53.1 的 ESM 模块图静态引用 Solana 模块，必须可解析；应用不使用 Privy Solana，Phantom 走 Wallet Standard |
| Delegation implementation            | ZeroDev Kernel V3.3                | 合约版本 `0.3.3`                   | EIP-7702 delegated EOA 的直接 `execute` 原子调用代码                                                                                                             |
| Kernel ABI/encoder                   | Kernel V3.3 ABI + viem             | 合约版本 `0.3.3`                   | 从固定 Kernel tag 提取 ABI，用 viem 编码默认回退型 ERC-7579 batch                                                                                                |
| Indexing CLI                         | `@graphprotocol/graph-cli`         | 0.98.1                             | 六链 subgraph 构建与发布                                                                                                                                         |
| Indexing mappings                     | `@graphprotocol/graph-ts`          | 0.38.2                             | subgraph AssemblyScript 映射运行库；以 pnpm workspace 子包安装在 `subgraph/`（`pnpm-workspace.yaml packages` 列入），不进根依赖、不进生产构建        |
| Unit tests                           | Vitest                             | 5.1.2                              | 领域、数据适配器和组件单测                                                                                                                                       |
| Test transform                       | vite                               | 8.4.4                              | Vitest 5 必填 peer（`^6 \| ^7 \| ^8`），测试转译与模块解析，不进入生产构建 |
| UI tests                             | Testing Library                    | 16.3.3                             | 语义化组件行为测试                                                                                                                                               |
| Testing Library peer                 | `@testing-library/dom`             | 10.4.2                             | `@testing-library/react` 16.3.3 必填 peer `^10.0.0`                                                                                                              |
| Test DOM environment                 | jsdom                              | 31.3.0                             | 组件测试 DOM 环境                                                                                                                                                |
| End-to-end tests                     | Playwright                         | 1.66.1                             | 双语、响应式冒烟、axe 扫描与门控的钱包交易流程套件                                                                                                                      |
| Accessibility scan                   | `@axe-core/playwright`             | 4.14.1                             | Playwright e2e 内嵌 axe 无障碍扫描（`pnpm test:e2e` 的组成部分）                                                                                                 |
| Ethereum Virtual Machine integration | Foundry/Anvil                      | 1.8.5                              | 与合约仓一致的本地链和 fork 测试                                                                                                                                 |

shadcn 组件复制件依赖三个随附样式工具——`class-variance-authority 0.7.1`、`cn 0.5.2`、`tw-animate-css 1.5.0`（variant 组合、类名合并与入场动画；版本证据见 §18）。

`viem` 固定为 `2.58.14`，满足 `@privy-io/wagmi 4.0.20` 的 peer `^2.57.8`（Privy 内部另带 `viem 2.57.17` 的私有实例）。依赖升级必须先通过 peer 依赖、六链 EIP-7702 和完整交易回归测试。

TypeScript 采用双编译器布局：package manager 以 `typescript7: npm:typescript@7.1.2` 安装主编译器；普通包名 `typescript` 经 `link:./vendor/typescript-bridge` 指向本地桥包（`pnpm-workspace.yaml` 的 `packages` 同时列入根 package 与该桥包目录）。桥包 `main` 转发 `@typescript/typescript6@6.0.2` 的 Compiler API——typescript-eslint 通过普通包名加载的就是这份 TS 6 API，不能解析主 TS 7 包；桥包 `bin/tsc` 经绝对 `file://` 路径调用 `typescript7` 的 TS 7 CLI，`pnpm exec tsc` 与 `next build` 均经它执行类型检查。不得直接修改桥包，也不得用 `typescript` 包的程序化 API 书写 TS 7 语法。`@typescript/typescript6@6.0.2` 内部依赖 `@typescript/old: npm:typescript@^6`，因此根目录 `pnpm-workspace.yaml` 必须以 `overrides` 将 `@typescript/old` 固定为 `npm:typescript@6.0.3`，禁止解析到其他 6.x patch。package manager 必须同时锁定 `typescript7` alias、桥包内两个精确依赖和该 override；运行 `pnpm exec tsc --version` 必须输出 `Version 7.1.2`，typed-lint 自检 `node -p "require('typescript').version"` 必须输出 `6.0.3`。tsconfig 必须清理 TS 6 起废弃的选项（`baseUrl`、`target: es5`、`moduleResolution: node` 等），它们在 TS 7 中是硬错误。

Next.js 16 production build 必须在 `next.config.ts` 显式保持 `experimental.useTypeScriptCli: true`，让 `next build` 调用项目 `.bin/tsc`（`vendor/typescript-bridge` 的 bin，转发 `typescript7` 的 TS 7 CLI）；禁止设置 `useTypeScriptCli: false` 或 `typescript.ignoreBuildErrors: true`。因此 Next build 与独立 `pnpm exec tsc --noEmit` 使用同一个 TS 7 编译器，普通包名 `typescript` 的 TS 6 API 只供 typescript-eslint typed lint 使用。

Node.js `26.15.1` 是本地、CI 与自托管 VPS 的精确 pin（Lithium LTS 线），这些环境都通过根目录 `.node-version` 使用该 patch。Vercel 项目选择平台支持的 `26.x`，构建证据必须记录实际 `process.version`，不得把平台自动滚动 patch 写成 `26.15.1`。Node 26 不再随 Node 分发 Corepack；工具链固定的是 pnpm 本身：所有环境用 npm `--ignore-scripts` 安装固定版本 `pnpm@12.30.1`，pnpm 12 读取 `packageManager` 自行切到该版本并把它记入 `pnpm-lock.yaml` 的 `packageManagerDependencies`（frozen install 会因 pnpm 版本不一致而拒绝）。`node scripts/bootstrap-pnpm.mjs` 提供无依赖的 bootstrap 与 `--check-only` 校验，可用于 Vercel Install Command、部署脚本或 CI；pnpm 版本统一由 `scripts/pnpm-pin.mjs` 从 `packageManager` fail-loud 解析（缺失/不可解析直接失败，不回落硬编码版本）；所有环境都必须执行 frozen install。本地/CI/自托管检查入口为 `node scripts/check-runtime.mjs --strict`。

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

仓库根目录的运行时控制文件为 `.node-version`、`pnpm-workspace.yaml`、`.prettierrc.json`、`.prettierignore`、`scripts/bootstrap-pnpm.mjs`、`scripts/check-runtime.mjs` 和 `scripts/pnpm-pin.mjs`；它们与 `package.json` 的 `engines`/`packageManager` 字段共同构成可执行的环境与安全策略契约，不属于业务模块目录。`pnpm-workspace.yaml` 必须包含当前根 package、subgraph 与双编译器桥包（`packages: ['.', 'subgraph', 'vendor/typescript-bridge']`）并将 `@typescript/old` override 固定为 `npm:typescript@6.0.3`；pnpm 12 的供应链策略内置最小发布龄（1440 分钟），安装时会把低于该龄的包写入 `minimumReleaseAgeExclude`；仍在发布龄内的条目必须保留，手工删除会让 frozen install 报 `ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION`；已过龄条目在后续 `pnpm add/update/remove` 写入新 lockfile 时按 `minimumReleaseAgeExcludePrune` 清理，当前保留实际仍在校验期内的两项即可。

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

（链集以各环境生成的 `environments/<env>/network.json` 为准；测试网 Ethereum Sepolia(11155111) 是注册中心 hub 链，主网 `hubChainId` 来自 Memeverse 主网部署认证输入，不在本仓推断。BNB Smart Chain Testnet(97) 不在链集内；无部署与子图配置。）

Stake 来源由 `deployments/<env>/*.json` 里 `OutrunStakingPosition.*` 的实例生成，按 `uAsset()` 做族绑定（`getStakeSources`，`lib/data/repository.ts:1058`）：不在部署表里的来源不会出现在 Stake 路由上，族不匹配的来源不会出现在对应 uAsset 的 verse 上。

每条链只有一个由构建期 `scripts/deployment-schema.mjs` + `scripts/environment-manifest-lib.mjs` 逐字段校验、经 `environments/<env>/network.json` 投影到活动清单的配置对象（运行时缺失字段/未解析 RPC 返回未配置，公共壳不引入 Zod），至少包含：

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

RPC 使用 Alchemy 主端点和 Infura fallback。公共 RPC 只用于本地开发，不进入生产 fallback。viem 使用请求驱动的主→备故障切换（连接失败、超时、HTTP 408/429/5xx 或 RPC 限流/内部错误使主端点冷却 15s，合约回滚不切备、不冷却，请求专属 4xx 不冷却，后续请求直接走备端点，冷却到期只放行一个真实请求重试，不做后台健康探测）和 multicall；所有端点均设置域名限制、用量上限和告警。

环境是部署实例身份：Production 构建 mainnet（apex 域名），Staging/PR Preview 构建 testnet（`testnet.<domain>`）；`OUTRUN_ENVIRONMENT=mainnet|testnet` 是唯一构建期环境选择器，缺失或非法即构建失败。每个环境由 `environments/<env>/topology.json` + `deployments/<env>/{chainId}.json` 生成 `environments/<env>/network.json`（链集、hub、别名、能力、浏览器只读端点），构建期由 `scripts/sync-environment.mjs` 物化 `environments/active/{public,server}.ts` 快照；public 清单进客户端，RPC 模板与 subgraph 端点只在 server 清单。站点不提供主网/测试网切换控件，不引入跨环境状态：两个环境是独立 origin，草稿/签名/报价隔离由 origin + chainId 绑定成立。链选择器列当前环境清单的链集；测试网环境持续显示测试网标识；主网站点不提供测试网入口链接。能力（`capabilities`）是闭集 manifest 数据：`write` 为逐链认证结果（证据见本节下段），`faucet`/`airdrop` 只在测试网清单声明，主网三链全部通过写就绪认证后才产出 mainnet 清单（此前主网构建 fail-closed）。

未连接用户可以查看任意支持链；写操作要求钱包或智能账户处于目标链。header 链选择器切换页面链（`usePageChain`，钱包静默跟随），不写 URL；钱包链不是站点状态，切链由页面链驱动。

合约地址只来自 `deployments/<env>/{chainId}.json`（经 `environments/<env>/network.json` 投影为当前环境清单）。未部署链不进入当前环境清单（不再有应用内 `undeployed` 主网占位），禁止零地址或占位地址进入生产构建。构建阶段校验地址、ABI 版本、部署块、实现 codehash 和代理实现。

六条链统一由当前 EOA 自己签署并广播交易；首次启用时 authorization 与执行 calldata 放在同一 Type-4 交易中（`eip7702TxType` 固定为 `0x04`），已 delegated 账户的后续交易为不含 `authorizationList` 的普通 type-2 自执行交易（EIP-7702 要求 Type-4 必须携带非空 `authorizationList`，空表单为非法构造、被所有交易池拒绝）。gas 由当前 EOA 支付。

六条链的 Kernel V3.3 implementation 地址均为 `0xd6CEDDe84be40893d153Be9d467CD6aD37875b28`。链上基线如下，runtime bytecode 大小均为 24,469 bytes：

|  chainId | runtime codehash                                                     |    核验区块 |
| -------: | -------------------------------------------------------------------- | ----------: |
|        1 | `0xd748c6060679ccb34583963e5edc21299e4c6723e7c7a80561d255861ed209b7` |  25,862,260 |
|     8453 | `0xe5b56d82025d2358308f77833fe29c3856b1a7a0f7a4b9f86b1fd77da3e3b4fb` |  50,616,719 |
|       56 | `0xcad500ade34248a6e7e84f6594cbbe31391fa26910527c9d131e39e42e75cc63` | 118,803,721 |
| 11155111 | `0x1cacd781072bcb657a6306afd074049f35d0a9d7f50eccda9b12bdd00c636995` |  11,593,138 |
|    84532 | `0x0b7b78a4c39a523ebfc23394a547dffd0b9eb0276740e8ce59b6b87287ded3af` |  46,127,248 |
|   421614 | `0xbf56eb9abfca858cf7aef8c86b97b93fe776547de7793b0dc25d801ae26fc9ac` | 318,790,661 |

（421614 行取公共 RPC 实测值；runtime 24,469 bytes 与其余链一致；84532 行已逐字节复核。）

Kernel 地址和 ABI 的外部来源固定为 `docs/architecture/kernel-v3.3-evidence.md` 登记的 ZeroDev `v3.3` tag commit `cd697c7e21715d015e0643af22310a99aa17433b`；该文件是 §19 两个业务合约仓之外的唯一外部合约来源。表中 codehash 是本地链上观察值，不声称由上游源码发布；发布认证必须按该文件的 `cast chain-id`、`cast code`、`cast codehash` 命令逐链重读并写入 manifest，未重读或不匹配时保持只读。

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

Privy 同时提供以下账户入口（当前登录面见 §7 实现状态）：

- 外部 EOA：MetaMask（EIP-6963 发现收窄为 MetaMask 单钱包；OKX Wallet、Coinbase Wallet、WalletConnect 未接入）。
- Privy embedded EOA：邮箱、社交账号或无兼容外部钱包的用户。

Privy 负责登录、连接、linked wallets 和活动钱包选择。`useWalletAuthorization`（`components/global/use-privy-wallet.ts`，包 `useSign7702Authorization` 并带无 App ID 退化桩）按活动钱包地址请求 authorization；外部钱包由自身 provider 展示并确认签名，embedded EOA 由 Privy signer 完成签名。wagmi 读取 Privy connector 暴露的活动 EIP-1193 provider，direct EOA 写经 viem WalletClient 使用同一 provider 发送；Type-4 交易不经 wallet 的 `sendTransaction`（它会丢弃 `authorizationList`），由 `lib/web3/viem-type4-adapter.ts` 本地组装、经 provider `secp256k1_sign` 签原始哈希后 `eth_sendRawTransaction` 广播。

外部 EOA 直接在原地址启用 delegation，不创建新账户、不迁移资产。Kernel 只作为挂载到该 EOA 的执行代码。每个钱包品牌和版本必须通过 authorization 签名与 Type-4 发送能力检测；能力不满足时保留读取功能并提示升级钱包，Privy embedded EOA 作为用户主动选择的独立账户入口。

> **实现状态**：纯函数 `resolveWriteCapability`（按 §6.5 站位分档，`lib/web3/account.ts`）与九态机保留在底层执行/测试模型中；由于 Memeverse 写操作依赖智能账户或钱包批量调用能力，前端保持 EIP-7702 启用过程对用户无感，账户弹窗不常驻展示智能账户状态或九态展开，仅在写操作遇到不兼容委托或钱包能力不足时行内引导（`components/global/copy.ts` 的 `wallet.account.callsUnsupported`）。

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

EIP-7702 delegation 启用和首笔 Swap 是两个独立的用户可见状态。授权处理可能在后续执行失败时仍然生效，因此 UI 不得把“Swap 失败”解释为“智能账户未启用”。账户弹窗保持轻量化，不展示逐链 delegation 矩阵、实现地址、codehash 或撤销入口；启用与不兼容委托替换均由写操作流程行内承接，失败归因由交易错误文案区分。

authorization 使用当前目标 chainId，禁止使用 `chainId = 0` 的通用授权。六条链分别维护 delegation 状态和实现 codehash。

所有经 Kernel 执行的 Memeverse 写操作先冻结报价与 manifest，再以 Kernel `execute` 的默认 revert-on-failure 模式编码同一 atomic callData。禁止对 `MemeverseSwapRouter.swap`、`swapWithPermit2` 或 `YTFlashSwapRouter` 单独调用 viem `simulateContract`，因为脱离 Kernel session batch 时 Hook 没有 active account session；应模拟最终交易的完整执行上下文。首次 delegation 的 Type-4 交易携带 chain-specific authorization，`to` 固定为用户 EOA 地址，calldata 为 Kernel 的 `execute` batch；已 delegated 账户的后续交易为不含 `authorizationList` 的普通 type-2 自执行交易。

直接交易准备固定遵循：读取当前 EOA pending transaction nonce `N` 和 chainId → 生成 Kernel `execute` batch callData → 如未 delegated，以当前链、Kernel 地址和 authorization nonce `N + 1` 调用 `useWalletAuthorization`（封装 Privy `useSign7702Authorization`），并显式传入活动钱包地址 → 以 transaction nonce `N`、`authorizationList` 和 `to = EOA` 构造自执行 Type-4 交易（已 delegated 时不携带 `authorizationList`，即普通 type-2）→ 用 viem 原生 `call()` 在 EOA 地址上携带相同字段（含 `authorizationList`）模拟最终 Kernel batch（`simulateType4`）→ 模拟通过后由同一 provider 经 `secp256k1_sign` 签原始交易哈希并 `eth_sendRawTransaction` 广播完全相同的交易字段。`N + 1` 是 signer 与 Type-4 transaction sender 为同一 EOA 时的协议要求；使用 viem 原生 authorization signer 时等价配置为 `executor: 'self'`。simulation 与广播之间 EOA nonce、chainId、authorization、报价、slippage、deadline、callData、manifest 或账户代码变化时必须重新构造和模拟。Kernel `TRY_EXEC` 禁止使用；任何嵌套 revert data 统一解码到交易错误模型并显示恢复动作。

prepare → broadcast 按 `(chainId, eoa)` 串行化：同站点的多个标签页共享 Web Locks 锁与共享 nonce floor（`lib/web3/session-lock.ts`）。floor 是 fail-closed 的 RPC 滞后门，命中时给可重试的 `session-busy` 错误；floor 对应的交易被节点丢弃超过 TTL 后清理，避免永久锁死该账户的写路径。direct 写也走同一把锁，并在节点可读到时把钱包实际使用的 nonce 的下一个值写入 floor（floor 表示下一个可广播 nonce）。

### 6.4 Gas 支付

Type-4 交易由活动 EOA 支付目标链原生 gas。交易中心在签名前显示预计 gas、原生币余额和不足时的补充入口；余额不足时禁止请求 authorization 和交易签名。

### 6.5 账户能力检测

前端按以下顺序判断：

1. `eth_getCode` 为空：普通 EOA，Memeverse 交易前必须启用 7702。
2. 代码以 `0xef0100` 开头，implementation 与 manifest 匹配：Kernel delegated，可执行 Swap。
3. 代码以 `0xef0100` 开头但 implementation 不匹配：Unsupported delegation，先替换 delegation。
4. 其他非空代码：允许连接和读取；Memeverse Swap 默认禁用，不自动推断兼容性。

§6.2 的钱包能力门只挡仍需 7702 动作的站位：plain EOA / 不支持的委托在 provider 缺 authorization 签名或 Type-4 发送能力时落 blocked-readonly 并提示升级钱包；已委托（Kernel delegated）账户的后续写为普通 type-2 自执行（§6.3），不受两项 7702 能力约束、保持可执行。

报价和 Type-4 simulation 必须使用最终执行账户作为 `account`、交易 sender 和 trader。账户状态、钱包地址或链发生变化时，已有报价和 simulation 立即失效。

## 7. 钱包与交易 UX

钱包 UI 由 shadcn/ui 和 wagmi/Privy hooks 实现，保持 Outrun 视觉系统，不使用第三方默认 modal 作为产品界面。

钱包列表的目标顺序固定为：

1. 当前浏览器通过 EIP-6963 发现的 MetaMask、OKX Wallet、Coinbase Wallet 和其他已安装 EVM 钱包。
2. WalletConnect。
3. 创建或恢复 Privy embedded wallet。

同一钱包按 provider UUID/RDNS 去重。发现具体钱包后不再显示笼统的 “Injected Wallet”。连接必须由用户动作触发；页面加载只允许恢复已授权会话，禁止自动弹窗、自动请求账户或自动签名。

> **实现状态**：发现组与 WalletConnect 行未实现——登录面只有 X / Google / MetaMask 三行（`components/global/wallet-selector-dialog.tsx` 的 `rows`），EIP-6963 发现收窄为 MetaMask 单钱包（同文件 `useMetamaskProvider`）。多钱包发现组未接线；连接面固定为上述三行。

所有写操作通过统一交易中心执行器（`useTxCenter`）流转，内部状态固定为：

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

用户侧交易反馈采用轻量化承载，不设独立重型交易中心面板：实时进度与回执落在各写流程弹窗（`TxConfirmDialog` / `TxProgressDialog` / `TxSuccessDialog`），历史与在途回看内嵌在账户弹窗（`AccountDialog` 的「最近交易」，按钱包地址隔离持久化至多 20 条已完成记录，展示操作语义、链名、三态结果、解码错误与区块浏览器链接），有在途交易时顶栏账户按钮显示在途计数并在下拉菜单的账户项显示信号徽章。

每笔交易在签名前显示目标链、活动账户、目标合约、函数语义、输入、最小输出、费用、gas 支付方和授权变化，并按执行账户进入对应 simulation 路径。

直接 EOA 合约写入走 `runDirect`：不调用 viem `simulateContract`（免审阅的简单直调）——点击直进钱包确认弹框，不做站内模拟；必败交易由钱包自身预检拦截（确认框内警告或拒发），强签后链上 revert 的代价为微量测试网 gas（站内进度/错误 UI 不存在，模拟结果无站内消费方）。外部钱包（非 embedded）的非 direct 写走 EIP-5792 `wallet_sendCalls`（`lib/web3/tx-executor.ts` 的 `runCalls`）：先 `wallet_getCapabilities` 探测 atomic 支持，方法缺失或无 `calls` 时落 `wallet-unsupported`。Kernel（embedded）写入使用第 6.3 节定义的完整 Type-4 pipeline：`simulateType4` 用 viem 原生 `call()` 携带相同 `authorizationList`（viem 2.58 把该字段转发到 `eth_call` 并规范化 r/s；空列表不传，EIP-7702 不接受空列表）；首次 delegation 先签 authorization，再模拟 EOA 地址上的 Kernel batch，最后签署并广播相同交易；已 delegated 账户按普通 type-2 模拟、不携带 authorizationList。任何 simulation 失败都禁止发送，并将解析后的 ABI custom error 或基础设施错误显示在交易中心。

跨链操作在源链确认后保持 Message pending，直到目标链事件确认。拿到源链交易 hash 不等于跨链完成。站内的到账判据（`lazyInboundNonce` + `inboundPayloadHash` 双读数）与状态承载见 `components/design-system/contracts/global.md` §48。动作弹窗在源链回执后收尾为 Confirmed；跨链消息的 pending 状态由 journal 与跨链状态弹窗承载（§48）。TxCenter 的 `destination-confirmed` 在非终态（Confirming/Submitted）推进到 Confirmed，在已 Confirmed 时只记录到账标志，在失败终态忽略；当前没有生产派发点。

## 8. 合约并行开发与 ABI 冻结

前端只依赖领域 ViewModel（`lib/data/domain.ts`），读数经 onchain adapter 进入；合约仓独立演进。

前端 ABI 从固定合约 commit 导出 release candidate：

```text
contracts/abi/<abiVersion>/*.json
contracts/abi/<abiVersion>/manifest.json
```

`<abiVersion>` 由 `scripts/deployment-schema.mjs` 的 `CURRENT_ABI_VERSION` 决定（取值随该常量，本节不重复登记）；`contracts/abi/` 保留历史发布目录，当前 `CURRENT_ABI_VERSION` 与 `deployments/<env>/*.json` 的 `abiVersion` 指向本次真实三链部署使用的版本。发布目录写入后不可变：语义变化开新目录，不原地覆盖；非当前目录可在 deployments 换代后移除，回滚走 git 历史；`ABI_VERSIONS` 登记可解析的版本名。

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

主网发布前将 ABI 冻结为 `v1`。发布目录写入后不可变；前端引用 manifest 登记的版本目录，禁止原地覆盖；回滚到树内不存在的目录走 git 历史。

## 9. 链上数据架构

数据按用途分成两条路径。取数纪律：每个数值只有一个权威来源与统一取数入口；同一数值不允许以读数与推导双路径并行维护。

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

发现页排序列表与首页跨链聚合基数的主读取路径是 OutrunBackend 维护的 Postgres 排名表：`verse_totals` 存 verse 级全链聚合值，`verse_metrics` 只存逐链排序键与卡片数值，两者都是链上读数的派生索引，可由 backfill 从链上重建、不持有独立口径，冲突以链上/子图为准。生产前端部署在 Vercel，Dapp 不直接连接 Postgres：Next.js 服务端 repository（`lib/data/metrics-repository.ts`）通过仅服务端可读的 `OUTRUN_METRICS_API_URL`、`OUTRUN_METRICS_API_TOKEN`、`BACKEND_CF_ACCESS_CLIENT_ID` 和 `BACKEND_CF_ACCESS_CLIENT_SECRET` 调用 OutrunBackend 只读 Metrics API；上游请求携带 `Authorization: Bearer` 与 `CF-Access-Client-Id` / `CF-Access-Client-Secret`。API 以只读数据库角色读取 `verse_metrics`、`verse_totals`、`sync_state`、`service_heartbeat`，返回受限原始排名行、`prices`（8 位十进制字符串）与 `rankedAssets`；Dapp 用 `CURSOR_SECRET` 签名并在请求中提交已验签的 `position.seg` 边界。Vercel 生产环境不得配置 `DATABASE_URL`；本地测试和自托管回退才可使用只读本地/测试连接。Dapp 服务端保留 10 s 页缓存、last-good 页缓存和请求去重，subgraph 只承担关键词搜索（≤1000 行窗口）、卡片展示字段补齐与降级档。降级阶梯为 `metrics API → graph（仅关键词搜索）→ live → none`：live 完整分页使用子图原生时间戳键 `createtime`/`endtime`/`unlocktime` 的 O(1) `(field, id)` keyset 游标，派生排序含全链 `participants` 在 <1000 行窗口内两阶段轻量排序并按页补卡，live 游标采用会话粘滞避免翻页中途跨引擎切换导致顺序漂移，刷新首页恢复 API 档；命中 1000 行上限时服务端重定向规范 URL 至 `createtime`、在游标内持久化 `cap` 标记并由排序下拉框禁用派生项。API 模式把 `NOT_READY`、`unpriced-asset` 与 `INVALID_REQUEST` 视为已应答（释放半开探针）；`TIMEOUT`/`BUSY` 计入连续超时（3 次开熔断，`BUSY` 释放半开探针）；`UNAVAILABLE`/网络失败/`UNAUTHORIZED`/schema 失败首次即开 30 s 熔断，冷却后放行恰好一个探针；熔断半开时绕过缓存的 `NOT_READY`。Metrics API 进程使用集中式只读池（`max: 6`、`statement_timeout` 5 s 兜底、`connectionTimeoutMillis` 3 s、`max_in_flight: 12`、每请求 8 s 截止且语句预算 `min(5000, remaining)`）并执行回填完成与 worker 心跳闸门；回填未完成或心跳陈旧时 API 返回 `NOT_READY`（503），Dapp 在 30 s gate TTL 内静默进入 Graph/live 降级并清空首页缓存。Dapp 的游标始终由 `CURSOR_SECRET` 签名（API 与 fallback 同一套）；API 只接收已验签边界并返回原始行，不签发游标。API 客户端超时 10 s、`redirect:'error'`，Access 头必须成对配置。各档静默降级（不显示用户可见横幅，结构化日志记 `{source, reason, ageMs}`），判定与配置口径以代码读取点为准（`lib/data/metrics-repository.ts` 的 `OUTRUN_METRICS_MODE`/`OUTRUN_METRICS_API_URL`/`METRICS_STALE_MS`、`lib/data/recompute.ts` 的 `OUTRUN_RECOMPUTE_URL`/`RECOMPUTE_TOKEN`）。写后刷新通过 `OUTRUN_RECOMPUTE_URL`、`RECOMPUTE_TOKEN` 和 Cloudflare Access 服务令牌调用 OutrunBackend 重算端点，默认只允许本地/自托管回环地址，Vercel 生产不得硬编码 `http://127.0.0.1:4176/recompute`。浏览器只查询当前用户必须实时读取的数据，页面同时读取 Graph `_meta.block.number` 和 RPC 最新安全块，subgraph 索引落后时同样静默降级；余额、授权、账户代码和交易最终结果始终以 RPC 为准。本地/测试/自托管保留 `OUTRUN_METRICS_MODE=db/auto` 直连 Postgres 适配器；生产 API 模式还需配置 `CURSOR_SECRET` 并移除生产 `DATABASE_URL`，远程 recompute 与 candle 读取仍是生产切换的剩余门禁。

### 9.3 Airdrop API（唯一获准的非链上业务数据源）

Season 1 空投资格、链锁、Solana 绑定与 Voucher 授权由独立 Airdrop API 提供，它是本仓唯一获准的非链上业务数据源；§9.2 的只读 Metrics API 只承载链上读数的派生索引。浏览器不得直接访问 Airdrop API，也不得持有其 Bearer token：`/airdrop` 客户端只请求同仓 Next.js 服务端路由 `/api/airdrop/*`，服务端路由从仅服务端可读的 `AIRDROP_API_URL`、`AIRDROP_API_TOKEN`、`AIRDROP_APP_DOMAIN`、`AIRDROP_ENVIRONMENT`（必填且必须等于当前部署环境；测试网=`testnet`）、`BACKEND_CF_ACCESS_CLIENT_ID` 和 `BACKEND_CF_ACCESS_CLIENT_SECRET` 读取配置，附加 `Authorization: Bearer` 与 `CF-Access-Client-Id` / `CF-Access-Client-Secret` 调用 Airdrop API，再按严格运行时 schema 校验响应后返回。生产 Airdrop API VPS 只监听回环地址，由本机 `cloudflared` 通过 Cloudflare Tunnel + Access 暴露给 Vercel 服务端；浏览器不得获得 Access 或 Bearer token。服务端不透传上游 URL、token、堆栈或内部错误细节，只透传稳定的错误码与 requestId；`/airdrop` 的领取链清单只来自 `GET /api/airdrop/config` 返回的 `claimChains`，不复制地址、启用状态或读取全局链选择器。公开资格查询不返回 `bound`、绑定地址或 Voucher；EVM 钱包签 `AirdropAccountLookup` 后调用 `/api/airdrop/accounts/vouchers`，Phantom 签固定文本后调用 `/api/airdrop/solana/lookup`。Vercel 生产设置 `AIRDROP_TRUST_CLOUDFLARE=false`，并在 Staging 用真实请求头核验后配置准确的 `AIRDROP_TRUSTED_PROXY_HOPS`（初始候选 1），以可信代理链解析客户端地址再转发给 Airdrop API；若部署层改用 Cloudflare 前置 Vercel，再单独启用 `AIRDROP_TRUST_CLOUDFLARE=true` 并重新验收。所有代理路由按可信客户端地址共享限流桶，全局额度按 `airdrop:global:read` 与 `airdrop:global:write` 分离，公开读流量不能耗尽写请求额度；生产必须配置 Upstash Redis，跨 Vercel 实例计数，Redis 不可用时写路由和私有查询返回 503。链上成功一律以钱包 provider 的交易回执、`MerkleClaimed`/`VoucherClaimed` 事件和 `claimed`/`usedVoucher` 回读为准，随后上报 txHash 并以 Airdrop API 返回的 finalized 状态更新为已领取。领取交易由当前 EOA 直接调用 GenesisCreditDistributor，不启用 EIP-7702 智能账户流程。

### 9.4 Token-logo 上传中转（R2）

创建页 `/memeverse/launch` 的 logo 裁剪输出经同仓服务端路由 `POST /api/upload/logo` 写入 Cloudflare R2，返回的 HTTPS URL 作为注册 `uri` 随交易上链（合约只校验 `uri` 非空且 ≤512 字节，不限制前缀，`https://` URL 合法）。服务端从仅服务端可读的 `R2_ACCOUNT_ID`、`R2_ACCESS_KEY_ID`、`R2_SECRET_ACCESS_KEY`、`R2_BUCKET_NAME`、`R2_PUBLIC_BASE_URL`（可选 `R2_ENDPOINT`）读取配置，用 `aws4fetch` 以 AWS SigV4 签名 R2 的 S3 PutObject 调用；对象键按内容哈希（`token-logos/<sha256>.<ext>`）寻址，相同字节不重复写入。路由先按字节上限（2 MiB）截断读取请求体，再按 magic bytes 校验图片类型（PNG/JPEG/WebP，拒绝 SVG 与其他），然后存储；缺失 R2 配置、存储上游错误或共享限流后端不可用时一律 fail-closed（503/502），浏览器拿到失败态并提供重试。R2 PUT 以 8 秒总截止时间 + 最多 1 次重试（内容寻址键幂等）封顶上游等待，浏览器上传 15 秒超时同样落入失败态并可重试。返回 URL 经 `logoUriOk` 二次校验（HTTPS、无凭据、≤512 字节）才会进入注册载荷；裁剪确认后、成功的 `uri` 落地前 Launch 保持禁用（上传中与失败态）。上传写入按可信客户端地址共享限流桶（`LOGO_UPLOAD_*`），复用 `/airdrop` 同一套信任代理与 Redis 后端，写路由在 Redis 不可用时返回 503。R2 域名不在 CSP `img-src` 白名单中：本轮只把 URL 写入链上 `uri`，不在 verse/发现/持仓页渲染该图（渲染面另立需求），因此 `img-src` 保持不变。

### 9.5 推荐短码映射与 R2 灾备（经 OutrunBackend Referral API）

推荐页 `/referral` 与 `VerseShare` 支持 8 位 Crockford Base32 永久随机短码（`^[0-9A-HJKMNP-TV-Z]{8}$`，与 `0x` EVM 地址空间正交，每地址一码永久绑定），分享链接只承载短码、不出现钱包地址。浏览器不直连 Postgres 或上游服务，只请求同仓服务端路由：`GET/POST /api/referral/code` 与 `GET /api/referral/resolve/[code]`；服务端路由从仅服务端可读的 `REFERRAL_API_URL`、`REFERRAL_API_TOKEN`、`REFERRAL_APP_DOMAIN`、`BACKEND_CF_ACCESS_CLIENT_ID` 和 `BACKEND_CF_ACCESS_CLIENT_SECRET` 读取配置，经 Cloudflare Tunnel + Access 调用 OutrunBackend 回环服务（`127.0.0.1:4178`，`/v1/referral/*`），跨仓线协议固定在 `contracts/outrun-backend/referral-api.json`。建码需钱包签署零 Gas EIP-712 `CreateReferralCode`（`domain: { name: 'OutrunReferral', version: '1', chainId }`，完整签名载荷落库并随 OutrunBackend 每日 R2 快照离线自证归属）；写路由复用可信代理与 Upstash Redis 限流并在 Redis 不可用时 fail-closed 返回 503；解析路由使用进程内正缓存（不缓存 404）并对 200 返回 `Cache-Control: public, max-age=3600`。未建码时 `/referral` 以「生成短链接」主行动替代链接井，`VerseShare` 不附带 `ref`；上游未配置时推荐链接面板不渲染；`/ref/<CODE>` 落地页验证短码存在后重定向至本地化首页 `?ref=<CODE>`，由 `ReferralUrlCapture` 异步解析并按 first-touch 写入 `localStorage`。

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
- `vault-stake`：锁定期 Verse 的收益库质押与委托批次（`VAULT_VERSE_ID`/`VAULT_STAKER_KEY` 门控，独立 seed 脚本 `script/seed-integration-vault-verse.sh`）。
- `metrics-repository`：真实 Postgres 上的指标仓储读写（`DATABASE_URL_TEST` 门控，与链无关）。

Kernel `execute` batch 编排、delegation 替换与撤销、principal / payer 一致性与 Swap 路径不在 fork 套件里，由 `tests/unit/web3` 的接口级单测覆盖。

没有自动化的真实测试网套件：上链实证人工执行并登记在 `docs/page-briefs/source-map.md` 对账区。fork 套件在 ABI、chain、账户、Privy、external wallet、EIP-7702、Kernel、交易、subgraph 或 `deployments/` 变更以及发布候选上必跑一次，普通样式 PR 不跑；命令见 AGENTS.md §9。

## 12. 持续集成、部署与环境

GitHub Actions 是唯一 CI。所有 PR 必须通过：

- 依赖锁文件一致性与已知漏洞检查。
- TypeScript 类型检查（TS 7 `tsc`）、lint（typescript-eslint，类型信息来自 `@typescript/typescript6`）、格式和生产构建。
- 单元与组件测试。
- Playwright 桌面/移动与中文/英文。
- ABI/manifest schema、SHA256、地址和 codehash 校验。

运行时和包管理器绑定是机器可执行契约：根目录 `.node-version` 必须为 `26.15.1`；`pnpm-workspace.yaml` 必须包含根 package 与 `vendor/typescript-bridge` 并固定 `@typescript/old: npm:typescript@6.0.3` override；前端 `package.json` 必须包含 `engines.node: "26.x"`、`engines.pnpm: "12.30.1"` 和 `packageManager: "pnpm@12.30.1"`。本地、GitHub Actions 与自托管 VPS 使用 `.node-version` 的精确 `26.15.1` 和 pnpm `12.30.1`，在构建前运行 `node scripts/check-runtime.mjs --strict`、`pnpm --version` 与 `pnpm install --frozen-lockfile`。Vercel 项目使用平台支持的 `26.x`、pnpm `12.30.1` 与 `pnpm install --frozen-lockfile`，记录实际 `process.version`；平台默认安装不满足时以 `node scripts/bootstrap-pnpm.mjs` 作为 Install Command。生产前端由 Vercel 从受保护主分支构建；自托管迁移目标执行同一份 `pnpm build`，通过 Nginx/Caddy 反向代理到 `pnpm start`，应用、构建产物与运行进程使用同一 commit、Node patch、pnpm 版本和 lockfile hash。

格式门禁固定使用 Prettier `3.10.3` 和仓库根目录 `.prettierrc.json`，命令为 `pnpm exec prettier --check .`；不得以缺少 `format:check` script 或只运行 ESLint 代替格式检查。

涉及 ABI、chain、account、Privy、external wallet、EIP-7702、Kernel、交易或 subgraph 的变更增加 Anvil fork 套件，必跑一次，触发清单与命令见 AGENTS.md §9；真实测试网实证人工执行并登记在 `docs/page-briefs/source-map.md` 对账区。

机器闸门为 `.githooks` + GitHub Actions 双轨。`.githooks` 已入库（`git config core.hooksPath .githooks` 挂载）：pre-commit 对 staged blob 跑 prettier 与 eslint（staged-blob 语义，`--no-verify` 绕过后须补跑全量）；pre-push 跑全仓 typecheck 与 vitest 全量（vitest 内含全部契约门禁 checker，清单见 `tests/unit/contract-gates.test.ts`）；pre-push 先按推送区间做两项检查（`scripts/push-range-checks.sh`）：命中 `lib/web3/`、`contracts/abi/`、`deployments/`、`subgraph/`、`tests/integration/`、`pnpm-lock.yaml` 时打印 AGENTS.md §9 的命令，并在终端交互下要求确认（无终端时只提醒不拦截）；命中依赖面（lockfile、`pnpm-workspace.yaml`、审计登记册、闸脚本）时先跑生产依赖审计闸，闸失败即中止推送（需要 npm audit 端点，故只在相关时跑）。CI 现状为上列契约的先导子集：typecheck、lint、format、vitest、冻结清单完整性、ABI manifest 校验（`scripts/check-abi-manifest.mjs`）、子图 matchstick 套件（`pnpm test:subgraph`）、生产依赖审计闸（`scripts/check-dependency-audit.mjs`，登记册 `docs/security/accepted-advisories.json`，口径见 `docs/engineering/dependency-audit.md`）与 §14 的 CSP nonce 证明（独立 job `csp-nonce`：`pnpm build` → `next start` 预览 → `scripts/check-csp-policy.mjs` 自证加三判据，Chromium 经 Playwright 安装；构建失败同样使该 job 失败；构建之后复跑 `scripts/check-architecture-compliance.mjs`——客户端 bundle 泄漏闸依赖构建产物，`gates` job 的 vitest 先于构建、在那里恒为 deferred，只在这个 job 有实效）已接线；Playwright e2e 套件走本地 `pnpm test:e2e`，未进 CI。

环境划分固定为：

| 环境                    | 网络             | 用途                                                                                     |
| ----------------------- | ---------------- | ---------------------------------------------------------------------------------------- |
| Preview                 | 测试网           | Vercel PR Preview：视觉、交互和基础 smoke；Deployment Protection，只使用测试网密钥；OUTRUN_ENVIRONMENT=testnet，Privy 保持启用（OAuth 允许 origin 登记到测试网 App 白名单） |
| Staging                 | 三条测试网       | Vercel Staging：稳定域名 `testnet.<domain>`，OUTRUN_ENVIRONMENT=testnet；真实测试网合约、Privy、Kernel、Graph、Airdrop API 全链路 |
| Production              | 三条主网         | Vercel Production：受保护主分支构建，apex 域名，OUTRUN_ENVIRONMENT=mainnet；主网三链全部通过写就绪认证前不产出 mainnet 清单、构建 fail-closed |
| Self-hosted migration   | 按环境           | 可选 Cloudflare + Dapp VPS（Nginx/Caddy → `next start`），与 Vercel 使用同一构建和环境契约 |

生产部署只从受保护主分支产生。Preview 使用 Vercel PR Preview，Staging 使用 Vercel Staging 和稳定的 staging 域名，两者只连接测试网 Airdrop API、只读 Metrics API 和测试网基础设施，不得持有生产 Airdrop API token、生产 Cloudflare Access 服务令牌或生产数据库凭据。生产环境变量、域名、钱包配置、后端 URL 和 Access 服务令牌与 Preview、Staging 完全隔离。

Vercel 服务端是 Airdrop API、只读 Metrics API 和写后重算端点的唯一调用方。三个后端入口都通过 Cloudflare Tunnel 暴露，并由 Cloudflare Access 服务令牌和各自的应用级 token 双重鉴权；Airdrop API 与 Metrics API 使用 `Authorization: Bearer`，recompute 使用 `x-recompute-token`。浏览器永远拿不到这些 token。Vercel 生产环境不得配置 `DATABASE_URL`，发现页指标只能经 `OUTRUN_METRICS_API_URL` 调用 OutrunBackend Metrics API 获取。后端 VPS 不开放 80/443 等公网入站端口，Airdrop API 继续绑定回环地址，Signer Service 仅允许 Airdrop API 通过私有网络和 mTLS 访问。

Vercel 使用平台支持的 Node.js `26.x`，构建证据记录实际 `process.version`；pnpm 固定 `12.30.1` 并执行 frozen install，平台默认安装不满足时使用 `node scripts/bootstrap-pnpm.mjs` 作为 Install Command。由于 §14 的每请求 CSP nonce 强制所有页面动态渲染，Vercel 会为每个 HTML 请求执行函数，不能使用 ISR、PPR、静态 HTML 或 CDN 整页缓存；动态函数的用量和费用必须纳入上线预算。Preview 与 Staging 同样接受动态渲染，不开启生产 Sentry DSN，Preview 无法设置固定 `APP_ORIGIN` 时不得把 CSP 上报发到生产域名。

生产与 Staging 的稳定域名必须把 `APP_ORIGIN` 设为对外正式 origin，CSP 上报地址与同源过滤只使用该值；`SENTRY_ENVIRONMENT` 标记转发 CSP 报告的环境为 `preview`、`staging` 或 `production`。Vercel 生产响应必须验证不暴露 `X-Middleware-Rewrite`；自托管 VPS 由 Nginx/Caddy 剥离该头。

每个生产部署记录应用 commit、依赖锁文件 hash、ABI 版本、部署 manifest hash、Node/pnpm 版本和构建产物摘要。前端故障通过 Vercel 回滚到最近匹配的上一版部署；自托管 VPS 保留上一版构建产物或容器镜像用于回滚。回滚目标必须匹配当前链上代理和 Kernel codehash；没有匹配构建时，应用进入只读维护模式并停止所有写操作。

自托管迁移目标继续使用同一份 `pnpm build` 产物和 `pnpm start` 进程，Node 固定 `26.15.1`、pnpm 固定 `12.30.1`，由 Nginx/Caddy 提供 TLS 和反向代理。迁移只改变部署平台和边缘层，不修改页面代码、CSP 生成逻辑、环境变量名称或后端 API 契约。

## 13. 监控与运维信号

> **实现状态**：已接线（`@sentry/nextjs` 11.28.0）。服务端入口 `instrumentation.ts`；浏览器 `instrumentation-client.ts` 在空闲时或错误边界上报时按需初始化，启动前暂存最多 20 条异常和未处理拒绝，成功后回放。初始化失败保留队列 2s 后重试一次，仍失败就释放监听；未配置 DSN 时不安装队列、不加载浏览器 SDK、不发任何数据。DSN 读取以服务端 `SENTRY_DSN` 优先、`NEXT_PUBLIC_SENTRY_DSN` 兜底：`NEXT_PUBLIC_*` 在构建期被内联进两份 bundle、不在部署平台的进程环境里，换值必须重建；非 public 名是运行时配置，换 DSN 不需要重建。出口只有一个：`lib/monitoring/sanitize-event.ts` 按白名单重建事件，SDK 层同时关掉全部 `dataCollection` 采集（cookie、请求头、请求体、URL 查询参数、局部变量、源码上下文等逐项关闭）并把 integrations 收敛到按名保留的错误捕获必需项（浏览器 7 项、服务端 6 项，SDK 以后新增的默认项默认不装）。各调用点的埋点尚未落地，见下文「未落地」。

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
- Privy、Alchemy、Infura、Graph、Vercel、Cloudflare 和后端 VPS 用量达到 70% 预警、90% 高优先级告警。
- Kernel implementation、Memeverse/OutStake 代理实现、peer、暂停和 rate-limit 配置发生未登记变化时立即告警。

Sentry 中的钱包地址不发送：出口清洗把 `0x` 地址、交易哈希与签名替换为占位符，比哈希化更严。只有用户主动复制或进入区块浏览器时展示完整地址。Session Replay 默认关闭且未安装。

CSP 违规报告走同源中转：浏览器的 `report-to` / `report-uri` 指向本站 `/csp-report`，服务端把每个 URL 剥到只剩路径（查询串与 fragment 全部丢弃，覆盖 Privy OAuth 回跳参数与检索词），只保留违规指令、行列号与有界片段，再转发到项目的 security 端点。没有 DSN 时该路由接受后丢弃。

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
- 所有写操作先 simulation；免审阅的简单直调（直接 EOA 写）例外——不做站内 eth_call，失败面=钱包自身预检与链上 revert；外部 EOA 无 Kernel 路径时走 EIP-5792 `wallet_sendCalls`（由钱包自身能力探测决定，失败落 `wallet-unsupported`）。Kernel 路径按第 6.3 节标准 Type-4 pipeline 执行，禁止脱离 session batch 模拟 Router。账户、链、EOA nonce、authorization、报价、callData 或 deployment manifest 变化时重新准备；签名后任一交易字段变化必须废弃签名。
- Approval 默认使用精确额度；只有用户明确选择时才允许无限授权，并提供撤销入口。
- 内容安全策略（Content Security Policy，CSP）使用 Next.js App Router 的每请求 nonce 模式。Next.js 16 `proxy.ts` 必须用 Web Crypto 为每次请求生成独立高熵 nonce，将同一 nonce 写入 request 的 `x-nonce`、request CSP header 和 response CSP header；`script-src` 固定包含 `'self'`、`'nonce-<request-value>'`、`'strict-dynamic'` 与已登记的 Cloudflare challenge origin，生产环境禁止 `'unsafe-inline'`/`'unsafe-eval'`。Next.js 从 request CSP 自动为 framework/page scripts 附 nonce；站点代码不输出内联脚本，目前没有读取 `x-nonce` 的消费方。Nonce 页面全部动态渲染，明确放弃静态优化、ISR、PPR 和默认 Edge CDN 页面缓存；这一安全取舍不得在实现阶段改回静态模式或 SRI。
- `style-src` 的取值固定为 `'self' 'unsafe-inline'`、不带 nonce：`'unsafe-inline'` 与 nonce/hash 在同一条 style source list 里不能并存，而十余处 React `style` 内联值与 base-ui Positioner 的定位变量都落在 nonce 管不到的属性面，属性面只能由 `'unsafe-inline'` 放行；元素面的内联 `<style>`（如 `components/design-system/font-preload.tsx` 的 CJK `@font-face`、`react-easy-crop` 在创建页裁切弹窗里的运行时注入）要放行就得给 nonce，而响应头因此出现第二个 nonce，与本节「response CSP 中恰有一个 nonce」的判据冲突。拆 `style-src-elem`/`style-src-attr` 能保住属性面，但要付老引擎回落账：不支持这两条指令的引擎回落到 `style-src`，写严则属性样式全丢、写宽则对它们等于没收紧，收益只剩元素面。nonce 只在 `proxy.ts` 组装的 `script-src` 上，`csp-origins.json` 的 `noncePolicy.directive` 是登记字段、不驱动运行时。该取值的任何变化须同轮改本句与 `tests/unit/csp-registry.test.ts` 的取值锁；变化若引入 nonce，还要同轮改该文件的 nonce 计数断言与 `scripts/check-csp-policy.mjs` 判据 2。
- CSP 的 origin 注册表是 `docs/security/csp-origins.json`，`directives` **只承载三组**被 `proxy.ts` 消费的共享静态基础设施指令：`frame-src`/`child-src` 允许 `auth.privy.io`、WalletConnect verify 域名和 Cloudflare challenge；`connect-src` 允许 Privy auth/RPC、WalletConnect relay/explorer、`'self'`。环境相关 origin 不在该 JSON 内：`proxy.ts` 从活动 public manifest 追加浏览器读通道 RPC origin（`browserRpc`）以及清单显式声明的公开 graph origin（`browserGraphOrigins`，仅 public Studio 查询 URL；gateway endpoint 永不交给浏览器）；`tests/unit/csp-registry.test.ts` 锁注册表组 + 活动清单派生 origin 的合成结果与「无表外 RPC/graph origin」。注册表的 `runtimeOrigins` 只登记运行时来源，不参与 `directives` 生成：监控项目的 ingest origin 在请求时从 DSN 解析并追加进 `connect-src`（`tests/unit/csp-registry.test.ts` 锁响应侧），CSP 上报指向本站 `/csp-report`。其余指令（`default-src`/`script-src`/`style-src`/`img-src`/`font-src`/`object-src`/`base-uri`/`form-action`/`frame-ancestors`/`report-to`/`report-uri`）以 `proxy.ts` 为唯一所有者，禁止在 JSON 里另写一份（两份取值曾出现 `font-src` 不一致且 JSON 侧从不生效）。服务端 RPC 和带凭据的 Graph endpoint 不交给浏览器。Portfolio 仅转发上述 Studio 域名的公开查询路径用于 CDP 发现；其余地址传 `null`，沿用浏览器公共 RPC 扫描；其他分析域名默认不加入，启用前必须先在该文件登记 origin 并重新审查。`default-src` 固定为 `'self'`：兜住 header 未点名的取数指令（manifest、media、prefetch 等），未列指令默认同源而非不受约束；当前每个有消费面的指令都已显式列出，它不改变现状，`worker-src` 仍回落到显式的 `child-src`。`worker-src`/`manifest-src` 未下发，首个 Worker/manifest 消费面落地时再补；补齐前不得在 JSON 里保留这两项造成"已配置"的错觉。`proxy.ts` 所有的指令取值（`script-src` 的 nonce 以占位符归一，上报地址取无部署变量时 `http://localhost` 请求的源）与三组注册表指令在响应侧的 token 序列都由 `tests/unit/csp-registry.test.ts` 锁定，上报组的两个响应头同轮锁定，取值变化须同轮改该测试。JSON 的 `noncePolicy`/`version`/`runtimeOrigins` 为登记性字段：`noncePolicy.minimumEncodedLength` 是 nonce 形状下界的单一来源、由 `check-csp-policy.mjs` 消费，其余字段仅登记不设运行时消费，`version` 作收缩版本标记与 `docs/page-briefs/source-map.md` 的 sha256 登记呼应。禁止未登记的 bare `*` 或任意第三方脚本源。CI 必须对两次独立 production 请求证明 nonce 形状有效且互不相同、response CSP 中恰有一个 nonce，并用 Playwright 证明每个可执行 `<script>` 的 DOM `nonce` 与该响应一致；只校验 JSON、只发 `Content-Security-Policy-Report-Only` 或复用 nonce 均失败。
- 响应头隔离由 `next.config.ts` 的 `headers()` 统一声明，`tests/unit/response-headers.test.ts` 锁值：`X-Frame-Options: DENY` 配 `frame-ancestors 'none'`，`Cross-Origin-Opener-Policy: same-origin-allow-popups` 阻断 opener 引用（XS-Leaks 与跨窗导航）。`Cross-Origin-Resource-Policy: same-origin` 拒绝其他源的 no-cors 资源加载（存在性探测、热链字体与图片）：全站资源只被同源消费，导航不受该头约束，故不设路径例外；出现跨源消费方时，仅为对应路径在 `/(.*)` 规则之后追加取值不同的规则（同键后者覆盖）。COOP **不得改为 `same-origin`**：Coinbase Wallet SDK 读该头，取值恰为 `same-origin` 时拒绝工作；`same-origin-allow-popups` 保留站内钱包 popup。取值经真 MetaMask 13.60.0 实测：账户连接、`outrun_account` cookie 与单个 Privy iframe 均不受影响。框架自身发出的两个响应头去向固定：`X-Powered-By` 由顶层 `poweredByHeader: false` 关闭（Next 在渲染出口写入，`headers()` 规则先应用、覆盖会被后写盖掉，故不设头规则）；`X-Middleware-Rewrite` 是 `proxy.ts` 调 `NextResponse.rewrite` 的传输头，自托管服务端会原样下发、应用层没有删除通道（头规则在中间件之前应用，proxy 内删除会让路由退化成 `x-middleware-refresh` 空响应），属已知残留。生产 Vercel 响应必须验证不暴露该头；自托管 VPS 由 Nginx/Caddy 反向代理剥离。两种部署都把它纳入上线验收，不得为此改动 rewrite 结构。
- 前端不得根据 `tx.origin`、URL 地址或客户端参数推断链上权限。

## 15. 模块完成标准

模块只有同时满足以下条件才可上线：

- 对应页面通过设计验收，桌面和移动无布局重叠或文本溢出。
- 中文和英文内容完整。
- 只使用真实测试网/主网数据；生产路径除 `/airdrop` 的 Airdrop API 审核快照外只用链上读数，不使用预置演示数据。
- 正常、Loading…、Empty、Error、暂停、错误网络和拒签状态完整。
- 写操作包含正确执行上下文的 Type-4 simulation、交易审阅、明确 authorization/transaction 签名阶段和最终结果。
- ABI、地址、codehash 和起始块来自冻结 manifest。
- 单元、组件、Playwright、Anvil fork 和适用的真实测试网人工实证通过。
- 页面没有占位文案、未实现按钮或隐藏的核心功能。

生产模块按以下边界独立交付：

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
| ABI 或链上实现漂移                    | 代理实现、runtime codehash、ABI hash 与 manifest 不一致             | 构建校验或运行时完整性告警                          | 立即关闭受影响写操作并进入只读；发布匹配的新 manifest 与前端                                 |
| Graph 索引延迟或查询中断              | 安全块落后超过 120 秒或查询错误率超过 1%                            | `_meta.block.number` 差值、Graph 错误率             | 静默降级（聚合历史数据稍旧，无用户可见状态）；余额、授权和交易结果改用 RPC，禁止用陈旧索引判定交易成功 |
| 跨链消息长时间未完成                  | 源链已确认但目标链事件超过协议预期窗口                              | message age、源/目标链事件差异                      | 保留 Message pending，提供源链 hash 与消息标识；禁止重复发起同一业务动作                     |
| Kernel/Privy/SDK 出现高危漏洞         | 官方安全公告、独立审查发现或依赖漏洞扫描命中                        | 安全订阅、CI advisory                                | 关闭全部相关写操作，维持只读；固定修复版本、重新审查并要求 implementation 不匹配的 delegation 显式替换         |

## 17. 成本基线

价格以官方页面为准，不含链上 gas、税费和超额用量。

| 组件                     |                                        基线成本 |
| ------------------------ | ----------------------------------------------: |
| Vercel 前端              | Pro 套餐 + 动态函数、带宽和日志用量；以当期官网为准 |
| Cloudflare               | Free 档 $0；后端 Tunnel/Access 与 WAF/限流升级按套餐计 |
| 自托管迁移目标 Dapp VPS  | 可选。2 vCPU / 4 GB / 40 GB SSD；按供应商报价    |
| Privy                    | 0 至 499 MAU 为 $0；500 至 2,499 MAU 为 $299/月 |
| Alchemy                  |                               30M CU/月免费档起 |
| Infura                   |                          免费档作为 fallback 起 |
| The Graph Studio/Network |                         100,000 查询/月免费档起 |
| GitHub Actions           |            公共仓免费；私有仓按 GitHub 账户额度 |

基线平台成本为 Vercel 前端、Cloudflare 后端入口以及 Airdrop API、Signer Service、Metrics VPS 和托管 Postgres 等后端资源；Type-4 交易由用户支付 gas，Privy、RPC、Graph 和 CI 超额费用按实际流量增加。

## 18. 版本与维护证据

版本取值不在这里复述：运行时由 `.node-version` 与 `packageManager` 锁定（`check:runtime --strict`），依赖由 `package.json` 锁定（精确 pin 由架构闸校验），ABI 由 `deployments/<env>/*.json` 的 `abiVersion` 锁定。本节只记「取值从哪来」和「哪些不是版本号」。

- **运行时**：Node.js 26 Lithium LTS（Linux x64 tarball 有固定 SHA256，见 [release index](https://nodejs.org/dist/index.json)）；Node 26 不再随 Node 分发 Corepack（[distribution policy](https://github.com/nodejs/node/blob/main/doc/contributing/distribution.md)），工具链改为固定 pnpm 本身（[releases](https://github.com/pnpm/pnpm/releases)），版本自管与 lockfile 记录见 §3/§12。
- **框架与库**：Next.js、React、TypeScript、Tailwind、shadcn/@base-ui、cn、TanStack Query、Zod、wagmi、viem、Privy —— 各取官方 release 或 npm 页。双编译器桥的形态（`typescript` 经 `link:` 指向 `vendor/typescript-bridge`，`bin/tsc` 调 TS 7 CLI，API 转发 `@typescript/typescript6@6.0.2`，`@typescript/old` 由 workspace override 钉住）写在 §3；viem 因 Privy peer 范围的原因也在 §3。
- **工具链**：ESLint/typescript-eslint、Prettier、Vitest/vite/jsdom/Testing Library、Playwright/axe、Graph CLI、Foundry —— 各自 release/npm 页；Foundry 与 Memeverse/OutStake CI 同版本。
- **本地 skill（不在 package.json，必须在此钉住）**：`frontend-design` 无版本号、按 SHA256 固定；`impeccable 4.1.2`；`web-design-guidelines 1.0.0`、`vercel-react-best-practices 1.0.0`。文件名与目录以 `.agents/skills/` 为准。
- **外部规范依据**：Next.js App Router nonce CSP 与动态渲染代价、[`useTypeScriptCli`](https://nextjs.org/docs/app/api-reference/config/next-config-js/useTypeScriptCli)、Node.js/pnpm、Privy/WalletConnect CSP、[ZeroDev Kernel V3.3](https://github.com/zerodevapp/kernel/tree/v3.3)（逐链证据见 `docs/architecture/kernel-v3.3-evidence.md`）。
- **无版本号的托管服务**：Alchemy、Infura、Vercel、Cloudflare、VPS 供应商、GitHub Actions —— 价格与配额以官网为准。
- **Node 26 兼容性核验**：各依赖 `engines` 均接受 Node 26——Next `>=20.9.0`、typescript7 `>=16.20.0`、ESLint `^20.19.0 || ^22.13.0 || >=24`、vite `^20.19.0 || >=22.12.0`、Vitest `^22.12.0 || ^24.0.0 || >=26.0.0`、Playwright `>=20`、graph-cli `>=20.18.1`。本机已跑 frozen install、typecheck、lint、format、test、production build。

证据分级：以上取自官方 release、npm、源码仓或服务官方文档，不把无法版本化核验的社区讨论当作共识。框架分层、逐链基础设施映射、Type-4 simulation 边界与交付门属架构判断；月成本只代表当前公开价格，发布前按实际用量复核。

## 19. 本地真相源

前端实现以以下本地仓库为产品和合约真相源：

- Memeverse：`/home/azkrale/Web3Project/Memeverse`。
- OutStake：`/home/azkrale/Web3Project/OutStake`。
- 用户产品文档：`/home/azkrale/Web3Project/OutrunBook`。
- 各仓基线 commit、spec 锚点与 ABI 冻结来源：以 `docs/page-briefs/source-map.md` §1/§2 为准。
- ZeroDev Kernel：外部依赖固定到 `v3.3` tag commit `cd697c7e21715d015e0643af22310a99aa17433b`，证据与逐链复核命令见 `docs/architecture/kernel-v3.3-evidence.md`。

账户 session 的规范事实来自 Memeverse `docs/spec/swap/swap-flow.md`、`docs/spec/swap/swap-integration.md`、`docs/spec/swap/permit2.md`、`docs/spec/swap/yt-flash-swap.md` 和 `src/swap/MemeverseUniswapHookUpgradeable.sol`。合约仓基线变化时，必须同步更新 `docs/page-briefs/source-map.md`、ABI manifest 和相关测试证据。
