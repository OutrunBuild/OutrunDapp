// b19-20: after registering a table header, findTableShapeMismatches continued without
// consuming the delimiter line, so a mismatched delimiter row was reported as a delimiter error
// and again as a body row on the next loop iteration.
import { spawnSync, execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const GATE_SRC = join(ROOT, 'scripts', 'check-design-docs.mjs');

describe('check-design-docs delimiter-row diagnostic', () => {
  it('reports a mismatched delimiter row once, not also as a body row', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'design-docs-repro-'));
    try {
      mkdirSync(join(tmp, 'scripts'), { recursive: true });
      mkdirSync(join(tmp, 'docs', 'design-system'), { recursive: true });
      cpSync(GATE_SRC, join(tmp, 'scripts', 'check-design-docs.mjs'));
      cpSync(join(ROOT, 'scripts', 'repo-files.mjs'), join(tmp, 'scripts', 'repo-files.mjs'));
      writeFileSync(join(tmp, 'AGENTS.md'), '# rules\n');
      writeFileSync(join(tmp, 't.md'), '| a | b |\n|---|\n| 1 | 2 |\n');
      execFileSync('git', ['init', '-q'], { cwd: tmp });
      const r = spawnSync(process.execPath, [join(tmp, 'scripts', 'check-design-docs.mjs')], {
        cwd: tmp,
        encoding: 'utf8',
      });
      const output = r.stdout + r.stderr;
      expect(r.status, output).toBe(1);
      expect(output).toContain('t.md:2 (delimiter row 1 vs header 2)');
      // The delimiter row is not a body row; it must not produce a second diagnostic for line 2.
      const diagnostics = output.match(/t\.md:2\b/g) ?? [];
      expect(diagnostics.length, output).toBe(1);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
