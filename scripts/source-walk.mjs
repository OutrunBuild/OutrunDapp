// Shared source-tree walkers for the gate scripts. Two traversal policies live here because the
// gates need different filesystem semantics:
// - walkPrunedFiles follows directory symlinks (statSync), prunes node_modules and dot dirs, and
//   throws on a missing root so the caller can report it instead of a silent empty walk.
// - walkFiles uses Dirent entries (no directory-symlink following), treats a missing directory as
//   an empty tree, and prunes nothing. Callers pass their own file predicate.
// Both return paths in readdir order; do not sort, because callers depend on the first-hit order.
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

/**
 * @param {string} dir
 * @param {(name: string) => boolean} isIncluded
 * @returns {string[]}
 */
export function walkPrunedFiles(dir, isIncluded) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    const stats = statSync(path);
    if (stats.isDirectory()) {
      if (name !== 'node_modules' && !name.startsWith('.')) {
        out.push(...walkPrunedFiles(path, isIncluded));
      }
    } else if (isIncluded(name)) out.push(path);
  }
  return out;
}

/**
 * @param {string} dir
 * @param {(name: string) => boolean} isIncluded
 * @returns {string[]}
 */
export function walkFiles(dir, isIncluded) {
  return existsSync(dir)
    ? readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) return walkFiles(path, isIncluded);
        return isIncluded(entry.name) ? [path] : [];
      })
    : [];
}
