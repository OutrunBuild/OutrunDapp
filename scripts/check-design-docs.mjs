#!/usr/bin/env node
// Registration doc gate (check:design-docs)
//
// Scope: Markdown docs under docs/design-system/ plus the root AGENTS.md for predicates 1-2;
//        every repo Markdown file (tracked, or untracked but not ignored) for predicates 3-4
// Predicates:
//   1) FAIL  duplicate pattern-name rows in section 6 of the components doc -- guards against the
//            "append a new row on update without deleting the old one" accident; a missing or
//            empty section 6 fails closed, so a renamed/renumbered heading cannot silently
//            disable this predicate
//   2) FAIL  any single line in any file exceeding MAX_LINE_CHARS (12,000) -- guards against new
//            giant single lines; the loose ceiling fits the legacy big-table format and can be
//            tightened as the table is split into per-pattern sections
//   3) FAIL  narrative dates (YYYY-MM-DD, also the bare YYYY-MM) in any file but the decision
//            log, the one sanctioned home of dated history. A date-shaped token inside a path
//            (`specs/2026-11-01-<name>.md`) names a file, not a day, and is ignored. A fixed value
//            that merely looks like a date (an e2e clock pin) is cited by its config path, never
//            spelled out in prose. Other spellings (Sep 18, 2026 / 2026年9月18日) are not detected:
//            the copy contract carries date-format examples in those forms.
//   4) FAIL  a decision number cited as a reference: the word 决议 followed by digits (any spacing
//            or letter-suffixed form), or a standalone zero-padded ordinal such as 023, 010 修订,
//            047a -- decisions are purged once they have landed, so a cited number always ends up
//            dangling; the rule itself belongs in the doc body (AGENTS.md 文档现行态). A
//            zero-padded number glued to an identifier (B4-ADJ-P3-005, verse-020), a quantity
//            (1,000), a hex color (#000) or sitting inside a code span is not a decision
//            reference. Ignored local trees never reach this predicate because ignored files are
//            never listed; a new file is checked from the moment it lands, before it is staged.
//
// Self-test: --self-test runs positive and negative cases for all four FAIL predicates.
// Exit code: any FAIL = 1.

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DOCS_DIR = join(REPO_ROOT, 'docs', 'design-system');
// Root files outside DOCS_DIR that share the same registration rules.
const ROOT_FILES = ['AGENTS.md'];
const MAX_LINE_CHARS = 12000;
// YYYY-MM-DD or YYYY-MM: never a longer number, never glued to a leading digit or hyphen.
const DATE_RE = /(?<![\d-])\d{4}-\d{2}(?!\d)(?:-\d{2}(?!\d))?/g;
// The one sanctioned home of dated history.
const EXEMPT_DATE_FILES = new Set(['docs/design/decision-log.md']);
// A date-shaped token inside a path names a file: `specs/2026-11-01-million-verse-metrics-design.md`.
const DATE_LIKE_PATH = /\/[\w.-]*\d{4}-\d{2}(?:-\d{2})?[\w.-]*/g;
// A zero-padded three-digit number is never a quantity in this repo's prose (36px, 52px, 109×28),
// so the second alternative catches the bare ordinal form without a false-positive surface.
const DECISION_REF_RE = /决议\s*\d|(?<![\w,\-./:#`])0\d{2}(?![\d,\-./:])/g;
// Fenced blocks and inline code carry hashes, amounts and identifiers, not prose references.
const CODE_SPANS = /```[\s\S]*?```|`[^`\n]*`/g;

function parseSection6Rows(text) {
  const lines = text.split('\n');
  const rows = [];
  let inSection = false;
  for (const line of lines) {
    if (line.startsWith('## ')) inSection = line.startsWith('## 6.');
    else if (inSection && line.startsWith('|') && !/^\|[-\s|]+$/.test(line)) {
      const firstCell = line.slice(1, line.indexOf('|', 1)).trim();
      if (firstCell && firstCell !== '模式') rows.push(firstCell);
    }
  }
  return rows;
}

function findDuplicatePatterns(rows) {
  const seen = new Set();
  const dupes = [];
  for (const name of rows) {
    if (seen.has(name)) dupes.push(name);
    seen.add(name);
  }
  return dupes;
}

// Fail closed on parse-anchor drift: a renamed/renumbered section 6 would otherwise leave this
// gate silently parsing zero rows and passing forever.
function section6GateFailures(text) {
  if (text === undefined) return ['components doc missing from docs/design-system/'];
  const rows = parseSection6Rows(text);
  if (rows.length === 0)
    return ['components doc section 6 not found or empty -- `## 6.` parse anchor drifted'];
  const dupes = findDuplicatePatterns(rows);
  if (dupes.length)
    return [`components doc section 6 duplicate pattern names: ${dupes.join(', ')}`];
  return [];
}

