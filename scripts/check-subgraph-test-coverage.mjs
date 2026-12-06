#!/usr/bin/env node
// check-subgraph-test-coverage.mjs -- matchstick coverage floor for the subgraph mappings
// Two floors keep every mapping write path on a regression net (pnpm test:subgraph is the only
// thing that executes mapping code — the frontend tests mock the graph port and the Anvil suite
// never indexes):
// 1. module floor — every subgraph/src module a manifest wires into production (`file:
//    src/<module>.ts`) and that exports event handlers must be imported by at least one
//    subgraph/tests/*.test.ts.
// 2. handler floor — every handler a manifest lists (`handler: <name>` under a datasource whose
//    mapping file is that module) must be referenced by a suite file (a *.test.ts or the shared
//    subgraph/tests/helpers.ts it calls) that imports that module, outside import statements —
//    an import clause listing a handler is not a call. An import alone proves nothing about a
//    handler added later to an already-imported module — that is how 15 wired handlers shipped
//    without any test calling them.
// A handler in neither set fails, unless listed as pending in subgraph/tests/coverage-pending.json
// with a reason; a pending line for a handler no longer wired fails too (stale-entry discipline,
// mirroring tests/support/click-path-registry.json). In the generated manifests every handler
// line precedes its datasource's mapping `file:` line, so a handler attaches to the next src/
// file line seen; `abis:` file lines never match src/ and cannot steal the attachment.
// Inputs resolve from the working directory (as check-architecture-compliance.mjs does), so the
// failure path can be exercised against a throwaway tree.
// Usage: node scripts/check-subgraph-test-coverage.mjs
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { exit } from 'node:process';

