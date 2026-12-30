#!/usr/bin/env node
// Commit message gate: `type(scope): summary`.
//
//   node scripts/check-commit-message.mjs --file .git/COMMIT_EDITMSG
//   node scripts/check-commit-message.mjs --message "fix(verse): ..."
//   node scripts/check-commit-message.mjs --last     (the delivery gate: HEAD's subject)
//
// The allowed types are the prefixes the history already uses; a new top-level word is a
// new taxonomy and belongs in this list, not in prose. Merge/revert/fixup/squash commits
// and the comment body after the subject are exempt.
//
// --list prints the accepted types (the machine source for the convention).

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

export const TYPES = [
  'verse',
  'web3',
  'data',
  'pages',
  'design',
  'chore',
  'docs',
  'fix',
  'feat',
  'refactor',
  'test',
  'style',
  'deployments',
];

const SUBJECT = /^([a-z][a-z0-9]*)\(([a-z0-9-]+)\): (\S.*)$/;
const EXEMPT = /^(Merge |Revert "|fixup! |squash! |amend! )/;

export function check(message) {
  const subject = message.split('\n')[0].trim();
  if (!subject) return ['empty commit message'];
  if (EXEMPT.test(subject)) return [];
  const match = SUBJECT.exec(subject);
  if (!match) {
    return [`"${subject}" is not type(scope): summary`];
  }
  const [, type, scope, summary] = match;
  const fails = [];
  if (!TYPES.includes(type)) {
    fails.push(`type "${type}" is not one of: ${TYPES.join(', ')}`);
  }
  if (scope.length < 2) fails.push(`scope "${scope}" is too short to name a domain or page`);
  if (summary.length < 3) fails.push('summary is empty');
  if (summary.endsWith('.')) fails.push('summary ends with a period — the subject is a title');
  return fails;
}

const args = process.argv.slice(2);
if (args.includes('--list')) {
  console.log(TYPES.join('\n'));
  process.exit(0);
}

const fileIndex = args.indexOf('--file');
const messageIndex = args.indexOf('--message');
const last = args.includes('--last');
const message = last
  ? execFileSync('git', ['log', '-1', '--format=%s'], { encoding: 'utf8' })
  : messageIndex >= 0
    ? args[messageIndex + 1]
    : fileIndex >= 0
      ? readFileSync(args[fileIndex + 1], 'utf8')
      : '';

const failures = check(message);
if (failures.length) {
  console.error(`commit-msg: ${failures.join('; ')}`);
  console.error(`commit-msg: expected type(scope): summary, types: ${TYPES.join(' ')}`);
  process.exit(1);
}