function findOverlongLines(files, max) {
  const hits = [];
  for (const [name, text] of files) {
    text.split('\n').forEach((line, i) => {
      if (line.length > max) hits.push(`${name}:${i + 1} (${line.length})`);
    });
  }
  return hits;
}

// `files` are [repo-relative path, text] pairs.
function findNarrativeDates(files) {
  const hits = [];
  for (const [name, text] of files) {
    if (EXEMPT_DATE_FILES.has(name)) continue;
    const n = (text.replace(DATE_LIKE_PATH, '').match(DATE_RE) || []).length;
    if (n > 0) hits.push(`${name}: ${n}`);
  }
  return hits;
}

// Tracked files plus untracked ones that are not ignored, so a doc is checked before it is staged.
function listRepoMarkdown() {
  const out = execFileSync(
    'git',
    ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', '*.md'],
    { cwd: REPO_ROOT, encoding: 'utf8' },
  );
  return [...new Set(out.split('\0').filter(Boolean))];
}

// `files` are [repo-relative path, text] pairs.
function findDecisionRefs(files) {
  const hits = [];
  for (const [name, text] of files) {
    const n = (text.replace(CODE_SPANS, '').match(DECISION_REF_RE) || []).length;
    if (n > 0) hits.push(`${name}: ${n}`);
  }
  return hits;
}

function runChecks() {
  const files = [
    ...readdirSync(DOCS_DIR)
      .filter((f) => f.endsWith('.md'))
      .map((f) => [f, readFileSync(join(DOCS_DIR, f), 'utf8')]),
    ...ROOT_FILES.map((f) => [f, readFileSync(join(REPO_ROOT, f), 'utf8')]),
  ];

  const failures = [];

  const components = files.find(([f]) => f === 'components.md');
  failures.push(...section6GateFailures(components?.[1]));

  const overlong = findOverlongLines(files, MAX_LINE_CHARS);
  if (overlong.length)
    failures.push(`single line over ${MAX_LINE_CHARS} chars: ${overlong.join(', ')}`);

  // A tracked file deleted in the working tree is not a doc anyone reads: skip it rather than
  // crash, so the gate still reports what remains.
  const repo = listRepoMarkdown()
    .filter((f) => existsSync(join(REPO_ROOT, f)))
    .map((f) => [f, readFileSync(join(REPO_ROOT, f), 'utf8')]);

  const dates = findNarrativeDates(repo);
  if (dates.length)
    failures.push(
      `narrative dates (only docs/design/decision-log.md may carry them): ${dates.join(', ')}`,
    );

  const decisionRefs = findDecisionRefs(repo);
  if (decisionRefs.length)
    failures.push(
      `numbered decision references (state the rule in the doc body; decision numbers dangle once the log is purged): ${decisionRefs.join(', ')}`,
    );

  return { failures };
}

