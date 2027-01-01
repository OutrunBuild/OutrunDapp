// pre-push range checks: tests/integration is ANVIL_URL-gated and runs in neither CI nor the heavy
// pre-push gates, so AGENTS.md §9 makes the run mandatory for pushes touching the write-path
// surfaces -- the reminder names the exact command and, only when a terminal is attached, requires an
// explicit confirmation. The same range read triggers the dependency audit gate (AGENTS.md §1) for a
// push that changes what the gate judges; that gate needs the npm audit endpoint, so the tests answer
// `pnpm` with a stub on PATH. Exercised against a throwaway git repository so the range math (known
// remote tip / new branch / no-op) is real plumbing, not a mock.
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const SCRIPT = join(process.cwd(), 'scripts/push-range-checks.sh');
// Isolate the fixture from the developer's git config (signing, hooks path, default branch) and
// from the repository-selection variables a hook inherits: `git push` from a linked worktree
// exports GIT_DIR, so the throwaway repos and the script under test must resolve the fixture,
// not the caller's worktree.
const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_SYSTEM: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_DIR: undefined,
  GIT_WORK_TREE: undefined,
  GIT_INDEX_FILE: undefined,
};
const NULL_SHA = '0'.repeat(40);
const WEB3 = 'lib/web3/example.ts';
const SURFACES = [
  ['lib/web3/', WEB3],
  ['contracts/abi/', 'contracts/abi/manifest.json'],
  ['deployments/', 'deployments/testnet/11155111.json'],
  ['subgraph/', 'subgraph/schema.graphql'],
  ['tests/integration/', 'tests/integration/batch-execution.test.ts'],
  // A dependency upgrade owes the transaction regression too (docs/architecture.md §3).
  ['pnpm-lock.yaml', 'pnpm-lock.yaml'],
] as const;
// What the dependency audit gate judges: the lockfile, the overrides, the acceptance registry, itself.
const DEPENDENCY_SURFACE = [
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'docs/security/accepted-advisories.json',
  'scripts/check-dependency-audit.mjs',
] as const;
const GATE_COMMAND = 'node scripts/check-dependency-audit.mjs';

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

/**
 * origin(main) holds the base commit; one branch per surface file (the lockfile is on both lists and
 * gets a single branch), plus a docs-only one. `bin` holds a fake pnpm that records what it was asked
 * to run and answers with GATE_STUB_EXIT; tests put it first on PATH only when they exercise the gate.
 */
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'push-range-checks-'));
  roots.push(root);
  const origin = join(root, 'origin.git');
  const work = join(root, 'work');
  execFileSync('git', ['init', '--bare', origin], { env: GIT_ENV });
  execFileSync('git', ['init', '-b', 'main', work], { env: GIT_ENV });
  const main = commitFile(work, 'README.md', 'base');
  git(work, 'remote', 'add', 'origin', origin);
  git(work, 'push', '--quiet', 'origin', 'main');
  const shas: Record<string, string> = {};
  for (const path of new Set([...SURFACES.map(([, file]) => file), ...DEPENDENCY_SURFACE])) {
    git(work, 'switch', '--quiet', '-c', path.replace(/\//g, '-'), 'main');
    shas[path] = commitFile(work, path, `touch ${path}`);
  }
  git(work, 'switch', '--quiet', '-c', 'docs-only', 'main');
  shas['docs/'] = commitFile(work, 'docs/example.md', 'docs only');

  const bin = join(root, 'bin');
  mkdirSync(bin);
  const pnpm = join(bin, 'pnpm');
  writeFileSync(
    pnpm,
    '#!/usr/bin/env bash\necho "$*" > "$GATE_STUB_LOG"\nexit "${GATE_STUB_EXIT:-0}"\n',
  );
  chmodSync(pnpm, 0o755);
  return { work, main, shas, bin, gateLog: join(root, 'gate.log') };
}

/** Ref line as git hands it to pre-push; stdin is a pipe, so the range checks run unattended. */
const refLine = (localSha: string, remoteSha: string) =>
  `refs/heads/topic ${localSha} refs/heads/topic ${remoteSha}\n`;

function run(work: string, localSha: string, remoteSha: string) {
  return spawnSync('bash', [SCRIPT], {
    cwd: work,
    encoding: 'utf8',
    input: refLine(localSha, remoteSha),
    env: GIT_ENV,
  });
}

/** Runs the range checks with the fake pnpm first on PATH; `invoked` is what it was asked to run. */
function runGate(fx: ReturnType<typeof fixture>, localSha: string, remoteSha: string, exit = 0) {
  const { work, bin, gateLog } = fx;
  const result = spawnSync('bash', [SCRIPT], {
    cwd: work,
    encoding: 'utf8',
    input: refLine(localSha, remoteSha),
    env: {
      ...GIT_ENV,
      PATH: `${bin}:${process.env.PATH}`,
      GATE_STUB_LOG: gateLog,
      GATE_STUB_EXIT: String(exit),
    },
  });
  return { result, invoked: existsSync(gateLog) ? readFileSync(gateLog, 'utf8').trim() : null };
}

afterEach(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
  roots = [];
});

