#!/usr/bin/env node
// check-design-bare-values.mjs -- bare design-value scan
// Usage:
//   node scripts/check-design-bare-values.mjs            scan product code (default)
//   node scripts/check-design-bare-values.mjs --self-test  built-in canary tree in the OS temp dir
//     -> all four kinds killed (.tsx and .css), exact token-source skip and allowlist entry,
//     comment exemption, URL protection and line numbers verified -> auto cleanup
// Scope: *.tsx and *.css under components/** and app/**; the token source
// components/design-system/tokens.css is excluded (it is the one place bare colors belong).
// A run that reads no file fails: the gate resolves its root from the cwd.
// Four violation kinds:
//   [hex]      bare #hex colors (token single source = components/design-system/tokens.css)
//   [palette]  raw Tailwind palette classes (bg-blue-500 etc.; only semantic classes such as
//              bg-primary/text-muted-foreground are allowed)
//   [space-*]  space-x/space-y utilities (use gap instead)
//   [transition-all] transition: all (name the specific properties; avoids global repaint)
// Note: comments (// and /* */) are stripped before scanning; // inside URLs is unaffected; bare px
// values are not in this automatic gate (legitimately common in canvas/chart configs, high
// false-positive rate; gated manually during design review).
import { readFileSync, writeFileSync, rmSync, mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, extname } from 'node:path';
import { argv, cwd, exit } from 'node:process';
import { walkFiles } from './source-walk.mjs';
import { stripCommentsDeletingBlocks } from './strip-comments.mjs';

const args = new Set(argv.slice(2));
const ROOT = cwd();

const SCAN_DIRS = ['components', 'app'];
const SCAN_EXTS = ['.tsx', '.css'];
// the token source is the one place bare colors belong
const TOKEN_SOURCE = 'components/design-system/tokens.css';
const PALETTES =
  'red|blue|green|yellow|purple|pink|cyan|emerald|slate|zinc|gray|orange|rose|indigo|violet|teal|lime|amber|fuchsia|sky|neutral|stone';

const PATTERNS = [
  {
    kind: 'hex',
    re: /#[0-9a-fA-F]{3,8}\b/g,
    detail: 'bare hex color -- use tokens.css var(--color-*) or a semantic class instead',
  },
  {
    kind: 'palette',
    re: new RegExp(`\\b(?:bg|text|border)-(?:${PALETTES})-\\d{2,3}\\b`, 'g'),
    detail:
      'raw Tailwind palette class -- use a semantic class instead (bg-primary / text-muted-foreground etc.)',
  },
  {
    kind: 'space-*',
    re: /\bspace-[xy]-\d+\b/g,
    detail: 'space-x/y -- use flex/grid + gap instead',
  },
  {
    kind: 'transition-all',
    re: /\btransition[a-zA-Z]*\s*:\s*['"]?all\b/g,
    detail: "transition: 'all' -- name the specific properties (quoted inline styles violate too)",
  },
];

// Allowlist: bare values that no token can stand in for (every entry must carry a reason; new
// entries need PR justification). An entry matches per token, not per line: the line must be the
// exact declaration named by `line` and the matched token must equal `token`, so an unrelated bare
// value sharing the line still fails.
const ALLOWLIST = [
  {
    file: 'app/layout.tsx',
    kind: 'hex',
    token: '#0A0A10',
    line: /^\s*themeColor:\s*'#0A0A10',?\s*$/,
    reason:
      'themeColor of the Next viewport meta -- required mirror of the brand anchor --site-black (meta cannot read CSS variables)',
  },
  {
    file: /^app\/.*\.css$/,
    kind: 'hex',
    token: '#000',
    line: /^\s*-?(?:webkit-)?mask-image:\s*linear-gradient\(90deg,\s*transparent,\s*#000 10%,\s*#000 90%,\s*transparent\);\s*$/,
    reason:
      'edge mask of the fee-flow wire in any app stylesheet -- a mask reads alpha only, so the stop carries no palette color, and no token stands for an opaque stop',
  },
];

const violations = [];

function isAllowed(rel, kind, line, token) {
  return ALLOWLIST.some(
    (a) =>
      (typeof a.file === 'string' ? rel === a.file : a.file.test(rel)) &&
      kind === a.kind &&
      token.toLowerCase() === a.token.toLowerCase() &&
      a.line.test(line),
  );
}

function scanSource(rel, raw) {
  const content = stripCommentsDeletingBlocks(raw);
  const lines = content.split('\n');
  for (const { kind, re, detail } of PATTERNS) {
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(line)) !== null) {
        if (m[0].length === 0) {
          re.lastIndex += 1; // zero-length match guard: always advance
          continue;
        }
        if (isAllowed(rel, kind, line, m[0])) continue;
        violations.push({
          file: rel,
          line: i + 1,
          kind,
          detail,
          snippet: line.trim().slice(0, 90),
        });
      }
    }
  }
}

