// Delivery gate for the server/client boundary: a server module accidentally pulled into the
// client graph would surface its env-var names or a connection string in `.next/static`. The
// scanner must fail on those markers and pass a clean tree; the CLI is exercised as the gate
// invokes it.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const SCRIPT = join(process.cwd(), 'scripts/check-server-bundle.mjs');

let roots: string[] = [];

function fixture(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'server-bundle-'));
  roots.push(root);
  mkdirSync(join(root, 'chunks'), { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(root, 'chunks', name), content);
  }
  return root;
}

function run(root: string) {
  return spawnSync(process.execPath, [SCRIPT, root], { encoding: 'utf8' });
}

afterEach(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
  roots = [];
});

describe('check-server-bundle', () => {
  it('fails when a client chunk carries a Postgres connection string', () => {
    const root = fixture({
      'app.js': 'const db = "postgres://user:pass@db.internal:5432/outrun";',
      'pg.js': 'const indexed = "postgresql://user:pass@db.internal:5432/outrun";',
    });
    const result = run(root);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('postgres://');
    expect(result.stderr).toContain('postgresql://');
  });

  it('fails on server env names and provider key env names', () => {
    const root = fixture({
      'app.js': 'process.env.DATABASE_URL; process.env.PGPASSWORD; process.env.PGDATABASE;',
      'page.js': 'const key = process.env.ALCHEMY_KEY_ARB_SEPOLIA;',
      'graph.js': 'const endpoint = process.env.SUBGRAPH_ENDPOINT_ARB_SEPOLIA;',
    });
    const result = run(root);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('DATABASE_URL');
    expect(result.stderr).toContain('PGPASSWORD');
    expect(result.stderr).toContain('PGDATABASE');
    expect(result.stderr).toContain('ALCHEMY_KEY_');
    expect(result.stderr).toContain('SUBGRAPH_ENDPOINT_');
  });

  it('fails on Airdrop API env names in client chunks', () => {
    const root = fixture({
      'claim.js':
        'process.env.AIRDROP_API_URL; process.env.AIRDROP_API_TOKEN; process.env.AIRDROP_APP_DOMAIN;',
    });
    const result = run(root);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('AIRDROP_API_URL');
    expect(result.stderr).toContain('AIRDROP_API_TOKEN');
    expect(result.stderr).toContain('AIRDROP_APP_DOMAIN');
  });

  it('fails on Cloudflare Access service token env names in client chunks', () => {
    const root = fixture({
      'access.js':
        'process.env.BACKEND_CF_ACCESS_CLIENT_ID; process.env.BACKEND_CF_ACCESS_CLIENT_SECRET;',
    });
    const result = run(root);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('BACKEND_CF_ACCESS_CLIENT_ID');
    expect(result.stderr).toContain('BACKEND_CF_ACCESS_CLIENT_SECRET');
  });

  it('fails on Metrics API client env names and CURSOR_SECRET in client chunks', () => {
    const root = fixture({
      'metrics.js':
        'process.env.OUTRUN_METRICS_API_URL; process.env.OUTRUN_METRICS_API_TOKEN; process.env.CURSOR_SECRET;',
    });
    const result = run(root);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('OUTRUN_METRICS_API_URL');
    expect(result.stderr).toContain('OUTRUN_METRICS_API_TOKEN');
    expect(result.stderr).toContain('CURSOR_SECRET');
  });

  it('fails on R2 credential env names in client chunks', () => {
    const root = fixture({
      'r2.js': 'process.env.R2_ACCESS_KEY_ID; process.env.R2_SECRET_ACCESS_KEY;',
    });
    const result = run(root);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('R2_ACCESS_KEY_ID');
    expect(result.stderr).toContain('R2_SECRET_ACCESS_KEY');
  });

  it('fails on a template literal that evaluates a server env var', () => {
    // The broad `\$\{[^}]*\}` placeholder matcher would erase this expression entirely; the
    // narrowed matcher must not.
    const root = fixture({ 'app.js': 'const db = `${process.env.PGDATABASE}`;' });
    const result = run(root);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('PGDATABASE');
  });

  it('passes a clean client tree', () => {
    const root = fixture({ 'app.js': 'console.log("hello");' });
    const result = run(root);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('server bundle check OK');
  });

  it('fails on an unresolved deployment template (public manifests carry no server templates)', () => {
    const root = fixture({
      'app.js': 'const rpc = "https://host/v2/${ALCHEMY_KEY_ARB_SEPOLIA}";',
    });
    const result = run(root);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('ALCHEMY_KEY_');
  });

  it('skips a missing build tree instead of failing an unbuilt checkout', () => {
    const result = run(join(tmpdir(), 'definitely-missing-static-tree'));
    expect(result.status).toBe(0);
  });
});
