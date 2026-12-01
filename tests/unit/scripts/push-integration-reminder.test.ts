// pre-push integration reminder: tests/integration is ANVIL_URL-gated and runs in neither CI nor
// the heavy pre-push gates, so AGENTS.md §9.3 makes the run mandatory for pushes touching the
// write-path surfaces. The reminder reads the pushed ranges from the hook's stdin (ref lines),
// names the exact command, and — only when a terminal is attached — requires an explicit
// confirmation. Exercised against a throwaway git repository so the range math (known remote tip /
// new branch / no-op) is real plumbing, not a mock.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const SCRIPT = join(process.cwd(), 'scripts/push-integration-reminder.sh');
// Isolate the fixture from the developer's git config (signing, hooks path, default branch).
const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_SYSTEM: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
};
const NULL_SHA = '0'.repeat(40);
const SURFACES = [
  ['lib/web3/', 'lib/web3/example.ts'],
  ['contracts/abi/', 'contracts/abi/manifest.json'],
  ['deployments/', 'deployments/11155111.json'],
  ['subgraph/', 'subgraph/schema.graphql'],
  ['tests/integration/', 'tests/integration/batch-execution.test.ts'],
] as const;

let roots: string[] = [];

function git(cwd: string, ...args: string[]) {
  return execFileSync(
    'git',
    ['-c', 'user.name=test', '-c', 'user.email=test@example.com', ...args],
    { cwd, env: GIT_ENV, encoding: 'utf8' },
  ).trim();
}

function commitFile(work: string, path: string, message: string) {
  mkdirSync(dirname(join(work, path)), { recursive: true });
  writeFileSync(join(work, path), `${message}\n`);
  git(work, 'add', path);
  git(work, 'commit', '-m', message);
  return git(work, 'rev-parse', 'HEAD');
}

/** origin(main) holds the base commit; one branch per integration surface plus a docs-only one. */
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'push-reminder-'));
  roots.push(root);
  const origin = join(root, 'origin.git');
  const work = join(root, 'work');
  execFileSync('git', ['init', '--bare', origin], { env: GIT_ENV });
  execFileSync('git', ['init', '-b', 'main', work], { env: GIT_ENV });
  const main = commitFile(work, 'README.md', 'base');
  git(work, 'remote', 'add', 'origin', origin);
  git(work, 'push', '--quiet', 'origin', 'main');
  const shas: Record<string, string> = {};
  for (const [dir, path] of SURFACES) {
    git(work, 'switch', '--quiet', '-c', dir.replace(/\//g, '-'), 'main');
    shas[dir] = commitFile(work, path, `touch ${path}`);
  }
  git(work, 'switch', '--quiet', '-c', 'docs-only', 'main');
  shas['docs/'] = commitFile(work, 'docs/example.md', 'docs only');
  return { work, main, shas };
}

/** Ref line as git hands it to pre-push; stdin is a pipe, so the reminder runs unattended. */
function run(work: string, localSha: string, remoteSha: string) {
  return spawnSync('bash', [SCRIPT], {
    cwd: work,
    encoding: 'utf8',
    input: `refs/heads/topic ${localSha} refs/heads/topic ${remoteSha}\n`,
  });
}

afterEach(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
  roots = [];
});

describe('push-integration-reminder', () => {
  it('names the mandatory run and the changed paths when the range touches lib/web3', () => {
    const { work, main, shas } = fixture();
    const result = run(work, shas['lib/web3/'], main);
    expect(result.status).toBe(0);
    expect(result.stderr).toContain('AGENTS.md §9.3');
    expect(result.stderr).toContain('lib/web3/example.ts');
    expect(result.stderr).toContain('pnpm exec vitest run tests/integration');
    expect(result.stderr).toContain('TEST_CHAIN_ID=11155111');
  });

  it.each([...SURFACES])('treats a change under %s as integration-mandatory', (dir, path) => {
    const { work, main, shas } = fixture();
    expect(run(work, shas[dir], main).stderr).toContain(path);
  });

  it('stays silent when the range stays outside the integration surfaces', () => {
    const { work, main, shas } = fixture();
    const result = run(work, shas['docs/'], main);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
  });

  it('measures a new branch from its fork point with the default branch', () => {
    const { work, shas } = fixture();
    const result = run(work, shas['lib/web3/'], NULL_SHA);
    expect(result.status).toBe(0);
    expect(result.stderr).toContain('lib/web3/example.ts');
  });

  it('says nothing for a no-op push (local and remote tips already match)', () => {
    const { work, shas } = fixture();
    const result = run(work, shas['lib/web3/'], shas['lib/web3/']);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
  });

  // The confirmation needs a terminal on stderr; `script` lends one and forwards the typed answer.
  it.skipIf(!existsSync('/usr/bin/script'))(
    'aborts the push when the confirmation is declined',
    () => {
      const { work, main, shas } = fixture();
      const command = `printf '%s\\n' 'refs/heads/topic ${shas['lib/web3/']} refs/heads/topic ${main}' | bash ${SCRIPT}`;
      const result = spawnSync('script', ['-qec', command, '/dev/null'], {
        cwd: work,
        encoding: 'utf8',
        input: 'n\n',
      });
      expect(result.stdout).toContain('push anyway');
      expect(result.status).toBe(1);
    },
  );

  it.skipIf(!existsSync('/usr/bin/script'))('lets the push continue when it is confirmed', () => {
    const { work, main, shas } = fixture();
    const command = `printf '%s\\n' 'refs/heads/topic ${shas['lib/web3/']} refs/heads/topic ${main}' | bash ${SCRIPT}`;
    const result = spawnSync('script', ['-qec', command, '/dev/null'], {
      cwd: work,
      encoding: 'utf8',
      input: 'y\n',
    });
    expect(result.stdout).toContain('push anyway');
    expect(result.status).toBe(0);
  });
});