function report(scanned) {
  // a clean tree and a broken walk both report zero hits — the scanned count is what tells them
  // apart, so a run that read nothing is a failure even when run on its own
  if (scanned === 0) {
    console.log(
      `bare-value scan: ✗ 0 files scanned — nothing under ${SCAN_DIRS.map((dir) => `${dir}/`).join(' or ')} was read (the gate must run from the repository root)`,
    );
    exit(1);
  }
  if (violations.length === 0) {
    console.log(
      `bare-value scan: 0 hits ✓ across ${scanned} scanned file(s) (product code uses tokens and semantic classes only)`,
    );
    return;
  }
  console.log(`bare-value scan: ${violations.length} violation(s) ✗\n`);
  for (const v of violations) {
    console.log(`  [${v.kind}] ${v.file}:${v.line}`);
    console.log(`    ${v.snippet}`);
    console.log(`    → ${v.detail}\n`);
  }
  exit(1);
}

// the one entry path: every scanned file under SCAN_DIRS goes through it; returns how many
function scanTree(root) {
  let scanned = 0;
  for (const dir of SCAN_DIRS) {
    for (const file of walkFiles(join(root, dir), (name) => SCAN_EXTS.includes(extname(name)))) {
      const rel = relative(root, file).replaceAll('\\', '/');
      if (rel === TOKEN_SOURCE) continue;
      scanSource(rel, readFileSync(file, 'utf8'));
      scanned++;
    }
  }
  return scanned;
}

