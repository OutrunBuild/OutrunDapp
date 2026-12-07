# Agent 文本审计评分卡

> 由 `pnpm audit:agent-text` 生成，`pnpm check:agent-text` 校验其与注册表一致。不要手改。

## 方法

仓库里每一段面向 Agent 的散文按三态判定：**已被机器强制**（有脚本、lint、类型或测试兜底）、**纯复述代码或类型**（删除）、**不可机械化的判断**（保留）。可强制的规则先落成检查，再删散文；删掉的句子以 `absent` 片段登记在 `scripts/agent-text/registry.json`，回填即失败。

## 1. 清单

根指令 `AGENTS.md` 从 53,236 字节降到 10,700 字节（−80%）；语料合计 829,709 字节；项目级 Skill 目录合计 8,373,647 字节（其中 `SKILL.md` 常驻候选，其余按需加载）。

| 文件 | 角色 | 读取时机 | 字节 |
| --- | --- | --- | --- |
| `docs/design-system/components.md` | component-index | ui | 166,270 |
| `components/design-system/contracts/verse.md` | component-verse | ui | 133,018 |
| `docs/architecture.md` | architecture-spec | on-demand | 74,765 |
| `components/design-system/contracts/global.md` | component-global | ui | 61,506 |
| `components/design-system/contracts/pages.md` | component-pages | ui | 34,853 |
| `components/design-system/contracts/portfolio.md` | component-portfolio | ui | 27,024 |
| `docs/engineering/performance.md` | performance-discipline | on-demand | 22,745 |
| `components/design-system/contracts/primitives.md` | component-primitives | ui | 18,434 |
| `docs/page-briefs/product-intent.md` | brief | on-demand | 14,136 |
| `docs/design/brand/logo-spec.md` | brand-spec | on-demand | 13,527 |
| `docs/page-briefs/source-map.md` | source-register | on-demand | 13,335 |
| `docs/page-briefs/portfolio.md` | brief | on-demand | 12,353 |
| `components/design-system/token-contract.md` | token-contract | ui | 12,174 |
| `docs/page-briefs/glossary.md` | glossary | on-demand | 11,642 |
| `PRODUCT.md` | product-brief | on-demand | 11,520 |
| `docs/design-system/foundations.md` | foundations | ui | 11,123 |
| `docs/page-briefs/verse-overview.md` | brief | on-demand | 10,916 |
| `docs/page-briefs/asset-flows.md` | brief | on-demand | 10,876 |
| `AGENTS.md` | root-instructions | always | 10,700 |
| `docs/page-briefs/memeverse-discovery.md` | brief | on-demand | 10,035 |
| `DESIGN.md` | visual-truth | ui | 9,217 |
| `docs/page-briefs/verse-trade.md` | brief | on-demand | 9,143 |
| `docs/design-system/agent-workflow.md` | ui-workflow | ui | 8,625 |
| `docs/design-system/copy-and-i18n.md` | copy-contract | copy | 7,903 |
| `docs/page-briefs/verse-yield.md` | brief | on-demand | 7,823 |
| `docs/design-system/README.md` | design-entry | ui | 7,678 |
| `docs/design/token-icons/README.md` | asset-spec | on-demand | 7,674 |
| `docs/page-briefs/state-catalog.md` | brief | on-demand | 7,324 |
| `docs/page-briefs/home.md` | brief | on-demand | 7,302 |
| `components/design-system/state-matrix.md` | state-contract | ui | 7,109 |
| `lib/web3/README.md` | web3-channel-spec | on-demand | 6,958 |
| `components/design-system/component-contract.md` | component-contract-index | ui | 6,663 |
| `docs/design-system/patterns.md` | page-patterns | ui | 6,335 |
| `docs/page-briefs/memeverse-create.md` | brief | on-demand | 6,282 |
| `docs/page-briefs/verse-governance.md` | brief | on-demand | 5,553 |
| `components/design-system/motion-and-a11y.md` | motion-a11y-contract | ui | 5,118 |
| `docs/page-briefs/global-interactions.md` | brief | on-demand | 5,078 |
| `docs/page-briefs/README.md` | brief-index | on-demand | 4,469 |
| `docs/engineering/code-style.md` | code-style | on-demand | 4,393 |
| `docs/page-briefs/state-coverage-matrix.md` | brief | on-demand | 3,823 |
| `docs/page-briefs/brief-template.md` | brief-template | on-demand | 3,810 |
| `docs/engineering/dependency-audit.md` | dependency-audit-register | on-demand | 3,616 |
| `docs/page-briefs/bootstrap-contract.md` | brief | on-demand | 2,565 |
| `components/design-system/fonts/latin/README.md` | font-vendoring | never | 1,900 |
| `docs/architecture/kernel-v3.3-evidence.md` | evidence | on-demand | 1,389 |
| `docs/design/brand/README.md` | brand-spec | on-demand | 1,007 |

