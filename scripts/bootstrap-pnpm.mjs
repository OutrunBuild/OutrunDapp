#!/usr/bin/env node
// Vercel custom Install Command. Node 26 no longer ships Corepack, and pnpm 12 manages
// its own version from package.json's `packageManager` field (it switches to that
// version and records it in pnpm-lock.yaml as packageManagerDependencies). The bootstrap
// therefore only ensures the pinned pnpm is on PATH, then runs the frozen install.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';

const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { stdio: 'inherit', ...opts });

const pinned = (() => {
  if (!existsSync('package.json')) return '12.30.1';
  const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
  const manager = typeof pkg.packageManager === 'string' ? pkg.packageManager : '';
  return manager.startsWith('pnpm@') ? manager.slice('pnpm@'.length) : '12.30.1';
})();

const readPnpm = () => {
  try {
    return execFileSync('pnpm', ['--version'], { encoding: 'utf8' }).trim();
  } catch {
    return '';
  }
};

// --check-only: verify the toolchain + lockfile sync without installing the global toolchain
const checkOnly = process.argv.includes('--check-only');
let pv = readPnpm();
if (pv !== pinned) {
  if (checkOnly) {
    console.error(`pnpm ${pv || 'unavailable'} != ${pinned} (run without --check-only to install)`);
    process.exit(1);
  }
  // Global install of the pinned pnpm. --ignore-scripts keeps lifecycle scripts out of the
  // install; the package's own launcher fetches its native binary on first use, checked
  // against npm's signature.
  run('npm', ['install', '--global', '--ignore-scripts', `pnpm@${pinned}`]);
  pv = readPnpm();
  if (pv !== pinned) {
    console.error(`pnpm ${pv || 'unavailable'} != ${pinned} after install`);
    process.exit(1);
  }
}

// frozen install (requires lockfile; workspaces only)
if (existsSync('pnpm-lock.yaml')) {
  run('pnpm', ['install', '--frozen-lockfile']);
}
console.log(`bootstrap ok: pnpm ${pv}, node ${process.version}`);
