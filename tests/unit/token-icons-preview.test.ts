// The token-icon generator is the only source for the committed, freeze-pinned
// docs/design/token-icons/{svg,preview.html}. Rerunning it on the committed geometry must
// reproduce every artifact byte-for-byte (README: "改几何后重跑即可复现全部资产 + preview"),
// and the generated stylesheet must contain valid CSS (block-size, not camelCase blockSize).
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

function generate() {
  const scratch = mkdtempSync(join(tmpdir(), 'token-icons-repro-'));
  const script = join(scratch, 'script/token-icons/build.mjs');
  mkdirSync(dirname(script), { recursive: true });
  cpSync(resolve(repoRoot, 'script/token-icons/build.mjs'), script);
  const run = spawnSync(process.execPath, [script], { cwd: scratch, encoding: 'utf8' });
  expect(run.status, run.stderr).toBe(0);
  return scratch;
}

function firstDiff(committed: string, generated: string): string {
  const a = committed.split('\n');
  const b = generated.split('\n');
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (a[i] !== b[i]) {
      return [
        `line ${i + 1}:`,
        `  committed (${a.length} lines): ${(a[i] ?? '<eof>').slice(0, 160)}`,
        `  generated (${b.length} lines): ${(b[i] ?? '<eof>').slice(0, 160)}`,
      ].join('\n');
    }
  }
  return 'no line diff (trailing newline only)';
}

describe('token-icons generator reproduces the committed artifacts', () => {
  it('build.mjs output matches docs/design/token-icons/ (preview.html + svg)', () => {
    const scratch = generate();
    try {
      const generatedDir = join(scratch, 'docs/design/token-icons');
      const committedDir = join(repoRoot, 'docs/design/token-icons');

      const generated = readFileSync(join(generatedDir, 'preview.html'), 'utf8');
      const committed = readFileSync(join(committedDir, 'preview.html'), 'utf8');
      expect(
        generated === committed,
        `generator output diverges from committed, freeze-pinned preview.html — ${firstDiff(committed, generated)}`,
      ).toBe(true);

      const generatedSvgs = readdirSync(join(generatedDir, 'svg')).sort();
      const committedSvgs = readdirSync(join(committedDir, 'svg')).sort();
      expect(generatedSvgs).toEqual(committedSvgs);
      for (const name of committedSvgs) {
        expect(
          readFileSync(join(generatedDir, 'svg', name), 'utf8') ===
            readFileSync(join(committedDir, 'svg', name), 'utf8'),
          `generated svg/${name} diverges from the committed artifact`,
        ).toBe(true);
      }
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });

  it('generates valid kebab-case block-size instead of camelCase blockSize', () => {
    const scratch = generate();
    try {
      const generated = readFileSync(join(scratch, 'docs/design/token-icons/preview.html'), 'utf8');
      const invalid = generated.match(/\.icon svg \{[^}]*\}/)?.[0] ?? '';
      expect(
        /blockSize\s*:/.test(generated),
        `invalid declaration in generated preview: ${invalid}`,
      ).toBe(false);
      expect(
        /block-size\s*:\s*auto\s*;/.test(generated),
        `missing block-size: auto; in ${invalid}`,
      ).toBe(true);

      const committed = readFileSync(
        join(repoRoot, 'docs/design/token-icons/preview.html'),
        'utf8',
      );
      const committedRule = committed.match(/\.icon svg \{[^}]*\}/)?.[0] ?? '';
      expect(
        /blockSize\s*:/.test(committed),
        `invalid declaration in committed preview: ${committedRule}`,
      ).toBe(false);
      expect(/block-size\s*:\s*auto\s*;/.test(committed)).toBe(true);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });
});
