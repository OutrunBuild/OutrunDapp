// Delivery gate for production-dependency advisories: `pnpm audit` output is diffed against the acceptance
// registry (docs/security/accepted-advisories.json), so a new advisory on the production chain fails the
// gate until it is fixed or explicitly accepted with a reason and a revisit date — the decode-uri-component
// and ws overrides both went stale unnoticed before this gate existed. The CLI is exercised offline against
// fixture payloads so `pnpm test` never reaches the npm audit endpoint; CI runs the live gate as its own step.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const SCRIPT = join(process.cwd(), 'scripts/check-dependency-audit.mjs');
// Fixed clock so the expiry assertions do not depend on the day the suite runs.
const TODAY = '2026-12-02';
const ADVISORY = 'GHSA-2222-2222-2222';

let roots: string[] = [];

function advisory(overrides: { ghsa: string; module: string; dev?: boolean }) {
  return {
    id: 1,
    module_name: overrides.module,
    severity: 'high',
    title: `${overrides.module} fixture advisory`,
    vulnerable_versions: '<1.0.0',
    patched_versions: '>=1.0.0',
    github_advisory_id: overrides.ghsa,
    findings: [{ version: '0.9.0', paths: [`.>${overrides.module}`], dev: overrides.dev ?? false }],
  };
}

// pnpm keys advisories by numeric id: the gate must read github_advisory_id, never the map key.
function audit(...advisories: object[]) {
  return {
    actions: [],
    advisories: Object.fromEntries(advisories.map((item, index) => [String(index), item])),
    metadata: {
      vulnerabilities: { info: 0, low: 0, moderate: 0, high: advisories.length, critical: 0 },
    },
  };
}

function acceptance(overrides: {
  ghsa: string;
  module: string;
  reason?: string;
  acceptedOn?: string;
  revisitBy?: string;
}) {
  return {
    ghsa: overrides.ghsa,
    module: overrides.module,
    severity: 'high',
    reason:
      overrides.reason ??
      'upstream pins the major; the vulnerable function is not reached from this app',
    evidence: 'fixture evidence',
    acceptedOn: overrides.acceptedOn ?? '2026-12-01',
    revisitBy: overrides.revisitBy ?? '2027-03-01',
  };
}

function registry(...entries: ReturnType<typeof acceptance>[]) {
  return { version: 1, maxAcceptanceDays: 183, entries };
}

function run(args: string[]) {
  return spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });
}

function writeRegistry(accepted: unknown) {
  const root = mkdtempSync(join(tmpdir(), 'dependency-audit-'));
  roots.push(root);
  const path = join(root, 'accepted-advisories.json');
  writeFileSync(path, JSON.stringify(accepted));
  return path;
}

// `args` replaces the default fixed clock, so a test can replay another day or run on the live clock.
function gate(payload: unknown, accepted: unknown, args: string[] = ['--today', TODAY]) {
  const root = mkdtempSync(join(tmpdir(), 'dependency-audit-'));
  roots.push(root);
  // A string is written verbatim so a test can hand the gate an undecodable payload.
  writeFileSync(
    join(root, 'audit.json'),
    typeof payload === 'string' ? payload : JSON.stringify(payload),
  );
  writeFileSync(join(root, 'accepted-advisories.json'), JSON.stringify(accepted));
  return run([
    '--audit-json',
    join(root, 'audit.json'),
    '--registry',
    join(root, 'accepted-advisories.json'),
    ...args,
  ]);
}

const DAY_MS = 24 * 60 * 60 * 1000;
const utcDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

afterEach(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
  roots = [];
});

