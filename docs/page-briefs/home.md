# Brief：`/`（产品落地页）

- surfaces.json ID：surface.home
- 依据：architecture §2；source.outrunbook.vision、source.outrunbook.ecosystem-business-model:5-8、source.outrunbook.ecosystem-playbooks:7-11、source.outrunbook.ecosystem-audience、source.outrunbook.reference-faq（uAsset 锚定）；source map §5.3
- 产品事实层：product-intent.md surface.home
- 实现：`components/home/home-page.tsx`（RSC）

## 1. 用户任务

- 目标用户：**陌生访客**（首次到达，无钱包也可完整浏览）；回访用户经导航直达内页（仅桌面：`.marketing-nav` ≥1024 可见；移动端首页不设导航，只保留发现入口——首页是访客层页面，其余导航项都是用户层入口）
- 用户任务：①3 秒明白这是什么（Hero 定位）②判断可信度（证据带指标）③看懂三引擎机制（引擎卡+机制入门段）④看懂生命周期（教育段）⑤进入产品（CTA）
- 完成定义：点击 CTA 进入 `/memeverse/explore` 或外跳文档
- 最重要的一个决策：**要不要进产品**（Hero 主 CTA 与收尾 CTA 双出口；CTA 落发现页创世视图=有意漏斗）

## 2. 核心组件

| 组件 | 职责 | 实现锚点 |
|---|---|---|
| SiteFooter | 品牌字标+一句话陈述；Protocol 组（发现页链接、#engines、#lifecycle 锚点）；Resources 组（OutrunBook 文档、GitHub 外链）；Legal 组（`/terms`、`/privacy`、`/risk` 法律文档链接）；社交位（仅 GitHub 真链；X/Discord/Telegram 官方账号未确定，未确定前不上线）；© 2026+tagline | `home-page.tsx` SiteFooter |
| Hero 定位区 | 标题（lead+accent 两段式，accent 多行折行渲染、句号单独着色）+副文案+主 CTA（→`/memeverse/explore`） | `.home-hero` |
| 证据带（proof band） | 3 个数字：协议内 uAsset 供给（TVL=各链各 uAsset totalSupply×当前美元价求和，含钱包余额；当前缺两项：池内 memecoin/POL 库存、国库非 uAsset 白名单资产；$ 缩写格式）、已部署经济体数（派生索引 `COUNT(DISTINCT verse_id)`，Graph 回退）、累计参与地址数（各链 ProtocolStats distinct 计数相加）；`data-numeric` 数字语义 | `.home-proof-band`；实现锚点分槽：TVL=`formatMarketCap`、已部署经济体数=原值、参与人数=`formatCount` |
| 引擎卡带（#engines） | 三引擎卡（title/description/note 三层：断言句+好处+机制注脚）；公平发射口径=供应全部在池内、无池外份额、三种参与同一套规则、未达标全额退款 | `.home-engine-strip`/`.home-engine` |
| 机制入门段 | 营销文案分层（note=提炼钩子、desc=好处背后的 why）；POL 与权益注解（glosses） | `MechanismPrimer`（`mechanism-primer.tsx`） |
| 生命周期教育段（#lifecycle） | 四阶段教育叙事+术语注解（复用机制段 POL/权益 gloss） | `VerseLifecycle`（`verse-lifecycle.tsx`、`term-gloss.tsx`） |
| 收尾 CTA 区 | 主 CTA（→`/memeverse/explore`）+ 文档 CTA（→OutrunBook GitHub 外链） | `.home-final-cta` |

桌面/移动由 `home-*` 布局类响应式承载；密度=低（落地页下限档）。

## 3. 数据依赖

| 数据 | 当前来源 | 生产来源 | 降级行为 |
|---|---|---|---|
| uAsset 供给 / 经济体数 / 参与地址 | `getHomeMetrics()`（`lib/data/site-data.ts`：供给=逐链 uAsset totalSupply×价；经济体数=派生索引 COUNT(DISTINCT verse_id)（Graph 回退）；参与地址=Graph ProtocolStats 逐链聚合，RSC） | 同左 | 供给：任一链不可读，或非零供给腿缺美元价→null（不做部分和）；经济体数：派生索引可用即出数，索引不可用时回退 Graph、回退中任一链不可读或截断→null（不做部分计数）；参与地址：可读链相加，全部链不可读才为 null。为 null 时渲染 `copy.discovery.unavailable` 文字（「暂无数据 / Not available」）；不阻塞首屏 |

