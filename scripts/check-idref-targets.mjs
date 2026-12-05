#!/usr/bin/env node
// check-idref-targets.mjs -- every literal IDREF in product source must resolve to a literal id
// An ARIA IDREF attribute (aria-labelledby / aria-describedby / aria-controls / …) or a label's
// htmlFor names another element by id. When the target id is missing the association silently
// disappears: the region loses its accessible name, the control loses its description, and axe
// reports the dangling value as `incomplete`, not as a violation — so the axe regression gate
// (violations-only) structurally cannot catch it. This gate covers that direction statically.
// Values are compared across the whole product tree, not per page: an id defined in another
// page's subtree still passes, so the gate can only miss a cross-page mismatch, never flag a
// reference whose target exists. That inclusive-liveness trade is the same one the CSS class
// gate takes; per-page resolution would need the rendered tree.
// Dynamic values ({expr}) are skipped and counted: a runtime-composed id cannot be verified
// without executing the tree. A composition expression (backtick or `+` inside the braces) is
// skipped whole, so `{'prefix-' + id}` never yields a bogus prefix token.
// Usage: node scripts/check-idref-targets.mjs
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { exit } from 'node:process';

const SOURCE_ROOTS = ['app', 'components', 'lib'];
const SOURCE_EXT = /\.(?:ts|tsx|js|jsx|mjs)$/;
// The ARIA attributes whose value is an IDREF or IDREF list (WAI-ARIA 1.2 §6.6). aria-* values
// that name an element by id outside this set (e.g. the popup-controls extensions) are not used
// in this repo; add an entry here when one arrives.
const REF_ATTRS = [
  'aria-activedescendant',
  'aria-controls',
  'aria-describedby',
  'aria-details',
  'aria-errormessage',
  'aria-flowto',
  'aria-labelledby',
  'aria-owns',
];
const ID_ATTR = 'id';
// React's rendered `for`; raw `for=` does not appear in product source (no hand-written HTML)
const FOR_ATTR = 'htmlFor';

// Same stripping contract as the other checkers: /* */ blocks become same-length blanks (line
// numbers survive); // is cut only at line start or after whitespace, so URLs in strings survive.
function stripComments(content) {
  const noBlock = content.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ''));
  return noBlock
    .split('\n')
    .map((line) => line.replace(/(^|\s)\/\/.*$/, '$1'))
    .join('\n');
}

function sourceFiles(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    const stats = statSync(path);
    if (stats.isDirectory()) {
      if (name !== 'node_modules' && !name.startsWith('.')) sourceFiles(path, out);
    } else if (SOURCE_EXT.test(name)) out.push(path);
  }
  return out;
}

function lineAt(text, index) {
  return text.slice(0, index).split('\n').length;
}

// Every literal string that can serve as an IDREF target value: JSX `id="x"`, `id={'x'}`, and
// hard-coded HTML in template strings (`<div id="x">`). The lookbehind keeps property accesses
// (`props.id`, `el['id']`) and longer names (e.g. `data-id`) from matching.
const attrValueRe = (attr) =>
  new RegExp(
    `(?<![\\w:$.'"\`-])${attr}\\s*=\\s*(?:"([^"]*)"|\\{\\s*(['"])([^'"]*)\\2\\s*\\})`,
    'g',
  );

// Attributes only exist inside an opening tag. Scanning the file as one string lets a plain
// assignment (`const id = "x"`) register as an id definition and mask a dangling reference, so
// the scan is scoped to `<tag …>` spans: `<` followed by a name, up to the matching `>`.
// Templates inside attribute expressions may hold `>`, so the span ends at the first `>` outside
// a quoted string or a brace group. A failure to find one ends the scan rather than desyncing.
const TAG_START = /<[A-Za-z][\w.$:-]*/g;

function tagSpans(text) {
  const spans = [];
  for (const start of text.matchAll(TAG_START)) {
    let depth = 0;
    let quote = null;
    let brace = 0;
    let index = start.index + start[0].length;
    for (; index < text.length; index++) {
      const ch = text[index];
      if (quote) {
        if (ch === quote && text[index - 1] !== '\\') quote = null;
        continue;
      }
      if (ch === '"' || ch === "'" || ch === '`') {
        quote = ch;
        continue;
      }
      if (ch === '{') brace++;
      else if (ch === '}') brace--;
      else if (ch === '>' && brace <= 0) {
        depth = 1;
        break;
      } else if (ch === '<' && brace <= 0) {
        break; // a new tag started before this one closed: malformed span, skip it
      }
    }
    if (depth === 1) spans.push({ start: start.index, body: text.slice(start.index, index + 1) });
  }
  return spans;
}

