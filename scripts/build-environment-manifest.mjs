#!/usr/bin/env node
// Build environments/<env>/network.json from environments/<env>/topology.json +
// deployments/<env>/*.json. Run after the deployment artifact generator; never hand-edit
// network.json.
import { writeFileSync } from 'node:fs';
import { format, resolveConfig } from 'prettier';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildNetworkManifest, loadEnvironmentSources } from './environment-manifest-lib.mjs';

const REPO = fileURLToPath(new URL('..', import.meta.url));

async function main() {
  const args = process.argv.slice(2);
  const index = args.indexOf('--environment');
  const environment = index >= 0 ? args[index + 1] : process.env.OUTRUN_ENVIRONMENT;
  if (environment !== 'mainnet' && environment !== 'testnet') {
    throw new Error('pass --environment mainnet|testnet (or set OUTRUN_ENVIRONMENT)');
  }
  const sources = loadEnvironmentSources(REPO, environment);
  const network = buildNetworkManifest(environment, sources.topology, sources.deployments);
  const target = join(REPO, 'environments', environment, 'network.json');
  writeFileSync(
    target,
    await format(JSON.stringify(network), { ...(await resolveConfig(target)), parser: 'json' }),
  );
  console.log(`wrote environments/${environment}/network.json (${network.chainIds.length} chains)`);
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
