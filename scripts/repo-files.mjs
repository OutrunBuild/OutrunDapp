// Shared git file listing for the repository gates: tracked files plus untracked ones that are
// not ignored, so a file is checked the moment it lands, before it is staged.
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * @param {string} [pathspec]
 * @returns {string[]}
 */
export function listGitRepoFiles(pathspec) {
  const args = ['ls-files', '-z', '--cached', '--others', '--exclude-standard'];
  if (pathspec) args.push('--', pathspec);
  const out = execFileSync('git', args, { cwd: REPO_ROOT, encoding: 'utf8' });
  return [...new Set(out.split('\0').filter(Boolean))];
}