describe('push-range-checks', () => {
  it('names the mandatory run and the changed paths when the range touches lib/web3', () => {
    const { work, main, shas } = fixture();
    const result = run(work, shas[WEB3], main);
    expect(result.status).toBe(0);
    expect(result.stderr).toContain('AGENTS.md §9');
    expect(result.stderr).toContain('lib/web3/example.ts');
    expect(result.stderr).toContain('pnpm exec vitest run tests/integration');
    expect(result.stderr).toContain('TEST_CHAIN_ID=11155111');
    // The whole procedure from the suite headers: the verse flows need the seeded verse and a serial run.
    expect(result.stderr).toContain(
      'script/seed-integration-verse.sh http://localhost:8545 11155111',
    );
    expect(result.stderr).toContain('VERSE_ID=1000000000000000000000001');
    expect(result.stderr).toContain('--no-file-parallelism');
  });

  it.each([...SURFACES])('treats a change under %s as integration-mandatory', (dir, path) => {
    // runGate: the lockfile is on both lists, so the fake pnpm stands in for the audit gate.
    const fx = fixture();
    expect(runGate(fx, fx.shas[path], fx.main).result.stderr).toContain(path);
  });

  it('stays silent when the range stays outside the integration surfaces', () => {
    const { work, main, shas } = fixture();
    const result = run(work, shas['docs/'], main);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
  });

  it('measures a new branch from its fork point with the default branch', () => {
    const { work, shas } = fixture();
    const result = run(work, shas[WEB3], NULL_SHA);
    expect(result.status).toBe(0);
    expect(result.stderr).toContain('lib/web3/example.ts');
  });

  it('says nothing for a no-op push (local and remote tips already match)', () => {
    const { work, shas } = fixture();
    const result = run(work, shas[WEB3], shas[WEB3]);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
  });

  // The confirmation needs a terminal on stderr; `script` lends one and forwards the typed answer.
  it.skipIf(!existsSync('/usr/bin/script'))(
    'aborts the push when the confirmation is declined',
    () => {
      const { work, main, shas } = fixture();
      const command = `printf '%s\\n' 'refs/heads/topic ${shas[WEB3]} refs/heads/topic ${main}' | bash ${SCRIPT}`;
      const result = spawnSync('script', ['-qec', command, '/dev/null'], {
        cwd: work,
        encoding: 'utf8',
        input: 'n\n',
        env: GIT_ENV,
      });
      expect(result.stdout).toContain('push anyway');
      expect(result.status).toBe(1);
    },
  );

  it.skipIf(!existsSync('/usr/bin/script'))('lets the push continue when it is confirmed', () => {
    const { work, main, shas } = fixture();
    const command = `printf '%s\\n' 'refs/heads/topic ${shas[WEB3]} refs/heads/topic ${main}' | bash ${SCRIPT}`;
    const result = spawnSync('script', ['-qec', command, '/dev/null'], {
      cwd: work,
      encoding: 'utf8',
      input: 'y\n',
      env: GIT_ENV,
    });
    expect(result.stdout).toContain('push anyway');
    expect(result.status).toBe(0);
  });

  it.each([...DEPENDENCY_SURFACE])(
    'runs the dependency audit gate when the range touches %s',
    (path) => {
      const fx = fixture();
      const { result, invoked } = runGate(fx, fx.shas[path], fx.main);
      expect(result.status).toBe(0);
      expect(invoked).toBe(GATE_COMMAND);
      expect(result.stderr).toContain('AGENTS.md §1');
    },
  );

  it('leaves the dependency audit gate alone outside the dependency surface', () => {
    for (const branch of ['docs/', WEB3]) {
      const fx = fixture();
      expect(runGate(fx, fx.shas[branch], fx.main).invoked).toBeNull();
    }
  });

  it.each([1, 2])('aborts the push when the dependency audit gate exits %i', (code) => {
    const fx = fixture();
    const { result, invoked } = runGate(fx, fx.shas['pnpm-lock.yaml'], fx.main, code);
    expect(invoked).toBe(GATE_COMMAND);
    expect(result.status).toBe(code);
  });

  it('runs the gate and still names the integration run when a push touches both surfaces', () => {
    const fx = fixture();
    const { work, main } = fx;
    git(work, 'switch', '--quiet', '-c', 'both', 'main');
    commitFile(work, 'pnpm-lock.yaml', 'touch lockfile');
    const tip = commitFile(work, 'lib/web3/example.ts', 'touch web3');
    const { result, invoked } = runGate(fx, tip, main);
    expect(invoked).toBe(GATE_COMMAND);
    expect(result.stderr).toContain('AGENTS.md §9');
    expect(result.stderr).toContain('lib/web3/example.ts');
  });

  it('does not run the gate for a no-op push', () => {
    const fx = fixture();
    const sha = fx.shas['pnpm-lock.yaml'];
    expect(runGate(fx, sha, sha).invoked).toBeNull();
  });
});
