# AGENTS.md — Outrun DApp

面向在本仓库工作的任何 Agent。这里只写「自动检查无法判定」的规则；凡是命令、lint、测试、类型或闸门已经能决定的，**不在这里复述**——它属于闸门，而本文件受字节预算约束（`pnpm check:agent-text`）。

## 1. 闸门就是规则

- 日常：`pnpm typecheck && pnpm lint && pnpm test`。交付前：`pnpm gates`。
- 开工第一步先做 skill 路由：`pnpm skill:route --task "…"`（见 §8）。
- 闸门目录（跑什么、哪一级、一句 why）是可执行物：`pnpm gates --list`。不要在散文里写命令表，`pnpm check:agent-text` 会拒绝。
- 闸门失败就改代码。改闸门、改白名单、改登记表而不写 `reason`，本身就是失败，不是修复。
- 能机械判定的规则必须先写成带负路径用例的检查（`tests/unit/contract-gates.test.ts` 或 `tests/unit/agent-text.test.ts`），然后删掉散文。同一个缺陷复发时，产出是测试，不是新段落。

## 1.5 改动与交付的判断

- **开发从规格开始**：无论是否命中技能，产品开发与修复先读 `docs/page-briefs/README.md`「行为变更」，按 `docs/page-briefs/surfaces.json` 定位并阅读所属规格。实现前说明依据、验收条件和保留行为，交付时逐项核对。
- **先列状态机**：新交互/新流程先把状态、事件、转移列成显式状态机（有终态就标出）；互斥状态用判别联合或状态机表达，不用多个布尔拼。状态名进 `docs/page-briefs/state-catalog.md`，组件层进 `components/design-system/state-matrix.md`。UX、DX、AX 一起看：用户可见反馈、代码可读、agent 可枚举可验收。
- **先找先例**：不熟悉的领域先查仓内依赖与开源实现，比较做法后动手；有成熟实现的通用能力不从零手写。依赖变更走 `docs/engineering/dependency-audit.md` 的审计闸。
- **做完再停**：任务不做完不停；不要用「要不要继续」收尾，继续做；删除任何东西前先问用户；以一个适合从未见过这项工作的人的总结结束：先列出要点，用通俗的语言。

## 2. 不许猜（无法机械化的部分）

产品行为、窗口期、开放性、以及「能不能 / 该不该这样改」这类问题（**调试与答疑里出现也算**），结论必须来自三处，每处引用都带 `文件:行`：

1. **OutrunBook**（`~/Web3Project/OutrunBook/memeverse/`）：叙事、面向用户的解释、数值量级。
2. **合约入场校验**（Memeverse / OutStake）：规则是否被强制的唯一依据——指目标函数入场处的 `require`，不是泛指某个文件。
3. **本仓**：`docs/page-briefs/glossary.md` 与 `docs/page-briefs/*`。

三处都沉默，才允许回答「规格未定义」。在此之上有四条纪律，违反任一条即返工：

- 读数只回答「是什么」。**禁止从数据反推许可**：「链上出现了」不等于「规则允许」。
- 读数与规格冲突时，默认读数错。唯一合法动作是换源重读；禁止编解释性叙事（「用户加仓了」「被稀释了」都算）。
- 引用前重开原文核对。记忆不能当证据。
- 关键数字要双源对照且程序解码（带签名的 `cast call "...(uint256,uint256,bool)"`，或 python 精确计算）；禁止手切字节、禁止心算单位换算。

叙事冲突以 OutrunBook 为准，机制冲突以合约 spec 为准；冲突登记到 `docs/page-briefs/source-map.md`，Agent 不裁决。`docs/page-briefs/*` 是派生登记、不是真源：与上面三处冲突时按真源做，并在同一次改动里改登记。

实现说明跟随代码。产品行为以已确认的需求为准；偏差先复现再修实现。改变预期须引用独立决策或真源，交付列出冲突与依据。

## 3. 细节台账（新页面 / 新功能）

