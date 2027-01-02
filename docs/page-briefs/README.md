# Page Briefs — 页面规格登记

> 本目录是页面/动线规格与产品事实的登记层，记录目标行为与验收条件。真源层级：三邻居仓库（Memeverse/OutStake/OutrunBook）+ `docs/architecture.md` > 本目录；冲突时按上来源做、事后回改本目录登记。

## 行为变更

- 已有页面按承载面目录的 `spec` 与 `tabBriefs` 找到对应章节；共享流程同时核对宿主。新承载面先确认产品依据，登记归属、状态与验收条件后再实现。纯工程改动按所属架构或工程契约验证。
- 修复已有偏差时，先用独立预期复现失败，再修实现。局部行为变更先改所属规格，列出新增、改变、移除和必须保留的行为。
- 跨域或高风险变更用一份临时计划（PR 或本地 docs/plans），写明依据、影响面、待决项、步骤与验收。涉及互斥状态列转移，涉及金额列单位、精度与边界。交付时将结论归入所属规格。
- 承载面用 surface 标识，状态用 state，依据用 source。需要跨文件验证的行为在所属规格单独一行写 `### req.领域.行为`（英文小写，复合词用连字符），紧跟可观察的验收条件。对应 Vitest describe 使用同名字符串。参数和版本写在正文。
- 评审时核对预期变更的依据、负路径与保留行为。交付标明实际执行、失败、跳过及缺失的必要验证，关联浏览器证据。静态检查核对引用与套件声明。Vitest 完整运行时要求需求套件有断言且无跳过用例。按名称或标签筛选仅用于定位问题。

## 登记规则

1. **承载面清单唯一真相 = [`surfaces.json`](surfaces.json)**：12 条页面路由（`kind: route`，8 条产品路由 + 4 条法律/受限路由）+ 1 条内部工具页（`kind: internal`，/design-system）+ 1 条全局交互面（`kind: global-surface`）+ 4 条嵌入型资产动线（`kind: embedded-flow`）。URL 方案：en 无前缀（proxy.ts 内部 rewrite 到 /en/**），zh 带 /zh 前缀；外部直连 /en/** 由 proxy.ts 307 收敛（防伪造守卫）；语言切换走 `components/global/routes.ts` 的 `localePath`。
2. **状态词汇唯一真相 = [`state-catalog.md`](state-catalog.md)**：brief 不得发明状态同义词；矩阵维护全量适用性，页面特有状态标 `rendered-here` / `delegated` / `N/A(原因)`。
3. **产品事实唯一真相 = [`product-intent.md`](product-intent.md)**：产品性选择（排序键、指标集、信息优先级、动线挂载）以 `product-intent.md` 登记的现行口径为准；未定条目不得携带默认值进 brief。
4. **术语唯一真相 = [`glossary.md`](glossary.md)**：zh/en 双列；brief 文案键一律引术语表。
5. **链上事实唯一入口 = [`source-map.md`](source-map.md)**：brief 只引用表内登记的 commit+文件+章节；不写部署地址、ABI tuple、凭记忆的函数签名。
6. **唯一数据源 = 链上**：指标与 verse 页面经 `lib/data/site-data.ts` 读取，禁止引入第二数据源或样本快照。`/airdrop` 是唯一例外，仅经同仓 `/api/airdrop/*` 服务端路由读取 Airdrop API（见 [airdrop.md](airdrop.md)）。
7. **完整性**：外部锚点哈希见 [`pnpm-lock.sha256`](pnpm-lock.sha256)、[`outrunbook-hashes.txt`](outrunbook-hashes.txt)。书籍来源 ID 以 `source.outrunbook.vision` 为例，末段取相对路径（去掉 `.md`，目录分隔符换为连字符，转小写）。

外部核对只读取同级仓库的 Git 对象，基线验证文件、子模块指针与书籍摘要。候选版本取各仓本地 HEAD，变化清单合并登记项与所属规格章节的直接引用，分别报告修改与缺失。未映射项需查阅规格正文。

## 清单速览（详表见 surfaces.json）

| 类别 | 条目 |
|---|---|
| 页面路由 ×12 | `/`、`/memeverse/explore`、`/memeverse/launch`、`/memeverse/[verseId]`（单页五标签 liquidity/pol/vault/dao/claim）、`/portfolio`、`/referral`、`/faucet`、`/airdrop`、`/terms`、`/privacy`、`/risk`、`/restricted` |
| 内部工具页 ×1 | `/design-system`（不进导航，e2e 基线承载页） |
| 全局交互面 ×1 | 部署环境身份（由部署 origin 决定，无站内切换）、链选择器（钱包链切换）、钱包选择器、交易中心、跨链消息详情、全局写前合规确认门控、通知中心（当前不提供）、locale 切换 |
| 嵌入型资产动线 ×4 | surface.genesis-stake 创世质押铸 uAsset · surface.psm PSM 面值兑换 · surface.usr USR 储蓄 · surface.cdp CDP 仓位管理与债务赎回 |

## 文档地图

1. 入口：本 README → [surfaces.json](surfaces.json)（路由真相）
2. 词汇：[state-catalog.md](state-catalog.md) → [glossary.md](glossary.md)
3. 事实：[source-map.md](source-map.md)（链上事实唯一登记）→ [product-intent.md](product-intent.md)（产品事实层）
4. 规格：[brief-template.md](brief-template.md) → 页面 brief（见下表）
5. 边界与完整性：[bootstrap-contract.md](bootstrap-contract.md)
6. 交叉核对：[state-coverage-matrix.md](state-coverage-matrix.md)

## 页面 brief 一览

| surfaces.json | brief 文件 | 覆盖 |
|---|---|---|
| surface.home `/` | [home.md](home.md) | 落地页 |
| surface.discovery `/memeverse/explore` | [memeverse-discovery.md](memeverse-discovery.md) | 发现页 |
| surface.launch `/memeverse/launch` | [memeverse-create.md](memeverse-create.md) | 创建页 |
| surface.verse `/memeverse/[verseId]` | [verse-overview.md](verse-overview.md)（页）+ [verse-trade.md](verse-trade.md)（交易台+Liquidity）+ [verse-yield.md](verse-yield.md)（POL+Yield Vault）+ [verse-governance.md](verse-governance.md)（DAO） | 详情单页五标签 |
| surface.portfolio `/portfolio` | [portfolio.md](portfolio.md) | 资产组合（含跨链 BridgeDialog） |
| surface.referral `/referral` | （无独立 brief；契约=components/design-system/contracts/pages.md §32） | 推荐返佣 |
| surface.faucet `/faucet` | （无独立 brief；契约=components/design-system/contracts/pages.md §34） | 测试网水龙头 |
| surface.airdrop `/airdrop` | [airdrop.md](airdrop.md) | Season 1 测试网空投领取（EVM + Phantom Voucher） |
| surface.terms、surface.privacy、surface.risk、surface.restricted | [legal.md](legal.md) | 服务条款、隐私政策、风险披露与访问受限页 |
| surface.global | [global-interactions.md](global-interactions.md) | 全局交互面 |
| surface.genesis-stake、surface.psm、surface.usr、surface.cdp | [asset-flows.md](asset-flows.md) | 嵌入型资产动线 |

**禁止项**：OutStake 品牌页面、额外营销路由、隐式路由；导航与文案不得出现 OutStake 字样（uAsset/suToken 可见；SY/CDP/PSM/Kernel 机制词仅必要时且经术语表定稿）。
