#!/usr/bin/env node
// check-subgraph-test-coverage.mjs -- matchstick coverage floor for the subgraph mappings
// Every subgraph/src module a manifest wires into production (`file: src/<module>.ts`) and that
// exports event handlers must be imported by at least one subgraph/tests/*.test.ts. The frontend
// tests mock the graph port and the Anvil suite never indexes, so `pnpm test:subgraph` is the
// only thing that executes mapping code — a module no test imports has no regression net at all.
// Scope = modules wired by any subgraph/subgraph*.yaml. A module no manifest references is not
// deployed, so it is neither required nor counted (it is listed for visibility).
// Inputs resolve from the working directory (as check-architecture-compliance.mjs does), so the
// failure path can be exercised against a throwaway tree.
// Usage: node scripts/check-subgraph-test-coverage.mjs
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { exit } from 'node:process';

const SUBGRAPH = join(process.cwd(), 'subgraph');
const MANIFEST_RE = /^subgraph[\w.-]*\.yaml$/;
const MAPPING_FILE_RE = /^[ \t]*file:[ \t]*(?:\.\/)?src\/([\w-]+)\.ts[ \t]*$/gm;
const HANDLER_RE = /^export function handle\w+/m;
const TEST_IMPORT_RE = /from\s+['"]\.\.\/src\/([\w-]+)['"]/g;

const read = (path) => (existsSync(path) ? readFileSync(path, 'utf8') : null);
const list = (dir) => (existsSync(dir) ? readdirSync(dir) : []);

const problems = [];
const manifests = list(SUBGRAPH).filter((name) => MANIFEST_RE.test(name));
if (manifests.length === 0) problems.push(`no subgraph manifest found under ${SUBGRAPH}`);

// module name -> manifests wiring it
const wired = new Map();
for (const manifest of manifests) {
  for (const [, name] of read(join(SUBGRAPH, manifest)).matchAll(MAPPING_FILE_RE)) {
    if (!wired.has(name)) wired.set(name, []);
    wired.get(name).push(manifest);
  }
}

const testImports = new Set();
for (const name of list(join(SUBGRAPH, 'tests'))) {
  if (!name.endsWith('.test.ts')) continue;
  const source = read(join(SUBGRAPH, 'tests', name));
  for (const [, module] of source.matchAll(TEST_IMPORT_RE)) testImports.add(module);
}

const missing = [];
const untested = [];
let handlerModules = 0;
for (const name of [...wired.keys()].sort()) {
  const source = read(join(SUBGRAPH, 'src', `${name}.ts`));
  if (source === null) {
    missing.push(`${name} (${wired.get(name)[0]})`);
    continue;
  }
  if (!HANDLER_RE.test(source)) continue;
  handlerModules++;
  if (!testImports.has(name)) untested.push(name);
}

if (missing.length > 0) {
  problems.push(`subgraph manifest wires a missing mapping file: ${missing.join(', ')}`);
}
if (untested.length > 0) {
  problems.push(`subgraph module without a test import: ${untested.join(', ')}`);
}

if (problems.length > 0) {
  for (const problem of problems) console.error(problem);
  console.error(
    'subgraph test coverage failed: add a matchstick test that imports the module under subgraph/tests/',
  );
  exit(1);
}

console.log(
  `subgraph test coverage OK: ${handlerModules} handler modules wired, ${handlerModules} with a test import`,
);
const unwired = list(join(SUBGRAPH, 'src'))
  .filter((file) => file.endsWith('.ts'))
  .map((file) => file.slice(0, -3))
  .filter((name) => !wired.has(name) && HANDLER_RE.test(read(join(SUBGRAPH, 'src', `${name}.ts`))))
  .sort();
if (unwired.length > 0) {
  console.log(`  not wired by any manifest, not required: ${unwired.join(', ')}`);
}
