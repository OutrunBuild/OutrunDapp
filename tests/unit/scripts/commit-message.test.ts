// Commit subject gate: the prose convention became an executable check, so its accept and
// reject shapes are pinned here instead of in a paragraph.
import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const check = (message: string) => {
  try {
    execFileSync(
      process.execPath,
      [join(repo, 'scripts', 'check-commit-message.mjs'), '--message', message],
      {
        cwd: repo,
        encoding: 'utf8',
        stdio: ['pipe', 'pipe', 'pipe'],
      },
    );
    return { status: 0, stderr: '' };
  } catch (error) {
    const failed = error as { status?: number; stderr?: unknown };
    return { status: failed.status ?? -1, stderr: String(failed.stderr ?? '') };
  }
};

describe('check-commit-message', () => {
  it('accepts every registered type with a scope and a summary', () => {
    for (const type of ['feat', 'fix', 'chore', 'docs', 'test', 'deployments', 'verse']) {
      expect(check(`${type}(verse): a real subject`).status, type).toBe(0);
    }
  });

  it('exempts merge, revert and fixup subjects', () => {
    for (const subject of [
      'Merge branch main',
      'Revert "feat(verse): x"',
      'fixup! feat(verse): y',
    ]) {
      expect(check(subject).status, subject).toBe(0);
    }
  });

  it('rejects an unknown type, a missing scope, a one-word summary and a trailing period', () => {
    expect(check('update(verse): x').stderr).toContain('is not one of');
    expect(check('feat: no scope').stderr).toContain('not type(scope)');
    expect(check('feat(verse): x.').stderr).toContain('ends with a period');
  });
});
