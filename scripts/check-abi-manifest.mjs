#!/usr/bin/env node
// check-abi-manifest.mjs — offline (no network) integrity gate for the frozen ABI release.
// ① manifest.json passes the Zod schema; ② every contracts/abi/<abiVersion>/*.json hashes to the
// sha256 registered in the manifest (and vice versa — no unregistered ABI files);
// ③ all addresses in both artifact kinds are exact EIP-55 (via schema helpers);
// ④ deployments/<env>/{chainId}.json cross-checks against the manifest (addresses, deployment
// blocks, abiVersion, kernel codehash, implementation codehashes);
// ⑤ no plaintext API-key patterns in manifest/deployments;
// ⑥ subgraph manifests' handlers are exported by their mapping sources;
// ⑦ subgraph manifests match a fresh gen-subgraph-config.mjs run against deployments/*.json.
// The release directory comes from the manifest's own abiVersion, so a version bump moves the
// whole gate with it and no path here needs editing.
// On-chain live codehash re-reads are release certification, not CI.

import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chainConfigSchema, CURRENT_ABI_VERSION, manifestSchema } from './deployment-schema.mjs';

const REPO = fileURLToPath(new URL('.', import.meta.url)) + '../';
const problems = [];
const fail = (msg) => problems.push(msg);

function deploymentPath(chainId) {
  const matches = ['testnet', 'mainnet']
    .map((env) => `deployments/${env}/${chainId}.json`)
    .filter((rel) => existsSync(join(REPO, rel)));
  if (matches.length > 1) {
    fail(`deployments: chain ${chainId} appears in multiple environments`);
  }
  return matches[0] ?? null;
}

// The release directory is a property of the artifact set, not of this script: read the
// manifest from the current release and locate its ABI directory from the version it declares.
const manifest = JSON.parse(
  readFileSync(join(REPO, 'contracts/abi', CURRENT_ABI_VERSION, 'manifest.json'), 'utf8'),
);
const abiDir = join(REPO, 'contracts/abi', manifest.abiVersion ?? '');
const mParse = manifestSchema.safeParse(manifest);
if (!mParse.success)
  fail(
    `manifest schema: ${mParse.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`,
  );

// ② sha256 both directions
const abiFiles = readdirSync(abiDir).filter((f) => f.endsWith('.json') && f !== 'manifest.json');
const registered = mParse.success ? manifest.abis : {};
for (const file of abiFiles) {
  const name = file.replace(/\.json$/, '');
  const hash = createHash('sha256')
    .update(readFileSync(join(abiDir, file)))
    .digest('hex');
  if (registered[name] !== hash) fail(`abi sha mismatch or unregistered: ${name}`);
  const parsed = JSON.parse(readFileSync(join(abiDir, file), 'utf8'));
  if (!Array.isArray(parsed)) fail(`abi file is not a plain array: ${name}`);
}
for (const name of Object.keys(registered)) {
  if (!abiFiles.includes(`${name}.json`)) fail(`manifest registers missing abi file: ${name}`);
}

