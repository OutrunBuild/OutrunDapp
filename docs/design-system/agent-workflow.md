# Agent 工作流（Agent Workflow）

> 面向在本仓库继续开发 UI 的任何 Agent。目标：不重新发明、不违反规范、交付可验证。

## 1. 开工前（5 分钟）

1. 读 `docs/design-system/README.md`（本目录入口）与硬约束十条。
2. 按任务读对应章节：foundations / components / patterns / copy-and-i18n。
3. 打开真实源确认细节：`components/design-system/tokens.css`、`app/globals.css` 中相关 class、`components/global/signal-ui.tsx`、`copy.ts`。
4. 若任务涉及领域组件行为（金额输入、资产/链选择、交易确认/状态、账户能力、空态）：读 `components/design-system/component-contract.md` 对应条目 + `state-matrix.md`。
5. 若任务会改变品牌方向、色板、字体角色、密度：**停止**，这需要用户决定并确认后才可实施。

## 2. 实施规则

- 复用顺序：格式化函数 → `components/ui` → `signal-ui` 原子 → `globals.css` 页面 class → 新建。
- import 路径风格：components↔components 一律相对（同桶 `./x`、跨桶 `../bucket/x`）；到 `ui` 基件与 `lib` 一律别名（`@/components/ui/x`、`@/lib/x`）；`app`→components 一律别名（`@/components/<桶>/x`）。
- 新 token 先进 `tokens.css` + `token-contract.md`；新组件/模式登记到 `components.md`。
- 登记条目=现行状态单一版本：更新=改写既有条目，不追加重复行、不续写决策流水；日期/轮数/被否候选编年不落文档，条目内至多保留一句禁令或 rationale（`pnpm check:design-docs` 拦重复、超长、日期、决议编号、日志名引用与表格行形状）。
- 文案两语言同时加；数字全部 `data-numeric`。
- 不在页面里重复壳层内容（网格、扫描线、链选择器、语言切换、钱包）。
- CSS 命名 `block__element`，状态 `data-*`；`!important` 只走两条通道：全局皮肤段可用（`app/globals.css` 的主题桥 `!important` 段——对 shadcn 原语槽 `[data-slot='…']` 的统一皮肤，建立属性级覆盖压不过的通道；`tokens.css` 的全局 reduced-motion 段同属此列）；页面级覆盖——压过这些段，或压过别的页面级 `!important` 声明（如移动档压桌面档）——只许沿用 `components.md` / `component-contract.md` 登记在案的对冲先例。此外禁散点新增，既有声明不回填。
- shadcn 用 `pnpm dlx shadcn@latest add <name>`；添加后读一遍文件，确认没有硬编码颜色、`asChild`（本项目是 base 原语，用 `render`）。

## 3. 交付前验证

### 3.1 静态

```bash
pnpm exec tsc --noEmit
pnpm exec eslint      # 本仓已配 ESLint 10 flat config
pnpm check:design     # 裸值扫描（scripts/check-design-bare-values.mjs，--self-test 自检）
pnpm check:contrast   # token 对比度双闸门（scripts/check-design-contrast.mjs，--self-test 自检）
pnpm check:design-docs # 登记文档闸（scripts/check-design-docs.mjs，--self-test 自检）
```

