#!/usr/bin/env node
// check-css-class-usage.mjs -- every class in a product stylesheet must have a product consumer
// A class defined in any app/component stylesheet but used by no component ships as an available
// pattern in the registry, so the refactor that drops its last consumer must also drop its rules.
// Nothing else checks that direction: Tailwind only tree-shakes its own utilities, the design gates
// scan bare values and registry prose, and ui-binding-contract only covers data-* variants.
// Each class token in a selector must occur literally in the product source (app/, components/, lib/)
// or be registered in tests/support/css-class-allowlist.json under the one category that explains it:
//   dynamic  -- composed at runtime (`candle-chart__ma--${i}`), matched by pattern
//   external -- injected by third-party code that the site only styles
// A registration that matches nothing fails the gate, so the list cannot outlive its classes.
// Liveness is inclusive on purpose (any occurrence in source counts): that can only miss a dead class,
// never flag a live one.
// Inputs resolve from the working directory (as check-architecture-compliance.mjs does), so the
// failure path can be exercised against a throwaway tree.
// Usage: node scripts/check-css-class-usage.mjs
import { existsSync, readFileSync } from 'node:fs';
import { exit } from 'node:process';
import postcss from 'postcss';
import { loadProductSource } from './source-walk.mjs';

const STYLESHEET_ROOTS = ['app', 'components'];
const STYLESHEET_EXT = /\.css$/;
const ALLOWLIST = 'tests/support/css-class-allowlist.json';
const SOURCE_ROOTS = ['app', 'components', 'lib'];
const SOURCE_EXT = /\.(?:ts|tsx|js|jsx|mjs|mdx)$/;
const IDENTIFIER = /[A-Za-z_][A-Za-z0-9_-]*/g;
const CLASS_SELECTOR = /\.(-?[A-Za-z_][A-Za-z0-9_-]*)/g;
const CATEGORIES = ['dynamic', 'external'];

const read = (path) => (existsSync(path) ? readFileSync(path, 'utf8') : null);

// token -> first stylesheet line it appears on; keyframe step selectors (from / to / 0%) are not classes
function stylesheetClasses(css) {
  const classes = new Map();
  postcss.parse(css).walkRules((rule) => {
    if (rule.parent?.type === 'atrule' && /keyframes$/i.test(rule.parent.name)) return;
    for (const selector of rule.selectors) {
      // quoted values and attribute brackets can hold dots that are not class selectors
      const scannable = selector.replace(/"[^"]*"|'[^']*'/g, '""').replace(/\[[^\]]*\]/g, '[]');
      for (const [, token] of scannable.matchAll(CLASS_SELECTOR)) {
        if (!classes.has(token)) classes.set(token, rule.source.start.line);
      }
    }
  });
  return classes;
}

const problems = [];

const stylesheets = loadProductSource(
  STYLESHEET_ROOTS,
  (name) => STYLESHEET_EXT.test(name),
  problems,
);
const classOccurrences = new Map();
for (const stylesheet of stylesheets) {
  const css = read(stylesheet);
  if (css === null) {
    problems.push(`cannot read ${stylesheet}`);
    continue;
  }
  for (const [token, line] of stylesheetClasses(css)) {
    if (!classOccurrences.has(token)) classOccurrences.set(token, []);
    classOccurrences.get(token).push({ file: stylesheet, line });
  }
}

const files = loadProductSource(SOURCE_ROOTS, (name) => SOURCE_EXT.test(name), problems);
const sourceTokens = new Set();
for (const file of files) {
  for (const token of readFileSync(file, 'utf8').match(IDENTIFIER) ?? []) sourceTokens.add(token);
}

// registrations: [{ at, category, pattern, source, used }]
const registrations = [];
const rawAllowlist = read(ALLOWLIST);
if (rawAllowlist === null) {
  problems.push(`cannot read ${ALLOWLIST}`);
} else {
  let allowlist;
  try {
    allowlist = JSON.parse(rawAllowlist);
  } catch (error) {
    problems.push(`cannot parse ${ALLOWLIST}: ${error.message}`);
  }
  if (allowlist !== undefined) {
    for (const key of Object.keys(allowlist)) {
      if (!CATEGORIES.includes(key)) {
        problems.push(
          `${ALLOWLIST}: unknown category "${key}" (expected ${CATEGORIES.join(' / ')})`,
        );
      }
    }
    for (const category of CATEGORIES) {
      const entries = allowlist[category];
      if (!Array.isArray(entries)) {
        problems.push(`${ALLOWLIST}: ${category} must be an array`);
        continue;
      }
      entries.forEach((entry, index) => {
        const at = `${ALLOWLIST}: ${category}[${index}]`;
        if (
          typeof entry?.pattern !== 'string' ||
          typeof entry?.reason !== 'string' ||
          entry.reason.trim() === ''
        ) {
          problems.push(`${at} needs a non-empty "pattern" and "reason"`);
          return;
        }
        try {
          registrations.push({
            at,
            category,
            pattern: new RegExp(entry.pattern),
            source: entry.pattern,
            used: 0,
          });
        } catch (error) {
          problems.push(`${at} is not a valid pattern: ${error.message}`);
        }
      });
    }
  }
}

const dead = [];
let live = 0;
if (stylesheets.length > 0 && files.length > 0) {
  for (const [token, occurrences] of classOccurrences) {
    if (sourceTokens.has(token)) {
      live++;
      continue;
    }
    const registration = registrations.find((entry) => entry.pattern.test(token));
    if (registration) registration.used++;
    else dead.push(...occurrences.map((occurrence) => ({ token, ...occurrence })));
  }
  for (const { at, source, used } of registrations) {
    if (used === 0)
      problems.push(
        `${at} /${source}/ matches no class in any product stylesheet — remove the registration`,
      );
  }
  for (const { token, file, line } of dead.sort(
    (a, b) => a.file.localeCompare(b.file) || a.line - b.line,
  )) {
    problems.push(
      `${file}:${line} .${token}: no consumer under ${SOURCE_ROOTS.map((root) => `${root}/`).join(', ')} — ` +
        `delete the rule, or register the token in ${ALLOWLIST}`,
    );
  }
}

if (problems.length > 0) {
  for (const problem of problems) console.error(problem);
  console.error(
    `css class usage failed: ${dead.length} class token(s) without a consumer, ` +
      `${problems.length - dead.length} other problem(s)`,
  );
  exit(1);
}

const used = Object.fromEntries(CATEGORIES.map((category) => [category, 0]));
for (const registration of registrations) used[registration.category] += registration.used;
console.log(
  `css class usage OK: ${live + registrations.reduce((sum, entry) => sum + entry.used, 0)} class tokens, ` +
    `${live} live, ${used.dynamic} dynamic, ${used.external} external (${files.length} source files scanned)`,
);
