#!/usr/bin/env node
// check-subgraph-network-mapping.mjs -- the network -> chainId table exists twice by necessity:
// NETWORKS in scripts/gen-subgraph-config.mjs (what every manifest carries as `network:`) and the
// chainId()/chainIdInt() branches in subgraph/src/utils.ts (what the mapping derives every entity
// id "<chainId>-…" and chainId column from at run time). Nothing generates one from the other, so
// a network on one side only is silent: ids fall back to "<network>-…", chainId columns to 0, the
// frontend's "<chainId>-…" lookups miss, and every test stays green (that is how the
// bnb-testnet -> sepolia rename left the hub unmapped until a review caught it). This gate fails
// when the two tables disagree in either direction, or a manifest carries an undeclared network.
// gen-subgraph-config.mjs imports the comparison to refuse writing manifests on a mismatch.
// Inputs resolve from the working directory (as check-subgraph-test-coverage.mjs does), so the
// failure path can be exercised against a throwaway tree.
// Usage: node scripts/check-subgraph-network-mapping.mjs
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { exit } from 'node:process';
import { pathToFileURL } from 'node:url';

const GENERATOR = 'scripts/gen-subgraph-config.mjs';
const MAPPING = 'subgraph/src/utils.ts';
const MANIFEST_RE = /^subgraph[\w.-]*\.yaml$/;

/** [{ key, chainId }] read off the generator's NETWORKS literal; null when any entry lacks one of
 * the two fields (a table this gate cannot read must not read as a smaller one). */
export function readGeneratorNetworks(source) {
  const table = /const NETWORKS = \[([\s\S]*?)\n\];/.exec(source);
  if (table === null) return null;
  // one flat object literal per entry, each field read on its own so key order cannot hide one
  const networks = [...table[1].matchAll(/\{[^{}]*\}/g)].map(([entry]) => ({
    key: /\bkey:\s*'([^']+)'/.exec(entry)?.[1],
    chainId: /\bchainId:\s*'(\d+)'/.exec(entry)?.[1],
  }));
  return networks.length > 0 &&
    networks.every((network) => network.key !== undefined && network.chainId !== undefined)
    ? networks
    : null;
}

/** network -> returned text, for one `if (network == '<name>') return <value>;` chain. */
function readBranches(source, fnName) {
  const body = new RegExp(`export function ${fnName}\\([^)]*\\)[^{]*\\{([\\s\\S]*?)\\n\\}`).exec(
    source,
  );
  if (body === null) return null;
  return new Map(
    [...body[1].matchAll(/network\s*==?\s*'([^']+)'\s*\)\s*return\s+([^;\n]+);/g)].map(
      ([, key, value]) => [key, value.trim()],
    ),
  );
}

/** The given NETWORKS against utils.ts, both directions: a network missing from either
 * chainId() or chainIdInt(), a branch mapping it to another chain id, a branch for a network the
 * table no longer declares. The generator passes its own NETWORKS so a mismatch refuses the write. */
export function networkMappingProblems(repo, networks) {
  const mapping = join(repo, MAPPING);
  if (!existsSync(mapping)) return [`${MAPPING}: file not found`];
  const source = readFileSync(mapping, 'utf8');
  const chainIdFn = readBranches(source, 'chainId');
  const chainIdIntFn = readBranches(source, 'chainIdInt');
  const problems = [];
  if (chainIdFn === null) problems.push(`${MAPPING}: cannot read the chainId() branches`);
  if (chainIdIntFn === null) problems.push(`${MAPPING}: cannot read the chainIdInt() branches`);
  if (chainIdFn === null || chainIdIntFn === null) return problems;

  const declared = new Map(networks.map((network) => [network.key, network.chainId]));
  for (const { key, chainId } of networks) {
    const text = chainIdFn.get(key);
    if (text === undefined) problems.push(`${MAPPING}: no chainId() branch for network "${key}"`);
    else if (text !== `'${chainId}'`)
      problems.push(
        `${MAPPING}: chainId() maps "${key}" to ${text}, NETWORKS declares '${chainId}'`,
      );
    const int = chainIdIntFn.get(key);
    if (int === undefined) problems.push(`${MAPPING}: no chainIdInt() branch for network "${key}"`);
    else if (int !== chainId)
      problems.push(
        `${MAPPING}: chainIdInt() maps "${key}" to ${int}, NETWORKS declares ${chainId}`,
      );
  }
  for (const key of chainIdFn.keys())
    if (!declared.has(key))
      problems.push(`${MAPPING}: chainId() maps "${key}", which NETWORKS does not declare`);
  for (const key of chainIdIntFn.keys())
    if (!declared.has(key))
      problems.push(`${MAPPING}: chainIdInt() maps "${key}", which NETWORKS does not declare`);
  return problems;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const repo = process.cwd();
  const problems = [];
  let networks = null;
  const generator = join(repo, GENERATOR);
  if (!existsSync(generator)) problems.push(`${GENERATOR}: file not found`);
  else {
    networks = readGeneratorNetworks(readFileSync(generator, 'utf8'));
    if (networks === null)
      problems.push(
        `${GENERATOR}: cannot read NETWORKS (every entry needs key: '<name>' and chainId: '<digits>')`,
      );
    else problems.push(...networkMappingProblems(repo, networks));
  }

  const subgraph = join(repo, 'subgraph');
  const manifests = existsSync(subgraph)
    ? readdirSync(subgraph).filter((name) => MANIFEST_RE.test(name))
    : [];
  if (manifests.length === 0) problems.push('no subgraph manifest found under subgraph/');
  if (networks !== null) {
    const declared = new Set(networks.map((network) => network.key));
    for (const manifest of manifests) {
      for (const [, network] of readFileSync(join(subgraph, manifest), 'utf8').matchAll(
        /^\s*network:\s*['"]?([\w.-]+)['"]?\s*(?:#.*)?$/gm,
      )) {
        if (!declared.has(network))
          problems.push(`subgraph/${manifest}: network "${network}" is not declared in NETWORKS`);
      }
    }
  }

  if (problems.length > 0) {
    for (const problem of problems) console.error(problem);
    console.error(
      'subgraph network mapping failed: add the missing branch to chainId() and chainIdInt() in subgraph/src/utils.ts (or drop the stale one), then regenerate the manifests',
    );
    exit(1);
  }
  console.log(
    `subgraph network mapping OK: ${networks.length} networks, ${manifests.length} manifests`,
  );
}