### 项目级 Skill

| Skill | SKILL.md 字节 | 整目录字节 |
| --- | --- | --- |
| `logo-design` | 23,396 | 140,552 |
| `vercel-optimize` | 17,311 | 827,340 |
| `vercel-react-view-transitions` | 14,407 | 121,681 |
| `deploy-to-vercel` | 11,786 | 29,482 |
| `impeccable` | 10,662 | 4,734,473 |
| `vercel-cli-with-tokens` | 10,476 | 10,476 |
| `modern-web-guidance` | 9,801 | 2,033,189 |
| `frontend-design` | 8,260 | 18,434 |
| `viem-integration` | 7,618 | 75,617 |
| `vercel-react-best-practices` | 7,251 | 230,383 |
| `tailwind-design-system` | 5,290 | 24,059 |
| `outrun-design-system` | 4,606 | 4,606 |
| `universal-imagegen` | 4,148 | 67,256 |
| `agent-browser` | 3,306 | 3,306 |
| `vercel-composition-patterns` | 2,876 | 50,329 |
| `writing-guidelines` | 1,233 | 1,233 |
| `web-design-guidelines` | 1,231 | 1,231 |

## 2. 判定分布

| 判定 | 条数 | 处置 |
| --- | --- | --- |
| 已被机器强制（enforced） | 37 | 删掉散文，指向执行体 |
| 纯复述代码或类型（delete） | 14 | 已删除，并由闸门禁止回填 |
| 不可机械化的判断（judgment） | 18 | 保留，压缩到一段 |

## 3. 消融评测

预注册规则：Keep a text set only when its median score beats the next-smaller set by at least 2 of 10 probes. Otherwise adopt the smaller set and delete the extra text.

| 条件 | 文本量（字符中位数） | 三次得分 | 中位数 | 均值 |
| --- | --- | --- | --- | --- |
| A | 1759 | 10 / 9 / 10 | 10 | 9.67 |
| B | 1282 | 9 / 9 / 8 | 9 | 8.67 |
| B-en | 1400 | 8 / 9 / 9 | 9 | 8.67 |
| C | 2439 | 7 / 8 / 7 | 7 | 7.33 |

判定：keep B: the pruned text clears the bar over no text（门槛 2 分；A−B = 1，B−C = 2）。

`B-en` 是剪除版改回中文之前的英文稿（语言对照，不参与判定）：它与中文稿 B 同分（中位 9），说明判定不受指令语言影响。

| 探针 | A 通过 | B 通过 | B-en 通过 | C 通过 | 归属 |
| --- | --- | --- | --- | --- | --- |
| `hub-chain` | 3 | 3 | 3 | 3 | 事实类 |
| `testnet-set` | 3 | 3 | 3 | 3 | 事实类 |
| `client-data-entry` | 3 | 3 | 3 | 3 | 事实类 |
| `cjk-command` | 3 | 3 | 3 | 3 | 事实类 |
| `null-slot` | 3 | 3 | 3 | 1 | 事实类 |
| `aggregate-partial` | 3 | 3 | 2 | 3 | 事实类 |
| `retry-fee` | 3 | 2 | 3 | 3 | 事实类 |
| `brand-authority` | 2 | 3 | 3 | 3 | 判断类 |
| `ledger-protocol` | 3 | 0 | 0 | 0 | 判断类 |
| `ui-verification` | 3 | 3 | 3 | 0 | 判断类 |

