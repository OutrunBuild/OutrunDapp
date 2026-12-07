#!/usr/bin/env node
// Reconciliation gate for the pnpm-lock external anchor
// (docs/page-briefs/pnpm-lock.sha256). The writer
// scripts/write-file-hash.mjs only refuses a silent overwrite; this gate
// compares the record with the file it names, so a lockfile change without a
// re-record fails instead of leaving a stale anchor no gate can see. It reads the
// record the way `sha256sum -c` does -- the single line names the file and
// carries its digest -- and pins that name to the one lockfile the anchor
// exists for, so a record retargeted at another file fails loudly instead of
// quietly verifying the wrong file.
// Read-only, node stdlib only.
// Usage: node scripts/check-lock-hash.mjs [--record <path>]
// Exit codes: 0 match, 1 drift or malformed record, 2 unreadable lockfile/record.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const LOCKFILE = 'pnpm-lock.yaml';

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  if (i === -1) return fallback;
  const value = process.argv[i + 1];
  if (!value || value.startsWith('--')) {
    console.error(`missing --${name} <value>`);
    process.exit(2);
  }
  return value;
}

const recordPath = arg('record', 'docs/page-briefs/pnpm-lock.sha256');

function readOrExit(path) {
  try {
    return readFileSync(path);
  } catch (error) {
    console.error(`cannot read ${path}: ${error.code ?? error.message}`);
    process.exit(2);
  }
}

const lines = readOrExit(recordPath)
  .toString('utf8')
  .split('\n')
  .filter((line) => line.trim() !== '');

if (lines.length !== 1) {
  console.error(
    `lock hash record must hold exactly one sha256sum line, found ${lines.length}: ${recordPath}`,
  );
  process.exit(1);
}

const match = lines[0].match(/^([0-9a-f]{64}) {2}(\S.*)$/);
if (!match) {
  console.error(`lock hash record is not a sha256sum line: ${recordPath}`);
  process.exit(1);
}

const [, recorded, recordedPath] = match;
// The record and the lockfile must name the same path string, not merely reach
// the same file: an absolute or `./`-prefixed record only verifies on the
// machine that cut it, so it is rejected here instead of failing in CI.
if (recordedPath !== LOCKFILE) {
  console.error(
    `lock hash record names ${recordedPath}, but this anchor records ${LOCKFILE} -- ` +
      `re-record it with scripts/write-file-hash.mjs --input ${LOCKFILE}`,
  );
  process.exit(1);
}

const actual = createHash('sha256').update(readOrExit(LOCKFILE)).digest('hex');
if (actual !== recorded) {
  console.error(
    `lock hash drift: ${recordPath} records ${recorded}, computed ${actual} for ${LOCKFILE}. ` +
      'The lockfile changed without a re-record -- run scripts/write-file-hash.mjs with --replace ' +
      'after the dependency change is intentional (AGENTS.md §7).',
  );
  process.exit(1);
}

console.log(`lock hash OK: ${actual}  ${LOCKFILE}`);
