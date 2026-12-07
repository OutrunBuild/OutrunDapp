#!/usr/bin/env node
// Routing benchmark: does the trigger table actually route this repo's real task
// descriptions, and does it stay quiet on ordinary code work?
//
//   node scripts/skill-route-bench.mjs            # table + failures, exit 1 below threshold
//   node scripts/skill-route-bench.mjs --verbose  # per-case hit sets
//
// A case passes when every `expect` skill is hit and no hit is outside expect+allow.
// Precision matters more than recall here: a false positive drags an unrelated skill
// (and its whole reference set) into a task that never needed it.

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const bench = JSON.parse(
  readFileSync(join(REPO, 'scripts/agent-text/skill-route-bench.json'), 'utf8'),
);
const verbose = process.argv.includes('--verbose');

const route = (task) =>
  execFileSync(process.execPath, [join(REPO, 'scripts/skill-route.mjs'), '--task', task], {
    cwd: REPO,
    encoding: 'utf8',
  })
    .split('\n')
    .filter((line) => line.includes('\t'))
    .map((line) => line.split('\t')[0]);

const rows = [];
for (const testCase of bench.cases) {
  const hits = route(testCase.task);
  const missing = testCase.expect.filter((skill) => !hits.includes(skill));
  const allowed = [...testCase.expect, ...(testCase.allow ?? [])];
  const unexpected = hits.filter((skill) => !allowed.includes(skill));
  rows.push({
    ...testCase,
    hits,
    missing,
    unexpected,
    pass: missing.length === 0 && unexpected.length === 0,
  });
}

const passed = rows.filter((row) => row.pass).length;
const passRate = passed / rows.length;
const truePositive = rows.reduce(
  (sum, row) => sum + row.expect.filter((s) => row.hits.includes(s)).length,
  0,
);
const predicted = rows.reduce((sum, row) => sum + row.hits.length, 0);
const expected = rows.reduce((sum, row) => sum + row.expect.length, 0);
const precision = predicted ? truePositive / predicted : 1;
const recall = expected ? truePositive / expected : 1;
const f1 = precision + recall ? (2 * precision * recall) / (precision + recall) : 0;

for (const row of rows) {
  if (row.pass && !verbose) continue;
  console.log(`${row.pass ? 'PASS' : 'FAIL'}  ${row.task}`);
  if (!row.pass) {
    if (row.missing.length) console.log(`      missing:    ${row.missing.join(', ')}`);
    if (row.unexpected.length) console.log(`      unexpected: ${row.unexpected.join(', ')}`);
  }
  if (verbose) console.log(`      hits:       ${row.hits.join(', ') || '(none)'}`);
}

console.log(
  `\ncases ${passed}/${rows.length} (${(passRate * 100).toFixed(1)}%)  precision ${precision.toFixed(3)}  recall ${recall.toFixed(3)}  f1 ${f1.toFixed(3)}`,
);

const threshold = bench.threshold?.passRate ?? 1;
if (passRate < threshold) {
  console.error(`skill-route-bench: pass rate ${passRate.toFixed(3)} below ${threshold}`);
  process.exit(1);
}
