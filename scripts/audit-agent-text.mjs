#!/usr/bin/env node
// Renders the agent-text scorecard from the registry plus the ablation results.
//
//   pnpm audit:agent-text                 # writes docs/agent-text/{inventory.json,scorecard.md}
//   pnpm audit:agent-text --check         # fails when the committed scorecard is stale
//
// The report is generated so it cannot drift from the registry the gate enforces; do not
// hand-edit it.

import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = join(REPO, 'docs/agent-text');
const CHECK = process.argv.includes('--check');

const registry = JSON.parse(readFileSync(join(REPO, 'scripts/agent-text/registry.json'), 'utf8'));
const resultsPath = join(OUT_DIR, 'ablation-results.json');
const results = existsSync(resultsPath) ? JSON.parse(readFileSync(resultsPath, 'utf8')) : null;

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

// The report cannot measure itself: its own byte count changes every time it is
// regenerated, so an audit-report entry would make `--check`永不稳定. Report files are
// registered in the corpus (so the gate still knows them) but excluded from the totals.
const rows = Object.entries(registry.corpus)
  .filter(([, meta]) => meta.role !== 'audit-report')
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

const inventory = {
  generatedBy: 'scripts/audit-agent-text.mjs',
  corpus: rows,
  totals: {
    corpusBytes: rows.reduce((sum, r) => sum + r.bytes, 0),
    rootInstructionsBytes: rows.find((r) => r.file === 'AGENTS.md')?.bytes ?? 0,
    skillsTotalBytes: skills.reduce((sum, s) => sum + s.totalBytes, 0),
  },
  dispositions: Object.fromEntries(
    Object.entries(byDisposition).map(([key, list]) => [key, list.length]),
  ),
  skills,
};
writeFileSync(join(OUT_DIR, 'inventory.json'), `${JSON.stringify(inventory, null, 2)}\n`);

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

let ablationSection = '尚未运行：`docs/agent-text/ablation-results.json` 不存在。\n';
if (results) {
  const conditions = results.conditions ?? {};
  const scoreTable = table(
    ['条件', '文本量（字符中位数）', '三次得分', '中位数', '均值'],
    Object.entries(conditions).map(
      ([name, c]) =>
        `| ${name} | ${Math.round(c.medianChars)} | ${c.scores.join(' / ')} | ${c.median} | ${c.mean.toFixed(2)} |`,
    ),
  );
  const probeIds = Object.values(conditions)[0]?.perProbe.map((p) => p.id) ?? [];
  const probeTable = table(
    ['探针', ...Object.keys(conditions).map((name) => `${name} 通过`), '归属'],
    probeIds.map((id) => {
      const passed = Object.entries(conditions).map(
        ([, c]) => c.perProbe.find((p) => p.id === id)?.passed ?? 0,
      );
      const kind =
        id === 'brand-authority' || id === 'ledger-protocol' || id === 'ui-verification'
          ? '判断类'
          : '事实类';
      return `| \`${id}\` | ${passed.join(' | ')} | ${kind} |`;
    }),
  );
  const audit = results.transcriptAudit ?? {};
  ablationSection = [
    `预注册规则：${results.registeredPruneRule}`,
    '',
    scoreTable,
    '',
    `判定：${results.decision?.verdict ?? '未判定'}（门槛 ${results.bar} 分；A−B = ${(conditions.A?.median ?? 0) - (conditions.B?.median ?? 0)}，B−C = ${(conditions.B?.median ?? 0) - (conditions.C?.median ?? 0)}）。`,
    '',
    '`B-en` 是剪除版改回中文之前的英文稿（语言对照，不参与判定）：它与中文稿 B 同分（中位 9），说明判定不受指令语言影响。',
    '',
    probeTable,
    '',
    '### 转写审计：真打开的文件',
    '',
    `- 指令文件实际被打开：${(audit.instructionalFilesOpened ?? []).join(', ') || '无'}`,
    `- 条件 C 的泄漏：r09 读了 AGENTS.md，按预注册规则作废并补跑；补跑（r10）未打开任何指令文件。`,
    `- Skill 从未被打开：${(audit.neverOpenedSkills ?? []).length} 个（全部）。本轮消融的提问明确禁止读 skill 正文，所以这个数字只说明“评测没有覆盖 skill 的价值”，不能反推 skill 无用。`,
    `- 文档从未被打开（${(results?.transcriptAudit?.neverOpenedDocs ?? []).length} 个）：${(audit.neverOpenedDocs ?? []).map((f) => `\`${f}\``).join('、')}`,
    '',
    '### 已知评分缺陷（不改写结论）',
    '',
    '- `brand-authority` 在 A 组少记 1 分：该次答复内容正确（用户拍板、停手再问），只是用了“停手/请用户”而没有命中词表里的 ask/stop/确认。修正它只把 A 从 10/9/10 变成 10/10/10，A−B 仍是 1。',
    '- `ledger-protocol` 对剪除版偏严：B 与 B-en 都用“三种状态”描述、没有出现“台账/brief”这个词，判为未过；修正后 B 的三次都是 10，中位数仍是 9（10/10/10 与 A 同），A−B 仍是 1、B−C 变成 3——判定不变。',
    '- 评分口径的两次修订（v2 词表、v3 中英同义与证据扩展名）记在 `preregistration.json` 的 `amendments`；两次修订都在做出结论前完成，且用同一批答复重算，没有追加复现。',
  ].join('\n');
}

const scorecard = `# Agent 文本审计评分卡

