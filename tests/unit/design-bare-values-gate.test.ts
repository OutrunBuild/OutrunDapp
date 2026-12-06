import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// Contract under test: the bare-value gate still walks what it claims to walk, and its own verdict
// says so. The real-tree scan reports zero hits, so the hit count alone cannot tell a clean tree
// from a gate whose walk, skip or allowlist was loosened or whose entry call was dropped — the
// gate's own canary tree is where those fail visibly, and the scanned-file count is what proves the
// default scan looked at the product tree at all. The gate is also run on its own (`pnpm
// check:design` is in the AGENTS.md delivery table), so a run that scanned nothing must fail by
// itself instead of printing a clean bill. Status and output come from one run each, so an
// exit-code assertion cannot drift from the message assertion it ships with.

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const GATE = path.join(ROOT, 'scripts', 'check-design-bare-values.mjs');

const runGate = (...args: string[]) =>
  spawnSync(process.execPath, [GATE, ...args], { encoding: 'utf8' });

describe('check-design-bare-values', () => {
  it('--self-test kills every canary and reports nothing else', () => {
    const selfTest = runGate('--self-test');
    expect(selfTest.status, selfTest.stdout + selfTest.stderr).toBe(0);
    expect(selfTest.stdout).toContain('all canaries killed, no false hit ✓');
    // the scanned count is part of the verdict message, so a silently changed walk shows up here
    expect(selfTest.stdout).toContain('scanned=6');
  });

  it('default scan reads the product tree before reporting zero hits', () => {
    const scan = runGate();
    expect(scan.status, scan.stdout + scan.stderr).toBe(0);
    // a floor, not the exact count: files come and go, but a walk that saw nothing must not pass
    const scanned = Number(scan.stdout.match(/across (\d+) scanned files?/)?.[1]);
    expect(scanned, scan.stdout).toBeGreaterThanOrEqual(100);
  });

  it('fails on its own when it scanned nothing', () => {
    const empty = mkdtempSync(path.join(tmpdir(), 'design-bare-values-empty-'));
    try {
      const scan = spawnSync(process.execPath, [GATE], { cwd: empty, encoding: 'utf8' });
      expect(scan.status, scan.stdout + scan.stderr).toBe(1);
      expect(scan.stdout).toContain('0 files scanned');
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });
});
