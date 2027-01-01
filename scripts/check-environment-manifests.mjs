#!/usr/bin/env node
// Offline environment manifest gate: every commissioned environment (environments/<env>/
// topology.json) must have a fresh, schema-valid environments/<env>/network.json built from
// its topology + deployments/<env>/*.json, with no zero addresses, no cross-environment
// manifests, no unknown capabilities, and every mainnet chain certified writable.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ENVIRONMENTS,
  buildNetworkManifest,
  loadEnvironmentSources,
  validateNetworkPublicProjection,
  validateNetworkManifest,
} from './environment-manifest-lib.mjs';

const REPO = fileURLToPath(new URL('..', import.meta.url));
const problems = [];

function walkJson(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith('.json'))
    .map((name) => ({
      file: join(dir, name),
      data: JSON.parse(readFileSync(join(dir, name), 'utf8')),
    }));
}

// Flat deployments/*.json are no longer a legal layout.
const flatDir = join(REPO, 'deployments');
if (existsSync(flatDir)) {
  for (const entry of readdirSync(flatDir)) {
    if (entry.endsWith('.json'))
      problems.push(`deployments/${entry}: move under deployments/<env>/`);
  }
}

let commissioned = 0;
for (const environment of ENVIRONMENTS) {
  const topologyPath = join(REPO, 'environments', environment, 'topology.json');
  const networkPath = join(REPO, 'environments', environment, 'network.json');
  if (!existsSync(topologyPath)) {
    if (existsSync(networkPath)) {
      problems.push(`environments/${environment}/network.json exists without topology.json`);
    }
    continue;
  }
  commissioned += 1;
  try {
    const sources = loadEnvironmentSources(REPO, environment);
    for (const deployment of sources.deployments) {
      if (deployment.environment !== environment) {
        problems.push(
          `deployments/${environment}/${deployment.chainId}.json declares ${deployment.environment}`,
        );
      }
    }
    if (!existsSync(networkPath)) {
      problems.push(
        `environments/${environment}/network.json is missing; run build-environment-manifest`,
      );
      continue;
    }
    const network = JSON.parse(readFileSync(networkPath, 'utf8'));
    validateNetworkManifest(environment, network, sources);
    buildNetworkManifest(environment, sources.topology, sources.deployments);
    validateNetworkPublicProjection(network);
  } catch (error) {
    problems.push(
      `environments/${environment}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

// Deployment directories without a topology are cross-environment leftovers.
for (const environment of ENVIRONMENTS) {
  const dir = join(REPO, 'deployments', environment);
  if (!existsSync(dir)) continue;
  const files = walkJson(dir);
  if (files.length > 0 && !existsSync(join(REPO, 'environments', environment, 'topology.json'))) {
    problems.push(`deployments/${environment}/ has chain manifests but no environment topology`);
  }
}

if (commissioned === 0) problems.push('no commissioned environment found');

if (problems.length > 0) {
  console.error('environment manifest check FAIL');
  for (const problem of problems) console.error(` - ${problem}`);
  process.exit(1);
}
console.log(`environment manifest check OK (${commissioned} commissioned environment)`);
