#!/usr/bin/env node
// Comment narrative gate (check:comment-narrative)
//
// Enforces docs/engineering/code-style.md 注释纪律: a code comment states the local reason and
// constraint only. It must not carry decision provenance -- who ruled, on what date, in which
// session round -- because that narrative points at a record outside the file (the repo keeps no
// decision log; review findings live in an ignored local tree) and so always ends up dangling.
//
// Scope: comments in every tracked or untracked-but-not-ignored .ts/.tsx/.js/.jsx/.mjs/.cjs/.css
//        file, full-line `#` comments in .sh files and in the extensionless hooks under
//        .githooks/, and the title strings of describe()/it()/test() calls under tests/.
// FAIL when a comment or test title contains any of:
//   - `ruling` / `adjudication` / `ruled to` / `overturned` (any case): the English provenance words
//   - 用户裁定 / 用户裁决: the Chinese provenance phrases
//   - 决议 followed by digits, or 决议日志 / 决策日志: a numbered or named reference to a decision
//     log the repo does not keep
//   - `user call` / `user ask` / `user direction` / `reverted by the user`, or `user` followed
//     by a date: who decided, who withdrew
//   - `complaint`: a quoted objection, which names whoever raised it
//   - a pointer at the local planning tree (`docs/superpowers/…`, `design §4`): the tree is
//     gitignored, so outside one machine the pointer dangles
//   - a date (`YYYY-MM-DD` or `YYYY-MM`): comments and test titles carry no dates; the date
//     belongs in the data field or the empirical record, not in prose
// Not flagged, by rule: dates inside string literals (test data, configuration), the RPC
// read rounds (`Round 1 — ...`), ordinary words (`hairline-ruled`, `ruled by the card's width`,
// `一轮往返`), and narrative inside string literals -- only comments and test titles are read.
//
// How comments are read: the file is parsed and every token is visited, so template
// substitutions, regular-expression literals and JSX text neither hide nor fake a comment. (A
// context-free scanner reads whole comments as template text after the first `${}` and takes a
// quote inside a regex for a comment opener.) A `#` after shell code on the same line is not
// read (it may sit inside a string or a parameter expansion).
//
// Exempt: the gate scripts themselves, whose comments and self-test fixtures name the words they
// forbid. Fails closed: zero scanned files or zero extracted comments is a failure, not a pass.
// Self-test: --self-test runs positive and negative cases for every predicate.
// Exit code: any FAIL = 1.

import { existsSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseCss } from 'postcss';
import ts from 'typescript';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const EXEMPT_FILES = new Set([
  'scripts/check-comment-narrative.mjs',
  'scripts/check-design-docs.mjs',
]);
const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs']);
const STYLE_EXTENSIONS = new Set(['.css']);
const SHELL_EXTENSIONS = new Set(['.sh']);
const HOOK_PREFIX = '.githooks/';
const TEST_PREFIX = 'tests/';
// Decision provenance. `ruled to` is the passive verb form ("the row hover was ruled to show").
// Dates are matched separately by DATE_RE, so a dated phrase reports one `date` hit plus any
// provenance word it carries.
const NARRATIVE_RE =
  /\bruling\b|\badjudication\b|\bruled to\b|\boverturned\b|用户裁定|用户裁决|决议\s*\d|决议日志|决策日志|\buser (?:call|ask|direction)\b|\buser 20\d\d-\d\d-\d\d\b|\breverted by the user\b|\bcomplaint\b|docs\/superpowers\/|\bdesign §\d/gi;
