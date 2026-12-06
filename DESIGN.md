# Outrun DApp 设计真相（定稿）

> 状态：**定稿**（视觉真相源）。唯一架构真相源为 `docs/architecture.md`。
> **可执行设计系统入口：`docs/design-system/README.md`**（基础/组件索引/页面模式/文案/Agent 工作流）。本文件定义「是什么」，该目录定义「怎么用」。
> 决策链：`docs/design/decision-log.md`（决议与逐日裁定的唯一归宿）。**纪律：本文件正文只反映最新状态——变更叙事（已删/已改 + 日期）只进 decision-log 对应条目，正文不出现追注；现行约束连同其 why 直接写正文。**本文件示例片段（/pol 演示等）仅为视觉载体，不代表产品 UI/UX——产品 UX 以阶段 2 brief 为准。token 唯一源：`components/design-system/tokens.css`（契约：`token-contract.md`）。

## 1. 视觉世界：暗端信号台 · 复古未来主义全浓度

- **方向**：cyberpunk 主导，synthwave 作光（黄主光 `#FCEE0A` + 品红回声 `#FF06B5` + 青功能 `#00F0FF`，BRAND 错位回声机制为融合桥）。证据链：BRAND + v0 r10 部署提取。
- **气质（去极客结构保留；去极客≠去风格）**：日常消费产品的信息结构（常规无衬线正文/导航/按钮、人话文案、等宽字仅数据字段），但**复古未来主义装饰层全浓度**：
  1. **HUD 网格底纹**：全站青色网格（44px 外层 `#00f0ff09`，主区加密 22px `#00f0ff06`）+ 主区品红 135° 角部渐隐洗色
  2. **品红错位回声轨**：侧栏右缘 1px 品红线+glow；标题条青线与品红回声线（右端左移 `--space-6`、下移 1px、长度减半）——错位回声作为结构元素
  3. **CRT 扫描线**：全站 4px 周期（3px 隔 1px 线）≈2% 白 `screen` 叠层（`pointer-events:none`）
  4. **信号脉冲**：live 指示青点 steps(2) 1.4s 脉冲（reduced-motion 下动画归零）
  5. **斜切三档体系**：UI 件 ≤8px（导航实测 7px）/ 表格+卡片容器 10px 单角 / KPI+特征卡 12px 对角双切（切角容器圆角=0；卡片/芯片=`clip-path`，按钮家族=`clip-path` 双伪元素画皮）
  6. **glow 分层开关**：`[data-glow=on]` 属性统一控制（卡片青微光）；**off 时全站完全可读**（红线不变）
  7. **主 CTA**：`default` 变体 hover 底转亮黄 `#FFF45C`（`--cta-hover`）；Swap/Mint 通道静息=透明底+黄描边黄字、hover 整块转纯黄底黑字；卡片青 tinted 描边（同边单笔：描边与青光不得同边叠画，非整数 DPR 下糊成 2-3 行青带）；tab 激活=底缘黄指示条（2px；移动端分区页签 3px）
  8. **精修纪律**：环境层低对比、结构层一处一强调、数据层零 glow；信号线只用主信号 2px（`--line-accent`，品牌黄或阶段色）+ 错位回声 1px（`--line-echo`，品红或下一阶段色），不铺粗重全宽霓虹线；面板只在可交互或关键状态时提升信号强度
- **不变**：黑底 `#0A0A10` 家族、黄唯一主光、品红分层管辖（品牌铬层=回声纪律；数据语义层=按数据规则可作语义标记/面填充；营销层逐例放行）、青仅功能/focus、数据层文本零 glow（glow 只照结构记号与强调层，不照数据文本）。

## 2. 色彩（P2 冷石墨，实测对比度）

| 角色 | Token | 值 | 对比（on surface） |
|---|---|---|---|
| 底 | `--color-bg` | `#0A0A10` | 品牌锚 |
| 表面 | `--color-surface` | `#12141B` | — |
| 正文 | `--color-text` | `#E6E9F0` | 15.14:1 AAA |
| 次级/三级 | `--color-text-secondary/tertiary` | `#9AA3B5`/`#8791A4` | 7.25 / 5.80:1 |
| 主强调 | `--accent-primary` | `#FCEE0A` | 15.22:1（唯一主光） |
| 回声 | `--accent-echo` | `#FF06B5` | 5.21:1；分层管辖：铬层=1–2px 回声/徽章/≥20px 大字或图形；数据语义层=语义标记可面填充；营销层逐例放行；正文禁用 |
| 链接/focus | `--accent-link` | `#00F0FF` | 13.06:1；链接与 focus 专用，禁大面积 |
| 成功/危险/预警 | `--color-success/danger/warning` | `#35E08E`/`#FF5468`/`#F4B74A` | 10.69 / 5.89 / 10.27:1 |
| 抬升/内嵌表面 | `--color-surface-raised/inset` | `#171A23`/`#0D0F15` | 同族冷灰两档 |
| disabled 底/描边 | `--color-disabled-bg/border` | `#2A2E3D`/`#2A4A52` | 次级文 on disabled 底 5.32:1 |
| 边框 | `--color-border(-strong)` | `#262A38`/`#3A3F52` | — |

品牌锚（`--logo-magenta-*` 四档、`--site-black`）原样来自 `logo-spec.md`，页面不得覆盖。

## 3. 字体与密度（T2）

