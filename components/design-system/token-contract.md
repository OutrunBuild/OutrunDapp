# Token 契约（Stage-01 步骤 10）

> `tokens.css` 是全站唯一颜色/字体/间距/动效来源。本文件定义命名、来源、使用边界。任何页面/组件不得裸写颜色、字号、间距、阴影值。

## 1. 人工决策溯源（decision-log.md）

| Token 组 | 决议 | 锁定值 |
|---|---|---|
| 品牌锚 6 色 + 站点黑 | 001/004（brand/logo-spec.md） | `--logo-yellow #FCEE0A` 等，页面不得覆盖、不得改色 |
| 表面/文本/反馈 | 002 P2 冷石墨 | `--color-surface #12141B`；正文 `#E6E9F0` 15.14:1；成功 `#35E08E`；危险 `#FF5468` |
| 密度 | 003 T2 均衡 | 行高 44px / 正文 14px；T1(36)/T3(56) 仅限注明的局部区域；`--topbar-height` 52px 顶栏双壳统一高（020 补充 7） |
| 字标 | 004 | brand/ 包唯一基准；字标 ≥96px 宽，<150px 用 symbol；浅底 mono；禁改色/拉伸/裁切 |
| 方向与去极客 | 001 + 001-A | 等宽仅数据字段；无 KERNEL/DELEGATED 等符号；文案消费化 |
| 复古未来主义签名层 | 010（r10 提取） | HUD 网格（44/22px 青线）/品红回声轨（-72px 位移回声）/CRT 扫描线/信号脉冲 1.4s/斜切三档（≤8/10/12px）/glow 分层开关 `[data-glow=on]`/卡片青 tinted chrome/字体身份（Saira Condensed+IBM Plex Sans/Mono） |
| 字阶与间距新档 | 017（2026-10-05） | `--space-9` 96px（页面级分区组间距，组间 > 组内承担分组识别；**2026-10-08 用户裁定组合页组距统一为 `--space-7`，本档退为保留、仅存宽度类消费位**）；KPI 计数档全站钉 `--text-md`（终结 pf-kpi 18 / verse 芯片 15 并存；**例外 2026-10-06 用户裁定**：Yield Vault 概览、DAO 概览+周期卡 dd 18→16 稍缩小，与各自移动档 hairline 行 dd 16 归一——globals.css 共享 KPI dd 规则后的 scoped 覆盖段） |

## 2. 使用边界（硬规则）

1. **数据层文本零 glow**：`text-shadow`/发光禁止用于数字、表格、正文；glow 仅结构记号与强调层（导航激活条/斜切记号/CTA/卡片青微光），由 `[data-glow=on]` 统一开关，off 全站仍 AA（010 修订——r10 部署实测该开关体系）。
2. **tabular-nums 强制**：一切数字字段（价格/收益率/余额/数量/百分比/区块/时间戳）必须 `tabular-nums`。字体分层（决议 2026-11-23）：展示级金额/数量（字号 ≥ `--text-lg`）用 `--font-num`（正文家族，默认 tabular），小号数字与地址/哈希/时间戳用 `--font-data`（等宽）；`[data-numeric]` 基础规则保持等宽作为小号默认。
3. **品红分层管辖**（决议 015，修订 010/012 适用面）：①品牌铬层（壳/签名/CTA chrome）=回声纪律——1–2px 错位线/内衬、小徽章、≥20px 大字或图形；②数据语义层（`data-stage` 阶段色、图表系列、仪表 datum 等）=数据规则——语义全站一致（locked 恒品红）、对比达标、数据墨水克制、允许面填充、不要求回声配对；③营销叙事层（营销壳/hero/活动）=大字/图形/渐变时刻允许，逐例人工过。全层不变：不与黄/青争语义。
4. **青色限界**：链接与 focus ring 专用；禁大面积色块（logo-spec §2）。
5. **单一 focus 语言**：`:focus-visible` 2px `--or-cyan` 外环，全站唯一，不得自造。
6. **渐变禁令**（负面清单，010 例外清单收窄）：渐变不得作按钮默认装饰、不得使用日落渐变（D2 桥接物未采纳）；**例外**=010 签名纹理层（HUD 网格线、主区品红 135° 角部洗色 `--echo-wash-magenta`、CRT 扫描线）——仅限 tokens.css `.ax-*` 签名层定义的纹理，组件不得自造渐变。
7. **斜切三档体系**（010 修订）：UI 件 ≤ `--chamfer` 8px；表格/卡片容器单角 `--chamfer-panel` 10px；KPI/斜杠记号对角双切 `--chamfer-card` 12px（`clip-path`，切角容器圆角=0）。
8. **双语文案**：页面单语言渲染，zh/en 经 `localePath()` 切换（对外 URL：en 无前缀、zh 带 `/zh` 前缀，默认 en；决议 001-B）；禁止同页混排双语标签。
9. **字号硬线**：中文正文基准 `--text-base` 16px、阅读文本 ≥ `--text-sm` 14px、标签 ≥ `--text-xs` 12px（决议 013 全量上调：11/12/14/16 → 12/14/16/18；001-A 的 ≥14px 硬线由 013 收紧）。
10. **reduced-motion**：唯一装饰动效「回声确认」（120ms 品红错位闪烁）降级为静态双描边；其余动效仅服务状态反馈。

