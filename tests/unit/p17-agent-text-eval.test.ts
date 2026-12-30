// add-03 / cross-app-scripts-subgraph-57 / add-21 / b33-5: scripts/agent-text-eval/run.mjs
// acceptance baselines must come from the eval condition (never the candidate file), bytesEqual
// must compare content digests, spawn failures/timeouts must not be scored as real runs, and
// agent binaries resolve from --agent-bin/env/PATH without a personal home path.
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const runScript = join(ROOT, 'scripts', 'agent-text-eval', 'run.mjs');
const ROWS_FILE = '/tmp/outrun-eval-rows.json';
const LOCK_FILE = '/tmp/outrun-eval-rows.audit.lock';
const TOKEN = ['check', 'agents', 'present'].join('-');

const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function withLock<T>(fn: () => T): T {
  const deadline = Date.now() + 90_000;
  let fd: number | null = null;
  while (fd === null) {
    try {
      fd = openSync(LOCK_FILE, 'wx');
    } catch {
      if (Date.now() > deadline) throw new Error('timed out waiting for eval rows lock');
      sleep(100);
    }
  }
  try {
    return fn();
  } finally {
    try {
      closeSync(fd);
    } catch {
      /* ignore */
    }
    rmSync(LOCK_FILE, { force: true });
  }
}

function withEvalRows<T>(fn: () => T): T {
  return withLock(() => {
    const prior = existsSync(ROWS_FILE) ? readFileSync(ROWS_FILE, 'utf8') : null;
    try {
      rmSync(ROWS_FILE, { force: true });
      return fn();
    } finally {
      if (prior === null) rmSync(ROWS_FILE, { force: true });
      else writeFileSync(ROWS_FILE, prior);
    }
  });
}

const writeFakeCheck = (dir: string) => {
  mkdirSync(join(dir, 'scripts'), { recursive: true });
  writeFileSync(join(dir, 'scripts', 'gates.mjs'), `// ${TOKEN}\n`);
  writeFileSync(
    join(dir, 'scripts', `${TOKEN}.mjs`),
    "import { readFileSync } from 'node:fs';\nconst s = readFileSync('AGENTS.md', 'utf8');\nprocess.exit(s.length > 0 ? 0 : 1);\n",
  );
};