- 角色（next/font 自托管）：display=**Saira Condensed**（窄体复古未来主义大标题，600/700，clamp(30px,1em+22px,44px)+tracking .015em）/ body=**IBM Plex Sans**/ data=**IBM Plex Mono**+`tabular-nums`（地址/哈希/时间戳与小号表格）/ num=**IBM Plex Sans**+`tabular-nums`（展示级金额，`--font-num`）/ 中文 Noto Sans SC。约束不变：非默认 Inter。
- 字阶：12/14/**16 基准**/18/20/28px（`--text-title` 17px 半档）；KPI 读数 22px。
- 密度：表格行高 **44px**（T2）；36px 仅 `.pf-table` 表格（Portfolio 仓位/参与表、Referral 流水表）；56px 仅 gas 档位行与首页证明带。控制高度 40px。
- 间距 8px 基线网格（`--space-1..9`，`--space-9` 仅存宽度类消费位）。

### 3.1 组件视觉语法

- **Shell**：`--color-bg` + 低对比 HUD 网格；sticky header 使用独立半透明表面与结构阴影，不叠彩色 glow。
- **卡片签名表面（雨夜材质）**：桌面级产品卡（交易图、Swap 卡、页签卡、弹窗壳）与 Portfolio 面板、卡的定稿表面。卡体 `isolation` 成层、外投影悬浮；`::before`=湿边方向描边（165° 青，顶部亮、向下渐隐，含切角斜边），`::after`=卡面（`--color-surface` + 顶缘青光渗 + 品红 135° 角洗 + 噪点镀膜）。产品卡 hover 通电（描边、光渗、角洗提亮）；Portfolio 面板与卡只取静态档、不通电（数据层零 glow）。消费容器与逐参数登记见 `docs/design-system/components.md`。
- **Signal panel**：冷石墨表面 + 1px 青 tinted 描边 + 单一斜切；只在 KPI、筛选、工作台与状态面板使用。挂卡片签名表面的产品卡以湿边方向描边替代 1px 青 tinted 描边。
- **Data surface**：内部线条中性、tabular-nums、零 glow；hover 只提升一档表面并出现 2px 青色选择线；容器挂卡片签名表面静态档、不通电。
- **Action control**：黄表示主行动、青表示功能/focus、品红仅作为 1-2px 回声内衬（铬层口径；数据语义层见「不变」条）；禁三色同时填充同一控件。
- **State**：成功绿、危险红、预警橙仅表达状态；不可替代黄/青/品红的品牌角色。

## 4. 布局与签名交互

- 骨架：侧栏导航（自然语言标签+图标，激活=黄竖线+黄字；右缘品红回声轨挂在侧栏）+ 主区（HUD 网格底+品红角部洗色 → 顶栏（链选择器+语言菜单+钱包控件；底缘地平线签名=青线+品红回声，钱包连接后点亮）→ 页面内容，数据区块一律带四态）。≤54rem：侧栏隐藏、底部 tab 栏接管导航。
- 签名动效：**信号脉冲**（live 青点 steps 脉冲，`.ax-signal-dot`）与**标题信号失真**（`.ax-fault-title`，8s 周期短促爆窗）；清单与参数见 `components/design-system/motion-and-a11y.md` §1。reduced-motion → 装饰动效全停、过渡只留非位移属性。其余动效仅状态反馈。全站 CRT 扫描线为静态叠层（非动效）。
- 字标：brand/ 包唯一基准；≥96px 宽用字标、<150px 用 symbol、浅底 mono、禁改色/拉伸/裁切。favicon/PWA 用 `brand/05-favicon/`、`06-app-icon/` 成品。

## 5. 可读性红线（全程有效）

1. 数字字段（价格/收益率/余额/数量/区块/时间戳）一律 `tabular-nums`：展示级金额（≥ `--text-lg`）用 `--font-num`（IBM Plex Sans，默认等宽数字），小号表格与地址/哈希/时间戳用 `--font-data`（IBM Plex Mono）。
2. 正文 ≥4.5:1、大字 ≥3:1（当前实测全 AAA/AA，见 §2）。
3. 数据层文本零 glow（glow 仅落在结构记号与强调层；`.ax-glow-*` 由 `[data-glow]` 统一开关，其余为登记例外，见 `docs/design-system/README.md` §3 第 6 条）；关 glow 全站仍 AA。
4. focus=青色 2px 外环（全站唯一），行内触发器与裁切/贴边控件的登记例外见 `docs/design-system/README.md` §3 第 7 条；motion 尊重 reduced-motion；图标按钮有名称；异步状态有恢复动作。
5. 中文正文基准 16px、标签 ≥12px；中英分别溢出测试。

## 6. 双语

单语言渲染 + zh/en 切换，**默认 en**（对外 URL：en 无前缀、zh 带 `/zh` 前缀，切换走 `localePath()`）。禁止同页混排双语。

## 7. 负面清单（不豁免）

蓝→紫→青 hero 渐变；无依据装饰渐变（渐变不得作按钮默认装饰；依据=签名纹理、已登记材质与分层管辖放行的渐变，见 `token-contract.md` §2 第 6 条）；居中三卡片；默认 Inter；emoji 图标；未定制 shadcn 主题；数据层发光文字；大面积青色块。

## 8. 依据与产出索引

- 决策：`decision-log.md`（现行裁定的唯一归宿）
- Token：`components/design-system/tokens.css` + `token-contract.md`
- 依据：architecture.md §1/§2/§3/§10/§14/§18；Skill：frontend-design（SHA256 `1608ea77…b3f45dd`）
