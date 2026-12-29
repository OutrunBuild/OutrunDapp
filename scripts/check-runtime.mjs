#!/usr/bin/env node
// Root runtime checker: exact Node from .node-version, pnpm 12.30.1 from package.json.
//   --strict           assert the exact Node patch and pnpm pin
//   --require-package  also assert package.json engines and packageManager
// No project deps are installed by this script (see bootstrap-pnpm.mjs).
//
// pnpm 12 reads `packageManager` and switches itself to that pnpm version, so the
// check is on the pnpm that actually runs: its reported version comes from that
// pin. Corepack is not part of the toolchain: Node 26 does not ship it and pnpm
// manages its own version (and records it in pnpm-lock.yaml packageManagerDependencies).
import { readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const args = new Set(process.argv.slice(2));
const strict = args.has('--strict');
const requirePackage = args.has('--require-package');
const problems = [];

const nodeVersion = process.version.slice(1);
const runtimeNote = { mode: strict ? 'strict' : 'local', node: nodeVersion };

if (existsSync('.node-version')) {
  const pinned = readFileSync('.node-version', 'utf8').trim();
  if (strict) {
    if (nodeVersion !== pinned)
      problems.push(`node ${nodeVersion} != pinned ${pinned} (.node-version)`);
  }
} else {
  problems.push('.node-version missing');
}

const pinnedPnpm = (() => {
  if (!existsSync('package.json')) return '12.30.1';
  const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
  const manager = typeof pkg.packageManager === 'string' ? pkg.packageManager : '';
  return manager.startsWith('pnpm@') ? manager.slice('pnpm@'.length) : '12.30.1';
})();

let pnpmV = null;
try {
  pnpmV = execFileSync('pnpm', ['--version'], { encoding: 'utf8' }).trim();
  if (pnpmV !== pinnedPnpm) problems.push(`pnpm ${pnpmV} != ${pinnedPnpm} (packageManager)`);
} catch {
  problems.push(
    `pnpm unavailable (install pnpm@${pinnedPnpm} globally: npm install -g pnpm@${pinnedPnpm})`,
  );
}

if (requirePackage) {
  if (!existsSync('package.json')) problems.push('--require-package set but package.json missing');
  else {
    const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
    const e = pkg.engines || {};
    if (e.node !== '26.x') problems.push(`engines.node ${e.node} != 26.x`);
    if (e.pnpm !== '12.30.1') problems.push(`engines.pnpm ${e.pnpm} != 12.30.1`);
    if (pkg.packageManager !== 'pnpm@12.30.1')
      problems.push(`packageManager ${pkg.packageManager} != pnpm@12.30.1`);
  }
}

console.log(
  JSON.stringify({ ...runtimeNote, pnpm: pnpmV, result: problems.length ? 'FAIL' : 'OK' }, null, 0),
);
if (problems.length) {
  for (const p of problems) console.error(' -', p);
  process.exit(1);
}