登记文档闸：components.md §6 模式名重复 FAIL（防「更新时追加新行不删旧行」事故）、docs/design-system/*.md 与根 AGENTS.md 单行超 12,000 字符 FAIL；叙事日期（YYYY-MM-DD 或 YYYY-MM）= FAIL，扫全仓 md（含未跟踪的新文件；路径里的日期形文件名不算日期，定值类日期只写配置路径、不在散文里拼写）；决议编号引用（「决议」后接数字，或独立的「0NN」裸编号——带前缀的标识符、数量、色值与代码段内不算）= FAIL，同一范围——仓库不设决议登记簿，挂在编号上的引用必悬空，规则直接写进正文。点名决策记录文件（文件名、英文词组或中文名称）= FAIL，扫全仓非二进制文件（含未跟踪的新文件；代码注释同样算）——仓库不设这类文件，规则正文见 AGENTS.md，白名单见脚本 `DECISION_LOG_BAN_FILES`；历史叙事短语（用户裁定、去极客、原 Tally、已删/已退役、推翻、阶段 3、PD-nn 等）= FAIL，扫全仓 md（规则文件在定义禁令时例外）——现行规则直接写正文。

裸值扫描（实现与豁免表见脚本文件头）：产品 `components/`、`app/` 的 `.tsx` 与 `.css` 中裸 `#hex`、Tailwind 原始调色板类、`space-x/y-*`、`transition: 'all'`（含内联样式引号形态）；token 源 `tokens.css` 除外（裸色只属于它）；注释先剥离（注释里的 issue 号 `#1178` 不误报）；豁免表每条带理由（viewport `themeColor` 镜像、流向导线 mask 止点），以脚本 `ALLOWLIST` 为准。

对比度闸门：从 `tokens.css` 解析实际 hex 按配对表算 WCAG 比率，双校验——低于下限（正文 4.5 / 大字图形 3.0）= 回归 FAIL；与 `DESIGN.md` §2 登记实测值差 >0.05 = 文档漂移 FAIL。边框装饰对（`--color-border(-strong)`）无 WCAG 下限（min 1.0），doc 按登记 hex 现算、仅承担值锁防漂移——边框渲染面积小，对比度下限拦不住细微色值漂移，值锁补位。改 token 颜色必须同步 `DESIGN.md` §2 与脚本配对表（色值本身变更需用户决定）。

基线：裸值 0 命中、对比度全过（含边框值锁对与漂移开火双向验证）、`tsc --noEmit` 通过。

### 3.2 浏览器（冒烟 + 人工自查）

站点是链上实时数据，测试网数据随时间变化，因此没有像素基线。`pnpm test:e2e` 做三件事：页面冒烟（每条路由返回成功、外壳渲染、无未捕获客户端错误，`e2e/smoke.spec.ts`）、客户端水合冒烟（断言 React 真实挂载，`e2e/smoke.spec.ts`）与 axe 无障碍扫描（含 `/zh` 变体，`e2e/a11y.spec.ts`，新增违规即 FAIL；zh 是不同 DOM）。

套件不自建构建，指向已启动的链上服务运行：`E2E_BASE_URL=http://localhost:3000 pnpm test:e2e`。dev 服务勿用 `127.0.0.1`——next dev 对该源拒绝运行时资源，页面永不水合，而冒烟断言全部落在 SSR DOM 上照样全绿。

新页面/新交互交付前用 `agent-browser` 在真实浏览器抽查并留存截图：

```bash
agent-browser open <preview-url>/memeverse --color-scheme dark
agent-browser set viewport 1280 800 && agent-browser screenshot /tmp/agent-browser/ds-desktop.png
agent-browser set viewport 860 900  && agent-browser screenshot /tmp/agent-browser/ds-tablet.png
agent-browser set viewport 390 844  && agent-browser screenshot /tmp/agent-browser/ds-mobile.png
```

再切 `/zh/...` 重复一次移动端。检查：一屏一个黄 CTA；数字等宽；focus 青环可见（Tab 一遍）；`data-glow="off"` 时仍可读（在 DevTools 改根属性）。

#### 改动截图自查（AGENTS.md §5 红线的执行细则）

冒烟只证明页面能开，**弹窗、瞬态、交互态都不在其中**——凡改动落在某个组件上，交付前用 `agent-browser` 把该组件的状态矩阵逐个跑到并截图核对。

核对分两道闸（AGENTS.md §5）：完整性闸（渲染正确）用下面的覆盖清单与核对清单；品质闸（设计达标）加载 `impeccable` skill，按设计感与特色、优雅与和谐、细节到位、最佳实践四维对照截图评审，新页面/大改动跑 `critique` 全量（大/小改动分级口径见 AGENTS.md §5）。

- **覆盖清单**：弹窗类至少截打开瞬态（loading/进行中）+ 终态（成功/失败）+ 占位/空态；表单类补校验失败态；列表类补空态。改动改到哪个状态，哪个状态必须看到；改了布局骨架的，相邻状态一并看（防止只修好一帧）。
- **双语**：文案或布局敏感改动 zh/en 各一轮（CJK 换行、字宽、截断差异只在真实渲染里暴露）。
- **核对清单**（每帧过一遍再交）：无溢出/截断/意外换行；间距行高对齐 token 节奏；状态色/图标正确；一屏一个黄 CTA；focus 青环完好；暗色下无对比度塌陷。
- **触达手段**：UI 藏在门后（登录/钱包/链上数据）时先打通——模拟开关、harness 构建、测试账号；打通成本高到不值得时，向用户说明并给出替代证据（如 jsdom 断言），**明说未做视觉验证**，禁止默认沉默跳过。
- **留存**：截图存入仓库外临时目录（如 `/tmp/agent-browser/<task>/`），不写入任何宿主或工具专用目录（如 `.zcode/`、`.claude/`），并在交付说明附路径；每帧命名 `step<N>-<状态>.png`。
- **破相处理**：发现即修复重截；涉及审美取舍拿不准时回退到改动前状态、把争议留给用户决定，不硬交付。

### 3.3 设计检测器（本仓已装）

本仓库自带 `impeccable` 技能（`.agents/skills/impeccable`）：

```bash
rtk node .agents/skills/impeccable/scripts/detect.mjs --target components/<域>/<file>.tsx
```

同名技能的规则以本目录真相源层级为准。

