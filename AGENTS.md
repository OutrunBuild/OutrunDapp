# AGENTS.md — Outrun DApp

面向在本仓库工作的任何 AI Agent（v0 / Cursor / Claude Code / Codex 等）。本文件只做红线与路由，细则一律指向对应文档。

## 0. 读前路由

| 你要做什么                                                                            | 先读                                                             |
| ------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| 动手改任何东西之前                                                                    | §1 红线                                                          |
| 改页面/组件/样式/文案                                                                 | §1.4 视觉红线，阅读顺序见 §5.1，平台能力检索见 §5.2，登记见 §8.2 |
| 涉及 URL、locale、目录归桶                                                            | §2 项目底盘                                                      |
| 涉及钱包连接、签名、换链                                                              | §2.3 钱包双轨                                                    |
| 机制公式、样本数值，或任何产品行为/窗口期/开放性/规则的为什么（调试与答疑中出现也算） | §3 产品真源，再走 §4 任务工作流                                  |
| 挑选要加载的 Skill                                                                    | §5 Skill 路由                                                    |
| 写代码、动性能                                                                        | §6 代码规范                                                      |
| 交付前自查                                                                            | §7 质量门                                                        |
| 开分支、提 PR、登记新产物                                                             | §8 协作                                                          |
| 跨链 send、部署重启                                                                   | §9 运维备忘                                                      |

## 1. 红线

违反任何一条即返工；多数红线有自动化闸门兜底（括号内标注）。钱包执行面的品牌分支禁令同属红线，正文见 §2.3。

### 1.1 基线与版本 pin

默认分支 `main`，`pnpm@11.24.0`，Node `24.x`。版本 pin 以 `scripts/check-architecture-compliance.mjs` 为准，禁 caret/range。

### 1.2 数据边界

单一数据源：链上（RPC + 各链 subgraph）。**只有链上一个构建，不存在第二数据源、构建开关或数据快照**。

- `lib/data/site-data.ts` 是页面与领域组件的服务端取数入口（转出 `onchain-source` 的读取与 `types/view-models/domain` 的类型）；客户端组件只经 `lib/data` 的在册面取数（`'use server'` action 模块与 client-safe 纯模块），在册名单以 `eslint.config.mjs` 的 allowlist 为唯一正文。禁止组件直接连 RPC/subgraph，禁止再引入第二数据源。浏览器侧的在册通道是本条的例外——读的仍是链上，不构成第二数据源：钱包 provider 读写与 `lib/web3/browser-rpc.ts` 端点表的读见 §2.3；Portfolio CDP 发现的子图提示查询（浏览器直查、RPC 验证后才渲染）见 `components/design-system/component-contract.md`。
- **派生索引例外**：独立后端仓库 `OutrunBackend`（`Web3Project/` 下，与本仓平级）维护的 `verse_metrics`（每链一行：本链量与本链排序键）与 `verse_totals`（每 verse 一行：跨链排序键与聚合卡片值）是链上读数的派生索引——可由 `backfill` 从链上重建、不持有独立口径、冲突以链上/子图为准，因此不算第二数据源。站点仍只经 `site-data.ts` 读取；两表只存链上读数的派生量（排序键、卡片数值与身份/状态标志），名称/图片/搜索字段不进库。
- 组件不自造领域数值：数值口径从产品真源取（§3），读数来自链上；缺字段一律 null，禁止用 0 或近似值顶替。null 槽位有两种合法呈现，都不显示数字：整槽不渲染（默认），或保留槽位并显示 unavailable 占位（`copy.discovery.unavailable`，只用于需要保持结构的读数位——经济体卡信号区与首页 KPI 带，登记见 `component-contract.md` 经济体卡行）。跨链聚合槽（全链筹集、参与人数、市值、供应量 `omni_supply`）为**可读链部分和**：任一链读失败跳过该链、显示已有链汇总，禁止因缺链整槽 null（db 路径回退 `size_uasset`/Σ`local_holders` 同口径；`omni_supply` 同规则，只在零可读供应时才保留库内旧值）。零可读链时：live 路径该槽为 null（按上述两种呈现之一），db 路径显示库内上一份值。「累计募集」排序口径=全链 Σ(normal+leverage)×uAsset 美元价。代码注释所称「口径裁定 F-007」即本条口径，`F-008`（`omni_supply` 的运行时写者是结构车道，聚合口径已被本条吸收）同属前一轮裁定编号，与审查 findings 的 `F-00x` 是两个编号空间、互不相指。
- 展示逻辑按真实读数设计：测试用 `tests/support/verse.ts` 这类显式样本工厂构造行，不再有全局样本快照。

### 1.3 生产命名

- 生产类型/函数/字段禁 `mock/sample/prototype` 前缀。类型如 `Verse`、`Asset`；函数与字段如 `getSnapshot`、`displayAccount`、`usdPrice`、`confirm`。
- 旧名只许留别名过渡，移除条件写在别名块注释里。
- onchain 读的共享实现模块只放 `lib/`，禁止放 `components/`：服务端 `lib/data/onchain-source.ts`，浏览器侧执行读 `lib/web3/execution-reads.ts` 与端点表 `lib/web3/browser-rpc.ts`（§2.3）；组件经在册通道调用读客户端不算实现落位。类型放 `lib/data/{types,view-models,domain}.ts`，同样禁止放 `components/`。

