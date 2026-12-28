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

  it('check-agent-text: docs/requirements stays off the corpus surface while other docs fail closed', () => {
    const dir = mkdtempSync(join(tmpdir(), 'agent-text-requirements-'));
    try {
      mkdirSync(join(dir, 'scripts/agent-text'), { recursive: true });
      mkdirSync(join(dir, 'docs/requirements'), { recursive: true });
      writeFileSync(join(dir, '.gitignore'), 'node_modules\ndocs/requirements\n');
      writeFileSync(join(dir, 'docs/requirements/season1.md'), '# requirement input\n');
      writeFileSync(join(dir, 'AGENTS.md'), '# ok\n\nSmall and free of tables.\n');
      writeFileSync(join(dir, 'scripts/agent-text/skills.json'), JSON.stringify({ skills: {} }));
      writeFileSync(
        join(dir, 'scripts/agent-text/registry.json'),
        JSON.stringify({
          budget: { agentsBytes: 16000, judgmentClaims: 24 },
          skills: [],
          allowlist: { walletBrand: [] },
          corpus: { 'AGENTS.md': {} },
          claims: [],
        }),
      );
      expect(run(['--root', dir])).toContain('agent-text OK');

      writeFileSync(join(dir, 'docs/unregistered.md'), '# stray doc\n');
      let stderr = '';
      try {
        run(['--root', dir]);
      } catch (error) {
        stderr = String((error as { stderr?: unknown }).stderr ?? '');
      }
      expect(stderr).toContain('not in registry.corpus');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('check-agent-text: skips on-disk skill presence when .agents/skills is absent while keeping registry-route parity', () => {
    const dir = mkdtempSync(join(tmpdir(), 'agent-text-no-skills-dir-'));
    try {
      mkdirSync(join(dir, 'scripts/agent-text'), { recursive: true });
      mkdirSync(join(dir, 'docs'), { recursive: true });
      writeFileSync(join(dir, '.gitignore'), 'node_modules\n/.agents/skills\n');
      writeFileSync(join(dir, 'docs/note.md'), '# note\n');
      writeFileSync(join(dir, 'AGENTS.md'), '# ok\n\nSmall and free of tables.\n');
      writeFileSync(
        join(dir, 'scripts/agent-text/skills.json'),
        JSON.stringify({
          skills: { alpha: { triggers: ['截图', 'screenshot'], why: 'fixture routing entry' } },
        }),
      );
      writeFileSync(
        join(dir, 'scripts/agent-text/registry.json'),
        JSON.stringify({
          budget: { agentsBytes: 16000, judgmentClaims: 24 },
          skills: ['alpha'],
          allowlist: { walletBrand: [] },
          corpus: { 'AGENTS.md': {}, 'docs/note.md': {} },
          claims: [{ id: 'k1', disposition: 'judgment', why: 'cannot be decided by a check' }],
        }),
      );

      expect(run(['--root', dir])).toContain('agent-text OK');

      writeFileSync(
        join(dir, 'scripts/agent-text/skills.json'),
        JSON.stringify({
          skills: { beta: { triggers: ['截图', 'screenshot'], why: 'mismatched entry' } },
        }),
      );
      let stderr = '';
      try {
        run(['--root', dir]);
      } catch (error) {
        stderr = String((error as { stderr?: unknown }).stderr ?? '');
      }
      expect(stderr).toContain('skill-routes: alpha is registered but has no triggers');
      expect(stderr).toContain('skill-routes: beta has triggers but is not in registry.skills');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