写第一行代码之前，每个字段、数值、文案、交互分支都要标成且只标成一种状态：

- **真源**：三仓库或本仓架构有原文——引 `文件:行`；界面用词与 OutrunBook 一致。
- **示例值**：真源只给算法和口径、没给具体数——先用占位值让页面跑起来。参照物（demo、截图）的数字永远只是示例值；链上有真读数就换真数，链上没有这个字段就不编，直接不渲染那一槽。
- **待拍板**：真源与参照物都没答案——列出来问用户。**未拍板的项不写对应代码**（用户明说「直接做」除外）。

参照物要逐屏、逐字段核对，不接受一次性文字摘要。交付前复核台账：抽查真源原文、确认示例值与降级都在位、确认每个待拍板项都已拍板。「不猜」的可检验形式就是每个细节都能追溯到这三态之一。

**存量修正**（已有页面/组件的 bug、换算、费率遗漏：无新 token、无新组件、无新页面）走轻量路径：一行假设 + 一到两个来源引用 + 降级说明；两个来源一致就动手（一个机制来源 + 一个数据通路来源）。两个来源矛盾，或涉及新 token / 新组件 / 新页面结构时，升级为全量台账。

## 4. 数据边界（只留判断）

指标与 verse 页面只有链上数据路径，没有通用第二数据源、构建开关或样本快照；`/airdrop` 是唯一例外，经同仓 `/api/airdrop/*` 服务端路由读取 Airdrop API 与审核快照，浏览器不得直连。客户端可取数的面以 `eslint.config.mjs` 的 import 白名单为准；钱包与浏览器只读通道见 `lib/web3/README.md`。

- 缺失字段一律 `null`，禁止用 `0` 或近似值顶替。null 槽默认整槽不渲染；结构必须撑住时才渲染 `unavailable` 占位（经济体卡信号区、首页 KPI 带，登记在 `components/design-system/component-contract.md`）。
- 跨链聚合槽（累计募集、参与人数、市值、供应量）是**可读链的部分和**：某条链读失败就跳过它、显示其余链的汇总，绝不因一条链失败把整槽置 null。
- 「数据拿不到」从不构成禁用功能或交白屏的理由。只有链上确实没有的字段才降级为 null 槽。

## 5. 视觉与文案

硬约束正文：`docs/design-system/README.md` §3（十条，没有页面豁免）。动 UI 前按 `DESIGN.md` → `components/design-system/tokens.css` → 组件契约的顺序读；token、组件、文案规则在 `docs/design-system/`（foundations / components / patterns / copy-and-i18n）。组件契约是**索引 + 分册**：先读 `component-contract.md` 的分册索引，再按域读 `contracts/<域>.md`（`verse.md` 最大，只在碰该页时读）。加 token 要同时扩 `tokens.css` 并在 `token-contract.md` 登记；新领域组件在 `components.md` 登记 API；没登记就是没做完。

品牌方向、色板、字体角色、密度由用户拍板：停手，问。永远不要用「解释」关掉一个视觉缺陷。

任何用户看得见的样式变化——组件、样式、布局、间距、颜色、图标，包括改了渲染的「纯重构」——都要在真实浏览器里走一遍（`agent-browser`），按受影响状态分别截图，zh 与 en 各一轮，含 loading / pending / success / error / empty，然后过两道闸（只改文案、不改样式与布局的，不需要走这一道）：

1. **完整性**：无溢出、无裁切、无错位、无非预期折行；间距符合节奏。
2. **品质**：按 `impeccable` 的四维（识别度、和谐、细节——像素对齐与 hover/focus/selected/disabled、最佳实践对照 `DESIGN.md` 与反模式清单）评审。改布局结构、交互流、信息层级或视觉方向的（含任何新页面）要跑完整 `impeccable critique`；只在既有 token 与模式里换值的，至少过四维自检。拿不准时按大改动处理。