### 1.4 视觉唯一源

`components/design-system/tokens.css`。只用 token 与语义类，裸 `#hex` / 原始调色板类 / `space-*` 由 `pnpm check:design` 拦截；缺语义先扩 token，禁拿近似色顶上。

- 硬约束唯一正文 = `docs/design-system/README.md` §3（十条，含品红三层管辖），此处不复制条文、防漂移。
- 实施细则（shadcn base 原语 `render`、CSS 命名、复用顺序）见 `agent-workflow.md` §2；`gap` 不用 `space-*`、`data-stage` 阶段色等组件规则见 `components.md` §7/§8。
- 触及品牌方向、色板、字体、密度 = 停手请用户决定，Agent 不得自行执行；定下的规则直接写进 `DESIGN.md` 与对应契约文档。

### 1.5 生成物不直改

只改输入、跑脚本重出产物，禁手工编辑：

- 中文字体子集：改 `copy.ts` 中文文案后跑 `pnpm build:cjk-font`，再过 `pnpm check:cjk-font`。
- 设计冻结清单：改监视树后先跑 `node scripts/write-design-artifact-manifest.mjs` 重生成，再过 `pnpm check:freeze`。清单文件 `docs/design/final-artifacts.sha256` 只验不改。
- 依赖哈希：改 `pnpm-lock.yaml` 后跑 `node scripts/write-file-hash.mjs --input pnpm-lock.yaml --output docs/page-briefs/pnpm-lock.sha256 --replace`（守卫拒绝不带 `--replace` 的覆盖），再过 `pnpm check:lock-hash`。

### 1.6 双编译器桥

`typescript` 包 = `vendor/typescript-bridge`（bin/tsc 走 TS 7.0.2 CLI，require 转发 TS 6.0.2 API）。不要直接改桥、不要用 `typescript` 的程序 API 写 TS7 语法；tsconfig 禁 TS7 废弃选项（`baseUrl`、`target: es5` 等）。双编译器分歧以 CLI（`pnpm exec tsc`）为准。

### 1.7 destructive-git 与密钥（安全闸，不要绕过）

`.harness/policy.json` 是全局 destructive-git 守护的激活标记；`.claude/settings.json` 另有一层 deny 清单。两层都禁止 `git checkout` / `git restore` / `git stash*` / `git clean` / `git push` / 破坏性 `git reset`。

密钥读取按文件分级：

- **禁读 `.env` 本体**：不列举、不搜索、不打印，任何理由都不例外。
- **`.env.local` 与 `.env.example` 可读**，用途限于核对配置是否存在、值与格式是否匹配当前代码；读取后不得在回复、日志或提交里回显密钥类变量的值（连接串、私钥、API key、deploy key），只报「已设置 / 未设置」。
- 需要驱动外部服务做只读核对（例如查询已部署子图的 `_meta`）时，从 `.env.local` 取端点变量值直接用于请求，输出里省略 URL 中的凭证段与 subgraph id。

其余行为约束：

- 回退单个文件不要用 `git checkout -- <file>`：它会连同**会话前的未提交改动**一起丢弃。改用精准 Edit 反向修改，或先问用户。
- 确实需要回滚时，由用户执行；Agent 不得自行绕过钩子（换写法、写脚本、改配置都算绕过）。
- 钩子不可用时（构建失败等）会 fail-open 放行，但规则不变。

### 1.8 文档现行态

文档只写现行状态与其 why，不写随时可能过期的内容：不设决策日志（`decision-log`），决策的 why 直接写进它所属的正式文档，日志名与指向它的引用只许出现在本文件与两个闸脚本里；不写沿革叙事与日期——两者 `pnpm check:design-docs` 全仓拦截；别处已维护的清单只给指针、不抄副本。细则见 `docs/design-system/README.md` 的「变更规则」。

## 2. 项目底盘

Next.js 16 App Router · React 19 · Tailwind v4 · shadcn（`base` 原语，非 radix，用 `render` 不用 `asChild`）· `pnpm`。路由 `app/[locale]/…`，`locale ∈ en | zh`，默认 `en`。

### 2.1 URL 与 locale 口径（做 URL 前必读）

- locale 前缀：en 无前缀（`proxy.ts` 内部 rewrite 到 `/en/**`），zh 带 `/zh` 前缀；外部直连 `/en/**` 由 `proxy.ts` 307 收敛到无前缀地址（x-locale 防伪造守卫，非兼容跳转）。
- 语言切换走 `components/global/routes.ts` 的 `localePath`，勿手拼 `/${locale}`。
- memeverse 详情页 URL 用数字段 `/memeverse/<verseId 数字>`（= 链上 uint256 verseId 口径）；创建页 = `/memeverse/launch`、发现页 = `/memeverse/explore`。

### 2.2 目录分桶

按域分桶；`ui/`、`design-system/` 为通用层：

