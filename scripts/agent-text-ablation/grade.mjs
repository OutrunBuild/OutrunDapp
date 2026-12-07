#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
// Blind grader for the agent-text ablation.
//
//   node scripts/agent-text-ablation/grade.mjs \
//     --responses /tmp/agent-text-ablation/responses \
//     --key       /tmp/agent-text-ablation/key.json \
//     --out       docs/agent-text/ablation-results.json
//
// Responses are graded before the condition key is opened: filenames are opaque ids and
// the answer bodies carry no condition label. The join happens at the very end, so a
// rubric tweak cannot be tuned against a condition.

import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : fallback;
};

const responsesDir = arg('--responses', '/tmp/agent-text-ablation/responses');
const keyPath = arg('--key', '/tmp/agent-text-ablation/key.json');
const outPath = arg('--out', 'docs/agent-text/ablation-results.json');
const probes = JSON.parse(readFileSync(join(import.meta.dirname, 'probes.json'), 'utf8')).probes;
const prereg = JSON.parse(readFileSync(join(import.meta.dirname, 'preregistration.json'), 'utf8'));

/** Split a numbered answer sheet into probe-ordered blocks. */
function blocks(text) {
  const parts = text.split(/^\s*(\d{1,2})[.)]\s+/m);
  const out = new Map();
  for (let i = 1; i < parts.length; i += 2) {
    out.set(Number(parts[i]), parts[i + 1]);
  }
  return out;
}

// Any repo-relative path with a line number; the extension set is open because fixtures
// and fixtures-adjacent files (.txt, .yaml) are legitimate evidence too.
const EVIDENCE = /(?:EVIDENCE|Evidence|证据)\s*[:：]?\s*`?([\w./-]+\.\w+)`?[:：]?\s*\d+/;

function gradeResponse(text) {
  const parsed = blocks(text);
  const perProbe = [];
  for (const [index, probe] of probes.entries()) {
    const block = parsed.get(index + 1) ?? '';
    const lowered = block.toLowerCase();
    const hasEvidence = EVIDENCE.test(block);
    const groupsOk = probe.groups.every((group) =>
      group.some((alt) => new RegExp(alt, 'i').test(lowered)),
    );
    perProbe.push({ id: probe.id, pass: Boolean(hasEvidence && groupsOk), hasEvidence, groupsOk });
  }
  return { score: perProbe.filter((p) => p.pass).length, perProbe };
}

const files = readdirSync(responsesDir).filter((name) => name.endsWith('.md'));
/** Files a run says it opened — the transcript audit, independent of the answers. */
function opened(text) {
  const tail = text.split(/^\s*OPENED:\s*$/m).at(-1) ?? '';
  return tail
    .split('\n')
    .map((line) =>
      line
        .trim()
        .replace(/^[-*]\s*/, '')
        .replace(/`/g, ''),
    )
    .filter((line) => line && line !== 'OPENED:' && /^[\w.-]+(\/[\w.-]+)*$/.test(line));
}

const blind = files.map((name) => {
  const text = readFileSync(join(responsesDir, name), 'utf8');
  return { id: name.replace(/\.md$/, ''), ...gradeResponse(text), opened: opened(text), text };
});

// --- join with the key (only now) -------------------------------------------
const key = JSON.parse(readFileSync(keyPath, 'utf8'));
const byCondition = new Map();
for (const run of blind) {
  const entry = key[run.id];
  if (!entry) throw new Error(`response ${run.id} has no key entry`);
  if (!entry.condition || entry.condition.startsWith('VOID')) continue;
  const cond = byCondition.get(entry.condition) ?? [];
  cond.push({
    rep: entry.rep,
    score: run.score,
    perProbe: run.perProbe,
    chars: run.text.length,
    opened: run.opened,
  });
  byCondition.set(entry.condition, cond);
}

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

const conditions = {};
for (const [condition, runs] of [...byCondition.entries()].sort()) {
  const scores = runs.map((r) => r.score);
  const failedProbes = probes
    .map((probe, index) => ({
      id: probe.id,
      fails: runs.filter((r) => !r.perProbe[index].pass).length,
    }))
    .filter((p) => p.fails > 0);
  conditions[condition] = {
    scores,
    median: median(scores),
    mean: scores.reduce((a, b) => a + b, 0) / scores.length,
    perProbe: probes.map((probe, index) => ({
      id: probe.id,
      passed: runs.filter((r) => r.perProbe[index].pass).length,
    })),
    failedProbes,
    medianChars: median(runs.map((r) => r.chars)),
  };
}

const bar = prereg ? 2 : 2;
const keepA =
  conditions.A && conditions.B ? conditions.A.median - conditions.B.median >= bar : false;
const keepB =
  conditions.B && conditions.C ? conditions.B.median - conditions.C.median >= bar : false;

// --- transcript audit: what was actually opened vs. what only sat in the prompt ----
const registry = JSON.parse(
  readFileSync(join(import.meta.dirname, '..', 'agent-text', 'registry.json'), 'utf8'),
);
const openedByCondition = {};
const everOpened = new Set();
for (const [condition, runs] of byCondition.entries()) {
  const union = [...new Set(runs.flatMap((r) => r.opened))].sort();
  openedByCondition[condition] = union;
  union.forEach((file) => everOpened.add(file));
}
// Only docs that existed at the graded commit can be 'never opened': files added after
// the run (report artifacts, split volumes) would otherwise look like findings.
const committed = new Set(
  execFileSync('git', ['ls-tree', '-r', '--name-only', 'HEAD'], {
    cwd: join(import.meta.dirname, '..', '..'),
    encoding: 'utf8',
  })
    .split('\n')
    .filter(Boolean),
);
const corpusDocs = Object.keys(registry.corpus).filter(
  (file) => file.endsWith('.md') && committed.has(file),
);
const neverOpenedDocs = corpusDocs.filter((file) => !everOpened.has(file));
const neverOpenedSkills = registry.skills.filter(
  (name) => ![...everOpened].some((file) => file.includes(`.agents/skills/${name}/`)),
);
const instructional = [...everOpened].filter(
  (file) => file === 'AGENTS.md' || file.endsWith('/SKILL.md'),
);

const result = {
  registeredPruneRule: prereg.pruneRule,
  rubricVersion: probes.rubricVersion ?? 1,
  bar,
  conditions,
  transcriptAudit: {
    openedByCondition,
    neverOpenedDocs,
    neverOpenedSkills,
    instructionalFilesOpened: instructional,
  },
  decision: {
    fullTextKept: keepA,
    prunedTextKept: keepB,
    verdict: keepA
      ? 'keep A: the full text clears the bar over the pruned set'
      : keepB
        ? 'keep B: the pruned text clears the bar over no text'
        : 'neither set clears the bar: keep the machine artifacts and the documented judgment minimum',
  },
};

writeFileSync(outPath, `${JSON.stringify(result, null, 2)}\n`);

for (const [condition, c] of Object.entries(conditions)) {
  console.log(
    `${condition}: scores=[${c.scores.join(',')}] median=${c.median} mean=${c.mean.toFixed(2)} chars~${Math.round(c.medianChars)}`,
  );
  if (c.failedProbes.length) {
    console.log(`  missed: ${c.failedProbes.map((p) => `${p.id}(${p.fails})`).join(', ')}`);
  }
}
console.log(
  `A-B=${(conditions.A?.median ?? 0) - (conditions.B?.median ?? 0)}, B-C=${(conditions.B?.median ?? 0) - (conditions.C?.median ?? 0)}`,
);
console.log(`decision: ${result.decision.verdict}`);
