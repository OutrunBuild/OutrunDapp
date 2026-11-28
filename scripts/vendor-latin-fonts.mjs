// Vendored-Latin refresh tool: copies the exact woff2 artifacts next/font/google
// downloaded (byte-identical to what Google served) into the repo and emits the
// fonts.ts src-array snippet with per-face unicode-range declarations.
//
// Why this exists: fonts.ts uses next/font/local — builds never touch Google. When a
// family is deliberately upgraded, re-download via the css2 API (needs proxy/network),
// serve one compile with next/font/google so the artifacts land in .next/static/media
// and a dev CSS snapshot exists, then rerun:
//   node scripts/vendor-latin-fonts.mjs <dev-css-snapshot> <next-static-media-dir>
//
// Latin-subset only: the site's own copy is en/zh and the CJK side self-hosts its own
// subset; latin-ext/cyrillic/greek/vietnamese faces are intentionally not vendored
// (out-of-range glyphs fall through the stack exactly as they did via unicode-range).
// See docs/design/decision-log.md 2026-11-16.

import { copyFile, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';

const [, , cssArg, mediaArg] = process.argv;
const CSS_FILE = cssArg ?? '/tmp/page2.css';
const MEDIA_DIR = mediaArg ?? '.next/static/media';
const OUT_DIR = 'components/design-system/fonts/latin';
const SNIPPET_FILE = '/tmp/fonts-local-snippet.txt';

const FAMILIES = {
  'Saira Condensed': 'saira-condensed',
  'IBM Plex Sans': 'ibm-plex-sans',
  'IBM Plex Mono': 'ibm-plex-mono',
};

// Latin-subset markers from Google's css2 ranges (either one identifies the latin face;
// the same two markers separate latin from latin-ext/cyrillic/greek/vietnamese).
const LATIN_MARKERS = /U\+0000-00FF|U\+2000-206F/;

const css = await readFile(CSS_FILE, 'utf8');
const blocks = [...css.matchAll(/@font-face\s*\{([^}]*)\}/g)].map((m) => m[1]);

function field(block, name) {
  const m = block.match(new RegExp(`${name}:\\s*([^;]+);`));
  return m ? m[1].trim().replace(/^['"]|['"]$/g, '') : null;
}

// Dev CSS snapshots carry lightningcss-minified ranges (`U+??` = U+0000-00FF, digits
// zero-stripped). Restore Google's canonical css2 form so fonts.ts reads verbatim.
function canonicalRange(range) {
  return range
    .split(', ')
    .map((token) => {
      const part = token.replace(/^U\+/i, '');
      const [lo, hi] = part.split('-');
      if (lo === '??') return 'U+0000-00FF';
      const pad = (hex) => hex.padStart(4, '0');
      return hi ? `U+${pad(lo)}-${pad(hi)}` : `U+${pad(lo)}`;
    })
    .join(', ');
}

const faces = [];
for (const block of blocks) {
  const family = field(block, 'font-family');
  if (!family || !(family in FAMILIES)) continue;
  const range = field(block, 'unicode-range');
  if (!range || !LATIN_MARKERS.test(range)) continue;
  const src = block.match(/src:\s*url\("([^"]+\.woff2)"\)/);
  if (!src) continue;
  faces.push({
    family,
    weight: field(block, 'font-weight'),
    range: canonicalRange(range),
    file: path.basename(src[1]),
  });
}

if (faces.length === 0) {
  console.error('No latin faces found — is the CSS snapshot from a healthy compile?');
  process.exit(1);
}

await mkdir(OUT_DIR, { recursive: true });
// Generated dir: clear stale artifacts so a rerun leaves no orphaned weights.
for (const f of await readdir(OUT_DIR)) {
  if (f.endsWith('.woff2')) await rm(path.join(OUT_DIR, f));
}

const lines = [];
let family = null;
// Google may serve a family as one variable file covering every requested weight
// (IBM Plex Sans does): same artifact hash repeats across weights — copy it once
// and let the per-weight src entries share the single file.
const bySource = new Map();
for (const face of faces) {
  const slug = FAMILIES[face.family];
  let out = bySource.get(face.file);
  if (!out) {
    const weightCounts = faces.filter((f) => f.file === face.file).length;
    out = weightCounts > 1 ? `${slug}-latin-variable.woff2` : `${slug}-latin-${face.weight}.woff2`;
    await copyFile(path.join(MEDIA_DIR, face.file), path.join(OUT_DIR, out));
    bySource.set(face.file, out);
  }
  const sha = createHash('sha256')
    .update(await readFile(path.join(OUT_DIR, out)))
    .digest('hex')
    .slice(0, 12);
  if (face.family !== family) {
    family = face.family;
    lines.push(`// ${family}`);
  }
  lines.push(
    `  { path: './fonts/latin/${out}', weight: '${face.weight}', sha256_12: '${sha}',` +
      ` declarations: [{ prop: 'unicode-range', value: '${face.range}' }] },`,
  );
  console.log(`${out}  <-  ${face.file}  (${sha})`);
}

await writeFile(SNIPPET_FILE, lines.join('\n') + '\n');
console.log(`\nsrc-array snippet: ${SNIPPET_FILE}`);
