#!/usr/bin/env node
// export-outstake-constants.mjs — record the OutStake constants this repo mirrors from source.
//
//   node scripts/export-outstake-constants.mjs [--source <OutStake checkout>]
//
// The checkout defaults to $OUTSTAKE_DIR, then to the sibling `../OutStake`. `DUTY_CAP` is a
// private constant with no getter and no ABI entry, so the source text is its only authoritative
// copy; this writes the value to `contracts/constants/outstake.json` together with the revision it
// came from. `tests/unit/portfolio-cdp-redeem-shape.test.ts` compares the frontend mirror against
// that file, so the alarm runs on every machine and in CI without a second checkout.
//
// The record has to come from the revision the ABI release pins: the mirror is validated against
// that same revision, so a value taken from any other checkout would make this script report
// success and the test fail a moment later. Validated here, before anything is written.
//
// Fail-closed: absent checkout, uncommitted edits to the source file, no match, an ambiguous
// match, or a checkout that is not the pinned revision aborts without writing (a stale value
// recorded under a moved commit is worse than none).

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { CURRENT_ABI_VERSION } from './deployment-schema.mjs';

const SOURCE_REL = 'src/position/OutrunStakingPositionUpgradeable.sol';
const TARGET_REL = '../contracts/constants/outstake.json';

const args = process.argv.slice(2);
let sourceArg;
for (let i = 0; i < args.length; i += 2) {
  if (args[i] !== '--source') throw new Error(`unexpected argument: ${args[i]}`);
  sourceArg = args[i + 1];
  if (!sourceArg) throw new Error('--source needs a path');
}

const root = fileURLToPath(new URL('.', import.meta.url));
const checkout = resolve(sourceArg ?? process.env.OUTSTAKE_DIR ?? join(root, '../..', 'OutStake'));
const sourceFile = join(checkout, SOURCE_REL);
if (!existsSync(sourceFile)) {
  throw new Error(
    `OutStake source not found: ${sourceFile} (pass --source or set OUTSTAKE_DIR to the checkout)`,
  );
}

const git = (...argv) =>
  execFileSync('git', ['-C', checkout, ...argv], { encoding: 'utf8' }).trim();
const commit = git('rev-parse', 'HEAD');
if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error(`unexpected HEAD for ${checkout}: ${commit}`);
// A value read from a dirty worktree is not the value at `commit`, so the record would lie about
// its provenance.
const dirty = git('status', '--porcelain', '--', SOURCE_REL);
if (dirty) throw new Error(`${checkout} has uncommitted edits to ${SOURCE_REL}:\n${dirty}`);

// Anchored on the `constant` keyword so a commented-out assignment cannot stand in for the real
// declaration; the single-match requirement covers the rest.
const matches = [
  ...readFileSync(sourceFile, 'utf8').matchAll(/\bconstant\s+DUTY_CAP\s*=\s*(\d+)\s*;/g),
];
if (matches.length !== 1) {
  throw new Error(
    `expected exactly one DUTY_CAP assignment in ${sourceFile}, found ${matches.length}`,
  );
}

const releaseManifest = JSON.parse(
  readFileSync(resolve(root, `../contracts/abi/${CURRENT_ABI_VERSION}/manifest.json`), 'utf8'),
);
if (commit !== releaseManifest.outstakeCommit) {
  throw new Error(
    `${checkout} is at ${commit}, but the ${CURRENT_ABI_VERSION} release pins ` +
      `${releaseManifest.outstakeCommit}; run the ABI release round for this revision first, ` +
      'then record the constants',
  );
}

const record = { source: SOURCE_REL, outstakeCommit: commit, dutyCap: matches[0][1] };
const target = resolve(root, TARGET_REL);
mkdirSync(join(target, '..'), { recursive: true });
writeFileSync(target, `${JSON.stringify(record, null, 2)}\n`);
console.log(`wrote ${target}`);
console.log(`  dutyCap ${record.dutyCap} from ${SOURCE_REL} @ ${commit}`);
