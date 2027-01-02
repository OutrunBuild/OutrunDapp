// b40-3: export-abi treated its own prior flat output as a flat-name collision on rerun, wrote a
// <repo>/ subdirectory duplicate and left the flat file stale. The flat, name-keyed layout is what
// manifest generation and check-abi-manifest read, and release directories are immutable.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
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
const MANIFEST_GATE = join(ROOT, 'scripts', 'check-abi-manifest.mjs');

const roots: string[] = [];
afterEach(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
  roots.length = 0;
});

function fixture(list: Record<string, string[]>): string {
  const tmp = mkdtempSync(join(tmpdir(), 'export-abi-rerun-'));
  roots.push(tmp);
  mkdirSync(join(tmp, 'scripts'), { recursive: true });
  cpSync(EXPORT, join(tmp, 'scripts', 'export-abi.mjs'));
  cpSync(SCHEMA, join(tmp, 'scripts', 'deployment-schema.mjs'));
  cpSync(MANIFEST_GATE, join(tmp, 'scripts', 'check-abi-manifest.mjs'));
  symlinkSync(realpathSync(join(ROOT, 'node_modules')), join(tmp, 'node_modules'), 'dir');
  mkdirSync(join(tmp, 'out', 'Foo.sol'), { recursive: true });
  writeFileSync(
    join(tmp, 'out', 'Foo.sol', 'Foo.json'),
    JSON.stringify({
      abi: [{ type: 'function', name: 'bar', inputs: [], outputs: [], stateMutability: 'view' }],
    }),
  );
  writeFileSync(join(tmp, 'list.json'), JSON.stringify(list));
  mkdirSync(join(tmp, 'contracts', 'abi', 'v1-rc9'), { recursive: true });
  return tmp;
}

function runExport(tmp: string) {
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
      '--version',
      'v1-rc9',
    ],
    { cwd: tmp, encoding: 'utf8' },
  );
}

describe('export-abi rerun idempotency and flat-name layout', () => {
  it('re-running the same repo keeps writing the flat target instead of creating a repo subdirectory', () => {
    const tmp = fixture({ repo: ['Foo'] });
    const first = runExport(tmp);
    expect(first.status, first.stdout + first.stderr).toBe(0);
    expect(existsSync(join(tmp, 'contracts', 'abi', 'v1-rc9', 'Foo.json'))).toBe(true);

    const second = runExport(tmp);
    expect(second.status, second.stdout + second.stderr).toBe(0);
    expect(second.stdout).toContain('contracts/abi/v1-rc9/Foo.json');
    expect(second.stdout).not.toContain('/repo/');
    expect(existsSync(join(tmp, 'contracts', 'abi', 'v1-rc9', 'repo', 'Foo.json'))).toBe(false);
  });

  it('refuses to overwrite an existing release file with different bytes', () => {
    const tmp = fixture({ repo: ['Foo'] });
    const first = runExport(tmp);
    expect(first.status, first.stdout + first.stderr).toBe(0);
    const flat = join(tmp, 'contracts', 'abi', 'v1-rc9', 'Foo.json');
    const before = readFileSync(flat, 'utf8');

    writeFileSync(
      join(tmp, 'out', 'Foo.sol', 'Foo.json'),
      JSON.stringify({
        abi: [{ type: 'function', name: 'baz', inputs: [], outputs: [], stateMutability: 'view' }],
      }),
    );
    const second = runExport(tmp);
    expect(second.status, second.stdout + second.stderr).not.toBe(0);
    expect(second.stderr, second.stderr).toMatch(/immutable/i);
    expect(readFileSync(flat, 'utf8')).toBe(before);
    expect(existsSync(join(tmp, 'contracts', 'abi', 'v1-rc9', 'repo', 'Foo.json'))).toBe(false);
  });

  it('rejects a list file that assigns the same contract name to two repos', () => {
    const tmp = fixture({ repo: ['Foo'], other: ['Foo'] });
    const r = runExport(tmp);
    expect(r.status, r.stdout + r.stderr).not.toBe(0);
    expect(r.stdout + r.stderr).toMatch(/shared/i);
    expect(existsSync(join(tmp, 'contracts', 'abi', 'v1-rc9', 'Foo.json'))).toBe(false);
    expect(existsSync(join(tmp, 'contracts', 'abi', 'v1-rc9', 'repo', 'Foo.json'))).toBe(false);
  });

  it('fails closed on duplicate artifact names with conflicting ABIs', () => {
    const tmp = fixture({ repo: ['Foo'] });
    mkdirSync(join(tmp, 'out', 'Other.sol'), { recursive: true });
    writeFileSync(
      join(tmp, 'out', 'Other.sol', 'Foo.json'),
      JSON.stringify({
        abi: [{ type: 'function', name: 'baz', inputs: [], outputs: [], stateMutability: 'view' }],
      }),
    );
    const r = runExport(tmp);
    expect(r.status, r.stdout + r.stderr).not.toBe(0);
    expect(r.stderr).toMatch(/conflicting duplicate artifacts for Foo/);
    expect(existsSync(join(tmp, 'contracts', 'abi', 'v1-rc9', 'Foo.json'))).toBe(false);
  });

  it('flat output is verifiable by check-abi-manifest', () => {
    const tmp = fixture({ repo: ['Foo'] });
    const r = runExport(tmp);
    expect(r.status, r.stdout + r.stderr).toBe(0);
    const match = /^sha256 ([0-9a-f]{64})\s+(\S+)$/m.exec(r.stdout);
    expect(match, r.stdout).not.toBeNull();
    const hash = match![1];
    const written = join(tmp, match![2]);
    expect(existsSync(written)).toBe(true);
    const actual = createHash('sha256').update(readFileSync(written)).digest('hex');
    expect(actual).toBe(hash);

    // Mirror generate-deployment-artifacts: the manifest key is the file basename.
    const name = match![2]
      .split('/')
      .pop()!
      .replace(/\.json$/, '');
    writeFileSync(
      join(tmp, 'contracts', 'abi', 'v1-rc9', 'manifest.json'),
      JSON.stringify({
        abiVersion: 'v1-rc9',
        memeverseCommit: 'a'.repeat(40),
        outstakeCommit: 'b'.repeat(40),
        kernelTagCommit: 'c'.repeat(40),
        abis: { [name]: hash },
        chains: {},
      }),
    );
    mkdirSync(join(tmp, 'subgraph', 'src'), { recursive: true });
    writeFileSync(join(tmp, 'subgraph', 'src', 'mapping.ts'), 'export function handle() {}\n');

    const gate = spawnSync(process.execPath, [join(tmp, 'scripts', 'check-abi-manifest.mjs')], {
      cwd: tmp,
      encoding: 'utf8',
    });
    const output = gate.stdout + gate.stderr;
    expect(gate.status, output).toBe(0);
    expect(output).toContain('abi/manifest integrity OK');
  });
});
