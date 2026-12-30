#!/usr/bin/env node
// Registration doc gate (check:design-docs)
//
// Scope: Markdown docs under docs/design-system/ plus the root AGENTS.md for predicates 1-2;
//        every repo Markdown file (tracked, or untracked but not ignored) for predicates 3-5 and 7;
//        every non-binary repo file (same listing) for predicate 6
// Predicates:
//   1) FAIL  duplicate pattern-name rows in section 6 of the components doc -- guards against the
//            "append a new row on update without deleting the old one" accident; a missing or
//            empty section 6 fails closed, so a renamed/renumbered heading cannot silently
//            disable this predicate
//   2) FAIL  any single line in any file exceeding MAX_LINE_CHARS (12,000) -- guards against new
//            giant single lines; the loose ceiling fits the existing big-table format and can be
//            tightened as the table is split into per-pattern sections
//   3) FAIL  narrative dates (YYYY-MM-DD, also the bare YYYY-MM) in any file: docs state the
//            current state, not a history. A date-shaped token inside a path
//            (`specs/2026-11-01-<name>.md`) names a file, not a day, and is ignored. A fixed value
//            that merely looks like a date (an e2e clock pin) is cited by its config path, never
//            spelled out in prose. Other spellings (Sep 18, 2026 / 2026年9月18日) are not detected:
//            the copy contract carries date-format examples in those forms.
//   4) FAIL  a decision number cited as a reference: the word 决议 followed by digits (any spacing
//            or letter-suffixed form), or a standalone zero-padded ordinal such as 023, 010 修订,
//            047a -- the repo keeps no decision register, so a cited number always ends up
//            dangling; the rule itself belongs in the doc body (AGENTS.md 文档现行态). A
//            zero-padded number glued to an identifier (B4-ADJ-P3-005, verse-020), a quantity
//            (1,000), a hex color (#000) or sitting inside a code span is not a decision
//            reference. Ignored local trees never reach this predicate because ignored files are
//            never listed; a new file is checked from the moment it lands, before it is staged.
//   5) FAIL  any Markdown table row whose cell count differs from its header's -- GFM splits a row
//            on every unescaped pipe, code spans included, so `a|b` in backticks silently becomes
//            two cells: excess cells are dropped when the table renders, and a skipped middle
//            column shifts every later cell one column left. A literal pipe is written `\|`. A
//            delimiter row that does not match its header means no table renders at all.
//   6) FAIL  any file outside DECISION_LOG_BAN_FILES that names a decision log. The repo keeps
//            none: a decision's why lives in the doc it belongs to, so naming a log anywhere ends
//            up dangling: the rule itself belongs in the referencing file (AGENTS.md 文档现行态).
//            The allowlist holds only the files that state and enforce this ban: AGENTS.md carries
//            the rule, and the two gates must contain the words in order to reject them. Code
//            comments count: a pointer in a comment dangles exactly like one in a doc.
//   7) FAIL  historical narration phrases in any repo Markdown file (exempt: the rule files that
//            must name them). A doc states the current rule, not how it changed: "user ruled",
//            "formerly X", "already removed/retired", "overturned", "stage 3", "corrected", or a
//            PD-nn decision id. The phrase list is deliberately narrow -- only wording that has no
//            current-state reading -- so ordinary words (删除 as an instruction, 原型 as a JS
//            prototype) are not caught. Rule files may quote the phrases to forbid them.
//
// Self-test: --self-test runs positive and negative cases for all seven FAIL predicates.
// Exit code: any FAIL = 1.

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { listGitRepoFiles } from './repo-files.mjs';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DOCS_DIR = join(REPO_ROOT, 'docs', 'design-system');
// Root files outside DOCS_DIR that share the same registration rules.
const ROOT_FILES = ['AGENTS.md'];
const MAX_LINE_CHARS = 12000;
// YYYY-MM-DD or YYYY-MM: never a longer number, never glued to a leading digit or hyphen.
const DATE_RE = /(?<![\d-])\d{4}-\d{2}(?!\d)(?:-\d{2}(?!\d))?/g;
// A date-shaped token inside a path names a file: `specs/2026-11-01-million-verse-metrics-design.md`.
const DATE_LIKE_PATH = /\/[\w.-]*\d{4}-\d{2}(?:-\d{2})?[\w.-]*/g;
// A zero-padded three-digit number is never a quantity in this repo's prose (36px, 52px, 109×28),
// so the second alternative catches the bare ordinal form without a false-positive surface.
const DECISION_REF_RE = /决议\s*\d|(?<![\w,\-./:#`])0\d{2}(?![\d,\-./:])/g;
// Fenced blocks and inline code carry hashes, amounts and identifiers, not prose references.
const CODE_SPANS = /```[\s\S]*?```|`[^`\n]*`/g;
// The repo keeps no decision log, so naming one anywhere ends in a dangling pointer. Only the
// files that state and enforce the ban may carry the words: AGENTS.md holds the rule, and the
// two gates must contain them in order to reject them.
const DECISION_LOG_BAN_FILES = new Set([
  'AGENTS.md',
  'scripts/check-design-docs.mjs',
  'scripts/check-comment-narrative.mjs',
]);
// The file name, the English phrase, and the Chinese names a rule text would use for a log.
const DECISION_LOG_REF_RE = /decision[- ]log|决策日志|决议日志/gi;
// Historical narration: phrases whose only reading is "this changed from something else". Kept
// narrow so current-state prose is never caught (删除 as an instruction, 原型 as a JS prototype,
// 兼容 as an EVM-wallet property). Rule files that must quote the phrases are exempt.
const HISTORICAL_NARRATION_RE =
  /用户裁定|用户裁决|产品裁定|去极客|原 Tally|已退役|已更名|已撤除|已移除|已删除|推翻|老版 demo|发布认证轮|阶段 3|待后续版本|勘误|PD-\d+|onchain 构建|样本构建|两构建|双构建|Stage-01|步骤 1\d/g;
const HISTORICAL_NARRATION_EXEMPT_FILES = new Set([
  'AGENTS.md',
  'docs/design-system/README.md',
  'docs/design-system/agent-workflow.md',
  'docs/engineering/code-style.md',
]);
// Never decoded for one word: fonts, images, archives and other binaries carry no prose.
const BINARY_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.ico',
  '.pdf',
  '.woff',
  '.woff2',
  '.ttf',
  '.otf',
  '.gz',
  '.zip',
  '.tar',
  '.7z',
  '.mp4',
  '.webm',
  '.wasm',
]);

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
    const n = (text.replace(DATE_LIKE_PATH, '').match(DATE_RE) || []).length;
    if (n > 0) hits.push(`${name}: ${n}`);
  }
  return hits;
}

// Tracked files plus untracked ones that are not ignored, so a doc is checked before it is staged.
function listRepoMarkdown() {
  return listGitRepoFiles('*.md');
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

// Tracked files plus untracked ones that are not ignored, as for Markdown: a reference is caught
// the moment the file lands, before it is staged.
function listNonBinaryRepoFiles() {
  return listGitRepoFiles().filter((f) => !BINARY_EXTENSIONS.has(extname(f).toLowerCase()));
}

// `files` are [repo-relative path, text] pairs. Code spans are not stripped: a pointer in
// backticks dangles just the same.
function findDecisionLogRefs(files) {
  const hits = [];
  for (const [name, text] of files) {
    if (DECISION_LOG_BAN_FILES.has(name)) continue;
    const n = (text.match(DECISION_LOG_REF_RE) || []).length;
    if (n > 0) hits.push(`${name}: ${n}`);
  }
  return hits;
}

// `files` are [repo-relative path, text] pairs. The rule files that state the ban are exempt;
// every other doc must describe the current state instead of quoting the change.
function findHistoricalNarration(files) {
  const hits = [];
  for (const [name, text] of files) {
    if (HISTORICAL_NARRATION_EXEMPT_FILES.has(name)) continue;
    const n = (text.match(HISTORICAL_NARRATION_RE) || []).length;
    if (n > 0) hits.push(`${name}: ${n}`);
  }
  return hits;
}

// GFM counts one cell per unescaped pipe, code spans included; the outer pipes are optional.
function countTableCells(line) {
  let pipes = 0;
  for (let i = 0; i < line.length; i++) {
    if (line[i] !== '|') continue;
    let backslashes = 0;
    for (let j = i - 1; line[j] === '\\'; j--) backslashes++;
    if (backslashes % 2 === 0) pipes++;
  }
  const text = line.trim();
  const leading = text.startsWith('|') ? 1 : 0;
  const trailing = text.endsWith('|') && !text.endsWith('\\|') ? 1 : 0;
  return pipes - leading - trailing + 1;
}

function isDelimiterRow(line) {
  const text = line.trim();
  if (!text.includes('-') || !text.includes('|')) return false;
  return text
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .every((cell) => /^:?-+:?$/.test(cell.trim()));
}

// A line that starts another block-level structure ends a table instead of joining it: a blank
// line, a list item, a heading, a block quote, an HTML block, or a fence. Every other non-blank
// line directly after a table row is swallowed by the table as one more row (verified against
// markdown-it: `| a | b |\n|---|---|\n| 1 | 2 |\nplain text` parses to three rows, the last with
// one cell). Such a row is the classic source of dropped or shifted cells, so it must be checked.
//
// Known boundary: a table inside a block quote (`> | a | b |`) renders just the same, but the
// `>` prefix is not stripped here, so those rows are not checked. No such table exists in this
// repo today; if one lands, extend this function to strip the blockquote prefix before counting.
function startsAnotherBlock(line) {
  return /^\s*(?:[-*+] |\d+[.)] |#{1,6} |>|<|`{3,}|~{3,})/.test(line);
}