## 3. 命名约定

- `--color-*` 语义色（bg/surface/text/feedback/border）
- `--accent-*` 强调语义（primary/echo/link）
- `--shadow-{raised,header,dialog}` 抬升层接触阴影（dialog=弹窗/卡片堆叠档；数据层文本零 glow 边界见 §2.1）
- `--swatch-well` 样张井（design-system showcase 色样恒定背衬，P1-2 修复；亮度窗口实算取值，深色系样张对井 ≥3:1 显形）
- `--logo-*`/`--or-cyan`/`--site-black` 品牌锚（只读）
- `--font-{display,body,data,num}`、`--text-{xs..xl}`、`--space-{1..9}`、`--row-height*`、`--topbar-height`、`--icon-nav`、`--z-*`
- `--font-num`：展示级数字角色 = `var(--font-body)`（IBM Plex Sans，默认 tabular lining），消费位=字号 ≥ `--text-lg` 的金额/数量读数（价格 hero、余额/KPI 大数字、结算大数，决议 2026-11-23）；不新增字体文件，复用 body 栈
- `--text-num-lg 22`：数字读数语义档（展示级金额用 `--font-num` 消费；组合页头总资产 hero 读数用 `--text-lg`）
- `--icon-nav 22`：导航图标盒语义档——移动端底部栏 `.mobile-navigation` 的图标尺寸（与 `--text-xs` 标签约 1.8:1，六格下每格 65px 仍留 20px 余量；lucide 24 单位字形自带留白，掩膜图标如 `.nav-spark` 取 0.9× 与之视觉等大）；桌面侧栏图标仍借用 `--text-md`（T2 密度，未迁移）
- `--color-surface-{header,navigation,kpi}`：顶栏（≈90%）/侧栏导航（≈95%）/KPI 卡面（≈88%）三个专用半透明面；KPI 卡面的 marketing proof band 消费位（`.home-proof-band`）按用户裁定 2026-10-31 以 48% color-mix 稀释至有效 ≈42% 为定稿观感，其余 KPI 消费位不稀释
- `--color-warning`：警示语义黄（AA 档，value 见 tokens.css）；消费位=状态点 `data-tone='warning'`、价格冲击警示档、<72h 倒计时、state-matrix A8 错误网络（链选择触发器警示+窗内对照说明）
- `--color-surface-notice`：临时通知的成功语义面（16% success 混 surface-raised，用户裁定 2026-11-25：要与站点深色 HUD 一致又比普通面醒目）；正文 `--color-text`（10.14:1）、1px `--color-success` 描边，消费位仅 `.cc-toast`
- `--cta-hover`：主 CTA hover 亮黄
- `--grid-cyan-{inner,outer}` / `--grid-size-{inner,outer}`：HUD 网格线颜色与线距（内/外两档）
- `--scanline-white`：CRT 扫描线叠加色（≈2% 白）
- `--signal-pulse-duration`：live 青点脉动周期（1.4s steps(2)）
- `--inset-light-{cyan,yellow}`：KPI 顶缘内衬光（青/黄两变体，同 alpha 档）
- `--color-border-signal{-strong}`：KPI/表格/卡片青 tinted 描边（≈22%）；strong 档（≈36%）用于 hover 与强分隔
- `--color-border-accent`：黄 tinted 描边档（≈60%，基色 `--logo-yellow`）；源消费位 lifecycle 卡描边，其余黄 tinted 描边复用此档、不另开 token；非 CTA 黄，不承担主行动色
- `--font-weight-{regular,medium,semibold,bold}`：字重四档 400/500/600/700（400 正文、500 数字读数等轻强调、600 强调、700 展示/标题）。globals.css 全部裸 `font-weight` 已迁入，新增字重需求先扩此处再用
- `--display-title` 展示档字号（h1/营销大标题唯一字号源，`clamp(30px, 1em+22px, 44px)`，1em 随使用点继承解析、16px 上下文≈38px；DESIGN.md §3 + foundations.md §2 钉死口径）。角色专用尺寸 token，**不在 `--text-*` 字阶梯内**——展示档不得以 `--text-xl` 等档位 token 替代（2026-10-04 showcase 样张失真裁决后补登）
- `--text-title` 弹窗/卡片头题字号 17px（`--text-base` 16 与 `--text-md` 18 之间的半档，用户裁定 2026-10-27）。角色专用尺寸 token，与 `--display-title` 同理在字阶梯外补位；消费位=`.pol-mint__title` 弹窗头题与 `.swap-panel__head h2` 交易卡头题（两者同规格基则）
- `--echo-{duo,cyan,yellow,magenta,magenta-px,success}`：文字错位回声复合 token（Logo 错版背板语言的文字档，构成=偏移+色值整体）。命名按构成+色，同色多档才加后缀：`duo`=青左上+品红右下双向，偏移=min(0.08em, 2px) 随字号自适应（≤25px 段随字缩放，display 段钉 2px 契约上限；18px≈1.44px / 22px≈1.76px / 44px=2px）、`cyan`=单向青（-1px 芯片档）、`yellow`=单向黄（-1px 左上，PT 徽记底板）、`magenta`=单向品红（-0.06em 左上 display 档）、`magenta-px`=单向品红（-1px 左上芯片档，YT 徽记底板）、`success`=单向 success 绿（-1px 左上芯片档，组合页 vault 可赎回读数的 symbol 错位——用户裁定 2026-10-30：vault Redemptions 列可提取读数 symbol 用白字+绿左上错位，区别于全站 symbol 的白青错位；绿语义仍以金额色为主、错位影为辅）。全站单色回声统一左上（duo 为唯一双向对，偏移随字号自适应）。唯一消费方式=`text-shadow: var(--echo-*)`，禁止手写阴影值（与 `--font-*` 角色同一引用模式）。硬偏移零 blur=错版非辉光；偏移锁 1–2px 回声契约——≤16px 文字用 1px 硬档（0.06em 在该档亚像素），display 档用 0.06em 随字缩放；品红受 README §3.4 分层管辖；数据层文字不适用（零 glow 边界见 §2.1）
- 组件只引用上述 token；新需求先扩 token 再用（阶段 2 起 PR 审查项）

## 4. 字族（010 终选，r10 部署实证）

`--font-display=Saira Condensed`（窄体复古未来主义，600/700）、`--font-body=IBM Plex Sans`、`--font-data=IBM Plex Mono`、`--font-num=var(--font-body)`（展示级数字角色，复用 body 栈、不新增文件，决议 2026-11-23）、中文 Noto Sans SC——均经 next/font 自托管（满足自托管约束），非默认 Inter。display 窄体大标题是 010 复古未来主义强化的组成部分；正文/导航/按钮仍为常规无衬线（去极客结构）。D2/D3 方向遗留字体变量无消费者，禁引入。

## 5. 变更流程

token 修改 = 设计真相变更：走 decision-log 新决议或步骤 13 差异轮；禁止实现期顺手改值。
