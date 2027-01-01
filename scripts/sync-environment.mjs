#!/usr/bin/env node
// Materialize the active environment manifests (`environments/active/public.ts` + `server.ts`)
// from the committed `environments/<env>/network.json`. `OUTRUN_ENVIRONMENT` is the only
// build-time environment selector; build fails closed without it. `--default-testnet` is
// reserved for local dev/test scripts so the testnet workflow does not need a new variable:
// production/Vercel builds must pass OUTRUN_ENVIRONMENT explicitly.
//
// The generated TS modules are snapshots bundled by Next (client public snapshot, server
// snapshot); both carry the same manifest digest so a runtime identity mismatch fails closed.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  deriveActiveManifests,
  loadEnvironmentSources,
  serializeActiveManifests,
  validateNetworkManifest,
  validateNetworkPublicProjection,
} from './environment-manifest-lib.mjs';

const REPO = fileURLToPath(new URL('..', import.meta.url));

export function resolveTargetEnvironment(argv = process.argv.slice(2), env = process.env) {
  const raw = env.OUTRUN_ENVIRONMENT?.trim();
  if (raw === 'mainnet' || raw === 'testnet') return raw;
  if (raw && raw.length > 0) throw new Error(`invalid OUTRUN_ENVIRONMENT: ${raw}`);
  if (argv.includes('--default-testnet')) return 'testnet';
  throw new Error(
    'OUTRUN_ENVIRONMENT is required (mainnet | testnet); pass --default-testnet only for local dev/test',
  );
}

export function syncEnvironment({
  root = REPO,
  environment,
  envLookup = process.env,
  activeDir = join(root, 'environments', 'active'),
}) {
  if (environment !== 'mainnet' && environment !== 'testnet') {
    throw new Error(`invalid environment: ${String(environment)}`);
  }
  const networkPath = join(root, 'environments', environment, 'network.json');
  if (!existsSync(networkPath)) {
    throw new Error(
      `environments/${environment}/network.json is missing: the ${environment} environment is not commissioned; refusing to build`,
    );
  }
  const network = JSON.parse(readFileSync(networkPath, 'utf8'));
  if (network.environment !== environment) {
    throw new Error(
      `environments/${environment}/network.json declares environment ${String(network.environment)}`,
    );
  }
  // Build-time consistency gate: the committed network manifest must match its topology +
  // deployments sources and project no server fields into the public half.
  const sources = loadEnvironmentSources(root, environment);
  validateNetworkManifest(environment, network, sources);
  validateNetworkPublicProjection(network);
  const active = deriveActiveManifests(network, envLookup);
  const { publicTs, serverTs } = serializeActiveManifests(active);
  mkdirSync(activeDir, { recursive: true });
  for (const [name, content] of [
    ['public.ts', publicTs],
    ['server.ts', serverTs],
  ]) {
    const target = join(activeDir, name);
    const tmp = `${target}.tmp-${process.pid}`;
    writeFileSync(tmp, content);
    renameSync(tmp, target);
  }
  return active;
}

function main() {
  try {
    const environment = resolveTargetEnvironment();
    const active = syncEnvironment({ environment });
    console.log(
      `synced ${environment} environment manifest (${active.publicManifest.chainIds.length} chains, digest ${active.digest.slice(0, 12)})`,
    );
  } catch (error) {
    console.error(
      `sync-environment failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exit(1);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
