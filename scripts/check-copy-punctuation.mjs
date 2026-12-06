#!/usr/bin/env node
// check-copy-punctuation.mjs -- copy punctuation scan (semicolons, straight apostrophes)
// Enforces two rules of docs/design-system/copy-and-i18n.md §2 on one scan surface:
// "文案禁用分号" (no language qualifier, so en and zh copy are both scanned) and "en 文案的撇号
// 一律用弯撇号": a straight apostrophe (U+0027) in copy fails, the typographic one (U+2019) is
// what copy uses. Both predicates read what the browser renders — the literal's decoded content,
// so an apostrophe behind \' or \u0027 is seen too; the string delimiters are never read as copy.
// Scope = user-visible copy: components/global/copy.ts string literals and the `const COPY` label
// table inside components/design-system/showcase.tsx (the rest of that component is
// JSX/className/style specimens, not copy). Both are copy data, so a template literal on the
// scan surface fails the scan: the predicates cannot see into it.
// Exemptions: comments in .ts/.tsx; URL values (http(s)://), so a query string is not read as
// copy, and the semicolon rule's "具体必要性" exception is a manual call justified in the review
// of the change, not a switch to flip here.
// Usage: node scripts/check-copy-punctuation.mjs [--self-test]
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { argv, exit } from 'node:process';
import { runInNewContext } from 'node:vm';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
// showcase.tsx is a component (inline styles use templates), so only its COPY table is scanned;
// the rest of the file is blanked before the scan and never reaches the template check.
const COPY_FILES = [
  { path: 'components/global/copy.ts', copyTable: false },
  { path: 'components/design-system/showcase.tsx', copyTable: true },
];
const STRING_RE = /'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"/g;
const URL_RE = /^https?:\/\//i;
const SEMI_RE = /[;；]/;
const SEMI_HINT = 'split into two sentences, or use a comma/dash (copy-and-i18n.md §2)';
// The typographic apostrophe is a different code point, so only the straight one matches
const APOSTROPHE_RE = /'/;
const APOSTROPHE_HINT =
  'use the typographic apostrophe ’ (U+2019) in copy, not the straight quote (copy-and-i18n.md §2)';
const TEMPLATE_HINT =
  'copy uses quoted strings only; convert the template literal so the punctuation scan can see it';
const DECODE_HINT =
  'a scanned literal is not a plain string the engine can read; make the copy a plain string literal';
const COPY_TABLE_START = 'const COPY = {';
const COPY_TABLE_END = '} as const';

// Same stripping contract as check-cjk-copy.mjs: /* */ blocks replaced by same-length
// whitespace (line numbers preserved); // is cut only at line start or after whitespace, so
// https:// survives inside string literals.
function stripComments(content) {
  const noBlock = content.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ''));
  return noBlock
    .split('\n')
    .map((line) => line.replace(/(^|\s)\/\/.*$/, '$1'))
    .join('\n');
}

// Blank everything outside the COPY table so the scan surface stays the label data and line
// numbers still match the file. Returns null when the markers are missing (fail closed).
function maskOutsideCopyTable(raw) {
  const start = raw.indexOf(COPY_TABLE_START);
  const end = start === -1 ? -1 : raw.indexOf(COPY_TABLE_END, start);
  if (start === -1 || end === -1) return null;
  const endAt = end + COPY_TABLE_END.length;
  const blank = (text) => text.replace(/[^\n]/g, ' ');
  return blank(raw.slice(0, start)) + raw.slice(start, endAt) + blank(raw.slice(endAt));
}

// Decoded content of the scanned literals: the engine reads the escapes (\u0027, \x27, …) the same
// way the browser will, so a character hidden behind an escape is still seen by the predicates.
// One evaluation per file; null means a scanned literal could not be read as a string.
function decodeLiterals(sources) {
  try {
    return runInNewContext(`[${sources.join(',')}]`, Object.create(null), { timeout: 1000 });
  } catch {
    return null;
  }
}

