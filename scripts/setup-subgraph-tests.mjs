#!/usr/bin/env node
// Prepares `subgraph/` for matchstick (`pnpm test:subgraph`):
//   1. symlinks the AssemblyScript toolchain + graph-ts that graph-cli itself ships into
//      `subgraph/node_modules` (the matchstick binary resolves imports from the manifest dir's
//      node_modules; the pnpm workspace hoists them, so they must be linked per-package);
//   2. links `matchstick-as` from the root install;
//   3. pre-seeds the matchstick binary cache (the CLI's node-fetch download is throttled to a few
//      KB/s on some networks — curl pulls the same asset in seconds).
// Idempotent: every step skips when its target already exists.
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readdirSync, symlinkSync, statSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const subgraph = join(repo, 'subgraph');
const nodeModules = join(subgraph, 'node_modules');

const cliDir = readdirSync(join(repo, 'node_modules', '.pnpm')).find(
  (entry) =>
    entry.startsWith('@graphprotocol+graph-cli@') &&
    statSync(join(repo, 'node_modules', '.pnpm', entry)).isDirectory(),
);
if (!cliDir) throw new Error('graph-cli not found under node_modules/.pnpm');
// pnpm virtual store: the CLI's direct deps (assemblyscript) are symlinked in the store entry's
// own node_modules — the siblings of the package dir, not inside the package
const cliStoreNodeModules = join(repo, 'node_modules', '.pnpm', cliDir, 'node_modules');
// graph-ts ships as its own store entry (the mappings' import root for matchstick)
const graphTsDir = readdirSync(join(repo, 'node_modules', '.pnpm')).find(
  (entry) =>
    entry.startsWith('@graphprotocol+graph-ts@') &&
    statSync(join(repo, 'node_modules', '.pnpm', entry)).isDirectory(),
);
if (!graphTsDir) throw new Error('graph-ts not found under node_modules/.pnpm');
const graphTsPackage = join(
  repo,
  'node_modules',
  '.pnpm',
  graphTsDir,
  'node_modules',
  '@graphprotocol',
  'graph-ts',
);

function link(target, linkPath) {
  if (existsSync(linkPath)) return;
  mkdirSync(dirname(linkPath), { recursive: true });
  symlinkSync(target, linkPath, 'dir');
  console.log(`linked ${linkPath.replace(repo + sep, '')}`);
}

// 1. toolchain + libs the matchstick compiler resolves from the manifest dir
link(join(cliStoreNodeModules, 'assemblyscript'), join(nodeModules, 'assemblyscript'));
link(graphTsPackage, join(nodeModules, '@graphprotocol', 'graph-ts'));
link(join(repo, 'node_modules', 'matchstick-as'), join(nodeModules, 'matchstick-as'));

// 2. matchstick binary cache (graph-cli's own download path; skipped when already present)
const version = '0.6.0';
const cliPackage = join(
  repo,
  'node_modules',
  '.pnpm',
  cliDir,
  'node_modules',
  '@graphprotocol',
  'graph-cli',
);
const binDir = join(cliPackage, 'dist', 'commands', 'node_modules', '.bin');
const binPath = join(binDir, 'matchstick-binary-linux-22');
if (existsSync(binPath)) {
  console.log('matchstick binary already cached');
} else {
  mkdirSync(binDir, { recursive: true });
  const url = `https://github.com/LimeChain/matchstick/releases/download/${version}/binary-linux-22`;
  console.log(`downloading matchstick ${version} binary...`);
  const result = spawnSync('curl', ['-sL', '-o', binPath, url], { stdio: 'inherit' });
  if (result.status !== 0) throw new Error(`curl download failed for ${url}`);
  chmodSync(binPath, 0o755);
}

// 3. libpq.so.5 (matchstick links the PostgreSQL client; not present on every dev box). Extracted
// under subgraph/node_modules/.libpq and fed to the binary via LD_LIBRARY_PATH by test:subgraph.
const libpqDir = join(nodeModules, '.libpq');
if (!existsSync(join(libpqDir, 'libpq.so.5'))) {
  mkdirSync(libpqDir, { recursive: true });
  console.log('fetching libpq5 (matchstick shared library dependency)...');
  const download = spawnSync('apt-get', ['download', 'libpq5'], {
    cwd: libpqDir,
    stdio: 'inherit',
  });
  if (download.status !== 0) throw new Error('apt-get download libpq5 failed');
  const deb = readdirSync(libpqDir).find((f) => f.endsWith('.deb'));
  if (!deb) throw new Error('libpq5 .deb not found after download');
  // absolute paths: dpkg resolves the archive against its own cwd and a relative arg has been
  // flaky here
  const extract = spawnSync('dpkg', ['-x', join(libpqDir, deb), libpqDir], { stdio: 'inherit' });
  if (extract.status !== 0) throw new Error('dpkg -x failed for libpq5');
}
console.log('subgraph test setup complete');