// `files` are [repo-relative path, text] pairs. A table is a pipe line followed by a delimiter row
// and runs until another block starts; fenced code is never a table.
function findTableShapeMismatches(files) {
  const hits = [];
  for (const [name, text] of files) {
    const lines = text.split('\n');
    let fence = null;
    let header = null;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const marker = line.match(/^ {0,3}(`{3,}|~{3,})/);
      if (marker) {
        fence = fence === null ? marker[1][0] : marker[1][0] === fence ? null : fence;
        header = null;
        continue;
      }
      if (fence !== null) continue;
      if (header === null) {
        if (line.includes('|') && i + 1 < lines.length && isDelimiterRow(lines[i + 1])) {
          header = countTableCells(line);
          const delimiter = countTableCells(lines[i + 1]);
          if (delimiter !== header)
            hits.push(`${name}:${i + 2} (delimiter row ${delimiter} vs header ${header})`);
          i += 1;
        }
        continue;
      }
      if (line.trim() === '' || startsAnotherBlock(line)) {
        header = null;
        continue;
      }
      // a prose line with no pipe at all still joins the table (GFM), so it is counted too
      const cells = countTableCells(line);
      if (cells !== header) hits.push(`${name}:${i + 1} (${cells} vs ${header})`);
    }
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
      `narrative dates (docs state the current state, not a history): ${dates.join(', ')}`,
    );

  const decisionRefs = findDecisionRefs(repo);
  if (decisionRefs.length)
    failures.push(
      `numbered decision references (state the rule in the doc body; the repo keeps no decision register): ${decisionRefs.join(', ')}`,
    );

  const historical = findHistoricalNarration(repo);
  if (historical.length)
    failures.push(
      `historical narration (state the current rule, not how it changed): ${historical.join(', ')}`,
    );

  const logRefs = findDecisionLogRefs(
    listNonBinaryRepoFiles()
      .filter((f) => existsSync(join(REPO_ROOT, f)))
      .map((f) => [f, readFileSync(join(REPO_ROOT, f), 'utf8')]),
  );
  if (logRefs.length)
    failures.push(
      `decision-log references (the repo keeps no decision log; state the rule where it applies): ${logRefs.join(', ')}`,
    );

  const tableShape = findTableShapeMismatches(repo);
  if (tableShape.length)
    failures.push(
      `table rows whose cell count differs from the header (a literal pipe is written \\|; excess cells are dropped on render): ${tableShape.join(', ')}`,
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
      findDecisionRefs([['t.md', '不引用决议编号；规则写进文档正文']]).length === 0,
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
    [
      'table shape positive case (an unescaped pipe inside a code span splits a cell)',
      findTableShapeMismatches([['t.md', '| a | b |\n|---|---|\n| `x|y` | z |']]).length === 1,
    ],
    [
      'table shape positive case (a skipped middle column shifts the later cells left)',
      findTableShapeMismatches([['t.md', '| a | b | c |\n|---|---|---|\n| 1 | 3 |']]).length === 1,
    ],
    [
      'table shape positive case (a delimiter row narrower than its header: the table does not render)',
      JSON.stringify(findTableShapeMismatches([['t.md', '| a | b |\n|---|\n| 1 | 2 |']])) ===
        JSON.stringify(['t.md:2 (delimiter row 1 vs header 2)']),
    ],
    [
      'table shape positive case (a delimiter row wider than its header: reported once at the delimiter line)',
      JSON.stringify(
        findTableShapeMismatches([['t.md', '| a | b |\n|---|---|---|\n| 1 | 2 |']]),
      ) === JSON.stringify(['t.md:2 (delimiter row 3 vs header 2)']),
    ],
    [
      'table shape positive case (a body row after a matching delimiter is still checked)',
      JSON.stringify(
        findTableShapeMismatches([['t.md', '| a | b |\n|---|---|\n| 1 | 2 | 3 |']]),
      ) === JSON.stringify(['t.md:3 (3 vs 2)']),
    ],
    [
      'table shape negative case (an escaped pipe is content)',
      findTableShapeMismatches([['t.md', '| a | b |\n|---|---|\n| `x\\|y` | z |']]).length === 0,
    ],
    [
      'table shape negative case (optional outer pipes and trailing spaces)',
      findTableShapeMismatches([['t.md', 'a | b\n--- | ---\n1 | 2  \n| 3 | 4']]).length === 0,
    ],
    [
      'table shape negative case (pipe lines inside a fenced code block are not a table)',
      findTableShapeMismatches([['t.md', '```\n| a | b |\n|---|---|\n| `x|y` |\n```']]).length ===
        0,
    ],
    [
      'table shape negative case (a pipe line without a delimiter row is not a table)',
      findTableShapeMismatches([['t.md', '| a | b |\n| `x|y` | z |']]).length === 0,
    ],
    [
      'table shape negative case (a table ends at a blank line or a line without a pipe)',
      findTableShapeMismatches([['t.md', '| a | b |\n|---|---|\n| 1 | 2 |\n\n| `x|y` | z |']])
        .length === 0,
    ],
    [
      'table shape positive case (a table indented inside a list item)',
      findTableShapeMismatches([
        ['t.md', '- item\n  | a | b |\n  |---|---|\n  | 1 | 2 | 3 |'],
      ])[0] === 't.md:4 (3 vs 2)',
    ],
    [
      'table shape reports the file, the line and both counts',
      findTableShapeMismatches([['a.md', '| a | b |\n|---|---|\n| 1 | 2 | 3 |']])[0] ===
        'a.md:3 (3 vs 2)',
    ],
    [
      'table shape positive case (a prose line right after the table joins it as one more row)',
      findTableShapeMismatches([['t.md', '| a | b |\n|---|---|\n| 1 | 2 |\nplain text\n']])[0] ===
        't.md:4 (1 vs 2)',
    ],
    [
      'table shape negative case (a list item ends the table instead of joining it)',
      findTableShapeMismatches([['t.md', '| a | b |\n|---|---|\n| 1 | 2 |\n- item\n']]).length ===
        0,
    ],
    [
      'table shape negative case (a heading ends the table instead of joining it)',
      findTableShapeMismatches([['t.md', '| a | b |\n|---|---|\n| 1 | 2 |\n## h\n']]).length === 0,
    ],
    [
      'decision log reference positive case (a doc names the log)',
      findDecisionLogRefs([['docs/page-briefs/x.md', '口径见 docs/design/decision-log.md']])
        .length === 1,
    ],
    [
      'decision log reference positive case (a code comment names the log with a date)',
      findDecisionLogRefs([['lib/web3/t.ts', '// read channel (decision-log.md 2026-10-31)']])
        .length === 1,
    ],
    [
      'decision log reference positive case (the English phrase and the Chinese names of the log)',
      findDecisionLogRefs([
        ['t.md', '理由见决策日志'],
        ['u.ts', 'per the decision log'],
        ['v.ts', '按决议日志口径'],
      ]).length === 3,
    ],
    [
      'decision log reference counts every mention and reports the file',
      findDecisionLogRefs([['t.md', 'decision-log.md:90 与 decision-log 2026-11-16']])[0] ===
        't.md: 2',
    ],
    [
      'decision log reference negative case (the files that state and enforce the ban may name it)',
      [...DECISION_LOG_BAN_FILES].every(
        (f) => findDecisionLogRefs([[f, 'docs/design/decision-log.md 决策日志']]).length === 0,
      ),
    ],
    [
      'decision log reference negative case (the words without naming the log)',
      findDecisionLogRefs([['t.md', '决策与裁定不进注释；日志']]).length === 0,
    ],
    [
      'historical narration positive case (provenance, former name, removal, decision id in one doc)',
      findHistoricalNarration([
        ['docs/page-briefs/x.md', '用户裁定；原 Tally；已退役；PD-07'],
      ])[0] === 'docs/page-briefs/x.md: 4',
    ],
    [
      'historical narration positive case (change narration in a contract doc)',
      findHistoricalNarration([
        ['components/design-system/contracts/x.md', '已删除；推翻旧版布局；阶段 3；onchain 构建'],
      ]).length === 1,
    ],
    [
      'historical narration negative case (ordinary current-state words are not narration)',
      findHistoricalNarration([
        ['docs/page-briefs/x.md', '删除登记；原型上读 this；兼容 EVM 钱包；状态稍旧'],
      ]).length === 0,
    ],
    [
      'historical narration negative case (the rule files may quote the phrases they forbid)',
      [...HISTORICAL_NARRATION_EXEMPT_FILES].every(
        (f) => findHistoricalNarration([[f, '用户裁定、原 Tally、已删除、PD-07']]).length === 0,
      ),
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
  'registration doc gate (docs/design-system + AGENTS.md; narrative dates, decision-number refs, historical narration and table shape across all repo md; decision-log references across all repo files): all checks passed',
);
