# 基础原子（输入 / 选择 / 展示）

> `component-contract` 分册。章节号沿用契约 §N（不连续是正常的），索引与通用规则见 [`../component-contract.md`](../component-contract.md)。
## 1. AmountInput（金额输入）

| 方面 | 契约 |
|---|---|
| 用途 | 任意代币金额输入（Swap/铸造/PSM/储蓄/赎回/质押） |
| 结构 | 标签 + 输入框（data-numeric）+ 余额行（`Balance: 12.4 USDC` + `Max` 按钮）+ 法币参考值（可选）。exact 链上余额的余额行=共享分档 `fmtTokenAmountExact`（`components/global/amount-format.ts`，接入既有 Uniswap 口径——大数千分位两位小数，与派生金额行同档；源核实 Uniswap interface `tokenTxFormatter`）；输入框 Max 预填=全精度整串（Uniswap `toExact` 同款，源核实 `CurrencyInputPanel.tsx`，门自愈不依赖显示截断） |
| 键盘 | 数字/小数点/退格；粘贴净化（去逗号空格）；↑↓ 步进 0.1；非法字符静默拒绝；多小数点折叠为首个点（共享实现 `sanitizeAmount`，`components/global/amount-input.ts`，全部金额输入统一）；余额预填/Max 填充：exact 链上读数在位=`formatUnits`+`trimFractionZeros` 全精度整串，float 样本回退=`amountToInputString`（6 位精度**截断**整串——由 `toFixed` 四舍五入改截尾，进位会让 Max 预填值高于真实余额、触发自身报错；禁裸 `String()`——小值科学计数法会被清洗错切）；Max 协议上限：`maxValue` 传入协议侧上限（首例=CDP 赎回上限=待偿债务 ≤debt，与状态行「多条约束其余上限静默门控」同源）时 Max 预填钳到上限内——exact 路径按 base 单位 floor 比较（`toBaseUnits` 截尾，钳制不得反向进位超上限）、float 路径 `Math.min` 后仍走 `amountToInputString`；余额行照显真实钱包余额，上限只辖预填不辖展示 |
| 状态 | default；focus（青环）；disabled（来源资产未选）；error（超出余额/低于最小精度/dust 域）——余额不足错误文案=`Insufficient balance.`/`余额不足。`（`common.insufficientBalance`；一行短句不带数值插值，不使用错误行+恢复链接式），展示=禁用态 CTA 文案直接替换动作词（全站交换面板统一：阻断原因上按钮——余额不足/流动性不足即按钮文本，字段下不再渲染错误行，输入仅留 `aria-invalid` 红边）；触发=balance 已知且 parsed>balance——优先 exact base 单位比较（`toBaseUnits(输入串, decimals)`>链上 raw wei，`trade-balances` exact 腿在位时；float64 表征余额有舍入面，禁止拿它当门），float 比较仅剩 样本回退与派生估值腿（余额 null 槽位态不触发；MAX 填入=余额即自愈清错）；多条约束（如 CDP 赎回 ≤debt+≤balance）CTA 只报一条余额原因，其余上限保持静默门控；提交闸另行 fail-closed：弹窗族任一腿 exact+float 读数双空（探针未落地/失败且无样本）即 CTA 禁用+提交早退（pool-add 先行；同法扩展至 pol-mint 双腿与 pol-split-merge——split=POL 腿、merge=PT/YT 任一腿；扩至 pol-redeem-pt-yt=mode 腿双读、pol-redeem-lp=POL 腿双读、pol-flash-swap=sell 腿 YT 双读而 buy 腿 uAsset 支付腿单 float 源——uAsset 为 core 腿，探针落地必非 null，单源形式与双读合取在可达态真值等价），与提示「余额 null 槽位态不触发」分工——该句仅辖 CTA 文案展示、不辖提交门 |
| 校验边界 | dust 域（PSM quote 返 0 不可执行、粉尘整笔回滚）→ 提示「Amount is below the minimum」（方向中性，不叫 convert）并禁用提交 |
| 大数边界 | 输入 `maxLength=40`（共享常量 `AMOUNT_MAX_CHARS`，与 `sanitizeAmount` 同居 `components/global/amount-input.ts`，全部金额输入统一；float64 有效数字 ~17 位已覆盖）；派生金额/法币值绝对值分层降级（改 Uniswap 数字规范口径，「模仿 uniswap」）——0 显 `0`、(0,1e-5) 显 `<0.00001`（显示下限 `TOKEN_AMOUNT_DISPLAY_FLOOR`）、<1e4 六位有效数字裁尾零（`1,234.57`/`0.000123457`；Intl 设有效位后小数位约束失效，勿再设 `minimumFractionDigits`）、<1e15 千分位两位小数（交易金额不紧凑）、≥1e15 en-US 紧凑档（K/M/B/T 国际符号，zh 不再出万亿，同 `formatMarketCap` 口径）、≥1e21 科学记法（`4.36E40`），全展开千分位长串与裸 `toFixed` 科学计数法禁止进卡面；CSS 兜底截断省略加于纯数值槽位 `__output`/`__field-usd`/`__details dd`（1e15 紧凑档以下的 toFixed(6) 串最长 24 位，在 ~225–360px 卡面内会把 auto 网格轨道最小值顶爆卡面（swap 窄幅挤压、长数跨 1e15 档会爆卡），dd 值槽一律 `min-inline-size:0`+尾部省略，格式化分层只保「不出现全展开千分位长串」）——共享实现 `fmtUsd`/`fmtTokenAmount`（`components/global/amount-format.ts`，由 swap-panel/pol-mint/pool-add/pool-remove/pol-flash 五处的唯一实现）；代币单价（token-strip 价格；蜡烛图图例 OHLC/MA）走同文件 `fmtPrice` 市场口径——≥1 两位小数、<1 六位有效数字裁尾零、前导零 ≥4 下标记零（0.0000042→`0.0₅42`，下标=前导零总数——固定小数位在极小价会吃有效位）。demo 参照页 180 位数字溢出教训 |
| 图标 | 无（纯输入）；单位随 AssetSelector 联动 |
| aria | 输入 `aria-invalid` 于超余额；错误原因走禁用态 CTA 文案=按钮可访问名自述（全站交换面板统一：无字段错误行与 `aria-describedby` 关联，弹窗余额错误 id/useId 口径一并不设）。aria-invalid 落位：swap 卖出框、flash-swap（卖=超 YT 持仓、买=派生支付腿超 uAsset 余额）、pool-add 两腿、pool-remove LP、redeem-lp、mint 两腿、split-merge（merge 双输入共享 amount → 双输入同标 aria-invalid）、redeem-pt-yt、faucet/portfolio `AmountField` 族（bridge/PSM/CDP 赎回/USR 存取）；CDP 赎回/USR 存取/保护期退出的 CTA disabled 并入 overBalance（不只字段红字兜底，CTA 同受余额门）。vault stake/redeem 与 participation-panel（主金额+一键预购）保留字段行 FieldError+aria-describedby（非交换面板，范围外；participation 预购容量/杠杆额度等既有上限类错误优先显示、余额错误仅在其未命中时出，单错误行；错误 id 仍 useId/静态串口径不变） |