// ③ addresses in manifest are covered by the schema (exact EIP-55 refine); deployments next.
const chainIds = mParse.success ? Object.keys(manifest.chains) : [];
for (const chainId of chainIds) {
  const rel = deploymentPath(chainId);
  if (!rel) {
    fail(`deployments/<env>/${chainId}.json missing`);
    continue;
  }
  let config;
  try {
    config = JSON.parse(readFileSync(join(REPO, rel), 'utf8'));
  } catch {
    fail(`${rel} missing or unparsable`);
    continue;
  }
  // ① (deployments side) + ③ exact EIP-55 via schema refine
  const cParse = chainConfigSchema.safeParse(config);
  if (!cParse.success) {
    fail(
      `${rel} schema: ${cParse.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`,
    );
    continue;
  }
  // ④ cross-consistency manifest ↔ deployments
  const mc = manifest.chains[chainId];
  if (config.abiVersion !== manifest.abiVersion) fail(`${chainId}: abiVersion mismatch`);
  if (config.kernel7702Implementation !== mc.kernel7702.implementation)
    fail(`${chainId}: kernel implementation mismatch`);
  if (config.kernel7702Codehash !== mc.kernel7702.runtimeCodehash)
    fail(`${chainId}: kernel codehash mismatch`);
  for (const [name, address] of Object.entries(config.contracts)) {
    const [base, inst] = name.split('.');
    const entry = mc.contracts[base];
    if (!entry) {
      // trusted infra beyond the ABI list: address-only entries in the deployment table
      // (PoolManager = third-party v4 core; ProxyDeployer = subgraph settlement-deploy source)
      if (name === 'UniswapV4PoolManager' || name === 'MemeverseProxyDeployer') continue;
      fail(`${chainId}: deployments contract not in manifest: ${name}`);
      continue;
    }
    if (inst) {
      if (entry.instances?.[inst]?.address !== address)
        fail(`${chainId}: instance mismatch ${name}`);
    } else if (entry.address !== address) {
      fail(
        `${chainId}: address mismatch ${name}: deployments=${address} manifest=${entry.address}`,
      );
    }
    const block = inst ? entry.instances[inst]?.deploymentBlock : entry.deploymentBlock;
    if (block != null && block < config.deploymentBlock)
      fail(`${chainId}: contract ${name} deployed before chain deploymentBlock`);
  }
  // every implementation address the manifest records for this chain (singleton impl,
  // instance impl, dynamic template) must have a codehash entry in the address-keyed
  // deployments table
  for (const [name, entry] of Object.entries(mc.contracts)) {
    const impls = [];
    if (entry.implementation) impls.push([name, entry.implementation]);
    if (entry.status === 'dynamic' && entry.address) impls.push([name, entry.address]);
    for (const [inst, detail] of Object.entries(entry.instances ?? {})) {
      if (detail.implementation) impls.push([`${name}.${inst}`, detail.implementation]);
    }
    for (const [label, impl] of impls) {
      if (!(impl in config.implementationCodehashes))
        fail(`${chainId}: implementation ${label} → ${impl} missing from implementationCodehashes`);
    }
  }
  // manifest deployed entries must appear in deployments (except undeployed/dynamic)
  for (const [name, entry] of Object.entries(mc.contracts)) {
    if (entry.status !== 'deployed') continue;
    if (entry.instances) {
      for (const inst of Object.keys(entry.instances)) {
        if (!(`${name}.${inst}` in config.contracts))
          fail(`${chainId}: manifest instance missing in deployments: ${name}.${inst}`);
      }
    } else if (!(name in config.contracts)) {
      fail(`${chainId}: manifest contract missing in deployments: ${name}`);
    }
  }
  // implementationCodehashes: keyed by implementation display name (generation-time source =
  // the same address-keyed chain reads as the manifest, see generate-deployment-artifacts.mjs);
  // offline CI re-verifies table presence/shape (schema) — address↔name binding is
  // release-certification territory (on-chain code re-reads), not reconstructible here.
  if (Object.keys(config.implementationCodehashes).length === 0)
    fail(`${chainId}: implementationCodehashes empty`);
}

// ⑤ plaintext key patterns (alchemy v2/infura v3 hex keys) anywhere in the artifacts
for (const file of [
  `contracts/abi/${manifest.abiVersion}/manifest.json`,
  ...chainIds.map((c) => deploymentPath(c)).filter(Boolean),
]) {
  const text = readFileSync(join(REPO, file), 'utf8');
  if (/\/v2\/[0-9a-f]{32}/.test(text) || /\/v3\/[0-9a-f]{32}/.test(text))
    fail(`plaintext API key pattern in ${file}`);
}

// ⑥ subgraph manifests ↔ mapping exports: every `handler:` referenced by any subgraph/*.yaml
// must be exported by some subgraph/src/*.ts mapping — a missing export passes `graph build`
// (per-source wasm dedup) but fatal-errors indexing on the first matching event, freezing the
// subgraph. Generation time enforces this in gen-subgraph-config.mjs; this is the CI twin.
try {
  const subgraphDir = join(REPO, 'subgraph');
  const srcDir = join(subgraphDir, 'src');
  const exported = new Set();
  for (const f of readdirSync(srcDir).filter((f) => f.endsWith('.ts'))) {
    for (const m of readFileSync(join(srcDir, f), 'utf8').matchAll(
      /export function ([A-Za-z0-9_]+)/g,
    ))
      exported.add(m[1]);
  }
  for (const f of readdirSync(subgraphDir).filter((f) => f.endsWith('.yaml'))) {
    const text = readFileSync(join(subgraphDir, f), 'utf8');
    for (const m of text.matchAll(/^\s*handler:\s*([A-Za-z0-9_]+)\s*$/gm))
      if (!exported.has(m[1]))
        fail(`subgraph ${f}: handler ${m[1]} not exported by any src mapping`);
  }
} catch (e) {
  fail(`subgraph handler cross-check could not run: ${e.message}`);
}