// Extracts the ids a file defines and the refs it reads, as { token, index } lists, plus the
// number of dynamic value sites (attribute={expression}) this static pass cannot fully verify.
function scanFile(text) {
  const ids = [];
  const refs = [];
  let dynamicSites = 0;
  for (const span of tagSpans(text)) {
    const body = span.body;
    const at = (offset) => span.start + offset;
    for (const match of body.matchAll(attrValueRe(ID_ATTR))) {
      const value = match[1] ?? match[3];
      if (value.trim() !== '') ids.push({ token: value.trim(), index: at(match.index) });
    }
    for (const match of body.matchAll(attrValueRe(FOR_ATTR))) {
      const value = match[1] ?? match[3];
      for (const token of value.split(/\s+/).filter(Boolean)) {
        refs.push({ attr: FOR_ATTR, token, index: at(match.index) });
      }
    }
    for (const attr of REF_ATTRS) {
      const literalRe = new RegExp(`(?<![\\w:$.'"\`-])${attr}\\s*=\\s*"([^"]*)"`, 'g');
      for (const match of body.matchAll(literalRe)) {
        for (const token of match[1].split(/\s+/).filter(Boolean)) {
          refs.push({ attr, token, index: at(match.index) });
        }
      }
      // {expr}: a ternary between literals is the common conditional form; a composition
      // (backtick or `+`) is runtime-built and skipped whole rather than mined for a fragment.
      const exprRe = new RegExp(`(?<![\\w:$.'"\`-])${attr}\\s*=\\s*\\{([\\s\\S]*?)\\}`, 'g');
      for (const match of body.matchAll(exprRe)) {
        const expr = match[1];
        const quotedValues = [...expr.matchAll(/'([^']*)'|"([^"]*)"/g)].map(
          (quoted) => quoted[1] ?? quoted[2],
        );
        if (expr.includes('`') || expr.includes('+') || quotedValues.length === 0) {
          dynamicSites++;
          continue;
        }
        for (const value of quotedValues) {
          for (const token of value.split(/\s+/).filter(Boolean)) {
            refs.push({ attr, token, index: at(match.index) });
          }
        }
      }
    }
  }
  return { ids, refs, dynamicSites };
}

const problems = [];

let files = [];
try {
  files = SOURCE_ROOTS.flatMap((root) => sourceFiles(root));
} catch (error) {
  problems.push(`cannot read product source: ${error.message}`);
}
if (files.length === 0) problems.push(`no product source found under ${SOURCE_ROOTS.join(', ')}`);

const ids = new Map(); // token -> first file:line
const refs = []; // { attr, token, at }
let dynamicTargets = 0;
for (const file of files) {
  const raw = readFileSync(file, 'utf8');
  const text = stripComments(raw);
  const scanned = scanFile(text);
  for (const { token, index } of scanned.ids) {
    if (!ids.has(token)) ids.set(token, `${file}:${lineAt(text, index)}`);
  }
  for (const { attr, token, index } of scanned.refs) {
    refs.push({ attr, token, at: `${file}:${lineAt(text, index)}` });
  }
  dynamicTargets += scanned.dynamicSites;
}

const dangling = refs.filter((ref) => !ids.has(ref.token));
for (const ref of dangling) {
  problems.push(
    `${ref.at}: ${ref.attr}="${ref.token}" names an id no element in ${SOURCE_ROOTS.map((root) => `${root}/`).join(', ')} defines — ` +
      `add id="${ref.token}" on the target, or fix the reference`,
  );
}

if (problems.length > 0) {
  for (const problem of problems) console.error(problem);
  console.error(
    `idref targets failed: ${dangling.length} dangling reference(s), ` +
      `${problems.length - dangling.length} other problem(s)`,
  );
  exit(1);
}

console.log(
  `idref targets OK: ${refs.length} literal reference(s) all resolve to a literal id ` +
    `(${ids.size} ids, ${dynamicTargets} dynamic target(s) not statically checkable, ` +
    `${files.length} source files scanned)`,
);