## 2. AssetSelector（资产选择）

| 方面 | 契约 |
|---|---|
| 用途 | 代币选择（uAsset 族/SY/Memecoin/POL/PT/YT/suToken） |
| 结构 | 触发按钮（图标+符号+余额）→ 弹出列表（搜索框+分组：常用/全部） |
| 键盘 | Enter/Space 开合；↑↓ 移动；Enter 选中；Esc 关闭；Tab 离开即关 |
| 状态 | default/hover/focus/disabled（无可选资产→EmptyState 内嵌）；loading（余额刷新，行内 spinner+骨架） |
| 数据规则 | 每行：图标+符号+名称+余额（data-numeric）；不可用资产（暂停/未部署）禁用并标注原因徽章 |
| aria | `role="listbox"` + `aria-activedescendant`；触发器 `aria-expanded` |

首个落地：Swap 卡双侧选择（§25）——受限集合变体（无「常用/全部」分组、↑↓ 走 DOM 焦点而非 activedescendant）；全量版（含分组/loading）待后续资产选择场景落地时补。

## 3. ChainSelector（链选择）

| 方面 | 契约 |
|---|---|
| 用途 | **页面链切换入口之一**（页面链模型：全站唯一链概念=页面链，钱包静默跟随）。触发器显示页面链（`usePageChain`），点击选项 `setPageChain`（页面数据/钱包随之）；**首页/发现页/推荐页/设计系统页不渲染**（纯展示页无交易可切），**Portfolio 也不渲染**（全链页：Bridge From/To、Mint 链芯片、CDP/USR/Exit 行所在链各自选链），其余有交易页面的导航栏都有 |
| 结构 | 触发器（链图标+链名，无徽章）→ 列表（当前环境清单链集平列，无分组；由 `environments/<env>/network.json` 传入） |
| 行为 | 选择=`setPageChain(chainId)`（即时、本地、无 RPC 等待——钱包跟随由 PageChainProvider 静默完成，用户无感）；页面链持久化 `outrun:page-chain`（跨页/刷新保留）；详情页由镜像件同步进 `?chain=`。环境由部署 origin 决定（测试网 `testnet.<domain>` / 主网 apex），无六链分组 |
| 状态 | default/hover/focus；当前链行=行尾 Check 图标+`data-active`（active 行 `--or-cyan`）。无恢复期占位/切链 spinner/state.wallet.wrong-network 错链警示（页面链永远是本地已知值，无等待窗口） |
| aria | 原生 button 语义列表（DOM 焦点，无 listbox/option 语义）；弹窗可达名=sr-only DialogTitle（`common.switchChain`）；触发器自身可达名=`common.switchChain` · 当前链名（与可见性解耦：≤54rem 折叠为纯图标、`__trigger-current` display:none 时仍播报；链不在候选集时退化为裸 `common.switchChain`，不播报占位「—」）；触发器 `aria-expanded` 由 Dialog 原语注入；测试网标识文本化（state.network.testnet，仅测试网环境） |

