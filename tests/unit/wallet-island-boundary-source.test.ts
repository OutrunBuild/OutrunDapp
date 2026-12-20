// The wallet SDK boundary is an import boundary: the public shell (providers, account
// context, wallet control, loader entry) must not statically import Privy or wagmi, and
// the island leaf/provider config must be reachable only through the dynamic import in
// wallet-island-loader.ts. Without this, a stray value import drags the SDK back into the
// initial client chunk and runs it before first paint.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = join(fileURLToPath(new URL('../..', import.meta.url)));
const read = (file: string) => readFileSync(join(root, file), 'utf8');

const PUBLIC_SHELL_FILES = [
  'app/layout.tsx',
  'components/global/web3-providers.tsx',
  'components/global/account-center-provider.tsx',
  'components/global/use-account-center.ts',
  'components/global/use-privy-wallet.ts',
  'components/global/wallet-control.tsx',
  'components/global/wallet-control-slot.ts',
  'components/global/wallet-selector-state.ts',
  'components/global/wallet-island-boundary.tsx',
  'components/global/wallet-island-loader.ts',
  'components/global/account-placeholder.tsx',
  'lib/web3/active-provider.ts',
];

function valueSdkImports(source: string): string[] {
  const hits: string[] = [];
  for (const rawLine of source.split('\n')) {
    const line = rawLine.trim();
    if (line.startsWith('import type ') || line.startsWith('export type ')) continue;
    if (/(?:^|\bimport\b)[^;]*from\s+['"](?:@privy-io\/|wagmi(?:\/|['"]))/.test(line)) {
      hits.push(line);
    }
    if (/\bimport\(\s*['"]@privy-io\//.test(line)) hits.push(line);
  }
  return hits;
}

describe('wallet island static import boundary', () => {
  it('keeps Privy/wagmi value imports out of the public shell', () => {
    for (const file of PUBLIC_SHELL_FILES) {
      expect(valueSdkImports(read(file)), `${file} statically imports wallet SDK`).toEqual([]);
    }
  });

  it('reaches the island leaf only through the dynamic loader import', () => {
    const loader = read('components/global/wallet-island-loader.ts');
    expect(loader).toMatch(/import\(\s*['"]\.\/web3-wallet-island['"]\s*\)/);
    for (const file of PUBLIC_SHELL_FILES) {
      expect(read(file), `${file} statically imports the island`).not.toMatch(
        /from\s+['"](?:\.\/)?web3-wallet-island['"]/,
      );
      expect(read(file), `${file} statically imports the provider config`).not.toMatch(
        /from\s+['"](?:\.\/|@\/lib\/web3\/)wallet-provider-config['"]/,
      );
    }
  });

  it('keeps the provider config factory inside the island chunk', () => {
    expect(read('lib/web3/wallet-provider-config.ts')).toContain("from '@privy-io/wagmi'");
    expect(read('components/global/web3-wallet-island.tsx')).toContain(
      "from '@/lib/web3/wallet-provider-config'",
    );
  });
});
