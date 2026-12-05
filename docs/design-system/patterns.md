# 页面模式（Patterns）

> 跨页面的组合方式。所有模式都以 `OutrunShell` 为外层，页面只负责 `main` 内部内容。

## 1. 两种壳

| 壳 | 触发 | 结构 | 密度 | 模式（impeccable） |
|---|---|---|---|---|
| 营销壳 | `current="home"` | `.marketing-header`（字标 + `.marketing-nav` 四入口 ≥1024 + 链选择器/语言/钱包）→ `main.marketing-main.ax-hud-inner` | `--row-height-relaxed` 56px（首页证明带） | Persuade |
| 产品壳 | 其它 | `.product-sidebar` + `.product-canvas`（`.product-topbar` + `main.product-main`）+ `.mobile-navigation`（≤54rem 显示，五项常驻+连接后 Portfolio 第六项）；连接钱包后侧栏与底部栏都追加第 6 项 Portfolio——账户页，未连接时该页只有登录按钮，故不显示；账户菜单保留同一入口 | 默认行高 44px；`.pf-table` 收 36px | Operate |

## 2. 产品页标准骨架

```
<main.product-main>
  .page-intro                  h1 + 一句说明（≤66ch）+ 可选 aside 行动
  [阶段/视图导航]              .lifecycle-tabs（一页只用一种）
  [工具条]                     .discovery-tools：搜索 + 筛选 + 清除
  <section aria-labelledby>    SectionHeading + 内容（表格 / 卡片网格 / 面板）
  <section>…                   每个 section 一个 SectionHeading
  [空态 / 加载态 / 错误态]     见 §5
</main>
```

规则：
- 一页一个 `h1`（在 `.page-intro`），section 用 `h2`（SectionHeading），卡内用 `h3`。
- 一屏一个黄主 CTA；工具条中的按钮是 `outline`。
- 环境层（网格、扫描线、回声轨）已由壳提供，页面禁止再叠纹理或渐变背景。

## 3. 已落地的页面组合

### 3.1 Explore（`components/discovery/discovery-page.tsx` + `discovery-browser.tsx`）

`.discovery-intro` → `.lifecycle-tabs`（genesis / locked / unlocked 三档，无「全部」档、无计数）→ `.discovery-tools`（`.discovery-search` 搜索表单 + `.discovery-filters`：创世模式 Select（仅 genesis 档）/ 链 Select（单链单选）/ 排序 Select + 升降序按钮 / 有筛选时的「清除」链接）→ `.discovery-results`（`.economy-grid` 卡片，无计数头）→ 无结果 `.empty-state`；读取失败（数据梯 `source='none'`）在区块顶部渲染 error 态（`.empty-state[data-tone="danger"]` + Retry + 其余可选链链接，`role="alert"` 只包文案），不渲染「无匹配」。
- 全部筛选轴进 URL（`?stage=`、`?sort=`、`?order=`、`?chain=`、`?mode=`、`?query=`），位置轴互斥：排序列表写 `?cursor=`、关键词搜索写 `?page=`；tab 是 `<a aria-current>`，可分享、可后退。
- `aria-busy` 挂在 `.discovery-browser` 根，过渡期内不用骨架替换整页。

### 3.2 Verse 详情（`verse-page.tsx` + `participation-panel.tsx`）

`.verse-hero`（身份 + StageBadge + 计时）→ `.verse-workbench`（`.workbench-primary` 表单/面板 + `.workbench-secondary` 门槛/时间线）。
- 双门槛用两个 `ProgressMeter`，禁合并进度条。
- 参与表单遵循 component-contract §1 AmountInput（金额输入行为契约；实现=`.swap-panel__field` 内联字段 + `components/global/amount-input.ts` 纯函数）与 §7 ActionDialogShell。

### 3.3 首页（`home-page.tsx` + `mechanism-primer.tsx` + `verse-lifecycle.tsx`）

`.home-hero`（display 标题黄字重音 + 主 CTA）→ `.home-proof-band`（KPI 带）→ `.home-section`（`__heading` + `.home-engine-strip`：`.home-engine` 三引擎图解）/`.home-mechanism` → `.home-final-cta` → `.site-footer`。
- 营销页允许更大留白与 56px relaxed 档行高，但禁：居中三卡片模板、渐变 hero、图标 emoji。

## 4. 布局原语

| 需求 | 做法 |
|---|---|
| 主 + 侧栏 | Grid `grid-template-columns: minmax(0,1fr) <侧栏宽>`；≤68rem 退单列（参考 `.verse-workbench`） |
| 卡片网格 | `.economy-grid` 固定列：基础 2 列、≥80rem 3 列（整卡 `zoom: 0.8`）、≤54rem 单列 |
| 工具条 | Flex + `gap: var(--space-3)`，`flex-wrap: wrap`；≤68rem 收单列、筛选项转两列网格，工具条常开、不收起 |
| KPI 带 | `.pf-kpi` flex 芯片，`min-inline-size: 288px`（≈1/4 内容栏，数据板体量；128px 下限读作左缘窄签、拉满整行读作空盒）；`--color-border-signal` 描边、12px 对角双切、无顶光；≤54rem 整条隐藏让位分区页签角标 |
| 表格 | `.pf-table-wrap` 容器（`overflow-x: auto`）+ `.pf-table`（`min-inline-size: 640px` 撑横滚）；窄档让位 `.pf-mrow` 台账行 |
| 内容宽度 | 正文 `max-inline-size: 66ch`；数字表格不设 ch 限制 |

## 5. 四态区（每个数据区块都要有）

| 态 | 表现 | 禁忌 |
|---|---|---|
| loading | 保留表头/标题，行位用占位条/骨架件（`skeleton` 原语未安装，现有先例=`.wallet-control__placeholder-bar`）；根 `aria-busy` | 整页 spinner、闪动整块 |
| empty | `.empty-state`：标题 + 一句引导 + 一个主行动（无装饰方块） | 空白、仅一行灰字 |
| error | 区块顶部 Alert（danger 描边）+ 人话原因 + 恢复动作（重试/调整） | 堆栈腔、无恢复动作 |
| stale | 历史类区块空态文案 `Syncing — history unavailable in this snapshot`（唯一现役位=蜡烛图空态）；快照类数字由服务端缓存静默沿用、写后由数据层收敛 | 静默显示无任何提示的过期历史 |

交易流状态映射见 `components/design-system/state-matrix.md §3`。

## 6. 响应式检查表

- 三档断点（68rem / 54rem / 30rem）各截图一次；390px 宽为移动基线。
- 侧栏消失后主导航在 `.mobile-navigation`，页面不得依赖侧栏存在。
- 触控命中 ≥40px（`--control-height`）；行内链接命中区用 `min-block-size`。
- 中文与英文分别测溢出：`copy.ts` 两语言长度差异大，标签容器要 `min-inline-size: 0` + `truncate` 或允许换行。

## 7. 新页面自检

1. 用了 `OutrunShell`？导航 `navItems` 与 `copy.common` 都加了？
2. `.page-intro` 只有一个 h1？
3. 全部数字 `data-numeric`？
4. 一屏一个黄 CTA？青只在链接/focus/信号？品红只 1–2px？
5. 四态都有？
6. 三档断点截图？中英各一次？
7. 没有裸色、裸 px、`transition: all`、自定义 focus？
