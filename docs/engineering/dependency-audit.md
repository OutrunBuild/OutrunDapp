# 依赖审计闸

生产依赖链上的 advisory 由 `scripts/check-dependency-audit.mjs` 把关。CI 在 `pnpm install --frozen-lockfile` 之后运行它；pre-push 在推送区间触及依赖面（lockfile、`pnpm-workspace.yaml`、登记册、闸脚本）时先跑它，失败即中止推送；本地交付前跑同一条命令：

```bash
pnpm node scripts/check-dependency-audit.mjs
```

## 1. 判定

闸读取 `pnpm audit --json` 的输出，按 finding 的 `dev` 标志区分生产链与 dev 链。audit 端点固定为 `https://registry.npmjs.org`：本机默认镜像是 npmmirror，没有 audit 端点。

| 情形 | 结果 |
|---|---|
| 生产链 advisory 没有登记 | FAIL，列出模块@版本、严重度、GHSA、修复范围与一条依赖路径 |
| 登记在有效期内（`revisitBy` 当日仍有效，UTC 次日起过期） | 通过 |
| 登记已过 `revisitBy` | FAIL，要求重新分诊或修复 |
| 登记对应的 advisory 已不再出现在生产链（含降级为仅 dev 链） | FAIL，要求删除登记 |
| 仅 dev 链的 advisory | 不阻断，按模块聚合后打印一行，通过与否都打印 |
| 登记的 `module` 与 advisory 的模块不一致 | exit 2 |

登记册或 audit 负载不可读（非 JSON、缺字段、advisory 没有 `findings`、日期不真实）时 exit 2：闸不在读不懂的输入上放行。live 时钟与 `--today` 都按 UTC 日判定到期，同一天的实跑与时钟重放结论一致。

离线与诊断参数：`--audit-json <file>` 用保存的 `pnpm audit --json` 负载评估，不联网；`--registry <file>` 指定登记册；`--today <YYYY-MM-DD>` 固定时钟；`--registry-only` 只验登记册的形状与有效期，没有 audit 负载所以不判定失效。

## 2. 登记册

`docs/security/accepted-advisories.json`，每条登记对应一个 GHSA：

```json
{
  "ghsa": "GHSA-xxxx-xxxx-xxxx",
  "module": "uuid",
  "severity": "moderate",
  "reason": "为什么现在不修",
  "evidence": "可复跑的证据",
  "acceptedOn": "<YYYY-MM-DD>",
  "revisitBy": "<YYYY-MM-DD>"
}
```

- `reason`：被上游钉在够不着修复版的范围、漏洞面在本应用不可达，两点都要写。
- `evidence`：可复跑的证据——`pnpm why` 路径、产物里的字面量检索结论、应用内调用点检索。
- `revisitBy`：距 `acceptedOn` 不得超过登记册的 `maxAcceptanceDays`；过了这一天闸变红，逼一次重新分诊。

## 3. 处置顺序

1. 声明范围已容纳修复版：只刷 lockfile（`pnpm update <包> --depth Infinity`），不加 override。
2. 声明范围够不着，或该包是 pnpm 不会随 `update` 联动的自动安装 peer：在 `pnpm-workspace.yaml` 的 `overrides` 里钉 `<包>@<修复线最新 patch>: <同一版本>`。选择子按 `semver.intersects(选择子, 声明范围)` 命中，消费方范围整体越过该版本后自动失效。例外：声明范围为 `*` 的消费方（isows、isomorphic-ws 对 ws 的 peer 就是 `*`）与任何选择子恒相交，override 不会自行失效，是一道要人工移除的常驻 pin；它只是落后而没有新 advisory 时闸不报。
3. 需要跨 major 且被上游钉死：登记为已接受。

改 `pnpm-lock.yaml` 后按 `AGENTS.md` §1.5 重出 `docs/page-briefs/pnpm-lock.sha256`，再跑 `pnpm check:lock-hash` 对账（入 vitest contract gates，`pnpm test` / pre-push / CI 同跑）。

## 4. dev 链

不阻断。dev 链是构建与测试工具，其中 `decompress` 这类条目没有修复版，阻断会让闸永久变红；新增 dev 链条目会在输出里以一行摘要出现，由人工判断。