## 4. TokenPair（代币对展示）

| 方面 | 契约 |
|---|---|
| 用途 | 交易对/池标识（如 SOLSTICE/UUSD、PT-SEP26/UUSD） |
| 结构 | 双图标叠加 + `AAA/BBB` + 可选期限徽章（`SEP-26`） |
| 状态 | default/hover（下划线）/focus；期限到期倒计时徽章（data-numeric，<72h 变 warning 色） |
| 规则 | 徽章用自然语言（`Ends in 2d 4h` / `2 天 4 小时后截止`），非极客缩写 |

## 5. VerseStage（生命周期阶段）

| 方面 | 契约 |
|---|---|
| 用途 | Verse 四阶段状态呈现（Genesis/Locked/Refund/Unlocked；参照 letsbonk 迁移横幅+four.meme 阶段指示器证据 PU-002d/PU-003t） |
| 结构 | 横向四节点指示器（当前阶段高亮黄）+ 阶段徽章 + 关键量化行（达标进度**双门槛独立**——普通创世资金/杠杆利息两门槛各自判定、预购资金不计入，三口径不相加、禁止单进度条合并） |
| 状态 | 每阶段=default；当前=黄高亮+描述文案；可结束创世时显示 `End Genesis` 按钮（需交易触发，lifecycle；触发后创世必然结束——达标→Locked、未达标→Refund）+ 倒计时（data-numeric） |
| 提示 | 阶段切换无确认动效；阶段色与阶段名文案即反馈 |
| aria | `aria-current="step"`；进度以文本并行输出（非纯视觉） |

## 6. PositionTable（仓位表）

