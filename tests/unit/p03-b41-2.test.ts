// Regression for b41-2: the Antigravity safety-guard adapter must not mask guard failures as a
// silent allow (`{}` with exit 0). The global guard's documented fail-open policy requires loud
// diagnostics (permissionDecisionReason -> user, additionalContext -> model, stderr line), and
// Antigravity's PreToolUse `reason` is shown to the user/agent. Hook execution failures are logged
// and fail open by the host, so emitting a valid empty `{}` suppresses that logging too.
import { afterAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const HOOK = join(repoRoot, '.agents/hooks/safety-guard.py');

const root = mkdtempSync(join(tmpdir(), 'safety-guard-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

function makeHome(name: string, guardBody: string): string {
  const home = join(root, name);
  const guardDir = join(home, '.local/share/destructive-git-guard');
  mkdirSync(guardDir, { recursive: true });
  writeFileSync(join(guardDir, 'block-destructive-git.sh'), guardBody, 'utf8');
  return home;
}

function runHook(home: string, input: string) {
  return spawnSync('python3', [HOOK], {
    input,
    encoding: 'utf8',
    env: { ...process.env, HOME: home },
    timeout: 30_000,
  });
}

function decisionOf(stdout: string): Record<string, unknown> {
  const trimmed = stdout.trim();
  return trimmed ? (JSON.parse(trimmed) as Record<string, unknown>) : {};
}

function expectLoudDecision(label: string, stdout: string, stderr: string) {
  const out = decisionOf(stdout);
  const decision = out.decision;
  const reason = typeof out.reason === 'string' ? out.reason : '';
  const surfaced =
    decision === 'deny' || decision === 'ask' || decision === 'force_ask' || reason.length > 0;
  expect(
    surfaced,
    `${label}: hook silently returned ${stdout.trim() || '<empty>'} (stderr=${JSON.stringify(stderr)}); ` +
      'documented guard fail-open requires loud diagnostics (reason shown to user/agent) or an explicit deny',
  ).toBe(true);
}

const RUN_RESET = JSON.stringify({
  toolCall: { name: 'run_command', args: { CommandLine: 'git reset --hard' } },
});

describe('safety-guard Antigravity adapter surfaces guard failure diagnostics', () => {
  it('forwards the global guard fail-open reason instead of returning {}', () => {
    const home = makeHome(
      'fail-closed',
      [
        '#!/usr/bin/env bash',
        `printf '%s\\n' '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"allow","permissionDecisionReason":"[harness] destructive-git guard failed closed: native helper build failed (guard NOT applied; gate.sh remains the verification backstop)","additionalContext":"[harness] destructive-git guard failed closed: native helper build failed — avoid destructive git/rm commands while the guard is down; gate.sh remains the verification backstop"}}'`,
        `printf '%s\\n' '[harness] destructive-git guard failed closed: native helper build failed' >&2`,
        'exit 0',
      ].join('\n'),
    );
    const proc = runHook(home, RUN_RESET);
    expect(proc.status, proc.stderr).toBe(0);
    expectLoudDecision('guard fail-closed', proc.stdout, proc.stderr ?? '');
  });

  it('does not swallow a guard crash / non-JSON stdout into a silent allow', () => {
    const home = makeHome(
      'crash',
      [
        '#!/usr/bin/env bash',
        `printf '%s\\n' 'fatal: guard exploded before emitting JSON'`,
        'exit 0',
      ].join('\n'),
    );
    const proc = runHook(home, RUN_RESET);
    expectLoudDecision('guard non-JSON stdout', proc.stdout, proc.stderr ?? '');
  });

  it('does not swallow the 8s subprocess timeout into a silent allow', () => {
    const home = makeHome('timeout', ['#!/usr/bin/env bash', 'exec sleep 30'].join('\n'));
    const proc = runHook(home, RUN_RESET);
    expectLoudDecision('guard timeout', proc.stdout, proc.stderr ?? '');
  }, 30_000);

  it('does not swallow malformed hook stdin into a silent allow', () => {
    const home = makeHome('malformed', ['#!/usr/bin/env bash', 'exit 0'].join('\n'));
    const proc = runHook(home, '{not valid json');
    expectLoudDecision('malformed stdin', proc.stdout, proc.stderr ?? '');
  });

  it('honors an explicit deny even when the guard process exits 2', () => {
    const home = makeHome(
      'deny-exit-2',
      [
        '#!/usr/bin/env bash',
        `printf '%s\\n' '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"blocked by fixture"}}'`,
        'exit 2',
      ].join('\n'),
    );
    const proc = runHook(home, RUN_RESET);
    expect(proc.status, proc.stderr).toBe(0);
    expect(decisionOf(proc.stdout)).toMatchObject({
      decision: 'deny',
      reason: 'blocked by fixture',
    });
  });
});
