#!/usr/bin/env node
// Runs the delivery gate catalog sequentially and stops at the first failure.
//
//   node scripts/run-gates.mjs            daily + delivery
//   node scripts/run-gates.mjs --daily    daily only
//   node scripts/run-gates.mjs --list     print the catalog and exit
//
// Sequential on purpose: `build` rewrites .next, and the architecture gate's bundle
// scan only has teeth after that build, so order is part of the contract.

import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DAILY, DELIVERY, formatCatalog } from './gates.mjs';

const argv = process.argv.slice(2);
if (argv.includes('--list')) {
  console.log(formatCatalog());
  process.exit(0);
}

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const gates = argv.includes('--daily') ? DAILY : [...DAILY, ...DELIVERY];

for (const gate of gates) {
  const started = Date.now();
  console.log(`\n▶ ${gate.id}: ${gate.argv.join(' ')}`);
  try {
    execFileSync(gate.argv[0], gate.argv.slice(1), { cwd: repo, stdio: 'inherit' });
  } catch {
    console.error(
      `\n✗ gate ${gate.id} failed (${gate.argv.join(' ')}) — fix the code, not the gate`,
    );
    process.exit(1);
  }
  console.log(`✓ ${gate.id} (${((Date.now() - started) / 1000).toFixed(1)}s)`);
}

console.log(`\n✓ ${gates.length} gates passed`);