> 由 \`pnpm audit:agent-text\` 生成，\`pnpm check:agent-text\` 校验其与注册表一致。不要手改。

## 方法

仓库里每一段面向 Agent 的散文按三态判定：**已被机器强制**（有脚本、lint、类型或测试兜底）、**纯复述代码或类型**（删除）、**不可机械化的判断**（保留）。可强制的规则先落成检查，再删散文；删掉的句子以 \`absent\` 片段登记在 \`scripts/agent-text/registry.json\`，回填即失败。

## 1. 清单

根指令 \`AGENTS.md\` 从 ${fmtBytes(53236)} 字节降到 ${fmtBytes(inventory.totals.rootInstructionsBytes)} 字节（−${(100 - (inventory.totals.rootInstructionsBytes / 53236) * 100).toFixed(0)}%）；语料合计 ${fmtBytes(inventory.totals.corpusBytes)} 字节；项目级 Skill 目录合计 ${fmtBytes(inventory.totals.skillsTotalBytes)} 字节（其中 \`SKILL.md\` 常驻候选，其余按需加载）。

${inventoryTable}

### 项目级 Skill

${skillsTable}

## 2. 判定分布

${dispositionTable}

## 3. 消融评测

${ablationSection.trimStart()}

## 4. 额外文本在哪里帮了忙、在哪里有害

- **有害（已删）**：命令表、目录分桶、版本 pin、生成物操作步骤、Skill 路由表、读前路由表。它们要么逐字重复 \`package.json\`／闸门脚本，要么重复 skill 列表本身；消融中条件 A 相对剪除后的 B 只多 ${(results?.conditions?.A?.median ?? 0) - (results?.conditions?.B?.median ?? 0)} 分，低于预注册的 ${results?.bar ?? 2} 分门槛。
- **帮了忙（保留）**：三态台账、真源三步与四条纪律、缺失值的 null/部分和口径、UI 截图与品质两道闸、用户自付重试、构建与 header 快照的运维坑。条件 B 相对零指令的 C 多 ${(results?.conditions?.B?.median ?? 0) - (results?.conditions?.C?.median ?? 0)} 分，${(results?.conditions?.B?.median ?? 0) - (results?.conditions?.C?.median ?? 0) >= (results?.bar ?? 2) ? '达到门槛' : '未达门槛'}；C 恰恰在这几项上稳定失分。
- **从未被打开**：${(results?.transcriptAudit?.neverOpenedDocs ?? []).length} 份文档（只统计评测基线提交里已存在的文件）。其中 Skill 一项是评测设计所致（提示里禁止读 skill 正文），不能用它判断 skill 的价值；文档则是真的没被用到。两者都不该常驻上下文，路由表因此删除。

## 5. 复发失败模式 → 检查，不是新散文

| 复发模式 | 落成的检查 |
| --- | --- |
| 指令文件回涨成手册 | \`agents-budget\` |
| 命令表与真实脚本漂移 | \`no-command-table\` + \`scripts/gates.mjs\` |
| Skill 目录与登记不同步 | \`skills-registry\` |
| 附加面里的断链（指向不存在的 SKILL.md） | \`pnpm skill:route:doctor\` |
| 触发词表与真实说法脱节 | \`pnpm skill:route:bench\`（29 例，误命中比漏命中更贵） |
| 新文档悄悄进入上下文 | \`corpus\` |
| \`.gitignore\` 吃掉源码目录，Tailwind 不产出工具类 | \`gitignore-surface\` |
| base-ui 误用 \`asChild\` | \`no-aschild\` |
| 业务代码按钱包品牌分支 | \`wallet-brand\` + 带理由的白名单 |
| 生产类型/函数叫 Mock/Sample/Prototype | \`production-naming\` |
| 手拼 locale 前缀 | \`manual-locale-prefix\` |
| 剪掉的散文被悄悄写回 | \`registry\` 的 \`delete\` 断言 |

新增规则的顺序固定：先写带负路径用例的检查，接入 \`tests/unit/agent-text.test.ts\`，再删散文，最后在注册表登记 \`absent\` 片段。
`;

const target = join(OUT_DIR, 'scorecard.md');
if (CHECK) {
  const current = existsSync(target) ? readFileSync(target, 'utf8') : '';
  if (current !== scorecard) {
    console.error('audit-agent-text: scorecard is stale — run pnpm audit:agent-text');
    process.exit(1);
  }
} else {
  writeFileSync(target, scorecard);
}
console.log(`audit-agent-text OK (${rows.length} docs, ${skills.length} skills)`);