const SUBGRAPH = join(process.cwd(), 'subgraph');
const REGISTRY = join(SUBGRAPH, 'tests', 'coverage-pending.json');
const MANIFEST_RE = /^subgraph[\w.-]*\.yaml$/;
const MAPPING_FILE_RE = /^[ \t]*file:[ \t]*(?:\.\/)?src\/([\w-]+)\.ts[ \t]*$/;
const HANDLER_LINE_RE = /^[ \t]*handler:[ \t]*(handle\w+)[ \t]*$/;
const HANDLER_DECL_RE = /^export function handle\w+/m;
const TEST_IMPORT_RE = /from\s+['"]\.\.\/src\/([\w-]+)['"]/g;

const read = (path) => (existsSync(path) ? readFileSync(path, 'utf8') : null);
const list = (dir) => (existsSync(dir) ? readdirSync(dir) : []);

const problems = [];
const manifests = list(SUBGRAPH).filter((name) => MANIFEST_RE.test(name));
if (manifests.length === 0) problems.push(`no subgraph manifest found under ${SUBGRAPH}`);

// wired modules (module -> manifests) and wired handlers ("module\0handler" -> first manifest).
// Each datasource lists its handlers and then the mapping file that serves them, so handlers
// buffer only until the next src/ mapping-file line.
const wired = new Map();
const wiredHandlers = new Map();
for (const manifest of manifests) {
  let buffered = [];
  for (const line of read(join(SUBGRAPH, manifest)).split('\n')) {
    const handler = HANDLER_LINE_RE.exec(line);
    if (handler) {
      buffered.push(handler[1]);
      continue;
    }
    const file = MAPPING_FILE_RE.exec(line);
    if (file) {
      const name = file[1];
      if (!wired.has(name)) wired.set(name, []);
      if (!wired.get(name).includes(manifest)) wired.get(name).push(manifest);
      for (const handlerName of buffered) {
        const key = `${name}\u0000${handlerName}`;
        if (!wiredHandlers.has(key)) wiredHandlers.set(key, manifest);
      }
      buffered = [];
    }
  }
}

// suite files: every .ts under subgraph/tests — the test cases and the shared helpers they call
// (a handler executed through a helpers.ts wrapper is pinned as surely as one called inline).
// Import statements are stripped before the handler-name match: listing a handler in an import
// clause is not a reference, and the suite's import statements always end at a `;`.
const testFiles = [];
for (const name of list(join(SUBGRAPH, 'tests'))) {
  if (!name.endsWith('.ts')) continue;
  const source = read(join(SUBGRAPH, 'tests', name));
  const imports = new Set();
  for (const [, module] of source.matchAll(TEST_IMPORT_RE)) imports.add(module);
  const body = source.replace(/^import\b[^;]*;/gm, ' ');
  testFiles.push({ source: body, imports });
}

// module floor (unchanged)
const missing = [];
const untested = [];
for (const name of [...wired.keys()].sort()) {
  const source = read(join(SUBGRAPH, 'src', `${name}.ts`));
  if (source === null) {
    missing.push(`${name} (${wired.get(name)[0]})`);
    continue;
  }
  if (!HANDLER_DECL_RE.test(source)) continue;
  if (!testFiles.some((test) => test.imports.has(name))) untested.push(name);
}

// handler floor: a wired handler must be named somewhere in a test importing its module
const uncovered = [];
for (const [key, manifest] of [...wiredHandlers.entries()].sort()) {
  const [module, handler] = key.split('\u0000');
  const named = testFiles.some(
    (test) => test.imports.has(module) && new RegExp(`\\b${handler}\\b`).test(test.source),
  );
  if (!named) uncovered.push({ module, handler, manifest });
}

// pending registry — the escape hatch with a reason, and stale-entry discipline over it
const registryRaw = read(REGISTRY);
let pending = {};
if (registryRaw !== null) {
  try {
    const parsed = JSON.parse(registryRaw);
    if (parsed !== null && typeof parsed.pending === 'object' && parsed.pending !== null) {
      pending = parsed.pending;
    } else {
      problems.push(`coverage-pending registry must hold a pending object: ${REGISTRY}`);
    }
  } catch {
    problems.push(`coverage-pending registry is not valid JSON: ${REGISTRY}`);
  }
}
const unresolved = [];
let pendingCount = 0;
for (const entry of uncovered) {
  const key = `${entry.module}#${entry.handler}`;
  const reason = pending[key];
  if (typeof reason === 'string' && reason.trim() !== '') {
    pendingCount++;
    continue;
  }
  unresolved.push(`${entry.module}/${entry.handler} (${entry.manifest})`);
  if (reason !== undefined && (typeof reason !== 'string' || reason.trim() === '')) {
    problems.push(`coverage-pending entry without a reason: ${key}`);
  }
}
const stale = Object.keys(pending).filter((key) => {
  const [module, handler] = key.split('#');
  return !wiredHandlers.has(`${module}\u0000${handler}`);
});
if (stale.length > 0) {
  problems.push(`stale coverage-pending entry (handler not wired): ${stale.join(', ')}`);
}

if (missing.length > 0) {
  problems.push(`subgraph manifest wires a missing mapping file: ${missing.join(', ')}`);
}
if (untested.length > 0) {
  problems.push(`subgraph module without a test import: ${untested.join(', ')}`);
}
if (unresolved.length > 0) {
  problems.push(`subgraph handler without a test reference: ${unresolved.join(', ')}`);
}

if (problems.length > 0) {
  for (const problem of problems) console.error(problem);
  console.error(
    'subgraph test coverage failed: import the module in a subgraph/tests/*.test.ts and name every handler it wires, or list the handler as pending in subgraph/tests/coverage-pending.json with a reason',
  );
  exit(1);
}

const handlerModules = [...wired.keys()].filter((name) =>
  HANDLER_DECL_RE.test(read(join(SUBGRAPH, 'src', `${name}.ts`)) ?? ''),
).length;
console.log(
  `subgraph test coverage OK: ${handlerModules} handler modules wired, ${wiredHandlers.size} handlers wired, ${wiredHandlers.size - pendingCount} with a test reference${pendingCount > 0 ? `, ${pendingCount} pending` : ''}`,
);
const unwired = list(join(SUBGRAPH, 'src'))
  .filter((file) => file.endsWith('.ts'))
  .map((file) => file.slice(0, -3))
  .filter(
    (name) => !wired.has(name) && HANDLER_DECL_RE.test(read(join(SUBGRAPH, 'src', `${name}.ts`))),
  )
  .sort();
if (unwired.length > 0) {
  console.log(`  not wired by any manifest, not required: ${unwired.join(', ')}`);
}