// ⑦ subgraph manifests are generated from deployments/*.json: run the documented generator in
// an isolated copy and byte-compare its output. Every data-source startBlock, address, handler
// table and the matchstick `subgraph.yaml` copy are covered by that comparison; a stale
// manifest is what happened when deployments moved on without a regeneration.
try {
  const subgraphDir = join(REPO, 'subgraph');
  const isManifest = (f) => f === 'subgraph.yaml' || /^subgraph\..+\.yaml$/.test(f);
  const present = readdirSync(subgraphDir).filter(isManifest).sort();
  if (present.length === 0 && existsSync(join(REPO, 'deployments'))) {
    fail(
      'subgraph manifests missing: neither subgraph.yaml nor any subgraph.<network>.yaml exists (rerun node scripts/gen-subgraph-config.mjs)',
    );
  }
  if (present.length > 0) {
    const scratch = mkdtempSync(join(tmpdir(), 'subgraph-fresh-'));
    try {
      mkdirSync(join(scratch, 'scripts'), { recursive: true });
      for (const f of [
        'gen-subgraph-config.mjs',
        'check-subgraph-network-mapping.mjs',
        'deployment-schema.mjs',
      ]) {
        copyFileSync(join(REPO, 'scripts', f), join(scratch, 'scripts', f));
      }
      symlinkSync(join(REPO, 'node_modules'), join(scratch, 'node_modules'), 'dir');
      symlinkSync(join(REPO, 'deployments'), join(scratch, 'deployments'), 'dir');
      symlinkSync(join(REPO, 'contracts'), join(scratch, 'contracts'), 'dir');
      mkdirSync(join(scratch, 'subgraph'), { recursive: true });
      symlinkSync(join(REPO, 'subgraph', 'src'), join(scratch, 'subgraph', 'src'), 'dir');
      symlinkSync(join(REPO, 'subgraph', 'abis'), join(scratch, 'subgraph', 'abis'), 'dir');
      const gen = spawnSync(
        process.execPath,
        [join(scratch, 'scripts', 'gen-subgraph-config.mjs')],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000 },
      );
      if (gen.status !== 0) {
        fail(
          `subgraph freshness: gen-subgraph-config.mjs failed: ${(gen.stderr || gen.stdout || gen.error?.message || '').trim()}`,
        );
      } else {
        const generated = readdirSync(join(scratch, 'subgraph')).filter(isManifest).sort();
        for (const f of present) {
          if (!generated.includes(f))
            fail(
              `subgraph/${f} is not emitted by gen-subgraph-config.mjs (delete or update NETWORKS)`,
            );
        }
        for (const f of generated) {
          if (!present.includes(f)) {
            fail(`subgraph/${f} missing (generated by gen-subgraph-config.mjs)`);
            continue;
          }
          if (
            readFileSync(join(subgraphDir, f), 'utf8') !==
            readFileSync(join(scratch, 'subgraph', f), 'utf8')
          ) {
            fail(
              `subgraph/${f} is stale relative to deployments/*.json; rerun node scripts/gen-subgraph-config.mjs`,
            );
          }
        }
      }
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  }
} catch (e) {
  fail(`subgraph freshness check could not run: ${e.message}`);
}

if (problems.length > 0) {
  console.error(`abi/manifest integrity FAIL (${problems.length}):`);
  for (const p of problems) console.error(` - ${p}`);
  process.exit(1);
}
console.log(
  'abi/manifest integrity OK: schema/SHA256/EIP-55/cross-consistency/key scan all passed',
);
