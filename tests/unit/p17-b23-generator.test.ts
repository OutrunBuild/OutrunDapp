// b23-1 / b23-4: generate-deployment-artifacts.mjs must validate all chains before writing any
// artifact (fail-closed), and must parse the ABI sha file strictly without silently dropping
// malformed lines or collapsing shared basenames.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const ABI_DIR = join(ROOT, 'contracts', 'abi', 'v1-rc9');
const MANIFEST = JSON.parse(readFileSync(join(ABI_DIR, 'manifest.json'), 'utf8'));
const SENTINEL = '{"sentinel":true}\n';
const CHAINS = ['11155111', '84532', '421614'];

function buildFull() {
  const full: Record<string, unknown[]> = {};
  for (const chain of CHAINS) {
    const mc = MANIFEST.chains[chain].contracts as Record<
      string,
      {
        abi: string;
        address: string | null;
        status: string;
        implementation?: string;
        deploymentTx?: string;
        deploymentBlock?: number;
        runtimeCodehash?: string;
        instances?: Record<
          string,
          {
            address: string;
            implementation?: string;
            deploymentBlock?: number;
            runtimeCodehash?: string;
          }
        >;
      }
    >;
    const rows: Record<string, unknown>[] = [];
    const add = (
      name: string,
      address: string | undefined,
      block: number | undefined,
      codehash: string | undefined,
      extra: Record<string, unknown> = {},
    ) => {
      rows.push({
        name,
        address,
        ...(block != null ? { block: `0x${Number(block).toString(16)}` } : { block: '0x1' }),
        ...(codehash ? { codehash } : {}),
        ...extra,
      });
    };
    for (const [key, entry] of Object.entries(mc)) {
      if (entry.status === 'dynamic') {
        add(
          entry.abi,
          entry.implementation,
          entry.deploymentBlock,
          entry.runtimeCodehash,
          entry.deploymentTx ? { tx: entry.deploymentTx } : {},
        );
      } else if (entry.status === 'deployed') {
        if (entry.instances) {
          if (key === 'GenesisCredit') {
            const detail = Object.values(entry.instances)[0]!;
            add(
              'GenesisCredit',
              detail.address,
              detail.deploymentBlock,
              detail.runtimeCodehash,
              detail.implementation ? { implementation: detail.implementation } : {},
            );
          } else {
            for (const [inst, detail] of Object.entries(entry.instances)) {
              const name = key === 'UAsset' ? inst : `${key} (${inst})`;
              add(
                name,
                detail.address,
                detail.deploymentBlock,
                detail.runtimeCodehash,
                detail.implementation ? { implementation: detail.implementation } : {},
              );
            }
          }
        } else if (key !== 'Permit2') {
          const name = key === 'MemeverseRegistrarOmnichain' ? 'MemeverseRegistrarAtLocal' : key;
          add(
            name,
            entry.address ?? undefined,
            entry.deploymentBlock,
            entry.runtimeCodehash,
            entry.implementation ? { implementation: entry.implementation } : {},
          );
        }
      }
    }
    const impls = new Map<string, string | undefined>();
    for (const entry of Object.values(mc)) {
      if (entry.implementation)
        impls.set(entry.implementation.toLowerCase(), entry.runtimeCodehash);
      for (const detail of Object.values(entry.instances ?? {}))
        if (detail.implementation)
          impls.set(detail.implementation.toLowerCase(), detail.runtimeCodehash);
    }
    for (const [impl, codehash] of impls) {
      rows.push({ name: `impl ${impl}`, address: impl, block: '0x1', codehash });
    }
    full[chain] = rows;
  }
  return full;
}

function actualShaLines() {
  return readdirSync(ABI_DIR)
    .filter((file) => file.endsWith('.json') && file !== 'manifest.json')
    .sort()
    .map((file) => {
      const hash = createHash('sha256')
        .update(readFileSync(join(ABI_DIR, file)))
        .digest('hex');
      return `sha256 ${hash}  contracts/abi/v1-rc9/${file}`;
    });
}

function sandbox(options: {
  full?: unknown;
  shaText?: string;
  withAbis?: boolean;
  sentinel?: boolean;
}) {
  const root = mkdtempSync(join(tmpdir(), 'p17-gen-'));
  mkdirSync(join(root, 'scripts'), { recursive: true });
  mkdirSync(join(root, 'deployments'), { recursive: true });
  mkdirSync(join(root, 'contracts', 'abi', 'v1-rc9'), { recursive: true });
  symlinkSync(join(ROOT, 'node_modules'), join(root, 'node_modules'), 'dir');
  for (const file of ['generate-deployment-artifacts.mjs', 'deployment-schema.mjs'])
    cpSync(join(ROOT, 'scripts', file), join(root, 'scripts', file));
  if (options.withAbis) {
    for (const file of readdirSync(ABI_DIR))
      if (file.endsWith('.json') && file !== 'manifest.json')
        cpSync(join(ABI_DIR, file), join(root, 'contracts', 'abi', 'v1-rc9', file));
  }
  const fullPath = join(root, 'deploy-full.json');
  const shaPath = join(root, 'abi-sha256.txt');
  writeFileSync(fullPath, JSON.stringify(options.full ?? buildFull()));
  writeFileSync(shaPath, options.shaText ?? `${actualShaLines().join('\n')}\n`);
  const scriptPath = join(root, 'scripts', 'generate-deployment-artifacts.mjs');
  const source = readFileSync(scriptPath, 'utf8');
  const patched = source
    .replaceAll("'/tmp/outrun-deploy-full.json'", JSON.stringify(fullPath))
    .replaceAll("'/tmp/outrun-abi-sha256.txt'", JSON.stringify(shaPath));
  expect(patched, 'script input paths must be redirected into the sandbox').not.toBe(source);
  expect(patched).not.toContain("'/tmp/outrun-deploy-full.json'");
  expect(patched).not.toContain("'/tmp/outrun-abi-sha256.txt'");
  writeFileSync(scriptPath, patched);
  const tracked = [
    ...CHAINS.map((id) => join(root, 'deployments', `${id}.json`)),
    join(root, 'contracts', 'abi', 'v1-rc9', 'manifest.json'),
  ];
  if (options.sentinel) for (const file of tracked) writeFileSync(file, SENTINEL);
  const run = spawnSync(process.execPath, [scriptPath], {
    cwd: root,
    encoding: 'utf8',
    timeout: 60_000,
  });
  const snapshot = () =>
    Object.fromEntries(
      tracked.map((file) => [file.slice(root.length + 1), readFileSync(file, 'utf8')]),
    );
  return { root, run, snapshot };
}