// A date in a comment or test title: the repo keeps dates in data, not prose.
const DATE_RE = /\b20\d{2}-\d{2}(?:-\d{2})?\b/g;
// First string literal of a vitest call: the title. `it.each\`...\`` titles are template-only and
// are not read.
const TEST_TITLE_RE = /\b(?:describe|it|test)(?:\.[A-Za-z]+)*\(\s*(['"`])([^'"`\n]*)\1/g;

// Tracked files plus untracked ones that are not ignored, so a comment is checked the moment its
// file lands, before it is staged.
function listRepoFiles() {
  const out = execFileSync(
    'git',
    ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
    { cwd: REPO_ROOT, encoding: 'utf8' },
  );
  return [...new Set(out.split('\0').filter(Boolean))].filter(
    (f) =>
      SOURCE_EXTENSIONS.has(extname(f)) ||
      STYLE_EXTENSIONS.has(extname(f)) ||
      SHELL_EXTENSIONS.has(extname(f)) ||
      f.startsWith(HOOK_PREFIX),
  );
}

function isExempt(name) {
  return EXEMPT_FILES.has(name);
}

const lineOf = (source, pos) => source.slice(0, pos).split('\n').length;

const scriptKindOf = (name) =>
  name.endsWith('.tsx')
    ? ts.ScriptKind.TSX
    : /\.([cm]?ts)$/.test(name)
      ? ts.ScriptKind.TS
      : name.endsWith('.jsx')
        ? ts.ScriptKind.JSX
        : ts.ScriptKind.JS;

// The file is parsed and every token is visited, punctuation included, so a comment is always
// reached as the trivia of the token that owns it. A context-free scanner cannot do this: after
// the first template substitution it loses track of where code resumes and reads whole comments
// as template text, and it takes a quote inside a regular-expression literal for a comment
// opener. Positions are deduplicated -- one comment can trail a token and lead the next.
function sourceComments(name, source) {
  const file = ts.createSourceFile(name, source, ts.ScriptTarget.Latest, false, scriptKindOf(name));
  const comments = new Map();
  let lastEnd = 0;
  const add = (ranges) => {
    for (const range of ranges ?? []) {
      comments.set(range.pos, { pos: range.pos, text: source.slice(range.pos, range.end) });
    }
  };
  const visit = (node) => {
    add(ts.getLeadingCommentRanges(source, node.getFullStart()));
    add(ts.getTrailingCommentRanges(source, node.getEnd()));
    lastEnd = Math.max(lastEnd, node.getEnd());
    for (const child of node.getChildren(file)) visit(child);
  };
  visit(file);
  // A comment after the last token leads nothing: collect it at the end-of-file position.
  add(ts.getLeadingCommentRanges(source, lastEnd));
  return [...comments.values()];
}

function styleComments(source) {
  const comments = [];
  parseCss(source).walkComments((node) => {
    comments.push({ pos: node.source.start.offset, text: node.text });
  });
  return comments;
}

// Full-line comments only: a `#` after code may sit inside a string or a parameter expansion.
// The shebang is not a comment.
function shellComments(source) {
  const comments = [];
  let pos = 0;
  for (const line of source.split('\n')) {
    const match = line.match(/^\s*#(?!!)\s?(.*)$/);
    if (match) comments.push({ pos, text: match[1] });
    pos += line.length + 1;
  }
  return comments;
}

function testTitles(source) {
  return [...source.matchAll(TEST_TITLE_RE)].map((match) => ({ pos: match.index, text: match[2] }));
}

// Everything in the file that the rule reads: comments, plus test titles under tests/.
export function collectReads(name, source) {
  const ext = extname(name);
  if (SOURCE_EXTENSIONS.has(ext)) {
    const comments = sourceComments(name, source);
    return name.startsWith(TEST_PREFIX) ? [...comments, ...testTitles(source)] : comments;
  }
  if (STYLE_EXTENSIONS.has(ext)) return styleComments(source);
  return shellComments(source);
}

// `[line]: [matched word]`, one per provenance word or date per comment or title.
function narrativeHits(source, reads) {
  const hits = [];
  for (const { pos, text } of reads) {
    // Reported at the line of the word itself: a block comment may open lines earlier.
    for (const match of text.matchAll(NARRATIVE_RE)) {
      hits.push(`${lineOf(source, pos + match.index)}: ${match[0]}`);
    }
    for (const match of text.matchAll(DATE_RE)) {
      hits.push(`${lineOf(source, pos + match.index)}: date`);
    }
  }
  return hits;
}

export function scanFile(name, source) {
  if (isExempt(name)) return [];
  return narrativeHits(source, collectReads(name, source));
}

function runChecks() {
  const failures = [];
  const files = listRepoFiles().filter((f) => !isExempt(f) && existsSync(join(REPO_ROOT, f)));
  let comments = 0;
  for (const name of files) {
    const source = readFileSync(join(REPO_ROOT, name), 'utf8');
    let reads;
    try {
      reads = collectReads(name, source);
    } catch (error) {
      failures.push(
        `${name}: not readable as ${extname(name) || 'a shell script'} (${String(error.message).split('\n')[0]})`,
      );
      continue;
    }
    comments += reads.length;
    for (const hit of narrativeHits(source, reads)) failures.push(`${name}:${hit}`);
  }
  // Fail closed: an empty listing or an extractor that stopped finding comments would otherwise
  // pass forever.
  if (files.length === 0) failures.push('no files scanned -- the repo listing returned nothing');
  if (comments === 0)
    failures.push('no comments read -- the comment extractors lost their anchors');
  return { failures, scanned: files.length, comments };
}

function selfTest() {
  const cases = [
    [
      'line comment provenance positive case (user ruling)',
      scanFile(
        'lib/web3/t.ts',
        'const a = 1\n// Refund rows are the second kind (user ruling): no SSR face\n',
      ).length === 1,
    ],
    [
      'JSDoc provenance positive case (a dated session round)',
      scanFile(
        'components/verse/c.tsx',
        '/** ONE ROW PER FLOW (2026-11-20 十轮) */\nexport const x = 1\n',
      ).length === 1,
    ],
    [
      'JSX comment provenance positive case (user adjudication)',
      scanFile(
        'components/verse/c.tsx',
        'const view = <div>{/* Legs flow two per row (user adjudication) */}</div>\n',
      ).length === 1,
    ],
    [
      'English provenance words are caught in every form',
      scanFile('t.ts', '// the standing adjudication\n// same user ruling\n// a manual ruling\n')
        .length === 3,
    ],
    [
      'Chinese provenance and log references positive case',
      scanFile('t.ts', '// （用户裁定退款可以做成待办）\n// 决议 033\n// 按决议日志口径\n')
        .length === 3,
    ],
    [
      'string literals are not comments (a quoted phrase, a URL, a template)',
      scanFile(
        't.ts',
        "const s = 'user ruling';\nconst u = 'https://example.com/a//b';\nconst t = `user adjudication`;\n",
      ).length === 0,
    ],
    [
      'a URL does not hide the comment on the next line, and the hit names that line',
      scanFile('t.ts', "fetch('https://example.com/x');\n// per user ruling\n")[0] === '2: ruling',
    ],
    [
      'ordinary words are not provenance (ruled, read rounds, a round trip)',
      scanFile(
        't.ts',
        "/* hairline-ruled rows; wide/narrow ruled by the card's own width */\n// Round 1 — genesis ledger\n// 腿之间并行（一轮往返）\n",
      ).length === 0,
    ],
    [
      'an empirical date is flagged (comments carry no dates)',
      scanFile('t.ts', '// measured 2026-10-31 on Sepolia: 1.7s end to end\n').length === 1,
    ],
    [
      'a date inside a string literal is data, not a comment',
      scanFile('t.ts', "const measured = '2026-10-31';\n").length === 0,
    ],
    [
      'a date plus a session round is provenance (Chinese numerals)',
      scanFile('t.ts', '/* Flow rail (2026-11-20 二十六轮). Two fixes over the band. */\n')
        .length === 1,
    ],
    [
      'test title positive case (a dated ruling in a describe title)',
      scanFile(
        'tests/unit/a.test.ts',
        "describe('zero-data zones unmount (2026-10-15 user ruling)', () => {\n  it('renders nothing', () => {})\n})\n",
      ).length === 2,
    ],
    [
      'test title negative case',
      scanFile(
        'tests/unit/a.test.ts',
        "describe('ExploreCta', () => {\n  it('follows its data', () => {})\n})\n",
      ).length === 0,
    ],
    [
      'test titles are read only under tests/ (a string in product code is not a title)',
      scanFile('components/verse/c.tsx', "describe('x (user ruling)', () => {})\n").length === 0,
    ],
    [
      'stylesheet comment positive case',
      scanFile(
        'app/globals.css',
        '/* Chain switcher (user ruling): one card */\n.a { color: red }\n',
      ).length === 1,
    ],
    [
      'stylesheet URL is not a comment',
      scanFile(
        'app/globals.css',
        '.a { background: url(https://example.com//x.png) }\n/* fine */\n',
      ).length === 0,
    ],
    [
      'shell comment positive case (the shebang is skipped)',
      scanFile(
        'scripts/restart.sh',
        '#!/usr/bin/env bash\n# restart on 4175 (all-interface -p is the ruling)\npnpm start\n',
      ).length === 1,
    ],
    [
      'shell shebang and a quoted # are not comments',
      scanFile('.githooks/pre-commit', '#!/bin/sh\necho "# user ruling"\n').length === 0,
    ],
    [
      'hook files without an extension are scanned as shell',
      scanFile('.githooks/pre-push', '# per user ruling\n').length === 1,
    ],
    [
      'gate scripts are exempt (their comments name the words they forbid)',
      [...EXEMPT_FILES].every(isExempt) &&
        scanFile('scripts/check-design-docs.mjs', '// FAIL when a comment says user ruling\n')
          .length === 0,
    ],
    [
      'every provenance word in one comment is reported',
      scanFile('t.ts', '// per user ruling and the adjudication\n')[0] === '1: ruling' &&
        scanFile('t.ts', '// per user ruling and the adjudication\n').length === 2,
    ],
    [
      'a comment after a template substitution is read (a context-free scanner loses where code resumes)',
      scanFile('t.ts', 'const a = `${x}`;\n// per user ruling\n')[0] === '2: ruling',
    ],
    [
      'a comment inside a template substitution is read',
      scanFile('t.ts', 'const a = `${x /* user ruling */}`;\n').length === 1,
    ],
    [
      'a regular-expression literal neither hides nor fakes a comment',
      scanFile('t.ts', 'const re = /[/*"\']/;\n// user ruling\n').length === 1,
    ],
    [
      'JSX text does not hide the comment after it',
      scanFile('c.tsx', "<p>Don't // panic</p>;\n// user ruling\n").length === 1,
    ],
    [
      'passive provenance positive case (was ruled to), while `ruled by` stays ordinary',
      scanFile('t.ts', '// the split the row hover was ruled to show.\n').length === 1 &&
        scanFile('t.ts', "// wide/narrow ruled by the card's own width\n").length === 0,
    ],
    [
      'who-decided forms are provenance (user call / ask / direction)',
      scanFile(
        'c.tsx',
        '// User call (2026-10-30): title and mark ride one signal\n// (user ask 2026-11-17)\n// (2026-11-20 user direction: fixed card size)\n',
      ).length === 6,
    ],
    [
      'a user followed by a decision date is provenance',
      scanFile('app/globals.css', '/* fits the dark HUD (user 2026-11-25) */\n').length === 2,
    ],
    [
      'an overturned decision date is provenance',
      scanFile('t.ts', '// read as a frozen animation (overturned 2026-11-28)\n').length === 2,
    ],
    [
      'a decision named by its date is provenance (a dated discipline marker)',
      scanFile('c.tsx', '{/* Feedback pair (2026-10-26 弹窗序列纪律): progress */}\n').length === 1,
    ],
    [
      'a quoted objection is provenance (it names whoever raised it)',
      scanFile('app/globals.css', '/* reads as a slab — the original "not elegant" complaint */\n')
        .length === 1,
    ],
    [
      'a user revert is provenance (a round reverted by the user viewing it)',
      scanFile(
        'c.tsx',
        '{/* no dollar paren — the dollar-paren round was reverted by the user viewing it */}\n',
      ).length === 1,
    ],
    [
      'a pointer at the local planning tree is provenance (the tree is ignored, so it dangles)',
      scanFile(
        'c.tsx',
        '/**\n * Mechanism (see docs/superpowers/specs/2026-11-01-design.md):\n * legs (design §2)\n */\nexport const x = 1\n',
      ).length === 3,
    ],
    [
      'who-decided forms negative case (user input, an undated discipline, a superseded request)',
      scanFile(
        't.ts',
        '/* page code, never user input */\n// dialog-sequence discipline: progress before result\n// Latest-probe-wins: a superseded request must not overwrite a newer one\n',
      ).length === 0,
    ],
  ];
  let ok = true;
  for (const [name, pass] of cases) {
    console.log(`${pass ? 'PASS' : 'FAIL'} ${name}`);
    if (!pass) ok = false;
  }
  return ok;
}

// Runs only as a command: importing the module (a tool that reuses the scan) has no side effects.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--self-test')) {
    process.exit(selfTest() ? 0 : 1);
  }

  const { failures, scanned, comments } = runChecks();
  if (failures.length) {
    for (const f of failures) console.error(`FAIL ${f}`);
    process.exit(1);
  }
  console.log(
    `comment narrative gate (${scanned} files, ${comments} comments and test titles read; no decision provenance): 0 hits`,
  );
}
