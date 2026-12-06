#!/usr/bin/env node
// check-numeric-input-contract.mjs -- the numeric-input marker pair must not drift apart
// docs/design-system/components.md registers 数字输入 as `Input + data-numeric` and
// component-contract §1 puts data-numeric in the AmountInput structure, while the
// `.numeric-input` class declares the same two properties as `[data-numeric]`
// (app/globals.css `.numeric-input`, components/design-system/tokens.css `[data-numeric]`).
// An amount field that keeps the class but loses the attribute therefore still renders
// correctly and the drift is invisible in the browser — 23 sites had drifted exactly that way
// before the F-P2-004 repair and no gate caught it. This checker reads every JSX start tag
// under app/ + components/ and fails any `.numeric-input` carrier that does not also carry
// `data-numeric`. Registered exceptions, when one is ever needed, live in
// tests/support/numeric-input-registry.json (a missing file means none), each with a reason; an
// entry without one and a registration that matches nothing both fail, so the list cannot outlive
// its use.
// Inputs resolve from the working directory (as check-click-path-coverage.mjs does), so the
// failure path can be exercised against a throwaway tree.
// Usage: node scripts/check-numeric-input-contract.mjs
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { exit } from 'node:process';

const ROOT = process.cwd();
const REGISTRY = join(ROOT, 'tests', 'support', 'numeric-input-registry.json');
const TREES = ['app', 'components'];
const SOURCE_RE = /\.tsx$/;
const SKIPPED_RE = /\.(?:test|spec|d)\.tsx$/;
const TAG_START_RE = /<(?:Input|input|output)(?=[\s/>])/g;
const CLASS_MARK = 'numeric-input';
const ATTRIBUTE_MARK = 'data-numeric';

/** Comments blanked with the line count preserved: a commented-out tag is no carrier. */
function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ' '))
    .replace(/(^|[\s;})])\/\/.*$/gm, '$1');
}

// Reads one JSX start tag from `start` (the `<`), skipping quoted strings and `{…}` expression
// containers so an arrow function's `>` inside a prop never ends the tag early.
function readTag(source, start) {
  let quote = null;
  let depth = 0;
  for (let i = start; i < source.length; i++) {
    const ch = source[i];
    if (quote) {
      if (ch === '\\') i++;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      continue;
    }
    if (ch === '{') {
      depth++;
      continue;
    }
    if (ch === '}') {
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (ch === '>' && depth === 0) return source.slice(start, i + 1);
  }
  return null;
}

const lineAt = (source, index) => source.slice(0, index).split('\n').length;

// A missing directory is an empty tree: the registry lines are then all stale.
const walk = (dir) =>
  existsSync(dir)
    ? readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) return walk(path);
        return SOURCE_RE.test(entry.name) && !SKIPPED_RE.test(entry.name) ? [path] : [];
      })
    : [];

const registry = existsSync(REGISTRY)
  ? JSON.parse(readFileSync(REGISTRY, 'utf8'))
  : { exceptions: {} };
// A registration exempts a carrier from the gate, so every entry has to say why: one without a
// reason is reported like a stale one instead of being honoured.
const registryProblems = [];
const exceptions = Object.entries(registry.exceptions ?? {}).map(([key, entry]) => {
  if (
    entry === null ||
    typeof entry !== 'object' ||
    typeof entry.reason !== 'string' ||
    entry.reason.trim() === ''
  ) {
    registryProblems.push(`registry entry without a reason: ${key}`);
  }
  const split = key.indexOf('#');
  return {
    file: key.slice(0, split),
    marker: key.slice(split + 1),
    used: false,
  };
});

const problems = [...registryProblems];
let carriers = 0;
let exceptionsUsed = 0;

for (const tree of TREES) {
  for (const file of walk(join(ROOT, tree))) {
    const rel = relative(ROOT, file).replaceAll('\\', '/');
    const source = stripComments(readFileSync(file, 'utf8'));
    for (const match of source.matchAll(TAG_START_RE)) {
      const tag = readTag(source, match.index);
      if (!tag) {
        problems.push(`${rel}:${lineAt(source, match.index)}: unterminated JSX start tag`);
        continue;
      }
      if (!tag.includes(CLASS_MARK)) continue;
      carriers++;
      if (tag.includes(ATTRIBUTE_MARK)) continue;
      const exception = exceptions.find(
        (entry) => entry.file === rel && tag.includes(entry.marker),
      );
      if (exception) {
        if (!exception.used) {
          exception.used = true;
          exceptionsUsed++;
        }
        continue;
      }
      problems.push(`${rel}:${lineAt(source, match.index)}: .numeric-input without data-numeric`);
    }
  }
}

for (const exception of exceptions) {
  if (!exception.used) {
    problems.push(
      `stale registry entry: ${exception.file}#${exception.marker} matches no tag anymore`,
    );
  }
}

if (problems.length > 0) {
  console.error(`numeric-input contract failed: ${problems.length} problem(s)`);
  for (const problem of problems) console.error(`  ${problem}`);
  exit(1);
}

console.log(
  `numeric-input contract OK: ${carriers} carrier(s), ${exceptionsUsed} registered exception(s)`,
);
