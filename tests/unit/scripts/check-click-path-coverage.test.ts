// Delivery gate for the click-path budget roster (docs/engineering/performance.md · 点击链路 RPC
// 预算): a write entry no budget test pins must fail the gate unless the registry lists it as
// pending, and a registry line for an entry that is gone must fail too. The budget tests are
// opt-in per file, so without this gate the roster drifts silently. The CLI is exercised the way
// the gate invokes it, against controlled trees.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const SCRIPT = join(process.cwd(), 'scripts/check-click-path-coverage.mjs');
const REGISTRY = 'tests/support/click-path-registry.json';

let roots: string[] = [];

function fixture(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'click-path-coverage-'));
  roots.push(root);
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), content);
  }
  return root;
}

const registry = (covered: Record<string, string>, pending: Record<string, string> = {}) =>
  JSON.stringify({ covered, pending });

function run(root: string) {
  return spawnSync(process.execPath, [SCRIPT], { cwd: root, encoding: 'utf8' });
}

afterEach(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
  roots = [];
});

describe('check-click-path-coverage', () => {
  it('passes the repository roster and keeps at least the eight budgeted flows covered', () => {
    const result = run(process.cwd());
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('click-path coverage OK');
    // The covered floor keeps a broken components walk from passing vacuously — nothing scanned
    // means nothing to require, which would read as a silent OK.
    const covered = /(\d+) with a budget test/.exec(result.stdout);
    expect(Number(covered?.[1])).toBeGreaterThanOrEqual(8);
  });

  it('fails on a write entry that neither a budget test nor the pending list accounts for', () => {
    const root = fixture({
      'components/verse/orphan-dialog.tsx': `import { useTxConfirm } from '@/components/global/tx-confirm-dialog'
export function OrphanDialog({ locale }: { locale: 'en' }) {
  const confirm = useTxConfirm(locale, tx)
  return <button onClick={() => confirm.request(spec)}>Go</button>
}
`,
      [REGISTRY]: registry({}),
    });
    const result = run(root);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      'write entry without a click-path budget test: components/verse/orphan-dialog.tsx#OrphanDialog',
    );
  });

  it('passes an entry the pending list accounts for, and says so', () => {
    const root = fixture({
      'components/global/use-orphan.ts': `export function useOrphanSwap(locale) {
  const confirm = useTxConfirm(locale, tx)
  return async () => confirm.request(spec)
}
`,
      [REGISTRY]: registry({}, { 'components/global/use-orphan.ts#useOrphanSwap': 'no test yet' }),
    });
    const result = run(root);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('1 pending');
    expect(result.stdout).toContain('components/global/use-orphan.ts#useOrphanSwap');
  });

  it('fails on a registry line whose write entry no longer exists', () => {
    const root = fixture({
      [REGISTRY]: registry({
        'components/verse/gone-dialog.tsx#GoneDialog': 'tests/unit/x.test.ts',
      }),
    });
    const result = run(root);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      'stale registry entry (no write entry there): components/verse/gone-dialog.tsx#GoneDialog',
    );
  });

  it('fails on a covered entry whose test never names it, or no longer exists', () => {
    const root = fixture({
      'components/verse/orphan-dialog.tsx': `export function OrphanDialog() {
  return async () => confirm.request(spec)
}
`,
      'components/verse/other-dialog.tsx': `export function OtherDialog({ locale }) {
  const confirm = useTxConfirm(locale, tx)
  return confirm
}
`,
      'tests/unit/click-path-orphan.test.ts': "describe('something else', () => {})\n",
      [REGISTRY]: registry({
        'components/verse/orphan-dialog.tsx#OrphanDialog': 'tests/unit/click-path-orphan.test.ts',
        'components/verse/other-dialog.tsx#OtherDialog': 'tests/unit/gone.test.ts',
      }),
    });
    const result = run(root);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      'covered entry whose test does not name it: components/verse/orphan-dialog.tsx#OrphanDialog (tests/unit/click-path-orphan.test.ts)',
    );
    expect(result.stderr).toContain(
      'covered entry points at a missing test: components/verse/other-dialog.tsx#OtherDialog (tests/unit/gone.test.ts)',
    );
  });

  it('counts neither the useTxConfirm definition, a commented-out call, nor a test file as an entry', () => {
    const root = fixture({
      'components/global/tx-confirm-dialog.tsx': `export function useTxConfirm(locale: Locale, tx: WriteFlow): TxConfirmFlow {
  return { request: async (spec) => spec }
}
`,
      'components/verse/retired-dialog.tsx': `export function RetiredDialog({ locale }) {
  // const confirm = useTxConfirm(locale, tx)
  /* await confirm.request(spec) */
  return null
}
`,
      'components/verse/co-located.test.tsx': `export function CoLocated() {
  return async () => confirm.request(spec)
}
`,
      [REGISTRY]: registry({}),
    });
    const result = run(root);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('0 write entries');
  });
});
