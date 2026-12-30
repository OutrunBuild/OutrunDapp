#!/usr/bin/env node
// Prints the agent-text audit report to stdout from the registry.
//
//   pnpm audit:agent-text
//
// Nothing is written to the repo: the enforcement lives in scripts/agent-text/registry.json
// (claims, `absent` fragments) checked by check:agent-text. A committed report would only
// narrate what those files already enforce, so the report is generated on demand instead.

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');

const registry = JSON.parse(readFileSync(join(REPO, 'scripts/agent-text/registry.json'), 'utf8'));
const benchCases = JSON.parse(
  readFileSync(join(REPO, 'scripts/agent-text/skill-route-bench.json'), 'utf8'),
).cases;
if (!Array.isArray(benchCases)) {
  throw new Error('scripts/agent-text/skill-route-bench.json has no cases array');
}

const bytes = (abs) => {
  try {
    return statSync(abs).isDirectory() ? dirBytes(abs) : statSync(abs).size;
  } catch {
    return 0;
  }
};
function dirBytes(abs) {
  let total = 0;
  for (const entry of readdirSync(abs, { withFileTypes: true })) {
    const child = join(abs, entry.name);
    if (entry.isDirectory()) total += dirBytes(child);
    else total += statSync(child).size;
  }
  return total;
}

const rows = Object.entries(registry.corpus)
  .map(([file, meta]) => ({
    file,
    role: meta.role,
    readBy: meta.readBy,
    bytes: bytes(join(REPO, file)),
  }))
  .sort((a, b) => b.bytes - a.bytes);

const skillsDir = join(REPO, '.agents/skills');
const skills = existsSync(skillsDir)
  ? readdirSync(skillsDir, { withFileTypes: true })
      .map((entry) => {
        const abs = join(skillsDir, entry.name);
        const skillMd = join(abs, 'SKILL.md');
        return {
          name: entry.name,
          skillBytes: existsSync(skillMd) ? statSync(skillMd).size : 0,
          totalBytes: dirBytes(abs),
        };
      })
      .sort((a, b) => b.skillBytes - a.skillBytes)
  : [];

const claims = registry.claims ?? [];
const byDisposition = {
  enforced: claims.filter((c) => c.disposition === 'enforced'),
  delete: claims.filter((c) => c.disposition === 'delete'),
  judgment: claims.filter((c) => c.disposition === 'judgment'),
};

const table = (headers, body) =>
  [`| ${headers.join(' | ')} |`, `| ${headers.map(() => '---').join(' | ')} |`, ...body].join('\n');

const fmtBytes = (n) => n.toLocaleString('en-US');

const inventoryTable = table(
  ['文件', '角色', '读取时机', '字节'],
  rows.map((r) => `| \`${r.file}\` | ${r.role} | ${r.readBy} | ${fmtBytes(r.bytes)} |`),
);

const skillsTable = table(
  ['Skill', 'SKILL.md 字节', '整目录字节'],
  skills.map((s) => `| \`${s.name}\` | ${fmtBytes(s.skillBytes)} | ${fmtBytes(s.totalBytes)} |`),
);

const dispositionTable = table(
  ['判定', '条数', '处置'],
  [
    `| 已被机器强制（enforced） | ${byDisposition.enforced.length} | 删掉散文，指向执行体 |`,
    `| 纯复述代码或类型（delete） | ${byDisposition.delete.length} | 已删除，并由闸门禁止回填 |`,
    `| 不可机械化的判断（judgment） | ${byDisposition.judgment.length} | 保留，压缩到一段 |`,
  ],
);

const report = `# Agent 文本审计报告

## 方法

仓库里每一段面向 Agent 的散文按三态判定：**已被机器强制**（有脚本、lint、类型或测试兜底）、**纯复述代码或类型**（删除）、**不可机械化的判断**（保留）。可强制的规则先落成检查，再删散文；删掉的句子以 \`absent\` 片段登记在 \`scripts/agent-text/registry.json\`，回填即失败。

## 1. 清单

根指令 \`AGENTS.md\` 现为 ${fmtBytes(inventoryBytes(rows, 'AGENTS.md'))} 字节；语料合计 ${fmtBytes(rows.reduce((sum, r) => sum + r.bytes, 0))} 字节；项目级 Skill 目录合计 ${fmtBytes(skills.reduce((sum, s) => sum + s.totalBytes, 0))} 字节（其中 \`SKILL.md\` 常驻候选，其余按需加载）。

${inventoryTable}

### 项目级 Skill

${skillsTable}

## 2. 判定分布

${dispositionTable}

## 3. 复发失败模式 → 检查，不是新散文

| 复发模式 | 落成的检查 |
| --- | --- |
| 指令文件回涨成手册 | \`agents-budget\` |
| 命令表与真实脚本漂移 | \`no-command-table\` + \`scripts/gates.mjs\` |
| Skill 目录与登记不同步 | \`skills-registry\` |
| 附加面里的断链（指向不存在的 SKILL.md） | \`pnpm skill:route:doctor\` |
| 触发词表与真实说法脱节 | \`pnpm skill:route:bench\`（${benchCases.length} 例，误命中比漏命中更贵） |
| 新文档悄悄进入上下文 | \`corpus\` |
| \`.gitignore\` 吃掉源码目录，Tailwind 不产出工具类 | \`gitignore-surface\` |
| base-ui 误用 \`asChild\` | \`no-aschild\` |
| 业务代码按钱包品牌分支 | \`wallet-brand\` + 带理由的白名单 |
| 生产类型/函数叫 Mock/Sample/Prototype | \`production-naming\` |
| 手拼 locale 前缀 | \`manual-locale-prefix\` |
| 剪掉的散文被悄悄写回 | \`registry\` 的 \`delete\` 断言 |

新增规则的顺序固定：先写带负路径用例的检查，接入 \`tests/unit/agent-text.test.ts\`，再删散文，最后在注册表登记 \`absent\` 片段。
`;

function inventoryBytes(rows, file) {
  return rows.find((r) => r.file === file)?.bytes ?? 0;
}

console.log(report);
console.log(`audit-agent-text OK (${rows.length} docs, ${skills.length} skills)`);
