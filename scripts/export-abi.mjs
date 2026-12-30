#!/usr/bin/env node
// export-abi.mjs — extract plain ABI arrays from a frozen Foundry build output.
//
// Usage:
//   node scripts/export-abi.mjs --src <forge-out-dir> --list <abi-list.json> --repo <memeverse|outstake|kernel>
//
// - Walks --src for artifact JSONs (compatible with Foundry's per-source
//   `out/<dir>/<Contract>.json` layout and the flat `out/<Contract>.json` layout), takes the
//   top-level `abi` array.
// - Filters by the --repo key of the list file; names not in the list are skipped.
// - A listed name with no artifact fails the run (no silent misses).
// - Writes `contracts/abi/<abiVersion>/<Name>.json` (content = JSON.stringify(abi, null, 2) + "\n").
//   The layout is flat and name-keyed, matching manifest generation and check-abi-manifest; a name
//   assigned to two repos in the list file is rejected. A rerun whose bytes match the existing
//   file is an idempotent no-op; a differing rerun fails closed (release directories are
//   immutable, see docs/architecture.md §8).
// - Prints one `sha256 <hash>  <path>` line per file (consumed by manifest generation).
// - `--version <abiVersion>` selects the release directory to write (registered releases are
//   `ABI_VERSIONS` in `./deployment-schema.mjs`); `<abiVersion>` above resolves to that argument,
//   else to `CURRENT_ABI_VERSION`. An unregistered version is rejected before any directory is
//   created.

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ABI_VERSIONS, CURRENT_ABI_VERSION } from './deployment-schema.mjs';

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i];
    if (!key.startsWith('--')) throw new Error(`unexpected argument: ${key}`);
    const value = argv[i + 1];
    if (value === undefined || value.startsWith('--')) {
      throw new Error(`missing value for ${key}`);
    }
    args[key.slice(2)] = value;
  }
  for (const required of ['src', 'list', 'repo']) {
    if (!args[required]) throw new Error(`missing --${required}`);
  }
  return args;
}

function walkJsonFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir).sort()) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      out.push(...walkJsonFiles(full));
    } else if (entry.endsWith('.json')) {
      out.push(full);
    }
  }
  return out;
}

const { src, list, repo, version } = parseArgs(process.argv.slice(2));
const abiVersion = version ?? CURRENT_ABI_VERSION;
if (!ABI_VERSIONS.includes(abiVersion)) {
  throw new Error(
    `unknown ABI version "${abiVersion}"; registered versions: ${ABI_VERSIONS.join(', ')}`,
  );
}
const listData = JSON.parse(readFileSync(list, 'utf8'));
const names = listData[repo];
if (!Array.isArray(names) || names.length === 0) {
  throw new Error(`list file has no array for repo "${repo}"`);
}
// The flat release layout keys every file by contract name, so two repos cannot own the same name.
const ownerByName = new Map();
for (const [key, values] of Object.entries(listData)) {
  if (!Array.isArray(values)) continue;
  for (const name of values) {
    const owner = ownerByName.get(name);
    if (owner !== undefined && owner !== key) {
      throw new Error(
        `shared contract name "${name}" across repos "${owner}" and "${key}" cannot be represented in the flat ABI layout`,
      );
    }
    ownerByName.set(name, key);
  }
}

const srcDir = resolve(src);
if (!existsSync(srcDir)) throw new Error(`--src not found: ${srcDir}`);
const wanted = new Map(names.map((name) => [name, null]));

for (const file of walkJsonFiles(srcDir)) {
  const base = file.slice(0, -5).split('/').pop();
  if (!wanted.has(base)) continue;
  let artifact;
  try {
    artifact = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    continue; // non-JSON payload despite extension; forge writes some ancillary files
  }
  if (!Array.isArray(artifact.abi)) continue;
  if (wanted.get(base) === null) {
    wanted.set(base, { abi: artifact.abi, file });
  } else {
    // Same contract name from multiple source files: traversal is sorted, so the kept file is
    // deterministic; conflicting ABIs fail closed instead of silently picking one machine's order.
    const kept = wanted.get(base);
    if (JSON.stringify(kept.abi) !== JSON.stringify(artifact.abi)) {
      throw new Error(`conflicting duplicate artifacts for ${base}: ${kept.file} vs ${file}`);
    }
    process.stderr.write(
      `warning: duplicate artifact for ${base}; keeping ${kept.file}, skipping ${file}\n`,
    );
  }
}

const missing = [...wanted.entries()].filter(([, v]) => v === null).map(([k]) => k);
if (missing.length > 0) {
  throw new Error(`artifacts not found under ${srcDir}: ${missing.join(', ')}`);
}

const outRoot = resolve(
  fileURLToPath(new URL('.', import.meta.url)),
  `../contracts/abi/${abiVersion}`,
);

const outputs = [...wanted].map(([name, { abi }]) => {
  const target = join(outRoot, `${name}.json`);
  const content = JSON.stringify(abi, null, 2) + '\n';
  const hash = createHash('sha256').update(content).digest('hex');
  const exists = existsSync(target);
  if (exists && readFileSync(target, 'utf8') !== content) {
    throw new Error(
      `release directory is immutable: ${relative(process.cwd(), target)} already exists with ` +
        'different content; open a new ABI version instead of overwriting it',
    );
  }
  return { target, content, hash, needsWrite: !exists };
});

mkdirSync(outRoot, { recursive: true });
for (const { target, content, hash, needsWrite } of outputs) {
  if (needsWrite) writeFileSync(target, content);
  console.log(`sha256 ${hash}  ${relative(process.cwd(), target)}`);
}