「进不去那个状态」不是跳过理由，先把路径搭出来（harness、测试账号）。构建与单测通过不算 UI 验证。`pnpm test:e2e` 只做冒烟 + axe，不判设计品质，也不覆盖弹窗与瞬态，永远不能替代这道闸。交付前必须实际查看截图（不能只凭 DOM 断言），交付说明附关键帧截图路径，并分开写两条结论：完整性（溢出/裁切/错位/折行/间距）和品质（必须写出四维自检结论：识别度、和谐、细节、最佳实践一致性；大改跑 `impeccable critique` 并写结果）；只贴截图路径或只说“已截图”不算完成。

## 6. 钱包

两条连接路径、一条执行面：业务代码不按钱包品牌分支。客户端写只走 `getActiveEip1193Provider()`；读走该 provider 或在册的浏览器只读端点表。连接、持久化、登出竞态、换链与无 App ID 退化由 `lib/web3/README.md` 说了算。

## 7. 文档

文档只写现行状态和它的 why：不写日期、不写决议编号、不写沿革叙事、不抄别处的清单（给指针）。生成物（中文字体子集、设计冻结清单、lock 摘要）禁止手改：改输入，跑闸门点名的那条生成命令，再跑闸门。

## 8. Skill 加载

开工第一步跑 `pnpm skill:route --task "<一句话说清这次要做什么>"`，它按 `scripts/agent-text/skills.json` 的触发词表输出该加载的 skill 与真实路径——**先加载，再动手**，并在首条回复写明 `SKILL: <名字>` 或 `SKILL: none`。

宿主按能力退让，不按品牌分支：

- Claude Code：仓库内 `.claude/settings.json` 挂了 `UserPromptSubmit`，命中即注入、不命中静默——这一步由环境代跑。
- ZCode：仓库级 `.zcode/config.json` 挂 `UserPromptSubmit`（无触发词按设计静默）；项目级钩子受 workspace 信任门，每会话在客户端批准一次，未批准即静默。是否真的注入进上下文，以首条回复有无 `SKILL:` 为判据。
- Codex 等其余只读 `AGENTS.md`、没有提示钩子的宿主：上面那行命令就是唯一入口，不能跳过。

项目级 skill 的唯一登记面是 `.agents/skills/`，读它的宿主（含 ZCode）不需要逐宿主复制；`.claude/skills`、`.zcode/skills` 只是可选的附加面，缺项是刻意精简、不是缺陷。`pnpm skill:route:doctor` 只把断链（指向不存在的 `SKILL.md`）当失败，`--link` 默认只修断链，`--all` 才会全量复制。

不要凭记忆编 skill 名；项目级 skill 在 `.agents/skills/`，登记在 `scripts/agent-text/registry.json`，`pnpm check:agent-text` 保证目录、注册表、触发词表三者一致。路由质量由 `pnpm skill:route:bench` 的用例钉住（误命中比漏命中更贵）。skill 的通用建议与本仓设计系统、token、组件契约冲突时，以本仓为准。

## 9. 闸门管不到的运维坑

- `pnpm build` 与正在运行的服务不能重叠（重建后的 `.next` 会混新旧 chunk）。重建后按 PID 杀掉旧的 `next start`；`pkill -f` 会连自己一起杀。
- `next start` 读的是编译进 `routes-manifest.json` 的 header 快照：`headers()` 的改动只有在 `BUILD_ID` 比 `next.config.ts` 新的那次重建之后才验得准。
- 测试网跨链包由 LayerZero 的 DVN 自动投递：等它落地，不要重建 owner 签名 relay，也不要做「一键重试」服务端动作。跨链状态弹窗里的**用户自付**重试是唯一例外——那是用户自己钱包发出的开放 `lzReceive` 调用、自付费用，主网同样禁止改成赞助或服务端中继。
- `tests/integration/` 由 `ANVIL_URL` 门控，CI 与 pre-push 都不跑。推送区间命中 `lib/web3/`、`contracts/abi/`、`deployments/`、`subgraph/`、`tests/integration/` 或 lockfile 时要跑一次；pre-push 会打印准确命令与 seed 脚本。

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