| 方面 | 契约 |
|---|---|
| 用途 | 仓位/持仓列表（POL/PT/YT/CDP/suToken/Governance 各表） |
| 结构 | 表头（静态列名）+ 行（`.pf-table` 行高钉 36px）+ 台账堆叠变体（≤54rem 仓位/金库表转 `.pf-mrow` 移动台账行）；参与行整行可点展开/折叠抽屉（`participations-zone.tsx` 的行 `<li onClick>`，鼠标/触屏路径，逐链分区 + 全链分配条；键盘入口是行尾展开钮，见键盘行）——仓位/金库表行不展开 |
| 状态 | 无独立 loading 骨架：SSR 出账号无关面，个人区读数由 `UserDataGate` 下的客户端探针落地后原位替换；empty=`.empty-state` 内嵌；读取失败=行内 `FieldError` 文案（`role="alert"`，见 action-zone/participations-zone），不遮表格；零余额/零仓位=空态变体文案 |
| 数据规则 | 数字列 `data-numeric` 右对齐；地址/hash 截断 `0x1234…abcd` + `title` 全值 + 复制钮（复制成功钮切 ✓ 1.6s）；涨跌色=success/danger token |
| 键盘 | 行内可交互件 Tab 可达；参与行尾的展开钮是原生 `button`（`aria-expanded` + `aria-controls` + `aria-label`，Enter/Space 切换）；列名是文本，无排序控件 |
| 索引延迟 | 索引滞后由数据层收敛（写后刷新管线等索引追平再失效缓存）；表组件不做「以链上读值为准」类提示，历史类空态走 `Syncing — history unavailable in this snapshot`（现役位=蜡烛图） |

## 9. AccountCapability（账户能力）

| 方面 | 契约 |
|---|---|
| 用途 | 账户类型与 7702 能力呈现（§6.2 九态：Disconnected→…→Kernel delegated/Unsupported delegation；§6.5 检测顺序） |
| 结构 | 状态徽章+自然语言描述+行动按钮 |
| 文案（消费化示例） | Disconnected=`Connect wallet`；Connected EOA=`Standard wallet · trading needs one-time upgrade`；Authorization requested=`Approve in your wallet`；Delegation pending=`Setting up…`；Kernel delegated=`Smart account ready`+逐链徽章；Unsupported=`This wallet links to an unknown contract. Replace it to trade.`（不提供"仍然继续"，§14） |
| 状态 | loading=检测中（`eth_getCode`）；error=RPC 失败重试；Swap 失败≠未启用（§6.3 语义区分显式文案） |
| 触发 | 升级入口=显式 CTA，不自动弹（§7）；EIP-6963 发现+固定钱包顺序（§7）——当前未实现，见 `docs/architecture.md` §7 实现状态 |

## 10. EmptyState（空态）

| 方面 | 契约 |
|---|---|
| 用途 | 全站空态统一（零余额/零仓位/无历史/无提案/搜索无结果） |
| 结构 | 标题 + 一句引导 + 主行动按钮（无装饰方块；`::before` 槽不入结构） |
| 文案例 | `No POL positions yet` + `Provide liquidity to earn fees` + `Browse memeverse`；交易类错误恢复不归本组件（确认弹窗内的错误行，见 §7.1）；区块级读取失败走 patterns.md §5 error 态——同一结构挂 `data-tone="danger"` + `role="alert"` + Retry（见 components.md「空态 / 读取失败态」行） |
| 状态 | default；loading 期间不显示（骨架先行）；i18n 双语各自完整 |
| 成因分叉 | 同一空态可被多种成因触达时必须分因，每支独立的标题+引导+主行动；数据不可用支渲染 error 态（danger 色调 + 人话原因 + Retry），不得断言结果为空（发现页三支：筛选无结果/阶段零数据/数据梯失败）；数据结果空态按 state.data.empty 挂 polite 播报区，只包标题+引导，行动留在区域外 |
| 例外 | 治理链尚未结算创世时，Yield Vault / DAO 标签用 §46 PendingDeployment：这是等待态而非用户可恢复空态，无用户可执行动作，不带主行动按钮 |

## 13. PageIntro / SectionHeading（页面结构原子 · 已落地）

