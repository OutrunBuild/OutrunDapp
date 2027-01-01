// b40-6: deployments/*.json carry nativeUsdFeed and chains.ts consumes it, but
// chainConfigSchema omitted it, so Zod stripped the field and check-abi-manifest validated
// nothing about it (despite the gate header promising exact EIP-55 for every address in both
// artifact kinds).
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { chainConfigSchema } from '../../../scripts/deployment-schema.mjs';

const ROOT = resolve(fileURLToPath(new URL('../../..', import.meta.url)));

describe('chainConfigSchema nativeUsdFeed coverage', () => {
  const sepolia = JSON.parse(
    readFileSync(join(ROOT, 'deployments', 'testnet', '11155111.json'), 'utf8'),
  );
  const arbitrum = JSON.parse(
    readFileSync(join(ROOT, 'deployments', 'testnet', '421614.json'), 'utf8'),
  );
  const base = JSON.parse(readFileSync(join(ROOT, 'deployments', 'testnet', '84532.json'), 'utf8'));

  it('keeps nativeUsdFeed on chains that declare a feed and accepts its absence on Base', () => {
    expect(sepolia.nativeUsdFeed).toBeTruthy();
    expect(arbitrum.nativeUsdFeed).toBeTruthy();
    const parsedSepolia = chainConfigSchema.parse(sepolia) as Record<string, unknown>;
    expect(parsedSepolia.nativeUsdFeed).toBe(sepolia.nativeUsdFeed);
    const parsedArbitrum = chainConfigSchema.parse(arbitrum) as Record<string, unknown>;
    expect(parsedArbitrum.nativeUsdFeed).toBe(arbitrum.nativeUsdFeed);
    expect(base.nativeUsdFeed).toBeUndefined();
    expect(chainConfigSchema.safeParse(base).success).toBe(true);
  });

  it('rejects malformed, null, non-string or non-EIP-55 nativeUsdFeed values', () => {
    for (const value of [
      'not-an-address',
      '0x123',
      null,
      123,
      sepolia.nativeUsdFeed.toLowerCase(),
    ]) {
      expect(
        chainConfigSchema.safeParse({ ...sepolia, nativeUsdFeed: value }).success,
        JSON.stringify(value),
      ).toBe(false);
    }
  });
});
