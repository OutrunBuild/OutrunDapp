# 动效与无障碍契约

## 1. Motion 契约

### 签名动效（装饰，全站仅此三枚）

- 定义边界：装饰动效只此三枚，其余一切动效必须服务状态反馈；CRT 扫描线/HUD 网格为静态纹理层，非动效。
- 确认态没有品牌动效：交易 Confirmed（state.transaction.succeeded）是成功回执的抬升淡入入场（`.tx-success`，`tx-success-in`）；阶段推进与领取成功同样无确认动效。
- **信号脉冲**（`.ax-signal-dot`）：live 指示青点 steps(2) 1.4s 循环（`--signal-pulse-duration`），挂在领取中心「解锁中」状态卡上——live 数据源在场的信号语义。
- **标题信号失真**（`.ax-fault-title`，五个页面 h1：discovery / create / portfolio / referral / faucet）：8s 周期短促爆窗，静默期完全干净；契约细节见 docs/design-system/components.md 同名条目。
- **分享组抖动**（`.verse-share__button`）：1.5s 循环 ±2.5px 水平抖动、70% 处回正静默 ~30%；`prefers-reduced-motion: no-preference` 包裹，reduced-motion 下自动停抖；零 glow，纯装饰不承载状态。

### 状态反馈动效（允许清单）

| 动效 | 参数 | 用途 |
|---|---|---|
| 进场抬升淡入 | `opacity 0` + `translateY(8px) scale(.985)` 起，`--motion-base` `--ease-out` | 成功回执 `.tx-success`（reduced-motion：全局归零） |
| 状态文案淡入 | `reg-status-fade` 160ms `--ease-out` | 注册进度弹窗状态行 `.registration-spread__status-text` |
| 进度条充填 | `ax-meter-fill` 0.7s `--ease-out` | 经济体卡进度轨 `.economy-progress__track > span` |
| 下拉弹出 | `animate-in`/`animate-out` 100ms（fade + zoom + 定向 slide） | Select 弹层 |
| 状态循环 | `tx-spin`/`ui-spin` 0.9s/0.8s、`ui-pulse` 1.2s、`cc-status-move`/`cc-status-trail` 2.8s、`cc-button-spark` 1.2s、`fee-wire-flow` 3.2s、`dao-dots-flow` 1.2s | spinner、钱包恢复态占位条、跨链在途路线、结算费确认的接线、DAO 明细入口——只在对应状态在场时循环 |
| hover 过渡 | ≤120ms（背景/边框/下划线） | 行、按钮、链接 |
| focus 环 | 无动效（即时） | 全站 |

`TxStatus` 三步条的步骤切换是即时切换，没有位移动画。

### 禁止

- 入场编排（多元素错峰进场）、滚动视差、未绑定状态的循环装饰动画、大面积 glow 呼吸。
- `animation-iteration-count: infinite` 仅限上表状态循环与三枚签名动效。

### reduced-motion 全局策略（tokens.css）

- `animation-duration: 0.01ms` + `animation-iteration-count: 1`：装饰 animation 全停；跨链在途光效另显式 `animation: none`。
- `transition-duration: 100ms` 且 `transition-property` 只留 opacity/color/background-color/border-color/box-shadow/outline-color——位移与布局过渡自动失效。
- 组件不需要再写降级，但不得依赖位移动画传达状态。

## 2. 无障碍契约（architecture §10 全量落地）

### 键盘

- 全部交互件 Tab 可达、Shift+Tab 逆序；可见 focus（青 2px 外环+2px offset，`:focus-visible`）。
- 弹层：focus trap、Esc 关闭、关闭后焦点还原触发器。
- 列表/选择器：↑↓ 导航 + Enter 选中 + `aria-activedescendant`。
- 表格行展开：Enter 切换；排序表头按钮 + `aria-sort`。
- 无键盘陷阱；无大于一屏的 Tab 链。

### 屏幕阅读器

- 异步状态：`aria-live="polite"`（数据/表单），交易状态用 `assertive`（T 系）。
- 图标按钮：可访问名称（`aria-label` 或可见文本）；纯装饰图标 `aria-hidden`。
- 状态徽章（阶段/生命周期/账户）：文本化（颜色非唯一载体——补偿性规则：徽章恒带文本）。
- 数字变化（KPI 刷新）：不进 live region（避免噪音），完整值可聚焦获取。

### 触控与目标

- 控件触控目标 40×40px（`--control-height`，高于 WCAG 2.5.8 AA 24px 底线；默认行高 44px，行内控件天然达标）。纯图标钮（`.create-info` ⊙）视觉 14px、命中区经 `::before` 外扩至 24×24；tile 容器（Communities 社交块）以整块为触达面，内部输入框高度属视觉非触达。移动端底部 tab ≥48px。
- 间距不小于 8px 分离相邻目标。

### 对比与可读性

- 全部 token 色实测 AA/AAA（DESIGN.md §2 表）；大字号 ≥3:1。
- 数据层零 glow；品红仅 ≥20px/图形；`prefers-reduced-motion` 全局降级（tokens.css 已内置）。
- 中文正文 ≥14px；`/{locale}` 单语渲染，双语各自完整（含状态文案）。

### 双语溢出

- zh/en 各自布局验证；按钮/徽章/状态标签按最长语言设计（en 通常更长），禁止固定宽度截断文本；溢出检查为人工截图自查，每个新组件两语言各截一次图（`docs/design-system/copy-and-i18n.md` §6）。

## 3. 验证入口

- `pnpm test:e2e`：只做页面冒烟 + axe 无障碍扫描（含 `/zh` 变体），无像素基线、不自建构建；focus 环的 Tab 走查属人工自查，用例范围与运行方式见 `docs/design-system/agent-workflow.md` §3.2。
