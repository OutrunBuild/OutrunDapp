import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const repo = join(__dirname, '..', '..', '..');

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return walk(path);
    return /\.(ts|tsx)$/.test(entry.name) ? [path] : [];
  });
}

describe('environment single-source contract', () => {
  const files = [
    ...walk(join(repo, 'app')),
    ...walk(join(repo, 'lib')),
    ...walk(join(repo, 'components')),
  ];
  const production = files
    .filter((file) => !file.endsWith('manifest-types.ts'))
    .map((file) => ({ file: file.slice(repo.length + 1), text: readFileSync(file, 'utf8') }));

  it('has no hand-written chain-set constants outside the manifest pipeline', () => {
    for (const { file, text } of production) {
      expect(text, `${file} references a removed chain-set constant`).not.toMatch(
        /\b(?:TESTNET_CHAIN_IDS|MAINNET_CHAIN_IDS|REGISTRATION_HUB_CHAIN_ID)\b/,
      );
    }
  });

  it('has no runtime env branches in application code', () => {
    for (const { file, text } of production) {
      expect(text, `${file} branches on chain environment`).not.toMatch(
        /\.env\s*===\s*['"](?:testnet|mainnet)['"]/,
      );
    }
  });

  it('never imports the server-only chain resolver from components', () => {
    for (const file of walk(join(repo, 'components'))) {
      const text = readFileSync(file, 'utf8');
      expect(text, `${file.slice(repo.length + 1)} imports chains.server`).not.toContain(
        'lib/web3/chains.server',
      );
    }
  });
});