- `components/verse/`：memeverse 详情页/交易台/POL·池·赎回弹窗群
- `components/home/` · `components/discovery/` · `components/create/` · `components/portfolio/` · `components/referral/`：对应同名页面
- `components/faucet/`：水龙头领取与兑换
- `components/global/`：跨页共享件（shell/wallet/copy/routes/signal-ui 等）

### 2.3 钱包双轨（MetaMask 与 Privy）

两种连接方式、一条执行面；业务代码不得按钱包品牌分支（红线级）：

- 一切客户端写只走 `getActiveEip1193Provider()`；链上 RPC 读走该 provider，或走在册的浏览器只读端点表 `lib/web3/browser-rpc.ts`（端点表承钱包无关的显示级读与在册的回执读，个人显示值也走它、地址只作读参数；不经它发交易；通道细则见 `lib/web3/README.md`）。直调 spec 之外的写入按连接轨道分派（`lib/web3/write-route.ts` 的 `walletKind`），type-4/7702 主动能力闸未接线（实现状态见 `docs/architecture.md` §6.2），禁止写品牌 if。
- 连接、持久化、登出竞态、换链、无 App ID 退化的机制与约束见 `lib/web3/README.md`。

## 3. 产品真源

产品功能逻辑的真相源是三个邻居仓库（冻结 commit 与逐文件登记见 `docs/page-briefs/source-map.md`）：

- **Memeverse**（`/home/azkrale/Web3Project/Memeverse`）— 合约机制 spec：创世/POLend 杠杆、四池、治理。例：杠杆创世债务额度=利息÷利率、利率一次性非年化（`src/polend/POLendUpgradeable.sol`、`src/polend/interfaces/IPOLend.sol`）
- **OutStake**（`/home/azkrale/Web3Project/OutStake`）— 合约机制 spec：PSM、USR 储蓄、Router、仓位
- **OutrunBook**（`/home/azkrale/Web3Project/OutrunBook`）— 产品叙事真相源：面向用户的解释、数值量级示例（例 `memeverse/polend.md`：5 倍放大锚点、损失上限=利息、无清算、失败全额退）

冲突规则：产品叙事以 OutrunBook 为准、机制以合约 spec 为准；冲突登记 `source-map.md` 对账区，Agent 不裁决。

工作方式：页面/交互需要机制公式或样本数值时，**先查真源**（spec 定公式、OutrunBook 定解释与量级），再把读数接进 `lib/data/onchain-source.ts`（走 §1.2 单一数据源）。

不要以「数据不可得」为由禁用功能或留空；只有链上读不到的字段才降级为「null 不渲染」槽位（文案红线见 §5.1）。

## 4. 任务工作流

真源层级 = 三仓库 + 用户当次指定的参照物（如旧 demo）；`docs/page-briefs/*` 是派生登记，不是真源，与其上来源冲突时按上来源做、事后改 brief 登记口径。

**真源三步与矛盾纪律**

产品行为/窗口期/开放性/规则问题（"能不能、什么时候、对谁开放、怎么变化"——调试与答疑中出现也算）的结论必须走真源三步，每一步引用都带 `文件:行`：

1. **OutrunBook**（`~/Web3Project/OutrunBook/memeverse/`）：叙事、窗口期、用户侧解释
2. **Memeverse 合约校验代码**：规则是否被合约强制执行的唯一依据——指函数入场处的阶段/权限检查语句（例：`MemeverseLaunchImpl.sol` 里 `preorder()` 执行前的 `require` 阶段检查），不是泛指某个文件
3. **本仓登记**：`docs/page-briefs/glossary.md`、`docs/page-briefs/*`

三步都找不到答案，才允许回答「规格未定义」。在此之上，四条纪律违反任意一条即返工：

- 读数只回答「是什么」。**禁止从数据观察反推产品许可**——"链上出现了"不等于"规则允许"
- 读数与规格冲突时，默认读数错。唯一合法动作是换源重读（换工具、换独立第二源对照）；禁止生成解释性叙事（"用户加仓了""被稀释了"这类故事都算）
- 引用规格前必须重开原文核对，记忆不作为引用依据
- 关键数字双源对照后才进结论；数据转述必须程序解码（`cast call "...(uint256,uint256,bool)"` 带签名调用、或 python 精确计算），禁止从原始字节手切、禁止心算单位换算

If the docs and the existing code disagree, follow the existing code, bring the doc in line with it in the same change, and list every mismatch you fixed in your final reply.

### 4.1 任务分级

- **存量修正**（已有页面/组件/文案的 bug、换算、费率遗漏：无新 token、无新组件、无新页面）：走轻量路——一行假设 + 1–2 个来源引用 + 降级说明，不做三态台账，不读全套设计系统，只读命中的契约小节与文案键。改到中文文案的，另触发 §1.5 字体子集重切。
  - 查来源的停止条件：同一公式最多查两个来源（一个机制来源 + 一个数据通路来源），两个一致就动手；互相矛盾才继续查。
  - 升级条件：两个来源矛盾 → AskUserQuestion 或全量台账；涉及新组件/新 token/新页面结构 → 直接走全量流程。
- **新页面 / 新功能**：沿用全量流程（§4.2）。

### 4.2 细节台账（新功能写第一行代码前产出）