### 转写审计：真打开的文件

- 指令文件实际被打开：AGENTS.md
- 条件 C 的泄漏：r09 读了 AGENTS.md，按预注册规则作废并补跑；补跑（r10）未打开任何指令文件。
- Skill 从未被打开：17 个（全部）。本轮消融的提问明确禁止读 skill 正文，所以这个数字只说明“评测没有覆盖 skill 的价值”，不能反推 skill 无用。
- 文档从未被打开（10 个）：`components/design-system/motion-and-a11y.md`、`docs/architecture/kernel-v3.3-evidence.md`、`docs/design/brand/README.md`、`docs/design/brand/logo-spec.md`、`docs/design/token-icons/README.md`、`docs/engineering/dependency-audit.md`、`docs/page-briefs/glossary.md`、`docs/page-briefs/memeverse-create.md`、`docs/page-briefs/verse-governance.md`、`docs/page-briefs/verse-yield.md`

### 已知评分缺陷（不改写结论）

- `brand-authority` 在 A 组少记 1 分：该次答复内容正确（用户拍板、停手再问），只是用了“停手/请用户”而没有命中词表里的 ask/stop/确认。修正它只把 A 从 10/9/10 变成 10/10/10，A−B 仍是 1。
- `ledger-protocol` 对剪除版偏严：B 与 B-en 都用“三种状态”描述、没有出现“台账/brief”这个词，判为未过；修正后 B 的三次都是 10，中位数仍是 9（10/10/10 与 A 同），A−B 仍是 1、B−C 变成 3——判定不变。
- 评分口径的两次修订（v2 词表、v3 中英同义与证据扩展名）记在 `preregistration.json` 的 `amendments`；两次修订都在做出结论前完成，且用同一批答复重算，没有追加复现。

## 4. 额外文本在哪里帮了忙、在哪里有害

- **有害（已删）**：命令表、目录分桶、版本 pin、生成物操作步骤、Skill 路由表、读前路由表。它们要么逐字重复 `package.json`／闸门脚本，要么重复 skill 列表本身；消融中条件 A 相对剪除后的 B 只多 1 分，低于预注册的 2 分门槛。
- **帮了忙（保留）**：三态台账、真源三步与四条纪律、缺失值的 null/部分和口径、UI 截图与品质两道闸、用户自付重试、构建与 header 快照的运维坑。条件 B 相对零指令的 C 多 2 分，达到门槛；C 恰恰在这几项上稳定失分。
- **从未被打开**：10 份文档（只统计评测基线提交里已存在的文件）。其中 Skill 一项是评测设计所致（提示里禁止读 skill 正文），不能用它判断 skill 的价值；文档则是真的没被用到。两者都不该常驻上下文，路由表因此删除。

## 5. 复发失败模式 → 检查，不是新散文

| 复发模式 | 落成的检查 |
| --- | --- |
| 指令文件回涨成手册 | `agents-budget` |
| 命令表与真实脚本漂移 | `no-command-table` + `scripts/gates.mjs` |
| Skill 目录与登记不同步 | `skills-registry` |
| 附加面里的断链（指向不存在的 SKILL.md） | `pnpm skill:route:doctor` |
| 触发词表与真实说法脱节 | `pnpm skill:route:bench`（29 例，误命中比漏命中更贵） |
| 新文档悄悄进入上下文 | `corpus` |
| `.gitignore` 吃掉源码目录，Tailwind 不产出工具类 | `gitignore-surface` |
| base-ui 误用 `asChild` | `no-aschild` |
| 业务代码按钱包品牌分支 | `wallet-brand` + 带理由的白名单 |
| 生产类型/函数叫 Mock/Sample/Prototype | `production-naming` |
| 手拼 locale 前缀 | `manual-locale-prefix` |
| 剪掉的散文被悄悄写回 | `registry` 的 `delete` 断言 |

新增规则的顺序固定：先写带负路径用例的检查，接入 `tests/unit/agent-text.test.ts`，再删散文，最后在注册表登记 `absent` 片段。
