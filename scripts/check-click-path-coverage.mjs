#!/usr/bin/env node
// check-click-path-coverage.mjs -- click-path budget coverage floor for the write entries
// Every write entry — a top-level component or hook under components/ whose code calls
// `confirm.request(` or `useTxConfirm(` — must be pinned by a click-path budget test
// (docs/engineering/performance.md · 点击链路 RPC 预算; tests/unit/click-path-*.test.ts) or be listed
// as pending in tests/support/click-path-registry.json with a reason. The budget tests are opt-in
// per file and nothing else fails when an entry ships without one, so this gate keeps the roster
// closed: an entry in neither set fails, and so does a registry line for an entry that is gone, or
// a covered line whose test never names the entry. The unit is the component/hook — lanes inside
// one component (a second submit handler) are that component's test to cover.
// Inputs resolve from the working directory (as check-subgraph-test-coverage.mjs does), so the
// failure path can be exercised against a throwaway tree.
// Usage: node scripts/check-click-path-coverage.mjs
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { exit } from 'node:process';

const ROOT = process.cwd();
const COMPONENTS = join(ROOT, 'components');
const REGISTRY = join(ROOT, 'tests', 'support', 'click-path-registry.json');

const SOURCE_RE = /\.(?:ts|tsx)$/;
const SKIPPED_RE = /\.(?:test|spec|d)\.(?:ts|tsx)$/;
// A column-0 declaration opens the next component/hook; nested (indented) helpers stay inside it.
const DECLARATION_RE =
  /^(?:export\s+)?(?:default\s+)?(?:(?:async\s+)?function\s+(\w+)|(?:const|let)\s+(\w+)\b)/;
// Call sites only: `confirm.request(` and a useTxConfirm call (its definition reads
// `function useTxConfirm(`); the lookbehinds reject member accesses such as `x.useTxConfirm(`.
const TRIGGER_RES = [/(?<![\w$.])confirm\.request\(/, /(?<![\w$])(?<!function )useTxConfirm\(/];

/** Comments blanked with the line count preserved: a call that was commented out is no entry. */
function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ' '))
    .replace(/(^|[\s;})])\/\/.*$/gm, '$1');
}

// A missing directory is an empty tree: the registry lines are then all stale.
const walk = (dir) =>
  existsSync(dir)
    ? readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) return walk(path);
        return SOURCE_RE.test(entry.name) && !SKIPPED_RE.test(entry.name) ? [path] : [];
      })
    : [];

/** `file#symbol` -> the symbol, for every component/hook that holds a write-entry call site. */
function writeEntries() {
  const entries = new Map();
  for (const path of walk(COMPONENTS)) {
    const file = relative(ROOT, path);
    let symbol = '(module)';
    for (const line of stripComments(readFileSync(path, 'utf8')).split('\n')) {
      const declaration = DECLARATION_RE.exec(line);
      if (declaration) symbol = declaration[1] ?? declaration[2];
      if (TRIGGER_RES.some((re) => re.test(line))) entries.set(`${file}#${symbol}`, symbol);
    }
  }
  return entries;
}

function readRegistry() {
  const name = relative(ROOT, REGISTRY);
  if (!existsSync(REGISTRY)) return { error: `click-path registry not found: ${name}` };
  const isRecord = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
  try {
    const { covered, pending } = JSON.parse(readFileSync(REGISTRY, 'utf8'));
    if (!isRecord(covered) || !isRecord(pending)) {
      return { error: `click-path registry must hold a covered and a pending object: ${name}` };
    }
    return { covered, pending };
  } catch (error) {
    return { error: `click-path registry is not valid JSON: ${name} (${error.message})` };
  }
}

const problems = [];
const registry = readRegistry();
if (registry.error) problems.push(registry.error);
const covered = registry.covered ?? {};
const pending = registry.pending ?? {};

const entries = writeEntries();
const untested = [];
const missingTest = [];
const unnamed = [];
const pendingKeys = [];
for (const [key, symbol] of [...entries].sort()) {
  if (Object.hasOwn(covered, key)) {
    const test = covered[key];
    const testPath = join(ROOT, String(test));
    if (!existsSync(testPath)) missingTest.push(`${key} (${test})`);
    else if (!readFileSync(testPath, 'utf8').includes(symbol)) unnamed.push(`${key} (${test})`);
  } else if (typeof pending[key] === 'string' && pending[key].trim() !== '') {
    pendingKeys.push(key);
  } else {
    untested.push(key);
  }
}
const stale = [...Object.keys(covered), ...Object.keys(pending)].filter((key) => !entries.has(key));

for (const key of untested) {
  problems.push(`write entry without a click-path budget test: ${key}`);
}
for (const entry of missingTest) {
  problems.push(`covered entry points at a missing test: ${entry}`);
}
for (const entry of unnamed) {
  problems.push(`covered entry whose test does not name it: ${entry}`);
}
for (const key of stale) {
  problems.push(`stale registry entry (no write entry there): ${key}`);
}

if (problems.length > 0) {
  for (const problem of problems) console.error(problem);
  console.error(
    'click-path coverage failed: pin the entry in a tests/unit/click-path-*.test.ts and list it under covered, or list it under pending with a reason',
  );
  exit(1);
}

console.log(
  `click-path coverage OK: ${entries.size} write entries, ${entries.size - pendingKeys.length} with a budget test, ${pendingKeys.length} pending`,
);
for (const key of pendingKeys) console.log(`  pending: ${key}`);