渲染边界：整页 RSC；主 CTA 为 `NavCta`（Client 岛：链接 + 导航 pending 态，无链上数据交互），文档 CTA 为 `<a>`；OutrunShell 导航内含全局钱包按钮（Client 岛）。

## 4. URL 状态

无查询参数；锚点 `#engines`、`#lifecycle`（页内导航）；en canonical `/`（proxy 内部 rewrite 到 /en/**），zh `/zh`；裸 `/en/**` 由 proxy 307 收敛。

## 5. 文案键（components/global/copy.ts `home.*`，双语；术语引 glossary.md）

`titleLead`/`titleAccent`/`sub`/`primaryCta`；`kpiBand.{label,tvl,memecoins,users}`；`enginesTitle`/`enginesSub`/`engines[]`（title/description/note）；`mechanism.*`（note/desc 分层+pol/rights）；`lifecycle.*`；`finalTitle`/`finalBody`/`docsCta`；footer 组（`footerStatement`/`footerProtocolLabel`/`footerResourcesLabel`/`footerTagline`/`footerSocialLabel`）。

## 6. 全状态标注（页面级全局状态与业务边界状态）

| 状态 | 标注 | 说明 |
|---|---|---|
| state.wallet.disconnected Disconnected | rendered-here | 默认态：页面完全可读，导航连接按钮引导 |
| state.wallet.connecting Connecting | delegated-to-global-surface | 钱包选择器（surface.wallet-selector） |
| state.wallet.wrong-network Wrong network | N/A（本页无写操作） | — |
| state.account.connected-eoa、state.account.enabling、state.account.delegated、state.transaction.authorizing | N/A（无写操作） | — |
| 交易签名至终态（见状态矩阵） | N/A（无交易；交易状态证据链接=surface.transaction-center 交易中心） | — |
| state.data.loading Loading… | rendered-here | 仅站内导航空窗：主 CTA 原地转圈 +「正在加载」（`NavCta`，polite，新路由提交即自动完成）；本页自身内容无 loading 边界，整页 RSC 阻塞直出 |
| state.data.empty Empty | rendered-here | 指标零值照常显示（0 也是真实状态） |
| state.data.error Error | rendered-here | RSC 抛错→`app/error.tsx` 边界重试；指标腿故障不进 state.data.error（`getHomeMetrics` 内 catch→null，静默降级为不可读文案，无带内重试 / aria-live） |
| state.protocol.paused/state.protocol.undeployed | N/A | — |
| state.data.index-lag Index lag >120s | N/A（静默降级，无用户可见面——§9/§24） | — |
| state.transaction.rejected User rejected | N/A（无签名） | — |

## 7. 可点击主流程

- 访客读 Hero → 证据带 → 引擎卡 → 机制段 → 生命周期段 → 收尾 CTA
- 出口：主 CTA → `/memeverse/explore`；文档 CTA → OutrunBook；页脚 → 发现页/锚点/外链
- 主 CTA 点击后进入导航 pending 态（`NavCta`：转圈 +「正在加载」+ `aria-busy`），新路由提交即回静息；登记见 docs/design-system/components.md「导航 CTA pending 态」
- 本页纯落地页，无写操作

## 8. 错误恢复

- 指标取数故障：不可读腿渲染「暂无数据 / Not available」文字，无骨架、无带内重试（KPI 三腿在 `getHomeMetrics` 内 catch 为 null，不抛错）；路由级抛错由 `app/error.tsx` 边界重试；不影响 Hero/引擎卡/教育段渲染
- 社交外链仅 GitHub（真实仓库地址）；X/Discord/Telegram 官方账号未确定，未确定前不渲染图标，避免把访客送到平台首页

## 9. 视觉证据

- DESIGN.md 四轴；tokens.css 语义类（`home-*` 布局类登记于 docs/design-system/components.md）；指标数字 tabular-nums、零 glow；hero 禁模板化「大数字+渐变」（hero 是论点：首屏传达双模块闭环）

## 10. 数据场景

- `normal`：证据带三数有值；`zero-balance`：冷启动全零；`rpc-fail`：不可读腿渲染「暂无数据」；`index-lag`：静默（数据稍旧，无可见状态）
- 数据经 `getHomeMetrics()` 组装（Graph 逐链聚合 ProtocolStats）；场景 ID 引 场景清单