function selfTest() {
  const cases = [
    [
      'components doc section 6 duplicate rows positive case',
      JSON.stringify(
        findDuplicatePatterns(parseSection6Rows('## 6. x\n| a | b |\n| a | c |\n## 7. y')),
      ) === '["a"]',
    ],
    [
      'components doc section 6 duplicate rows negative case (no duplicates)',
      findDuplicatePatterns(
        parseSection6Rows('## 6. x\n| a | b |\n| b | c |\n|---|\n| 模式 | x |\n## 7. y'),
      ).length === 0,
    ],
    [
      'components doc section 6 gate fails closed on missing/renumbered section (anchor drift)',
      section6GateFailures('## 5. x\n| a | b |\n## 7. y').length === 1,
    ],
    [
      'components doc section 6 gate fails closed on missing components doc',
      section6GateFailures(undefined).length === 1,
    ],
    [
      'components doc section 6 gate passes a healthy table',
      section6GateFailures('## 6. x\n| a | b |\n| b | c |\n|---|\n| 模式 | x |\n## 7. y').length ===
        0,
    ],
    [
      'components doc section 6 gate reports duplicates (wiring + message template)',
      section6GateFailures('## 6. x\n| a | b |\n| a | c |')[0] ===
        'components doc section 6 duplicate pattern names: a',
    ],
    [
      'overlong line positive case',
      findOverlongLines([['t.md', 'x'.repeat(12001)]], 12000).length === 1,
    ],
    [
      'overlong line negative case',
      findOverlongLines([['t.md', 'x'.repeat(12000)]], 12000).length === 0,
    ],
    [
      'narrative date positive case (dated prose in a design-system doc)',
      findNarrativeDates([['docs/design-system/t.md', 'ruled on 2026-10-09']]).length === 1,
    ],
    [
      'narrative date covers every repo doc, not only the design system',
      findNarrativeDates([['docs/page-briefs/x.md', '复核 2026-10-10']]).length === 1,
    ],
    [
      'narrative date negative case (the decision log is the sanctioned home of dated history)',
      findNarrativeDates([['docs/design/decision-log.md', '## 2026-10-10']]).length === 0,
    ],
    [
      'narrative date negative case (a date-shaped file name is an identifier)',
      findNarrativeDates([
        [
          'docs/architecture.md',
          '见 `docs/superpowers/specs/2026-11-01-million-verse-metrics-design.md` §7',
        ],
      ]).length === 0,
    ],
    [
      'narrative date positive case (year-month form)',
      findNarrativeDates([['AGENTS.md', '（2026-11 确认）']]).length === 1,
    ],
    [
      'narrative date negative case (a longer number is not a date)',
      findNarrativeDates([['t.md', 'id 12026-10-109']]).length === 0,
    ],
    [
      'numbered decision reference positive case (label, dated and unspaced forms in one file)',
      findDecisionRefs([['t.md', '（决议 015）／决议 2026-11-23／决议007']]).length === 1,
    ],
    [
      'numbered decision reference negative case (the word without a number)',
      findDecisionRefs([['t.md', '不引用决议编号；决议日志定期清理']]).length === 0,
    ],
    [
      'numbered decision reference reports the file and its count',
      findDecisionRefs([['a.md', '决议 001、决议 002']])[0] === 'a.md: 2',
    ],
    [
      'bare ordinal decision reference positive case (zero-padded ordinal before 补充/终选)',
      findDecisionRefs([['t.md', '（023 补充 14）与字族（010 终选）']])[0] === 't.md: 2',
    ],
    [
      'bare ordinal decision reference negative case (ordinary quantities and a count after 补充)',
      findDecisionRefs([['t.md', '命中区 36px（随 52px 档）；补充 2 条，109×28']]).length === 0,
    ],
    [
      'standalone ordinal decision reference positive case (prose, table cell, letter-suffixed form)',
      findDecisionRefs([
        ['t.md', '字阶（013 上调后真值）\n| 字标 | 004 | brand/\n废止 047a「弹窗内嵌三步条」'],
      ])[0] === 't.md: 3',
    ],
    [
      'standalone ordinal decision reference negative case (prefixed identifiers, quantities, hex color, code span)',
      findDecisionRefs([['t.md', 'B4-ADJ-P3-005、verse-020、1,000、#000 10%、`056e4e2459f5`']])
        .length === 0,
    ],
  ];
  let ok = true;
  for (const [name, pass] of cases) {
    console.log(`${pass ? 'PASS' : 'FAIL'} ${name}`);
    if (!pass) ok = false;
  }
  return ok;
}

if (process.argv.includes('--self-test')) {
  process.exit(selfTest() ? 0 : 1);
}

const { failures } = runChecks();
if (failures.length) {
  for (const f of failures) console.error(`FAIL ${f}`);
  process.exit(1);
}
console.log(
  'registration doc gate (docs/design-system + AGENTS.md; narrative dates and decision-number refs across all repo md): all checks passed',
);
