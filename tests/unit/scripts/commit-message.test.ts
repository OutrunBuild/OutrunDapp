// Commit subject gate: the prose convention became an executable check, so its accept and
// reject shapes are pinned here instead of in a paragraph.
import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const script = join(repo, 'scripts', 'check-commit-message.mjs');
const REGISTERED_TYPES = [
  'verse',
  'web3',
  'data',
  'pages',
  'design',
  'chore',
  'docs',
  'fix',
  'feat',
  'refactor',
  'test',
  'style',
  'deployments',
];
const check = (message: string) => {
  try {
    execFileSync(process.execPath, [script, '--message', message], {
      cwd: repo,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    return { status: 0, stderr: '' };
  } catch (error) {
    const failed = error as { status?: number; stderr?: unknown };
    return { status: failed.status ?? -1, stderr: String(failed.stderr ?? '') };
  }
};
const listTypes = () =>
  execFileSync(process.execPath, [script, '--list'], { cwd: repo, encoding: 'utf8' })
    .trim()
    .split('\n');

describe('check-commit-message', () => {
  it('accepts every registered type with a scope and a summary', () => {
    for (const type of REGISTERED_TYPES) {
      expect(check(`${type}(verse): a real subject`).status, type).toBe(0);
    }
  });

  it('pins --list to the same registered type list', () => {
    expect(listTypes()).toEqual(REGISTERED_TYPES);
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

  it('rejects isolated rule violations with status 1: unknown type, missing scope, short scope, one-word summary, trailing period', () => {
    const cases = [
      ['update(verse): a real subject', 'is not one of'],
      ['feat: no scope', 'not type(scope)'],
      ['feat(v): a real subject', 'too short'],
      ['feat(verse): x', 'summary is empty'],
      ['feat(verse): real subject.', 'ends with a period'],
      ['', 'empty commit message'],
    ] as const;
    for (const [message, needle] of cases) {
      const result = check(message);
      expect(result.status, message).toBe(1);
      expect(result.stderr, message).toContain(needle);
    }
  });
});
