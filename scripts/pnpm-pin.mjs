// Single source of truth for the pnpm pin: package.json's `packageManager` field.
// Both bootstrap-pnpm.mjs and check-runtime.mjs read the pin through this helper,
// and both fail loud on an absent or malformed pin instead of falling back to a
// stale literal.
import { existsSync, readFileSync } from 'node:fs';

export function readPinnedPnpm() {
  if (!existsSync('package.json')) {
    throw new Error('package.json missing — cannot resolve the pinned pnpm version');
  }
  let pkg;
  try {
    pkg = JSON.parse(readFileSync('package.json', 'utf8'));
  } catch (error) {
    throw new Error(`package.json unparseable — cannot resolve the pinned pnpm version: ${error}`);
  }
  const manager = typeof pkg.packageManager === 'string' ? pkg.packageManager : '';
  if (!manager.startsWith('pnpm@') || manager.length === 'pnpm@'.length) {
    throw new Error(
      `package.json packageManager ${JSON.stringify(pkg.packageManager)} is not a pnpm@<version> pin`,
    );
  }
  return manager.slice('pnpm@'.length);
}