| 组件 | 实现 | 契约 |
|---|---|---|
| PageIntro | `components/global/page-intro.tsx`（`FaultTitle` + `PageIntro`；`.page-intro` h1 + p ≤66ch，底部黄 2px + 品红 1px 回声；到顶栏间距 4px+24px=28px，四个一级页统一） | 每页一次，唯一 h1；标题/dup 由页面传入，纯函数无客户端依赖 |
| SectionHeading | `signal-ui.tsx` 导出，`header.section-heading.ax-echo-bar`（`__row` = h2 + aside；description `<p>` 在行下、贴底边框；签名线锚定边框不随描述下沉） | 每个 section 一个 h2，`aside` 放筛选/计数；`id?` 透传 h2 作为 `aria-labelledby` 目标（showcase 六区块由内容元素迁至 h2） |
| Verse 头部 | `.verse-hero`/`.verse-identity`（verse-page 内联） | （多轮定稿）symbol 大图形（约 198px）绝对定位左侧，文本列 padding 让位：①名称行=ticker 在前（数据等宽 `--text-num-lg`+白主字形（`--color-text`）+大写字距+抖音式错版 text-shadow：青左上/品红右下（`--echo-duo` 自适应偏移，22px 档 ≈1.76px））+name 随后（`--text-lg` 无回声阴影，不抢戏）+徽章右推同行；②描述紧跟名称行（source.memeverse.registration ≤255 字节→68ch 约四行）；③底行两端=链信息（左，label 样式：`--text-sm`+大写+0.08em 字距，与描述正文分层；组间 `--space-5`/组内 `--space-2`；链徽章数据源：当前数据层=verse 注册真相 `omnichainIds`（首个=治理链，其余=spoke，无 spoke=整组不渲染），无 per-chain 字段时不渲染链徽章）+社交图标（右，同 flex 行天然同线）；社交=官方品牌图标（`brand-icons.tsx` simple-icons path：X/Discord/Telegram+lucide Globe），顺序 website→x→discord→telegram（repository SOCIAL_ORDER；样本 kind=x）；「Economy overview」标签删除；hero 顶部无 padding（主容器 24px 唯一留白）；底部签名线随阶段双线规律（`data-stage` 驱动 `--stage-color` 主线 + `--stage-next` 回声，与 economy-card 上边缘同律）；四项统计在右列 `.stats-panel` 新卡（Key metrics 2×2） |

## 39. ui 原语 data-binding 契约（components/ui/*.tsx）

| 方面 | 契约 |
|---|---|
| 用途 | ui 原语里全部 data 条件 utility（现 10 文件、80+ 条，短形式与方括号值形式全量动态枚举，随源漂移）的「类名语法 ↔ 运行时属性发射」双向契约。失败模式：死变体家族（`data-horizontal:h-px` → presence 选择器 `[data-horizontal]`，base-ui 只发 `data-orientation` 值形式）会静默潜伏至主干，账户菜单 separator 高度归零，e2e 视觉基线全盲（快照态条件全假 + 快照采于选择器已死时） |
| 回归闸 | `tests/unit/ui-binding-contract.test.ts`（vitest + tailwindcss `compile()` 离线编译）：①每条 data 条件类必须编译出规则（防变体静默丢弃）；②禁 presence 形式 orientation 陷阱（`data-horizontal:`/`data-vertical:` 族一票否决）；③值形式属性名 ⊆ 自设属性 ∪ 安装版 @base-ui/react `*DataAttributes` 枚举与 `stateAttributesMapping.js` 字面量 ∪ 消费方喂入（invalid/icon）∪ @custom-variant 认可——base-ui 升级改名即双侧失配报警；④presence 形式仅豁免运行时真实发射形：@custom-variant OR 分支、base-ui presence-only 属性（如 Select `data-placeholder`）、过渡属性（`data-starting-style`/`data-ending-style`，由 stateAttributesMapping 发射） |
| 边界 | 本闸只辖「语法/发射」层；构造性死选择器（语法正确、无人发射）不在此闸内；新增 ui 原语自动被 glob 覆盖，无需登记 |
| 依赖 | tailwindcss 4.3.5 公开 `compile()` API（lib.d.mts）；compile 不带样式表加载器，测试内自带 `loadStylesheet`（bare 包名→exports 中 .css 条目，相对路径→base 解析）；`build()` 返回整表，属性行分析必须限定在含候选转义类名的选择器段内 |
