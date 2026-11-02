// Contract gate unit tests: the contract-gate checkers wrapped in vitest, so a single
// `pnpm test` covers every gate and pre-push/CI reuse this suite. All
// checkers are read-only and exit non-zero on failure.
import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
// stdio must be piped explicitly: execFileSync's sync-exec default forwards the child's
// stderr to this process's terminal, so every negative-path FAIL report would leak into
// the vitest output even though failureStderr() reads it off the thrown error
const run = (script: string) =>
  execFileSync(process.execPath, [join(repo, 'scripts', script)], {
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
  });
const runIn = (cwd: string, script: string) =>
  execFileSync(process.execPath, [join(repo, 'scripts', script)], {
    cwd,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
  });
const failureStderr = (cwd: string, script: string) => {
  try {
    runIn(cwd, script);
    return '';
  } catch (error) {
    const stderr = (error as { stderr?: unknown }).stderr;
    return typeof stderr === 'string' ? stderr : String(stderr ?? error);
  }
};

describe('contract gates (design bare values / contrast / design docs / architecture compliance / CJK font subset / CJK copy literals / copy punctuation / contract gates)', () => {
  it('check-design-bare-values: zero bare values in product code', () => {
    expect(run('check-design-bare-values.mjs')).toContain('0 hits');
  });
  it('check-design-contrast: all tokens.css contrast pairs pass', () => {
    expect(run('check-design-contrast.mjs')).toContain('all pairs pass');
  });
  it('check-design-docs: registration docs carry no duplicate rows, overlong lines, or narrative dates', () => {
    // components.md §6 updated by appending a row instead of rewriting the
    // existing one → the registry keeps two versions of the same pattern
    expect(run('check-design-docs.mjs')).toContain('all checks passed');
  });
  it('check-architecture-compliance: architecture compliance OK', () => {
    expect(run('check-architecture-compliance.mjs')).toContain('compliance OK');
  });
  it('check-architecture-compliance: superset and range pins fail the exact-equality version gate', () => {
    // The gate compares pinned versions by equality. A substring regression (matching with
    // `includes` again) would accept `1.62.10` for `1.62.1` while every real pin stays exact,
    // so only a failure-path assertion on the problem line itself can catch it. A bare tmpdir
    // also fails on the missing workspace files, which is why the assertion targets the
    // version-gate message, not the exit code.
    const pkg = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8')) as {
      devDependencies: Record<string, string>;
    };
    const dir = mkdtempSync(join(tmpdir(), 'version-gate-'));
    try {
      for (const pinned of ['1.62.10', '^1.62.1']) {
        writeFileSync(
          join(dir, 'package.json'),
          JSON.stringify({
            ...pkg,
            devDependencies: { ...pkg.devDependencies, '@playwright/test': pinned },
          }),
        );
        expect(failureStderr(dir, 'check-architecture-compliance.mjs')).toContain(
          `the version allowlist: devDependencies.@playwright/test=${pinned} not pinned to 1.62.1`,
        );
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it('check-cjk-subset: all site copy characters covered by the font subset', () => {
    // Copy edited without re-running `pnpm build:cjk-font` to re-cut the
    // subset → new Han chars fall back to system fonts → this gate goes red
    expect(run('check-cjk-subset.mjs')).toContain('reconciliation passed');
  });
  it('check-cjk-copy: no hardcoded CJK literals outside the copy dictionary', () => {
    // Component-level hardcoded Chinese is invisible to the font-subset corpus
    // (copy.ts + samples) → an uncovered glyph falls back to system fonts with
    // every other gate green → this gate owns the dictionary contract
    expect(run('check-cjk-copy.mjs')).toContain('0 hits');
  });
  it('check-copy-punctuation: no semicolons in user-visible copy', () => {
    // copy-and-i18n.md §2 bans semicolons in en and zh copy; the gate scans the
    // dictionary and the showcase label table so the rule cannot drift back through a
    // new string. The scanned-count floor keeps a broken walk from passing vacuously.
    const output = run('check-copy-punctuation.mjs');
    expect(output).toContain('0 hits');
    const scanned = /scanned (\d+) files \/ (\d+) string literals/.exec(output);
    expect(scanned).not.toBeNull();
    expect(Number(scanned?.[1])).toBe(2);
    expect(Number(scanned?.[2])).toBeGreaterThan(1000);
  });
});