describe('b23-1: artifact generation writes nothing when any chain fails validation', () => {
  it('control: with complete inputs all three deployment files and manifest are written', () => {
    const { root, run, snapshot } = sandbox({ withAbis: true, sentinel: true });
    try {
      expect(run.status, run.stderr).toBe(0);
      for (const [file, content] of Object.entries(snapshot())) {
        expect(content, `${file} was not written`).not.toBe(SENTINEL);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('a third-chain implementation codehash failure must not leave earlier chain files overwritten', () => {
    const full = buildFull();
    for (const row of full['11155111'] as Record<string, unknown>[]) delete row.codehash;
    const { root, run, snapshot } = sandbox({
      full,
      withAbis: true,
      sentinel: true,
    });
    try {
      expect(run.status, 'generator must fail on the missing codehash').not.toBe(0);
      const changed = Object.entries(snapshot()).filter(([, content]) => content !== SENTINEL);
      expect(
        changed.map(([file]) => file),
        `generation failed, yet these artifacts were overwritten: ${changed
          .map(([file]) => file)
          .join(', ')}; stderr=${JSON.stringify(run.stderr)}`,
      ).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('a third-chain schema failure must not leave earlier chain files overwritten', () => {
    const full = buildFull();
    for (const row of full['11155111'] as Record<string, unknown>[]) delete row.block;
    const { root, run, snapshot } = sandbox({
      full,
      withAbis: true,
      sentinel: true,
    });
    try {
      expect(run.status, 'generator must fail on the invalid chain config').not.toBe(0);
      const changed = Object.entries(snapshot()).filter(([, content]) => content !== SENTINEL);
      expect(
        changed.map(([file]) => file),
        `generation failed schema validation, yet these artifacts were overwritten: ${changed
          .map(([file]) => file)
          .join(', ')}; stderr=${JSON.stringify(run.stderr)}`,
      ).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('b23-4: ABI sha parsing fails closed', () => {
  it('accepts a strict, complete sha file and writes every ABI hash into the manifest', () => {
    const { root, run } = sandbox({ withAbis: true });
    try {
      expect(run.status, run.stderr).toBe(0);
      const manifest = JSON.parse(
        readFileSync(join(root, 'contracts', 'abi', 'v1-rc9', 'manifest.json'), 'utf8'),
      ) as { abis: Record<string, string> };
      expect(Object.keys(manifest.abis)).toHaveLength(actualShaLines().length);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('rejects an empty sha file and leaves the committed artifacts untouched', () => {
    const { root, run, snapshot } = sandbox({ shaText: '', withAbis: true, sentinel: true });
    try {
      expect(run.status, run.stderr).not.toBe(0);
      expect(run.stderr).toMatch(/no sha256 entries/i);
      expect(snapshot()['contracts/abi/v1-rc9/manifest.json']).toBe(SENTINEL);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('rejects a malformed non-sha line instead of silently dropping it', () => {
    const sha = [...actualShaLines(), 'sha256 deadbeef-not-a-sha-line'].join('\n') + '\n';
    const { root, run, snapshot } = sandbox({ shaText: sha, withAbis: true, sentinel: true });
    try {
      expect(run.status, run.stderr).not.toBe(0);
      expect(run.stderr).toContain('malformed ABI sha line');
      expect(snapshot()['contracts/abi/v1-rc9/manifest.json']).toBe(SENTINEL);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('rejects two repo-subdirectory lines that share a basename instead of collapsing them', () => {
    const sha =
      [
        'sha256 ' + 'a'.repeat(64) + '  contracts/abi/v1-rc9/memeverse/Shared.json',
        'sha256 ' + 'b'.repeat(64) + '  contracts/abi/v1-rc9/outstake/Shared.json',
      ].join('\n') + '\n';
    const { root, run, snapshot } = sandbox({ shaText: sha, withAbis: true, sentinel: true });
    try {
      expect(run.status, run.stderr).not.toBe(0);
      expect(run.stderr).toContain('duplicate ABI sha name');
      expect(snapshot()['contracts/abi/v1-rc9/manifest.json']).toBe(SENTINEL);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('rejects an incomplete sha file whose set differs from the release ABI directory', () => {
    const sha = actualShaLines().slice(1).join('\n') + '\n';
    const { root, run, snapshot } = sandbox({ shaText: sha, withAbis: true, sentinel: true });
    try {
      expect(run.status, run.stderr).not.toBe(0);
      expect(run.stderr).toContain('ABI sha set does not match');
      expect(snapshot()['contracts/abi/v1-rc9/manifest.json']).toBe(SENTINEL);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
