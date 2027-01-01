#!/usr/bin/env node
// Runs the delivery gate catalog, parallelizing independent gates while keeping
// `build` -> `architecture` strictly ordered (the client-bundle leak scan only
// has teeth after `build` rewrites `.next`).
//
//   node scripts/run-gates.mjs            daily + delivery
//   node scripts/run-gates.mjs --daily    daily only
//   node scripts/run-gates.mjs --list     print the catalog and exit

import { spawn } from 'node:child_process';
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

function runGate(gate) {
  const started = Date.now();
  return new Promise((resolve) => {
    const child = spawn(gate.argv[0], gate.argv.slice(1), {
      cwd: repo,
      env: { ...process.env, OUTRUN_ENVIRONMENT: process.env.OUTRUN_ENVIRONMENT ?? 'testnet' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.on('data', (chunk) => {
      output += chunk;
    });
    child.stderr.on('data', (chunk) => {
      output += chunk;
    });
    child.on('error', (err) => {
      resolve({ gate, code: 1, output: `${output}\n${err.message}`, ms: Date.now() - started });
    });
    child.on('close', (code) => {
      resolve({ gate, code: code ?? 1, output, ms: Date.now() - started });
    });
  });
}

// `build` writes `.next` and `architecture` scans `.next/static`, so run that pair
// sequentially as one lane while every independent gate runs concurrently.
const buildGate = gates.find((g) => g.id === 'build');
const archGate = gates.find((g) => g.id === 'architecture');
const independent = gates.filter((g) => g.id !== 'build' && g.id !== 'architecture');

const lanes = independent.map((g) => () => runGate(g).then((r) => [r]));
if (buildGate || archGate) {
  lanes.push(async () => {
    const results = [];
    if (buildGate) {
      const b = await runGate(buildGate);
      results.push(b);
      if (b.code !== 0) return results;
    }
    if (archGate) results.push(await runGate(archGate));
    return results;
  });
}

const startedAll = Date.now();
const settled = (await Promise.all(lanes.map((fn) => fn()))).flat();
const failed = settled.filter((r) => r.code !== 0);

for (const r of settled) {
  const sec = (r.ms / 1000).toFixed(1);
  if (r.code === 0) {
    console.log(`✓ ${r.gate.id} (${sec}s)`);
  } else {
    console.error(
      `\n✗ gate ${r.gate.id} failed (${r.gate.argv.join(' ')}) — fix the code, not the gate`,
    );
    if (r.output.trim()) console.error(r.output.trim());
  }
}

if (failed.length > 0) {
  process.exit(1);
}

console.log(`\n✓ ${gates.length} gates passed (${((Date.now() - startedAll) / 1000).toFixed(1)}s)`);