describe('check-dependency-audit', () => {
  it('passes a production chain with no advisories', () => {
    const result = gate(audit(), registry());
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('dependency audit OK');
  });

  it('fails on an unaccepted production advisory and names the patched range', () => {
    const result = gate(audit(advisory({ ghsa: ADVISORY, module: 'left-pad' })), registry());
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('dependency audit FAIL');
    expect(result.stderr).toContain('left-pad@0.9.0');
    expect(result.stderr).toContain(ADVISORY);
    expect(result.stderr).toContain('patched >=1.0.0');
    expect(result.stderr).toContain('accepted-advisories');
  });

  it('passes an advisory that carries a live acceptance', () => {
    const result = gate(
      audit(advisory({ ghsa: ADVISORY, module: 'left-pad' })),
      registry(acceptance({ ghsa: ADVISORY, module: 'left-pad' })),
    );
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('accepted: 1');
  });

  it('reports dev-only advisories without failing', () => {
    const result = gate(
      audit(advisory({ ghsa: ADVISORY, module: 'left-pad', dev: true })),
      registry(),
    );
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('dev-only: 1');
    expect(result.stdout).toContain('dev-only: left-pad (high)');
  });

  it('treats an advisory with any production finding as a production advisory', () => {
    const mixed = advisory({ ghsa: ADVISORY, module: 'left-pad' });
    mixed.findings.push({ version: '0.8.0', paths: ['.>dev-tool>left-pad'], dev: true });
    const result = gate(audit(mixed), registry());
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('dependency audit FAIL');
  });

  it('fails on an acceptance whose advisory is no longer reported', () => {
    const result = gate(audit(), registry(acceptance({ ghsa: ADVISORY, module: 'left-pad' })));
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('stale');
    expect(result.stderr).toContain(ADVISORY);
  });

  it('fails on an acceptance past its revisit date', () => {
    const result = gate(
      audit(advisory({ ghsa: ADVISORY, module: 'left-pad' })),
      registry(
        acceptance({
          ghsa: ADVISORY,
          module: 'left-pad',
          acceptedOn: '2026-09-01',
          revisitBy: '2026-11-30',
        }),
      ),
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('expired');
    expect(result.stderr).toContain(ADVISORY);
  });

  it('rejects an acceptance without a reason', () => {
    const result = gate(
      audit(advisory({ ghsa: ADVISORY, module: 'left-pad' })),
      registry(acceptance({ ghsa: ADVISORY, module: 'left-pad', reason: '' })),
    );
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('invalid');
    expect(result.stderr).toContain(ADVISORY);
  });

  it('rejects an acceptance longer than the policy horizon', () => {
    const result = gate(
      audit(advisory({ ghsa: ADVISORY, module: 'left-pad' })),
      registry(
        acceptance({
          ghsa: ADVISORY,
          module: 'left-pad',
          acceptedOn: '2026-01-01',
          revisitBy: '2027-06-01',
        }),
      ),
    );
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('maxAcceptanceDays');
  });

  it('rejects a revisit date that is not a real calendar date', () => {
    const result = gate(
      audit(advisory({ ghsa: ADVISORY, module: 'left-pad' })),
      registry(acceptance({ ghsa: ADVISORY, module: 'left-pad', revisitBy: '2027-02-30' })),
    );
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('invalid');
  });

  it('rejects duplicate acceptances of one advisory', () => {
    const result = gate(
      audit(advisory({ ghsa: ADVISORY, module: 'left-pad' })),
      registry(
        acceptance({ ghsa: ADVISORY, module: 'left-pad' }),
        acceptance({ ghsa: ADVISORY, module: 'left-pad' }),
      ),
    );
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('duplicate');
  });

  it('rejects an acceptance recorded against the wrong module', () => {
    const result = gate(
      audit(advisory({ ghsa: ADVISORY, module: 'left-pad' })),
      registry(acceptance({ ghsa: ADVISORY, module: 'other-pad' })),
    );
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('other-pad');
  });

  it('reports an undecodable audit payload as an error', () => {
    const result = gate('not json', registry());
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('dependency audit ERROR');
  });

  it('reports a JSON payload that is not an audit object as an error', () => {
    // The audit endpoint answers some failures with an error object; reading it as "no advisories" would pass.
    for (const payload of [{ error: 'method not allowed' }, [], { metadata: {} }]) {
      expect(gate(payload, registry()).status).toBe(2);
    }
  });

  it('reports an advisory whose findings cannot be read as an error, not as dev-only', () => {
    // Chain attribution comes from the findings; an advisory without them must not sort into the harmless bucket.
    for (const findings of [undefined, [], '0.9.0']) {
      const malformed = { ...advisory({ ghsa: ADVISORY, module: 'left-pad' }), findings };
      const result = gate(audit(malformed), registry());
      expect(result.status).toBe(2);
      expect(result.stderr).toContain('dependency audit ERROR');
    }
    const unreadable = { ...advisory({ ghsa: ADVISORY, module: 'left-pad' }), findings: [null] };
    expect(gate(audit(unreadable), registry()).status).toBe(2);
  });

  it('treats an advisory without a GHSA id as unaccepted, never as a match', () => {
    // The registry is keyed by GHSA id, so an advisory that carries none cannot be looked up, only failed.
    const anonymous = {
      ...advisory({ ghsa: ADVISORY, module: 'left-pad' }),
      github_advisory_id: undefined,
    };
    const result = gate(
      audit(anonymous),
      registry(acceptance({ ghsa: ADVISORY, module: 'left-pad' })),
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('unaccepted: left-pad@0.9.0');
  });

  it('matches an acceptance regardless of GHSA letter case', () => {
    const mixedCase = 'GHSA-Cfgh-Jmpq-Rvwx';
    const result = gate(
      audit(advisory({ ghsa: mixedCase.toUpperCase(), module: 'left-pad' })),
      registry(acceptance({ ghsa: mixedCase, module: 'left-pad' })),
    );
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('accepted: 1');
  });

  it('fails on an acceptance left behind by an advisory that is now dev-only', () => {
    // A dev-only advisory needs no acceptance, so its entry is stale like any other unmatched one.
    const result = gate(
      audit(advisory({ ghsa: ADVISORY, module: 'left-pad', dev: true })),
      registry(acceptance({ ghsa: ADVISORY, module: 'left-pad' })),
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('stale');
    expect(result.stderr).toContain('no longer matches a production-chain advisory');
  });

  it('rejects a registry file it cannot read', () => {
    const missing = join(tmpdir(), 'dependency-audit-no-such-registry.json');
    const result = run(['--registry', missing, '--registry-only', '--today', TODAY]);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('dependency audit ERROR');
    expect(result.stderr).toContain('cannot read the acceptance registry');
  });

  it('rejects a --today value that is not a real calendar date', () => {
    const result = run(['--registry-only', '--today', '2027-02-30']);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('--today');
  });

  it('keeps an acceptance live through its revisit date and expires it the day after', () => {
    const payload = audit(advisory({ ghsa: ADVISORY, module: 'left-pad' }));
    const accepted = registry(
      acceptance({
        ghsa: ADVISORY,
        module: 'left-pad',
        acceptedOn: '2026-12-01',
        revisitBy: TODAY,
      }),
    );
    expect(gate(payload, accepted).status).toBe(0);
    const nextDay = gate(payload, accepted, ['--today', '2026-12-03']);
    expect(nextDay.status).toBe(1);
    expect(nextDay.stderr).toContain('expired');
  });

  it('accepts an acceptance recorded today', () => {
    const result = gate(
      audit(advisory({ ghsa: ADVISORY, module: 'left-pad' })),
      registry(
        acceptance({
          ghsa: ADVISORY,
          module: 'left-pad',
          acceptedOn: TODAY,
          revisitBy: '2027-03-01',
        }),
      ),
    );
    expect(result.status).toBe(0);
  });

  it('judges the live clock by the same day boundary as --today', () => {
    // On the revisit date itself a live run must agree with a --today replay of that date.
    const today = utcDay(Date.now());
    const acceptedOn = utcDay(Date.parse(`${today}T00:00:00Z`) - 30 * DAY_MS);
    const result = gate(
      audit(advisory({ ghsa: ADVISORY, module: 'left-pad' })),
      registry(acceptance({ ghsa: ADVISORY, module: 'left-pad', acceptedOn, revisitBy: today })),
      [],
    );
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('accepted: 1');
  });

  it('fails --registry-only on an acceptance that has expired', () => {
    const path = writeRegistry(
      registry(
        acceptance({
          ghsa: ADVISORY,
          module: 'left-pad',
          acceptedOn: '2026-09-01',
          revisitBy: '2026-11-30',
        }),
      ),
    );
    const result = run(['--registry', path, '--registry-only', '--today', TODAY]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('expired');
  });

  it('reports dev-only advisories alongside a failure', () => {
    const result = gate(
      audit(
        advisory({ ghsa: ADVISORY, module: 'left-pad' }),
        advisory({ ghsa: 'GHSA-3333-3333-3333', module: 'dev-tool', dev: true }),
      ),
      registry(),
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('dependency audit FAIL');
    expect(result.stdout).toContain('dev-only: dev-tool (high)');
  });

  it('validates the shipped acceptance registry on its own', () => {
    const result = run(['--registry-only', '--today', TODAY]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('accepted-advisories.json');
  });
});
