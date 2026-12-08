// The gate scripts share two source-tree walkers; these tests pin the filesystem semantics the
// gates rely on: pruning, symlink following (or not), missing-directory handling, and readdir
// order (callers depend on the first hit, so the walkers must not sort).
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { walkFiles, walkPrunedFiles } from '../../../scripts/source-walk.mjs';

let roots: string[] = [];

function tree(): string {
  const root = mkdtempSync(join(tmpdir(), 'source-walk-'));
  roots.push(root);
  return root;
}

afterEach(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
  roots = [];
});

describe('source-walk', () => {
  it('walkPrunedFiles prunes node_modules and dot dirs, follows directory symlinks, keeps readdir order', () => {
    const root = tree();
    mkdirSync(join(root, 'app', 'sub'), { recursive: true });
    mkdirSync(join(root, 'app', '.hidden'), { recursive: true });
    mkdirSync(join(root, 'app', 'node_modules', 'pkg'), { recursive: true });
    writeFileSync(join(root, 'app', 'b.ts'), '');
    writeFileSync(join(root, 'app', 'sub', 'c.ts'), '');
    writeFileSync(join(root, 'app', '.hidden', 'h.ts'), '');
    writeFileSync(join(root, 'app', 'node_modules', 'pkg', 'n.ts'), '');
    writeFileSync(join(root, 'app', 'skip.css'), '');

    const files = walkPrunedFiles(join(root, 'app'), (name) => name.endsWith('.ts'));
    // Expected order is the walk's own: readdir order, recursing in place, never sorted.
    const expected = readdirSync(join(root, 'app')).flatMap((name) => {
      if (name === 'sub') {
        return readdirSync(join(root, 'app', 'sub')).map((child) =>
          join(root, 'app', 'sub', child),
        );
      }
      return name.endsWith('.ts') ? [join(root, 'app', name)] : [];
    });
    expect(files).toEqual(expected);

    if (process.platform !== 'win32') {
      mkdirSync(join(root, 'real'));
      writeFileSync(join(root, 'real', 'linked.ts'), '');
      symlinkSync(join(root, 'real'), join(root, 'app', 'link'), 'dir');
      // statSync follows the directory symlink, so the linked file is scanned.
      expect(walkPrunedFiles(join(root, 'app'), (name) => name.endsWith('.ts'))).toContain(
        join(root, 'app', 'link', 'linked.ts'),
      );
    }
  });

  it('walkPrunedFiles throws on a missing root so the caller reports it', () => {
    expect(() => walkPrunedFiles(join(tmpdir(), 'source-walk-absent'), () => true)).toThrow();
  });

  it('walkFiles treats a missing directory as an empty tree and does not follow directory symlinks', () => {
    expect(walkFiles(join(tmpdir(), 'source-walk-absent'), () => true)).toEqual([]);
    if (process.platform === 'win32') return;
    const root = tree();
    mkdirSync(join(root, 'components'));
    mkdirSync(join(root, 'real'));
    writeFileSync(join(root, 'real', 'linked.tsx'), '');
    symlinkSync(join(root, 'real'), join(root, 'components', 'link'), 'dir');
    // Dirent.isDirectory() is false for the symlink, and its name does not match the predicate.
    expect(walkFiles(join(root, 'components'), (name) => name.endsWith('.tsx'))).toEqual([]);
  });

  it('walkFiles filters with the caller predicate and keeps readdir order', () => {
    const root = tree();
    mkdirSync(join(root, 'components', 'nested'), { recursive: true });
    writeFileSync(join(root, 'components', 'a.tsx'), '');
    writeFileSync(join(root, 'components', 'a.test.tsx'), '');
    writeFileSync(join(root, 'components', 'nested', 'b.tsx'), '');
    const files = walkFiles(
      join(root, 'components'),
      (name) => name.endsWith('.tsx') && !name.endsWith('.test.tsx'),
    );
    const expected = readdirSync(join(root, 'components')).flatMap((name) => {
      if (name === 'nested') {
        return readdirSync(join(root, 'components', 'nested')).map((child) =>
          join(root, 'components', 'nested', child),
        );
      }
      return name.endsWith('.tsx') && !name.endsWith('.test.tsx')
        ? [join(root, 'components', name)]
        : [];
    });
    expect(files).toEqual(expected);
  });
});
