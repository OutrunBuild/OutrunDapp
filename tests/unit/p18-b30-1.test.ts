// b30-1: check-design-bare-values must report every match on a line and must scope the allowlist
// to the specific token/declaration, not suppress unrelated violations sharing the line.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const GATE = join(ROOT, 'scripts', 'check-design-bare-values.mjs');

function makeTree(): string {
  const tree = mkdtempSync(join(tmpdir(), 'bare-values-repro-'));
  mkdirSync(join(tree, 'app'), { recursive: true });
  return tree;
}

function runGate(cwd: string) {
  return spawnSync(process.execPath, [GATE], { cwd, encoding: 'utf8' });
}

describe('check-design-bare-values per-match reporting and allowlist scope', () => {
  it('reports both same-kind bare values when two sit on one line', () => {
    const tree = makeTree();
    try {
      writeFileSync(
        join(tree, 'app', 'x.tsx'),
        'export const X = () => <div className="bg-blue-500 bg-red-500" />;\n',
      );
      const r = runGate(tree);
      expect(r.status, r.stdout + r.stderr).toBe(1);
      expect((r.stdout.match(/\[palette\]/g) ?? []).length, r.stdout).toBe(2);
    } finally {
      rmSync(tree, { recursive: true, force: true });
    }
  });

  it('does not let the app/layout.tsx themeColor allowlist suppress an unrelated palette class on the same line', () => {
    const tree = makeTree();
    try {
      writeFileSync(
        join(tree, 'app', 'layout.tsx'),
        'export const Bad = () => <div className="bg-red-500" />; export const viewport = { themeColor: \'#0A0A10\' };\n',
      );
      const r = runGate(tree);
      expect(r.status, r.stdout + r.stderr).toBe(1);
      expect(r.stdout, r.stdout).toContain('[palette] app/layout.tsx:1');
    } finally {
      rmSync(tree, { recursive: true, force: true });
    }
  });

  it('keeps the exact viewport themeColor declaration allowed', () => {
    const tree = makeTree();
    try {
      writeFileSync(
        join(tree, 'app', 'layout.tsx'),
        "export const viewport = {\n  themeColor: '#0A0A10',\n};\n",
      );
      const r = runGate(tree);
      expect(r.status, r.stdout + r.stderr).toBe(0);
      expect(r.stdout, r.stdout).toContain('0 hits');
    } finally {
      rmSync(tree, { recursive: true, force: true });
    }
  });
});
