/* eslint-disable @typescript-eslint/no-explicit-any */
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { resolveTargetEnvironment, syncEnvironment } from '../../../scripts/sync-environment.mjs';

const SCRIPT = join(process.cwd(), 'scripts/sync-environment.mjs');
const EMPTY_ENV = {} as NodeJS.ProcessEnv;
const roots: string[] = [];

function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'sync-env-'));
  roots.push(root);
  return root;
}

function copyTestnetSources(root: string): void {
  mkdirSync(join(root, 'environments'), { recursive: true });
  mkdirSync(join(root, 'deployments'), { recursive: true });
  cpSync(join(process.cwd(), 'environments/testnet'), join(root, 'environments/testnet'), {
    recursive: true,
  });
  cpSync(join(process.cwd(), 'deployments/testnet'), join(root, 'deployments/testnet'), {
    recursive: true,
  });
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('sync-environment', () => {
  it('requires OUTRUN_ENVIRONMENT on the CLI without the local default flag', () => {
    expect(() => resolveTargetEnvironment([], EMPTY_ENV)).toThrow(/OUTRUN_ENVIRONMENT is required/);
    expect(resolveTargetEnvironment(['--default-testnet'], EMPTY_ENV)).toBe('testnet');
    expect(
      resolveTargetEnvironment([], {
        OUTRUN_ENVIRONMENT: 'mainnet',
      } as unknown as NodeJS.ProcessEnv),
    ).toBe('mainnet');
    expect(() =>
      resolveTargetEnvironment([], {
        OUTRUN_ENVIRONMENT: 'devnet',
      } as unknown as NodeJS.ProcessEnv),
    ).toThrow(/invalid/);
  });

  it('fails closed when the requested environment has no commissioned network manifest', () => {
    const root = tempRoot();
    const result = spawnSync(process.execPath, [SCRIPT], {
      cwd: process.cwd(),
      env: { ...process.env, OUTRUN_ENVIRONMENT: 'mainnet' },
      encoding: 'utf8',
    });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/environments\/mainnet\/network\.json is missing/);
    expect(root).toBeTruthy();
  });

  it('materializes atomic active public/server snapshots for testnet', () => {
    const root = tempRoot();
    copyTestnetSources(root);
    const active = syncEnvironment({ root, environment: 'testnet', envLookup: EMPTY_ENV }) as any;
    const activeDir = join(root, 'environments/active');
    const publicTs = readFileSync(join(activeDir, 'public.ts'), 'utf8');
    const serverTs = readFileSync(join(activeDir, 'server.ts'), 'utf8');
    expect(publicTs).toContain('ACTIVE_ENVIRONMENT = "testnet"');
    expect(serverTs).toContain(active.digest);
    expect(publicTs).toContain(active.digest);
    expect(publicTs).not.toContain('ALCHEMY_KEY_');
    expect(serverTs).toContain('ALCHEMY_KEY_');
  });

  it('rejects a network manifest whose declared environment disagrees with the target', () => {
    const root = tempRoot();
    copyTestnetSources(root);
    const wrong = JSON.parse(
      readFileSync(join(process.cwd(), 'environments/testnet/network.json'), 'utf8'),
    );
    wrong.environment = 'mainnet';
    writeFileSync(join(root, 'environments/testnet/network.json'), JSON.stringify(wrong));
    expect(() => syncEnvironment({ root, environment: 'testnet', envLookup: EMPTY_ENV })).toThrow(
      /declares environment mainnet/,
    );
    expect(root).toBeTruthy();
  });
  it('fails closed when network.json drifts from topology + deployments', () => {
    const root = tempRoot();
    copyTestnetSources(root);
    const networkPath = join(root, 'environments/testnet/network.json');
    const tampered = JSON.parse(readFileSync(networkPath, 'utf8'));
    tampered.chainIds = [421614, 84532];
    writeFileSync(networkPath, JSON.stringify(tampered));
    expect(() => syncEnvironment({ root, environment: 'testnet', envLookup: EMPTY_ENV })).toThrow(
      /stale relative to topology/,
    );
  });
});
