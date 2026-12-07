// Agent-text gate: the instruction surface is executable, so its own checks run in the
// same suite as every other contract gate. `--self-test` proves each predicate fails
// closed; the negative case proves the failed-closed path is observable from the outside.
import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const run = (args: string[], cwd = repo) =>
  execFileSync(process.execPath, [join(repo, 'scripts', 'check-agent-text.mjs'), ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
  });

describe('agent-text (instructions vs. executable checks)', () => {
  it('check-agent-text: registry, budget, skills, corpus and drift guards all pass', () => {
    expect(run([])).toContain('agent-text OK');
  });

  it('check-agent-text: every predicate fails closed on its own negative case', () => {
    expect(run(['--self-test'])).toContain('self-test passed');
  });

  it('check-agent-text: a pruned paragraph that comes back fails the gate', () => {
    const dir = mkdtempSync(join(tmpdir(), 'agent-text-negative-'));
    try {
      mkdirSync(join(dir, 'scripts/agent-text'), { recursive: true });
      mkdirSync(join(dir, 'docs'), { recursive: true });
      writeFileSync(join(dir, '.gitignore'), 'node_modules\n');
      writeFileSync(join(dir, 'docs/note.md'), '# note\n');
      writeFileSync(join(dir, 'AGENTS.md'), '# t\n\n| `pnpm a` |\n| `pnpm b` |\n| `pnpm c` |\n');
      writeFileSync(
        join(dir, 'scripts/agent-text/registry.json'),
        JSON.stringify({
          budget: { agentsBytes: 16000, judgmentClaims: 24 },
          skills: [],
          allowlist: { walletBrand: [] },
          corpus: { 'AGENTS.md': {}, 'docs/note.md': {} },
          claims: [{ id: 'k', disposition: 'delete', absent: 'groaned' }],
        }),
      );
      let stderr = '';
      try {
        run(['--root', dir]);
      } catch (error) {
        stderr = String((error as { stderr?: unknown }).stderr ?? '');
      }
      expect(stderr).toContain('no-command-table');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('audit-agent-text: the committed scorecard matches the registry', () => {
    expect(
      execFileSync(process.execPath, [join(repo, 'scripts', 'audit-agent-text.mjs'), '--check'], {
        cwd: repo,
        encoding: 'utf8',
        stdio: ['pipe', 'pipe', 'pipe'],
      }),
    ).toContain('audit-agent-text OK');
  });
});