async function selfTest() {
  const tmp = mkdtempSync(join(tmpdir(), 'design-bare-values-'));
  let pass = false;
  let scanned = -1;
  try {
    // four violation kinds + comment exemption + URL protection (a violation placed after the URL
    // must still be caught -- scanner must not truncate the line at https://)
    const canary = `import React from 'react';
// ref issue #1178 and https://example.com/a
/* old implementation color: #FF0000; removed */
export function Canary({ ok }: { ok: boolean }) {
  return (
    <div
      className="bg-blue-500 space-x-4"
      style={{ transition: 'all 120ms', background: '#00F0FF' }}
      data-url="https://example.com/#frag"
      data-after-url="bg-red-500"
    >
      {/* JSX comment #ABC123 not counted */}
      {ok ? 'k' : 'v'}
    </div>
  );
}
`;
    // the same exposure in a stylesheet; the leading block comment spans two lines, so the reported
    // line numbers also prove that comment stripping keeps them
    const canaryCss = `/* ref issue #1178: the old stop was #FF0000;
   removed after the retune */
.wire {
  background: url("https://example.com/a.png"); color: #00F0FF; /* trailing https://example.com/#b */
  transition: all 120ms;
}
`;
    // the canaries are scanned through the production entry path, never through scanSource
    // directly, so the walk is under test too
    mkdirSync(join(tmp, 'components', 'design-system'), { recursive: true });
    mkdirSync(join(tmp, 'app'));
    writeFileSync(join(tmp, 'components', 'canary.tsx'), canary);
    writeFileSync(join(tmp, 'app', 'canary.css'), canaryCss);
    // the allowlisted mask stops, each beside a full-line look-alike that differs in exactly one
    // way and must still be reported: other stops, another angle, an extra layer, a trailing
    // declaration, a leading declaration
    writeFileSync(
      join(tmp, 'app', 'globals.css'),
      `.wire {
  mask-image: linear-gradient(90deg, transparent, #000 10%, #000 90%, transparent);
  -webkit-mask-image: linear-gradient(90deg, transparent, #000 10%, #000 90%, transparent);
  border-color: #262a38;
}
.lookalike {
  mask-image: linear-gradient(90deg, transparent, #000 20%, #000 80%, transparent);
}
.angled {
  mask-image: linear-gradient(180deg, transparent, #000 10%, #000 90%, transparent);
}
.layered {
  mask-image: linear-gradient(90deg, transparent, #000 10%, #000 90%, transparent), linear-gradient(#ff0000, #00ff00);
}
.stacked {
  mask-image: linear-gradient(90deg, transparent, #000 10%, #000 90%, transparent); color: #abc;
}
.leading {
  color: #abc; mask-image: linear-gradient(90deg, transparent, #000 10%, #000 90%, transparent);
}
`,
    );
    // the viewport themeColor allowlist is scoped to the exact declaration and token: the matching
    // line stays clean, while the same snippet beside another bare value on one line is reported
    // in full, and a same-line pair of palette classes reports both hits
    writeFileSync(
      join(tmp, 'app', 'layout.tsx'),
      `export const viewport = {
  themeColor: '#0A0A10',
};
export const Sneaky = { themeColor: '#0A0A10', background: '#abc' };
export const Bad = () => <div className="bg-red-500 bg-red-700" />;
`,
    );
    // the exemption is per file, and only the exact token source path is skipped; the mask line in
    // another file (even in the token source's directory) is not exempt
    writeFileSync(
      join(tmp, 'components', 'design-system', 'other.css'),
      `.a { color: #abc; }
.wire {
  mask-image: linear-gradient(90deg, transparent, #000 10%, #000 90%, transparent);
}
`,
    );
    writeFileSync(join(tmp, 'components', 'tokens.css'), '.a { color: #abc; }\n');
    writeFileSync(join(tmp, TOKEN_SOURCE), '--brand: #FCEE0A;\n');
    writeFileSync(
      join(tmp, 'app', 'route.css'),
      `.wire {
  mask-image: linear-gradient(90deg, transparent, #000 10%, #000 90%, transparent);
}
`,
    );
    violations.length = 0;
    scanned = scanTree(tmp);

    // every hit as file:line kind. hex: the #00F0FF in style (the data-url fragment /#frag is not
    // 3-8 hex at a word boundary), the same after a url() on one stylesheet line, and every bare hex
    // outside the two exempt mask lines (each match is its own violation, so a line with two
    // lookalike stops or a lookalike beside another hex reports all of them); palette x2 in the
    // canary: bg-blue-500 + bg-red-500 -- the second sits AFTER the https:// URL, so a scanner that
    // truncates lines at URLs fails here, plus both palette classes on the layout canary's Bad line;
    // comments were already stripped. One exact list, so an escaped canary, a false hit, a scanned
    // token source and an over-wide or over-narrow exemption or skip each change it.
    const expect = [
      'components/canary.tsx:8 hex',
      'components/canary.tsx:7 palette',
      'components/canary.tsx:10 palette',
      'components/canary.tsx:7 space-*',
      'components/canary.tsx:8 transition-all',
      'app/canary.css:4 hex',
      'app/canary.css:5 transition-all',
      'app/globals.css:4 hex',
      'app/globals.css:7 hex',
      'app/globals.css:7 hex',
      'app/globals.css:10 hex',
      'app/globals.css:10 hex',
      'app/globals.css:13 hex',
      'app/globals.css:13 hex',
      'app/globals.css:13 hex',
      'app/globals.css:13 hex',
      'app/globals.css:16 hex',
      'app/globals.css:16 hex',
      'app/globals.css:16 hex',
      'app/globals.css:19 hex',
      'app/globals.css:19 hex',
      'app/globals.css:19 hex',
      'app/layout.tsx:4 hex',
      'app/layout.tsx:4 hex',
      'app/layout.tsx:5 palette',
      'app/layout.tsx:5 palette',
      'components/design-system/other.css:1 hex',
      'components/design-system/other.css:3 hex',
      'components/design-system/other.css:3 hex',
      'components/tokens.css:1 hex',
    ];
    // seven files scanned: the token source is visited but skipped; the mask allowlist covers
    // route stylesheets as well as globals, while non-app stylesheets keep failing
    pass =
      scanned === 7 &&
      JSON.stringify(violations.map((v) => `${v.file}:${v.line} ${v.kind}`).sort()) ===
        JSON.stringify([...expect].sort());
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  // exit only after cleanup: exit() inside try would skip the finally block
  console.log(
    `self-test: ${pass ? 'all canaries killed, no false hit ✓' : 'escaped or falsely killed ✗'} scanned=${scanned} (hits=${violations.map((v) => `${v.file}:${v.line} ${v.kind}`).join(', ')})`,
  );
  if (!pass) {
    console.log(violations);
    exit(1);
  }
  console.log('self-test temp dir cleaned up');
}

if (args.has('--self-test')) {
  await selfTest();
  exit(0);
}
report(scanTree(ROOT));