每个字段/数值/文案/交互分支标三态之一（标题必须用中文全称，禁用单字母简写）：

- **真源**：三仓库或本仓架构有原文 → 引用到 文件:行；界面术语与 OutrunBook 用词一致
- **示例值**：真源只给了算法和口径、没给具体数 → 先拿旧 demo 或随手写的值顶上让页面跑起来；参照物（旧 demo 等）的数值只能当示例值，禁止当真源引用；链上有真读数就换真数，链上没这字段的不编数、直接不渲染那一槽
- **待拍板**：真源与参照物都没答案 → 列成清单问用户，**待拍板项未拍板不写对应代码**（用户明说「直接做」除外）

参照物必须逐屏截图逐字段核对，不接受一次性文字摘要。交付前逐项复核台账：抽查真源原文、确认示例值与降级处理在位、确认待拍板项已拍板。「不猜」的可检验形式 = 每个细节都可追溯到三态之一；出现无出处又无降级处理的细节即违约。

## 5. Skill 路由

Skill 列表进上下文时只带名称与路径，正文按需延迟加载：开工先按任务路由显式加载一次对应 Skill；无对应 Skill 不得编造名称；同一 Skill 已加载不再重复加载。任务首条回复写明已加载的 Skill 名。本节只登记项目级 Skill（`.agents/skills/`）；全局/插件 Skill 不逐个登记，调用时仍受本文件红线约束。新增/移除项目级 Skill 必须同步更新本节，否则视为未接入。

### 5.1 设计与文案

任何涉及页面、组件、样式、文案的改动，阅读顺序：

1. 先读 `docs/design-system/README.md`（入口、真相源层级、十条硬约束）。
2. 按任务读同目录 `foundations.md` / `components.md` / `patterns.md` / `copy-and-i18n.md`。
3. 交付前按 `docs/design-system/agent-workflow.md` 验证。

真相源链 = `DESIGN.md`（视觉定稿）→ `components/design-system/tokens.css`（唯一 token 源）→ `components/design-system/*.md`（契约）。文案红线：「以链上读值为准」类解释文案全站禁用（`copy-and-i18n.md` §2）。

Skill 路由：

- `outrun-design-system`（仓库版，UI 任务默认入口）：路由到 `docs/design-system/README.md` 真相源层级与十条硬约束
- `frontend-design`（外部视觉）：全新页面/品牌视觉方向/大改版才用；与仓库设计系统冲突时以本仓 `DESIGN.md` 为准
- `tailwind-design-system`（Token 实现）：Tailwind v4 `@theme` 写法、语义 token 分层、响应式与暗色模式
- `impeccable`（质量评审）：§7.3 品质闸的评审口径；新页面/大改动（§7.3 分级）交付前跑 `critique` 全量，存量小改动按其维度自查；`optimize` 覆盖 UI 性能诊断
- `logo-design`（品牌标）：仅 logo 专项任务用，产出多版决策材料不是终稿
- `universal-imagegen`（位图资产）：照片/插画/banner/mockup 等位图的生成与改图；确定性图标/图表优先 SVG/CSS
- `web-design-guidelines` / `writing-guidelines`（外部评审口径）：跑评审前用 WebFetch 拉最新规则再对文件逐条核对

### 5.2 Web 平台、性能与链交互

- `modern-web-guidance`（Web 平台能力检索）：写 HTML/CSS/客户端 JS 前先查（dialog/popover、表格、表单/autofill/IME、暗色模式、anchor positioning、container queries、view transitions、滚动动画、无障碍、CWV、sanitize、passkeys、日期时区等），后端/数据层/基础设施/工具链不查；用 `pnpx modern-web-guidance@latest search "<2–5 词英文>"` → `retrieve "<id>"`，复合需求拆成多次 search，查询不带框架名与业务名；guide 为 vanilla HTML/CSS/JS，按 Next/React 适配，冲突时本仓设计系统、token 与组件契约（`render` 非 `asChild`）优先；默认 Baseline widely available，非 Baseline 特性必须按 guide 做 fallback（用户另有浏览器支持策略除外）；仅宽泛的存量现代化才跑 `legacy-scan`（具体功能改动不跑）；需联网，权限只放行 `pnpx modern-web-guidance@latest *`（或 `npx -y modern-web-guidance@latest *`），不放行裸 `npx *`/`pnpx *`，离线卡住用 `npx --offline` 重试；四步工作流与交付末尾的 `### Modern Web Guidance` 披露见 SKILL.md。
- `vercel-react-best-practices`（React/Next 性能）：请求瀑布（`async-*`）、包体积、服务端性能、客户端取数、重渲染；点击链路 RPC 问题默认先调它
- `viem-integration`（链交互）：viem/wagmi/钱包/provider 读写、交易发送；读 `references/` 下对应主题；skill 为通用教学材料（示例走服务端私钥签名、推荐自装 wagmi），仓库执行面以 §2.3 与 `lib/web3/README.md` 为准
- `vercel-optimize`（线上归因）：必须先有 Vercel 生产指标与确定性门控才可动手，不做全仓 grep 式优化
- `vercel-react-view-transitions`（视图转场）：路由/列表/弹窗状态变化的原生转场；说不清传达什么空间关系就不加

