#!/usr/bin/env node
// check-server-bundle.mjs — client-bundle leak gate for the server-only data surface.
//
// Next inlines only NEXT_PUBLIC_* vars into the client graph, so a secret VALUE should never
// reach .next/static on its own. What this catches is the structural mistake: a server module
// (DB pool, metrics repository, provider config) accidentally imported into a client component
// pulls its env-var NAMES and connection-string literals into the shipped chunks. Those names
// are the signal that the boundary broke.
//
// Usage: node scripts/check-server-bundle.mjs [staticDir=.next/static]
// Exits 0 when the tree is clean or does not exist yet (an unbuilt checkout), 1 on any marker.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

/** Names/literals that must never appear in shipped client code. */
const FORBIDDEN_MARKERS = [
  'DATABASE_URL',
  'PGPASSWORD',
  'PGDATABASE',
  'postgres://',
  'postgresql://',
  'RECOMPUTE_TOKEN',
  'ALCHEMY_KEY_',
  'INFURA_KEY_',
  'SUBGRAPH_ENDPOINT_',
  // Claim proxy secrets/config stay server-only (lib/airdrop/server.ts reads them).
  'CLAIM_API_URL',
  'CLAIM_API_TOKEN',
  'CLAIM_APP_DOMAIN',
  // R2 object-store credentials stay server-only (lib/storage/r2-logo-store.ts reads them).
  'R2_ACCESS_KEY_ID',
  'R2_SECRET_ACCESS_KEY',
];

/** Bundle text files only: images/fonts are binary and cannot carry an env name meaningfully. */
const TEXT_FILE = /\.(?:js|mjs|cjs|css|json|map|html|txt)$/i;

/** The chain registry ships `deployments/*.json` to client components by design (`getClientChainConfig`),
 *  and those files carry RPC templates such as `https://host/v2/${ALCHEMY_KEY_ARB_SEPOLIA}`. An
 *  unresolved `${...}` placeholder is not a usable value — Next cannot inline a non-NEXT_PUBLIC
 *  var client-side — so the gate strips only the project's own placeholder syntax (an upper-case
 *  env name, same matcher as lib/web3/chains.ts) and matches the remaining resolvable names.
 *  A real leak (`${process.env.ALCHEMY_KEY_...}`, a bare name, a connection string) still matches;
 *  a broader `\$\{[^}]*\}` would erase exactly those expressions. */
const TEMPLATE_PLACEHOLDER = /\$\{([A-Z][A-Z0-9_]*)\}/g;

function* walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(path);
    else if (entry.isFile() && TEXT_FILE.test(entry.name)) yield path;
  }
}

/** Scan one static tree; returns every (file, marker) hit instead of stopping at the first. */
export function scanServerBundle(staticDir = '.next/static') {
  if (!existsSync(staticDir)) return [];
  const issues = [];
  for (const file of walk(staticDir)) {
    const source = readFileSync(file, 'utf8').replace(TEMPLATE_PLACEHOLDER, '');
    for (const marker of FORBIDDEN_MARKERS) {
      if (source.includes(marker)) issues.push({ file, marker });
    }
  }
  return issues;
}

function main() {
  const staticDir = process.argv[2] ?? '.next/static';
  if (!existsSync(staticDir)) {
    console.log(`server bundle check skipped (${staticDir} not built)`);
    return;
  }
  const issues = scanServerBundle(staticDir);
  if (issues.length === 0) {
    console.log(`server bundle check OK (${staticDir})`);
    return;
  }
  console.error(`server bundle check FAIL (${staticDir})`);
  for (const issue of issues) console.error(` - ${issue.file}: ${issue.marker}`);
  process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