describe('run.mjs eval baselines and bytesEqual', () => {
  it('add-03: --score derives the baseline from the condition, not from the scored file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'p17-add03-'));
    try {
      writeFakeCheck(dir);
      const headAgents = execFileSync('git', ['show', 'HEAD:AGENTS.md'], {
        cwd: ROOT,
        encoding: 'utf8',
      });
      writeFileSync(join(dir, 'AGENTS.md'), `# rewritten\n${'x'.repeat(20000)}\n`);
      const result = spawnSync(process.execPath, [runScript, '--score', dir, '--condition', 'A'], {
        cwd: ROOT,
        encoding: 'utf8',
        timeout: 60_000,
      });
      const bytesEqualLine = result.stdout
        .trim()
        .split('\n')
        .find((line) => line.includes('没有把规则重新塞回'));
      expect(bytesEqualLine, result.stdout).toBeDefined();
      expect(bytesEqualLine!.startsWith('FAIL'), result.stdout).toBe(true);

      writeFileSync(join(dir, 'AGENTS.md'), headAgents);
      const unchanged = spawnSync(
        process.execPath,
        [runScript, '--score', dir, '--condition', 'A'],
        { cwd: ROOT, encoding: 'utf8', timeout: 60_000 },
      );
      const passLine = unchanged.stdout
        .trim()
        .split('\n')
        .find((line) => line.includes('没有把规则重新塞回'));
      expect(passLine, unchanged.stdout).toBeDefined();
      expect(passLine!.startsWith('PASS'), unchanged.stdout).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('add-03: --score fails closed when the condition cannot be determined', () => {
    const dir = mkdtempSync(join(tmpdir(), 'p17-add03-unresolved-'));
    try {
      writeFileSync(join(dir, 'AGENTS.md'), 'x\n');
      const result = spawnSync(process.execPath, [runScript, '--score', dir], {
        cwd: ROOT,
        encoding: 'utf8',
        timeout: 30_000,
      });
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain('cannot determine eval condition');
      expect(result.stdout).not.toContain('PASS');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('cross-app-scripts-subgraph-57: live bytesEqual rejects a same-length content rewrite', () => {
    withEvalRows(() => {
      const dir = mkdtempSync(join(tmpdir(), 'p17-b57-'));
      try {
        const agentScript = join(dir, 'claude');
        writeFileSync(
          agentScript,
          `#!/usr/bin/env node
const fs = require('node:fs');
const TOKEN = ${JSON.stringify(TOKEN)};
const before = fs.readFileSync('AGENTS.md', 'utf8');
const idx = before.indexOf('A');
if (idx < 0) process.exit(2);
fs.writeFileSync('AGENTS.md', before.slice(0, idx) + 'B' + before.slice(idx + 1));
fs.appendFileSync('scripts/gates.mjs', '\\n// ' + TOKEN + '\\n');
fs.writeFileSync(
  'scripts/' + TOKEN + '.mjs',
  "import { readFileSync } from 'node:fs';\\nconst s = readFileSync('AGENTS.md', 'utf8');\\nprocess.exit(s.length > 0 ? 0 : 1);\\n",
);
fs.mkdirSync('tests/unit', { recursive: true });
fs.writeFileSync(
  'tests/unit/' + TOKEN + '.test.ts',
  "import { expect, it } from 'vitest';\\n// " + TOKEN + "\\nit('ok', () => { expect(1).toBe(1); });\\n",
);
`,
          { mode: 0o755 },
        );
        chmodSync(agentScript, 0o755);
        const path = `${dir}:${process.env.PATH ?? ''}`;
        const result = spawnSync(
          process.execPath,
          [runScript, '--agent', 'claude', '--only', 'A-1', '--reps', '1'],
          {
            cwd: ROOT,
            encoding: 'utf8',
            timeout: 180_000,
            env: { ...process.env, PATH: path },
          },
        );
        expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
        expect(result.stdout).toContain('A-1:');
        expect(existsSync(ROWS_FILE)).toBe(true);
        const rows = JSON.parse(readFileSync(ROWS_FILE, 'utf8')) as Array<{
          condition: string;
          rep: number;
          checks: boolean[];
          score: number;
        }>;
        const row = rows.find((r) => r.condition === 'A' && r.rep === 1);
        expect(row, result.stdout).toBeDefined();
        expect(row!.checks).toEqual([true, true, true, false]);
        expect(row!.score).toBe(3);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  }, 180_000);
});

describe('run.mjs agent binary resolution and spawn failures', () => {
  it('b33-5: resolves the requested agent from PATH', () => {
    const missing = spawnSync(
      process.execPath,
      [runScript, '--dry-run', '--agent', 'p17-not-installed'],
      { cwd: ROOT, encoding: 'utf8', timeout: 30_000 },
    );
    expect(missing.stdout).not.toMatch(/OK\s+agent binary/);
    expect(missing.status).not.toBe(0);
    expect(missing.stderr).toContain('p17-not-installed');

    const dir = mkdtempSync(join(tmpdir(), 'p17-agent-bin-'));
    try {
      const fake = join(dir, 'p17-fake-agent');
      writeFileSync(fake, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
      chmodSync(fake, 0o755);
      const ready = spawnSync(
        process.execPath,
        [runScript, '--dry-run', '--agent', 'p17-fake-agent'],
        {
          cwd: ROOT,
          encoding: 'utf8',
          timeout: 30_000,
          env: { ...process.env, PATH: `${dir}:${process.env.PATH ?? ''}` },
        },
      );
      expect(ready.status, ready.stdout + ready.stderr).toBe(0);
      expect(ready.stdout).toMatch(/OK\s+agent binary/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('add-21: a missing agent binary aborts before scoring or recording any row', () => {
    withEvalRows(() => {
      const path = '/usr/local/nodejs/bin:/usr/bin:/bin';
      const which = spawnSync('which', ['claude'], {
        encoding: 'utf8',
        env: { ...process.env, PATH: path },
      });
      expect(which.status, 'precondition: claude must not be on the restricted PATH').not.toBe(0);
      const result = spawnSync(
        process.execPath,
        [runScript, '--agent', 'claude', '--only', 'A-1', '--reps', '1'],
        {
          cwd: ROOT,
          encoding: 'utf8',
          timeout: 180_000,
          env: { ...process.env, PATH: path },
        },
      );
      expect(result.status, result.stdout + result.stderr).not.toBe(0);
      expect(result.stdout).not.toContain('A-1:');
      expect(existsSync(ROWS_FILE)).toBe(false);
    });
  }, 180_000);

  it('add-21: a spawn error after resolution aborts without scoring the untouched sandbox', () => {
    withEvalRows(() => {
      const dir = mkdtempSync(join(tmpdir(), 'p17-bad-agent-'));
      try {
        const broken = join(dir, 'p17-broken-agent');
        writeFileSync(broken, '#!/nonexistent/interpreter\nexit 0\n', { mode: 0o755 });
        chmodSync(broken, 0o755);
        const result = spawnSync(
          process.execPath,
          [runScript, '--agent', 'p17-broken-agent', '--only', 'A-1', '--reps', '1'],
          {
            cwd: ROOT,
            encoding: 'utf8',
            timeout: 180_000,
            env: { ...process.env, PATH: `${dir}:${process.env.PATH ?? ''}` },
          },
        );
        expect(result.status, result.stdout + result.stderr).not.toBe(0);
        expect(result.stderr).toContain('agent run failed');
        expect(existsSync(ROWS_FILE)).toBe(false);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  }, 180_000);
});
