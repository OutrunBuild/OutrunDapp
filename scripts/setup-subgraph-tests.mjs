#!/usr/bin/env node
// Prepares `subgraph/` for matchstick (`pnpm test:subgraph`):
//   1. symlinks the AssemblyScript toolchain + graph-ts that graph-cli itself ships into
//      `subgraph/node_modules` (the matchstick binary resolves imports from the manifest dir's
//      node_modules; the pnpm workspace hoists them, so they must be linked per-package);
//   2. links `matchstick-as` from the root install;
//   3. pre-seeds the matchstick binary cache (the CLI's node-fetch download is throttled to a few
//      KB/s on some networks — curl pulls the same asset in seconds).
// Idempotent: every step skips when its target already exists.
// Codegen is the npm script's job, not this file's: it runs `graph codegen` for the hub manifest
// and again for subgraph.base-sepolia.yaml, because subgraph/generated/ is git-ignored and
// outstake-base.ts imports a wrapper only the Base-Sepolia manifest emits.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  lstatSync,
  readFileSync,
  rmSync,
  symlinkSync,
  statSync,
  unlinkSync,
} from 'node:fs';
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
  // A dangling symlink (target moved when the pnpm store entry rehashed after a dependency
  // upgrade) still occupies the path: existsSync follows the link and answers false, then
  // symlinkSync throws EEXIST. Remove the stale link entry before relinking.
  try {
    lstatSync(linkPath);
    unlinkSync(linkPath);
  } catch {
    // no entry at linkPath
  }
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
// The release ships no digest or checksum file and graph-cli runs whatever sits at binPath
// unverified, so the asset is pinned here: a replaced upstream file, a tampered download or a
// truncated cache fails loudly instead of executing on every machine that runs test:subgraph.
// graph-cli names the cache after the platform only, never the version: bump `version` here and
// `graph test -v` in package.json together, then re-pin. Both the cached and the fresh copy are
// checked, before chmod.
const binarySha256 = 'e11131536716f2a6daaa242beb7c3f89784017ba2a73128fcf80027296e80c85';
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
  const result = spawnSync('curl', ['-fsSL', '-o', binPath, url], { stdio: 'inherit' });
  if (result.status !== 0) {
    rmSync(binPath, { force: true });
    throw new Error(`curl download failed for ${url}`);
  }
}
const actualSha256 = createHash('sha256').update(readFileSync(binPath)).digest('hex');
if (actualSha256 !== binarySha256) {
  rmSync(binPath, { force: true });
  throw new Error(
    `matchstick ${version} binary failed the sha256 check (expected ${binarySha256}, got ${actualSha256}); run again to re-download`,
  );
}
chmodSync(binPath, 0o755);

// 3. libpq.so.5 (matchstick links the PostgreSQL client; not present on every dev box). Skip when
// the host already ships libpq.so.5; otherwise extract under subgraph/node_modules/.libpq and feed
// it to the binary via LD_LIBRARY_PATH in test:subgraph.
function hasSystemLibpq() {
  if (
    existsSync('/usr/lib/x86_64-linux-gnu/libpq.so.5') ||
    existsSync('/lib/x86_64-linux-gnu/libpq.so.5')
  ) {
    return true;
  }
  const ldconfig = spawnSync('ldconfig', ['-p'], { encoding: 'utf8' });
  return ldconfig.status === 0 && /\blibpq\.so\.5\b/.test(ldconfig.stdout ?? '');
}

const libpqDir = join(nodeModules, '.libpq');
// The archive unpacks into usr/lib/<arch>/ and test:subgraph puts that directory on LD_LIBRARY_PATH,
// so the unpacked library — not the archive — is what makes this step skip on a later run.
const libpqPath = join(libpqDir, 'usr', 'lib', 'x86_64-linux-gnu', 'libpq.so.5');
if (!hasSystemLibpq() && !existsSync(libpqPath)) {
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
