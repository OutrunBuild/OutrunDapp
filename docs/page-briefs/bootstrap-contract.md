# Bootstrap Contract — 工作区与脚手架所有权

> 违反本契约的任何脚手架/依赖操作 = 变更门阻断。

## 1. 所有权与规则

| 文件/职责 | 规则 |
|---|---|
| `package.json`（`outrun-dapp`，private，engines `node 26.x`/`pnpm 12.30.1`，`packageManager: pnpm@12.30.1`） | **只允许增量添加** architecture §3 已锁版本的依赖；发现 §3 之外依赖即停止并报告 |
| `pnpm-workspace.yaml`（`packages: ['.', 'subgraph', 'vendor/typescript-bridge']`；override `@typescript/old: npm:typescript@6.0.3`；`allowBuilds` 构建脚本白名单） | 不得创建第二套 alias/override 规则 |
| `pnpm-lock.yaml`（sha256 见 `docs/page-briefs/pnpm-lock.sha256`） | 依赖增量后必须重新运行 `rtk node scripts/write-file-hash.mjs --input pnpm-lock.yaml --output docs/page-briefs/pnpm-lock.sha256 --replace`（重出守卫拒绝不带 `--replace` 的覆盖，重出必须显式带上），再过 `rtk pnpm check:lock-hash`（记录与锁文件不一致即 FAIL） |
| 双编译器断言 | `test "$(rtk pnpm exec tsc --version)" = "Version 7.1.2"`；`test "$(rtk node -p "require('typescript').version")" = "6.0.3"`；任何依赖变更后复跑两条断言 |
| `.node-version`(26.15.1) / `.prettierrc.json` / `.prettierignore` / `scripts/check-runtime.mjs` / `scripts/bootstrap-pnpm.mjs` / `scripts/pnpm-pin.mjs`（部署/CI bootstrap，含 `--check-only` 模式；`pnpm-pin` 从 `packageManager` fail-loud 解析钉住版本） | 固定校验语义：Node 精确 patch、运行中的 pnpm 等于 `packageManager` 钉住值（全局 pnpm 由 npm `--ignore-scripts` 安装）；`check-runtime --strict` 每次变更门复跑 |

## 2. 锁定工具链（全部精确版本，禁 caret/range；下列为契约断言对象、非全集——全集以 architecture §3 与 package.json 为准）

devDependencies：`typescript7@npm:typescript@7.1.2`、`typescript@link:./vendor/typescript-bridge`（bin/tsc 走 TS 7.1.2 CLI，require 转发 TS 6.0.3 API）、`vitest@5.1.2`、`vite@8.4.4`、`prettier@3.10.3`、`@types/node@26.6.12`；dependencies：`zod@4.6.7`。

## 3. 脚手架红线

1. 本仓库**已有非空 package.json** → **禁止**运行 `create-next-app`（或任何全量脚手架）；应用骨架按 architecture §4 目录手工增量搭建。
2. 导入/搬运代码必须过 `scripts/check-architecture-compliance.mjs`（不得另写旁路规则）。
3. 生产分支只返回真实数据 repository 或结构化 unavailable 状态，**永不回退到预置数据**（resolver 强制）。

## 4. Git

本目录纳入版本控制。合约仓（Memeverse/OutStake）只读，不得切换/合并/修改（基线推进必须经用户授权，并同步更新 source-map §1）。