function scanCopySource(rel, raw) {
  const stripped = stripComments(raw);
  const found = [];
  const tick = stripped.indexOf('`');
  if (tick !== -1) {
    found.push({
      file: rel,
      line: stripped.slice(0, tick).split('\n').length,
      snippet: 'template literal',
      hint: TEMPLATE_HINT,
    });
  }
  const literals = [];
  const lines = stripped.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    for (const match of lines[i].matchAll(STRING_RE)) {
      literals.push({ line: i + 1, source: match[0], snippet: lines[i].trim().slice(0, 110) });
    }
  }
  const decoded = decodeLiterals(literals.map((literal) => literal.source));
  if (decoded === null) {
    // Fail closed: the raw text is still scanned, and the file is named as unreadable
    found.push({
      file: rel,
      line: 1,
      snippet: 'a scanned string literal could not be decoded',
      hint: DECODE_HINT,
    });
  }
  const reported = new Set();
  literals.forEach((literal, index) => {
    if (reported.has(literal.line)) return;
    const value = decoded === null ? literal.source.slice(1, -1) : decoded[index];
    if (URL_RE.test(value)) return;
    const hint = SEMI_RE.test(value)
      ? SEMI_HINT
      : APOSTROPHE_RE.test(value)
        ? APOSTROPHE_HINT
        : null;
    if (hint === null) return;
    reported.add(literal.line);
    found.push({ file: rel, line: literal.line, snippet: literal.snippet, hint });
  });
  return { found, literals: literals.length };
}

function report(violations, files, dictionaryLiterals) {
  if (violations.length === 0) {
    console.log(
      `copy-punctuation scan: 0 hits ✓ (scanned ${files} files / ${dictionaryLiterals} string ` +
        `literals; no semicolons or straight apostrophes in user-visible copy; copy-and-i18n.md §2)`,
    );
    return;
  }
  console.log(`copy-punctuation scan: ${violations.length} violation(s) ✗\n`);
  for (const v of violations) {
    console.log(`  ${v.file}:${v.line}`);
    console.log(`    ${v.snippet}`);
    console.log(`    → ${v.hint}\n`);
  }
  exit(1);
}

function selfTest() {
  const canaryCopy = [
    "const a = 'two clauses; joined';",
    "// 'comment; not copy' — see `pnpm build:cjk-font`",
    "/* 'block; not copy' */",
    'const b = "https://example.com/?a=1;b=2";',
    'const c = `two clauses; joined`;',
    "const d = '两句话；拼接';",
    'const e = "can\'t stop";',
    "const f = 'it\\'s here';",
    "const g = 'can’t stop';",
    '// "don\'t scan comments";',
    'const h = "https://example.com/it\'s?a=1";',
    'const i = "can\\u0027t hide";',
    "const j = 'backslash \\\\u0027 stays text';",
    'const k = "a\\u003B b";',
  ].join('\n');
  const lines = (hits) =>
    hits
      .map((hit) => hit.line)
      .sort((a, b) => a - b)
      .join(',');
  // 1 semicolon, 5 template literal, 6 full-width semicolon, 7 straight apostrophe, 8 escaped
  // straight apostrophe, 12 apostrophe behind a unicode escape, 14 semicolon behind a unicode
  // escape; the typographic apostrophe (9), a comment (10), a URL (11) and an escaped backslash
  // followed by the text u0027 (13) pass
  const hits = scanCopySource('canary.ts', canaryCopy).found;
  const hitsOk = lines(hits) === '1,5,6,7,8,12,14';
  // A literal the engine cannot read is reported instead of skipped
  const unreadable = scanCopySource('canary.ts', "const z = '\\u12 not an escape';").found;
  const unreadableOk = unreadable.length === 1 && unreadable[0].hint === DECODE_HINT;
  // Outside the COPY table both a template and a semicolon stay unseen; inside, both are hits
  const masked = maskOutsideCopyTable(
    'const style = `x; y`\nconst COPY = {\n  a: "x; y",\n  b: `it\'s`,\n} as const\nconst z = "p; q"',
  );
  const maskOk = masked !== null && lines(scanCopySource('canary.tsx', masked).found) === '3,4';
  const pass = hitsOk && unreadableOk && maskOk;
  console.log(
    `self-test: canary hits ${pass ? 'exact ✓' : 'wrong ✗'} (hits=${lines(hits)}, unreadable=${unreadableOk ? 'ok' : 'bad'}, mask=${maskOk ? 'ok' : 'bad'})`,
  );
  if (!pass) {
    console.log({ hits, unreadable, masked });
    exit(1);
  }
}

if (argv.includes('--self-test')) {
  selfTest();
  exit(0);
}

const violations = [];
let files = 0;
let dictionaryLiterals = 0;
for (const { path: rel, copyTable } of COPY_FILES) {
  const raw = readFileSync(join(REPO_ROOT, rel), 'utf8');
  const text = copyTable ? maskOutsideCopyTable(raw) : raw;
  if (text === null) {
    violations.push({
      file: rel,
      line: 1,
      snippet: 'copy table markers not found',
      hint: `expected \`${COPY_TABLE_START}\` … \`${COPY_TABLE_END}\``,
    });
    continue;
  }
  const result = scanCopySource(rel, text);
  violations.push(...result.found);
  dictionaryLiterals += result.literals;
  files++;
}
report(violations, files, dictionaryLiterals);