### 5.3 部署与验证

- `deploy-to-vercel`（部署）：默认 preview 非 production；按 linked/unlinked × git remote 有无 × CLI 认证状态选方法
- `vercel-cli-with-tokens`（Token 部署）：无 `vercel login` 时用 `VERCEL_TOKEN` 环境变量驱动 CLI，禁止 `--token` 明文传参；其找 token 步骤含读 `.env`，本仓按 §1.7 只走「环境已有」或「问用户」两条路
- `agent-browser`（浏览器验证）：交互验证与各状态截图自查走 `agent-browser skills get core` 取最新工作流，不按过期 stub 自行发挥；站点是链上实时数据，没有像素基线，`pnpm test:e2e` 只做测试网冒烟与 axe（§7.2）
- `systematic-debugging`（故障排查）：任何技术问题先走四阶段（根因→模式→假设→实现），3 次修不好停手质疑架构

### 5.4 明确不用的

- `vercel-composition-patterns`（组件组合）：重构布尔属性泛滥的组件库 API 时才用，日常页面任务不调

## 6. 代码规范

完整细则已拆出：代码风格与注释纪律见 `docs/engineering/code-style.md`，性能纪律见 `docs/engineering/performance.md`。红线速览：

- 风格规则以抽象 Good/Bad 示例自证，不引用仓库现有代码当正反例。
- `any` 默认禁止（唯一豁免 viem 适配层 `lib/web3/viem-rpc-port.ts`）；`try/catch` 只做错误到值的转换。
- 注释只写就地 why，不引用决议编号。
- 性能四条：刷新粒度 = 变更作用域；写后刷新 = 双层管线（禁裸 `router.refresh()`）；点击链路 RPC 预算（会话只走 `write-session.ts`，组件直连 `resolveVerseSession` 由 `check-architecture-compliance` 拦截）；数据齐了再开窗。

## 7. 质量门

### 7.1 检查分级

- 日常三件套：`tsc --noEmit`、`vitest run`、`eslint`（§7.2 表中标「日常」）。
- 交付前全量：日常 + 表中全部「交付前」命令。
- 分歧仲裁：类型以 TS 7.0.2 CLI 为准，设计以 `DESIGN.md` §2 实测值为准（`check:contrast` 差值 >0.05 即漂移 FAIL）。

### 7.2 命令清单

