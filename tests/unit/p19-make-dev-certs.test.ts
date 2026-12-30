// scripts/make-dev-certs.sh sets `set -euo pipefail` and treats LAN_IP as optional
// (lines 13-15: suppress hostname's stderr, keep SAN valid with an empty LAN_IP). But
// `hostname -I` is GNU-only and exits non-zero on BSD/macOS (the Safari platform the script
// targets), so under pipefail the assignment aborts before openssl runs. The script is the
// advertised fix for `pnpm dev`'s missing-certificate check.
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

describe('p19 b49-1 / cross-app-scripts-subgraph-58: make-dev-certs tolerates failing hostname -I', () => {
  it('falls back to an empty LAN_IP and still writes the dev certificate', () => {
    const sandbox = mkdtempSync(join(tmpdir(), 'dev-certs-repro-'));
    try {
      mkdirSync(join(sandbox, 'scripts'), { recursive: true });
      mkdirSync(join(sandbox, 'fakebin'), { recursive: true });
      cpSync(
        join(repoRoot, 'scripts/make-dev-certs.sh'),
        join(sandbox, 'scripts/make-dev-certs.sh'),
      );
      // Simulates BSD/macOS hostname (no -I) / GNU hostname with no usable address.
      writeFileSync(join(sandbox, 'fakebin/hostname'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        PATH: `${join(sandbox, 'fakebin')}:${process.env.PATH ?? ''}`,
      };
      delete env.LAN_IP;

      const run = spawnSync('bash', [join(sandbox, 'scripts/make-dev-certs.sh')], {
        cwd: sandbox,
        env,
        encoding: 'utf8',
        timeout: 60_000,
      });
      expect(
        run.status,
        `script aborted when hostname -I failed: status=${run.status} stdout=${JSON.stringify(run.stdout)} stderr=${JSON.stringify(run.stderr)} certExists=${existsSync(join(sandbox, '.certs/localhost.pem'))}`,
      ).toBe(0);
      expect(existsSync(join(sandbox, '.certs/localhost.pem'))).toBe(true);
      expect(existsSync(join(sandbox, '.certs/localhost-key.pem'))).toBe(true);
      expect(run.stdout).toContain('subjectAltName: DNS:localhost,IP:127.0.0.1');
    } finally {
      rmSync(sandbox, { recursive: true, force: true });
    }
  });
});
