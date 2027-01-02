// b40-5: export-abi documents --version as selecting a registered release (ABI_VERSIONS) but
// accepted any string and created an unregistered directory; a missing value silently fell back
// to CURRENT_ABI_VERSION (the immutable current release).
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const EXPORT = join(ROOT, 'scripts', 'export-abi.mjs');
const SCHEMA = join(ROOT, 'scripts', 'deployment-schema.mjs');

const roots: string[] = [];
afterEach(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
  roots.length = 0;
});

function fixture(): string {
  const tmp = mkdtempSync(join(tmpdir(), 'export-abi-version-'));
  roots.push(tmp);
  mkdirSync(join(tmp, 'scripts'), { recursive: true });
  cpSync(EXPORT, join(tmp, 'scripts', 'export-abi.mjs'));
  cpSync(SCHEMA, join(tmp, 'scripts', 'deployment-schema.mjs'));
  symlinkSync(realpathSync(join(ROOT, 'node_modules')), join(tmp, 'node_modules'), 'dir');
  mkdirSync(join(tmp, 'out', 'Foo.sol'), { recursive: true });
  writeFileSync(
    join(tmp, 'out', 'Foo.sol', 'Foo.json'),
    JSON.stringify({
      abi: [{ type: 'function', name: 'bar', inputs: [], outputs: [], stateMutability: 'view' }],
    }),
  );
  writeFileSync(join(tmp, 'list.json'), JSON.stringify({ repo: ['Foo'] }));
  mkdirSync(join(tmp, 'contracts', 'abi', 'v1-rc9'), { recursive: true });
  return tmp;
}

function runExport(tmp: string, versionArgs: string[]) {
  return spawnSync(
    process.execPath,
    [
      join(tmp, 'scripts', 'export-abi.mjs'),
      '--src',
      'out',
      '--list',
      'list.json',
      '--repo',
      'repo',
      ...versionArgs,
    ],
    { cwd: tmp, encoding: 'utf8' },
  );
}

describe('export-abi --version validation', () => {
  it('rejects an unregistered ABI version and creates no release directory', () => {
    const tmp = fixture();
    const r = runExport(tmp, ['--version', 'v1-rc99']);
    expect(r.status, r.stdout + r.stderr).not.toBe(0);
    expect(existsSync(join(tmp, 'contracts', 'abi', 'v1-rc99'))).toBe(false);
  });

  it('rejects a missing --version value instead of silently targeting CURRENT_ABI_VERSION', () => {
    const tmp = fixture();
    const r = runExport(tmp, ['--version']);
    expect(r.status, r.stdout + r.stderr).not.toBe(0);
    expect(existsSync(join(tmp, 'contracts', 'abi', 'v1-rc9', 'Foo.json'))).toBe(false);
  });

  it('writes the flat ABI file for a registered version', () => {
    const tmp = fixture();
    const r = runExport(tmp, ['--version', 'v1-rc9']);
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(existsSync(join(tmp, 'contracts', 'abi', 'v1-rc9', 'Foo.json'))).toBe(true);
    expect(r.stdout).toContain('contracts/abi/v1-rc9/Foo.json');
  });
});