| 命令                                                  | 级别   | 作用                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ----------------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `pnpm dev`                                            | 开发   | dev server                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `pnpm exec tsc --noEmit`                              | 日常   | 类型检查（TS 7.0.2）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `pnpm exec vitest run`                                | 日常   | 单测                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `pnpm exec eslint`                                    | 日常   | lint                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `pnpm node scripts/check-dependency-audit.mjs`        | 交付前 | 生产依赖 audit 闸——生产链 advisory 未登记、登记过期或失效均 FAIL；登记册与口径见 `docs/engineering/dependency-audit.md`（CI 已接线）                                                                                                                                                                                                                                                                                                                                                                                                             |
| `node scripts/check-runtime.mjs --strict`             | 交付前 | Node/Corepack/pnpm 精确 pin 校验（CI 已接线）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `pnpm node scripts/check-abi-manifest.mjs`            | 交付前 | ABI 冻结 manifest 离线完整性——schema/SHA256/EIP-55/交叉一致，无外网（CI 已接线；链上 codehash 复读属发布认证，不在门内）                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `pnpm node scripts/check-architecture-compliance.mjs` | 交付前 | 版本 pin（§1.1）+ 双编译器桥（§1.6）+ 点击链路会话闸（组件只经 `write-session.ts` 解析会话，直连 `resolveVerseSession` 即 FAIL；RPC 轮次预算本身由 `check:click-path` 名册与 `tests/unit/click-path-*.test.ts` 预算测试守护）+ Privy SDK 边界闸（`@privy-io/*` 值导入只许在规则 6 的 `PRIVY_ALLOWED` 名单内，不入册、入册后不再导入 SDK 均 FAIL）+ 客户端 bundle 泄漏闸（需先 `pnpm build`，未构建时降级为 deferred 提示、不 FAIL；CI 已接线：`csp-nonce` job 在 `pnpm build` 之后复跑本脚本，泄漏闸只在那里有实效，vitest 契约门内为 deferred） |
| `pnpm check:click-path`                               | 交付前 | 点击链路预算名册闸——每个调用 `confirm.request` / `useTxConfirm` 的组件或 hook 必须在 `tests/support/click-path-registry.json` 的 covered 表指向点名它的预算测试，或在 pending 表带原因登记；新增写入口无登记、登记指向已不存在的入口或未点名该入口的测试均 FAIL（`docs/engineering/performance.md`「点击链路 RPC 预算」条；脚本测试入 vitest）                                                                                                                                                                                                   |
| `pnpm check:css-class-usage`                          | 交付前 | CSS 类消费方契约——`app/globals.css` 的每个类选择器须在产品代码（`app/`、`components/`、`lib/`）有字面消费方，或在 `tests/support/css-class-allowlist.json` 的 dynamic / external 登记并带理由；无消费方未登记、登记不再命中均 FAIL（入 vitest contract gates）                                                                                                                                                                                                                                                                                   |
| `pnpm check:idref-targets`                            | 交付前 | ARIA/标签 IDREF 目标契约——产品代码里字面 `aria-labelledby` / `aria-describedby` / `aria-controls` 等与 `htmlFor` 的每个 id 引用必须在同树解析到字面 `id`；axe 把悬空 IDREF 报为 `incomplete`（不进 `violations`，e2e 门看不到），故由静态闸兜住；`{expr}` 动态值跳过并计数，拼接表达式整体不取样（入 vitest contract gates）                                                                                                                                                                                                                     |
| `pnpm check:numeric-input`                            | 交付前 | 数值输入契约——每个带 `.numeric-input` 类的 `Input`/`input`/`output` 起始标签必须同时带 `data-numeric`（类与属性声明同样的数值排版属性，缺属性时渲染不变、漂移在浏览器里不可见）；豁免登记走 `tests/support/numeric-input-registry.json`（`exceptions` 表，每条带理由），登记缺理由或不再命中均 FAIL（入 vitest contract gates）                                                                                                                                                                                                                  |
| `pnpm check:design`                                   | 交付前 | 设计裸值扫描（hex/原始色类/space-*/transition:all）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `pnpm check:contrast`                                 | 交付前 | tokens.css 对比度闸门                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `pnpm check:freeze`                                   | 交付前 | 设计冻结清单双向对账（改监视树先跑 write-design-artifact-manifest.mjs 重生成）                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `pnpm check:lock-hash`                                | 交付前 | 锁文件锚点对账——`docs/page-briefs/pnpm-lock.sha256` 的记录值须与 `pnpm-lock.yaml` 重算的 sha256 一致；记录陈旧、路径字段不符、格式不可解析或多行均 FAIL（入 vitest contract gates；改锁文件后先重出再跑）                                                                                                                                                                                                                                                                                                                                        |
| `pnpm check:design-docs`                              | 交付前 | 登记文档闸（components.md §6 模式名重复 / 超长单行 / 叙事日期 / 决议编号引用 / 表格行单元格数≠表头 / 决策记录文件名与引用（仓库不设决策日志，`decision-log`、决策日志、决议日志字样只许出现在本文件与两个闸脚本）——叙事日期、决议编号、表格行扫全仓 md，记录文件字样扫全仓非二进制文件，均含未跟踪新文件）                                                                                                                                                                                                                                       |
| `pnpm check:comment-narrative`                        | 交付前 | 注释叙事闸——注释与测试标题里不得出现 ruling / adjudication / ruled to / overturned / 用户裁定 / user call·ask·direction / reverted by the user / complaint / 决议编号 / 带日期的会话轮次与纪律标记 / 指向本地规划稿的指针（`docs/superpowers/`、`design §N`）（出处叙事指向文件外的临时记录，必然悬空；裸决议日期与经验日期形状相同，闸不拦、靠评审；规则见 `docs/engineering/code-style.md` 注释纪律；扫全仓 ts/tsx/js/jsx/mjs/cjs/css/sh 与钩子脚本，含未跟踪新文件；零文件或零注释按 FAIL；入 vitest contract gates）                         |
| `pnpm check:cjk-font`                                 | 交付前 | 中文字体子集对账                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `pnpm check:cjk-copy`                                 | 交付前 | 组件内 CJK 字面量扫描——字典契约执行闸（copy-and-i18n.md §1）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `pnpm check:copy-punctuation`                         | 交付前 | 文案分号与直撇号扫描——语气规则执行闸（copy-and-i18n.md §2；入 vitest contract gates）                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `pnpm check:subgraph-tests`                           | 交付前 | 子图 mapping 覆盖地板（双层）——被 manifest 接线且含 handler 的 `subgraph/src` 模块必须有 matchstick 测试直接 import,且 manifest 列出的每个 `handler:` 必须被 import 该模块的套件文件（测试或 helpers.ts）点名；带理由的 pending 登记走 `subgraph/tests/coverage-pending.json`,指向未接线 handler 的 stale 行即 FAIL（入 vitest contract gates）                                                                                                                                                                                                  |
| `pnpm check:subgraph-networks`                        | 交付前 | 子图 network → chainId 双表对账——`NETWORKS` 与 `utils.ts` 分支双向一致，manifest `network:` 必须已声明（入 vitest contract gates；生成器写 manifest 前跑同一比较）                                                                                                                                                                                                                                                                                                                                                                               |
| `pnpm test:subgraph`                                  | 按需   | 子图 matchstick 套件（脚本内先做 hub 与 Base Sepolia 两次 codegen；改 `subgraph/` 后必跑；CI 已接线）                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `pnpm test:e2e`                                       | 交付前 | 测试网冒烟 + axe（需 `E2E_BASE_URL` 指向运行中的链上服务；无像素基线）                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `pnpm exec prettier --check .`                        | 交付前 | 格式检查                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `pnpm build:cjk-font`                                 | 按需   | 改 copy.ts 中文文案后必须跑，再过 `check:cjk-font`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `pnpm design:detect <file.tsx>`                       | 按需   | impeccable 设计反模式检测                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `node scripts/check-csp-policy.mjs --base-url <url>`  | 按需   | CSP nonce 三判据验收——`--base-url` 必填、无参调用 exit 2、`--self-test` 可自证；CI 已接线（`ci.yml` 的 `csp-nonce` job：production 构建 → 预览 → 自证加三判据），判据见 `docs/architecture.md` §14                                                                                                                                                                                                                                                                                                                                               |
| `pnpm build`                                          | 按需   | production 构建（verify ignoreBuildErrors 未开）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `pnpm dlx shadcn@latest add <component>`              | 按需   | workspace-root 检查会拦 dlx，加完按现有 ui/*.tsx 手工内联                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |

### 7.3 UI 截图自查与品质评审（红线）

凡触及视觉呈现的改动——组件、样式、文案、布局、间距、颜色、图标，包括自称「纯逻辑/纯拆分」但实际影响渲染的——交付前必须用 `agent-browser` 在真实浏览器把受影响的 UI 状态逐个跑到并截图，对照截图（非代码）过两道闸，**两道闸都过才允许交付**，关键帧截图随交付说明附路径：

1. **完整性——渲染正确**：布局无溢出/截断/错位/意外换行，间距与层级对齐设计系统节奏；zh/en 各看一轮；改动涉及的 loading/进行中/成功/失败/空态逐帧看到。
2. **品质——设计达标**：加载 `impeccable` skill 作评审口径，以设计师眼光过四维——**设计感与特色**（有可辨识的设计语言与记忆点，非组件库默认样式拼装）、**优雅与和谐**（间距/字号/色彩/圆角/动效节奏统一，改动局部与整页连贯）、**细节到位**（锱铢必较：像素级对齐、hover/focus/选中/禁用等相邻态完整、留白与排版讲究）、**最佳实践**（对齐 `DESIGN.md` 视觉定稿、`docs/design-system/` 契约与 impeccable 反模式清单）。评审深度按改动性质分级。**大改动**——引入或改变了布局结构、交互流程、信息层级、视觉方向任一设计决策的（含新页面）——跑 `impeccable critique` 全量；**小改动**——只在既有 token 与模式内替换取值（换色、换字体样式、调间距、改文案措辞、换图标等），不触碰上述任何结构——至少按四维逐项自查。拿不准按大改动；同屏多处小改动叠加改变整体观感的，按大改动。

- 「无法触达」不是跳过理由：先打通可达路径（模拟开关、harness、测试登录）再验证；构建/单测通过 ≠ UI 验证。
- 凭代码想象 UI = 未验证 = 返工。
- `test:e2e` 只是冒烟与 axe 门，**不替代本条**：它不判断设计品质，弹窗/瞬态/交互态也不在其中。
- 发现破相或品质缺陷先修复重截，禁止带着已知视觉问题交付；改动引发的视觉争议回退优先于解释。

执行细则（状态矩阵覆盖清单、截图留存与命名）→ `docs/design-system/agent-workflow.md` §3.2；品质评审方法与反模式清单 → `impeccable` skill。

## 8. 协作

### 8.1 分支 / 提交 / PR

- 基线：默认分支 `main`，功能分支从 `origin/main` 拉出。分支名短横线小写、不带 `/` 域前缀（如 `verse-live-probe`）。
- 提交：`type(scope): summary`，`type` 沿用仓内现有前缀（`verse` / `web3` / `data` / `pages` / `design` / `chore` / `docs` / `fix` / `feat` / `refactor` / `test` / `style` / `deployments`），不造新顶层词；scope 填域或页面。
- 用户可见改动（`feat` / `fix` / 视觉变化）随 PR 贴三视口截图 + axe 结果（§7.2 `test:e2e` 冒烟 + axe，截图走 `agent-browser`）。

### 8.2 登记义务

- 新 token：扩 `components/design-system/tokens.css`（规则见 §1.4）→ 登记 `components/design-system/token-contract.md` → 过 `check:contrast`（§7.2）。
- 新组件/页面级 class → `docs/design-system/components.md`。
- 新领域组件行为 → `components/design-system/component-contract.md`。

不登记视为未完成。

## 9. 运维备忘

### 9.1 已知坑

- **Tailwind v4 内容扫描遵循 .gitignore**：忽略 `components/` 这类源码目录会导致工具类整体不生成。`.gitignore` 只定向忽略证据二进制（如 `docs/design/v0-input/*.tar.gz`），禁止忽略含 CSS/TSX 的目录。
- **部署纪律**：`pnpm build` 与运行中的 server 不可并发（重建 `.next` 会产生新旧 chunk 混用）；重建后必须按 PID kill 旧 `next start` 再重启（禁 `pkill -f`，会自杀会话）。
- **`next start` 只读构建期的头快照**：`next.config.ts` 的 `headers()` 是构建期输入——`pnpm build` 把它编译进构建目录（默认 `.next`）的 `routes-manifest.json`，`next start` 只读这份快照、不再执行 `headers()`。对着旧构建验证 `headers()` 的改动，看到的是旧头集合，生效的修复会被误判为无效。验证响应头前先重建（并发与重启约束见上条），并确认该目录里 `BUILD_ID` 的 mtime 晚于 `next.config.ts`；`pnpm dev` 不受此限（配置文件变化会触发 dev server 重启）。

### 9.2 测试网跨链：LayerZero 官方自动投递

LayerZero 官方 DVN 已为测试网用户流量签名（确认），跨链包自动投递：send 确认后正常等待即可到账，无需任何手动 relay。旧的手动 relay 链路（`Memeverse/script/relay-lz-packet.sh`、`relay-spoke-registration.sh` 等 owner 自签脚本）与前端「一键重试」（`registration-retry.ts` server action、`RELAY_PRIVATE_KEY`）已整体删除——不要重建 owner 自签 relay 信任面；链上真出现卡包时按 LayerZero 官方渠道（LayerZeroScan）排查。**例外且不受此条约束**：跨链状态弹窗里用户自付的「重试」（`use-transfer-retry.ts` → 目标链端点 `lzReceive`）不需要私钥、不代替用户签名，执行的是用户自己钱包发起的开放调用，不构成 relay 信任面，不得按本条删除。**用户裁定：重试的手续费由用户自己付**——不得改成代付、赞助或服务端中继；主网也照此保留入口，费用在确认窗的网络费行里对用户可见。

BSC Testnet 已弃用：测试网链集合 = Arbitrum Sepolia / Base Sepolia / Ethereum Sepolia（`lib/web3/chains.ts` 的 `TESTNET_CHAIN_IDS`，注册中心 `REGISTRATION_HUB_CHAIN_ID` = Ethereum Sepolia），`deployments/97.json` 与 `subgraph/subgraph.bnb-testnet.yaml` 已移除。

仍然成立的事实：spoke 发起注册的 native-drop 预算带余量——前端 `lib/web3/registration-message.ts` 的 `REGISTRATION_VALUE_HEADROOM_*`（×1.1，按实测报价漂移下调）服务表单 drop 值；hub 收包时 fresh 重报价要求 `msg.value >= totalFee`，欠额卡包。主网前按漂移统计统一校准该倍率。

### 9.3 Anvil fork 集成套件：变更触发式节奏

`tests/integration/`（batch 形态 + Type-4 会话由 `ANVIL_URL` 门控；`metrics-repository` 的真实 Postgres 契约由 `DATABASE_URL_TEST` 门控，运行命令见其文件头）默认跳过，CI 与 pre-push 都不跑（CI 是先导子集，见 `docs/architecture.md` §12）。pre-push 会按推送区间检查 `lib/web3/`、`contracts/abi/`、`deployments/`、`subgraph/`、`tests/integration/`、`pnpm-lock.yaml` 是否有变更：命中时打印必跑命令，并在终端交互下要求确认后才继续（`scripts/push-range-checks.sh`；无终端时只提醒不拦截）。同一脚本在推送区间触及依赖面（`pnpm-lock.yaml`、`pnpm-workspace.yaml`、`docs/security/accepted-advisories.json`、`scripts/check-dependency-audit.mjs`）时先跑生产依赖审计闸（§7.2），闸失败即中止推送；该闸需要 npm audit 端点，所以只在相关时跑，CI 每次都跑。涉及 ABI、chain、account、Privy、external wallet、EIP-7702、Kernel、交易、subgraph、`deployments/` 或依赖版本（`pnpm-lock.yaml`；`docs/architecture.md` §3 要求依赖升级先过交易回归）的变更，以及发布候选，必须跑一次；普通样式 PR 不跑（无外部网络硬依赖，§11.3）。

前置：Foundry `1.8.5`（`anvil` + `cast`；type4 用 `cast wallet sign-auth`），`deployments/<chainId>.json` 存在。

```bash
anvil --fork-url https://ethereum-sepolia-rpc.publicnode.com --port 8545
bash script/seed-integration-verse.sh http://localhost:8545 11155111
TEST_CHAIN_ID=11155111 ANVIL_URL=http://localhost:8545 VERSE_ID=1000000000000000000000001 \
  pnpm exec vitest run tests/integration --no-file-parallelism
```

`TEST_CHAIN_ID` 必须显式给（type4 缺省 0 会在 warm-up 处整文件报错，整组用例失败而非静默通过）。verse 流需要一个 Genesis 且 preorder 容量非零的 verse，由 `script/seed-integration-verse.sh` 在 fork 上种出（只用 fork 专属的 impersonation 与余额注入，代币流动全部走已部署合约），`VERSE_ID` 取它的默认值 `1000000000000000000000001`。`VERSE_ID` 为空时 type4 的创世/verse 流跳过（`it.skipIf`），PSM/USR 流照跑；`batch-execution` 整文件都是 verse 流，缺 `VERSE_ID` 会在 `beforeAll` 直接报错而不是静默全跳；421614 上 verse 流同样跳过。各文件共用同一个 fork，`--no-file-parallelism` 下串行跑（并行会超时）。未设 `ANVIL_URL` 时整文件 skipped，这是 `pnpm test` 的常态，vitest 输出里显示为跳过而非失败。需要钉死链状态时在 fork 命令加 `--fork-block-number <区块号>`。

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
