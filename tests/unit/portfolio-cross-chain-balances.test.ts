// Cross-chain balance prefilter: the family row merge (legs join by (kind, symbol), chains
// sorted by chainId, totals re-summed, cross-only rows append after base order) and the raw-leg
// fetch (deployment-keyed token list, unreadable legs drop, transport failure = null — the hook
// treats that as "no legs" and leaves the chain uncached for retry).
import { describe, expect, it } from 'vitest';

import type { WalletAsset } from '@/lib/data/site-data';
import {
  fetchCrossChainLegs,
  mergeAssetRows,
  type CrossChainReader,
} from '../../components/portfolio/cross-chain-balances';

const CHAIN_A = { chainId: 11155111, chainName: 'Ethereum Sepolia' };
const CHAIN_B = { chainId: 84532, chainName: 'Base Sepolia' };
const ACCOUNT = '0xAbC0000000000000000000000000000000000001';

const row = (
  chain: { chainId: number; chainName: string },
  symbol: string,
  kind: 'uasset' | 'credit',
  amount: number,
): WalletAsset => ({
  assetId: `live:${chain.chainId}:${symbol}`,
  symbol,
  kind,
  usdPrice: 1,
  total: amount,
  chains: [{ chainId: chain.chainId, chainName: chain.chainName, amount }],
  bridgeable: true,
});

describe('mergeAssetRows', () => {
  it('joins cross-chain legs into the same family row, chain-sorted with re-summed total', () => {
    const merged = mergeAssetRows(
      [row(CHAIN_A, 'UUSD', 'uasset', 10)],
      [row(CHAIN_B, 'UUSD', 'uasset', 2.5)],
    );
    expect(merged).toHaveLength(1);
    expect(merged[0].total).toBe(12.5);
    expect(merged[0].chains).toEqual([
      { chainId: 84532, chainName: CHAIN_B.chainName, amount: 2.5 },
      { chainId: 11155111, chainName: CHAIN_A.chainName, amount: 10 },
    ]);
    expect(merged[0].assetId).toBe('live:uasset:UUSD');
  });

  it('keeps distinct kinds apart and appends cross-only rows after the base order', () => {
    const base = [row(CHAIN_A, 'UUSD', 'uasset', 10), row(CHAIN_A, 'UETH', 'credit', 0.5)];
    const cross = [row(CHAIN_B, 'UETH', 'uasset', 1), row(CHAIN_B, 'UETH', 'credit', 0.25)];
    const merged = mergeAssetRows(base, cross);
    expect(merged.map((r) => `${r.kind}:${r.symbol}`)).toEqual([
      'uasset:UUSD',
      'credit:UETH',
      'uasset:UETH',
    ]);
    expect(merged[1].total).toBe(0.75);
    expect(merged[1].chains.map((leg) => leg.chainId)).toEqual([84532, 11155111]);
    // untouched base rows keep their identity
    expect(merged[0].assetId).toBe('live:11155111:UUSD');
  });

  it('empty cross legs leave the base rows untouched', () => {
    const base = [row(CHAIN_A, 'UUSD', 'uasset', 10)];
    expect(mergeAssetRows(base, [])).toEqual(base);
  });
});

describe('fetchCrossChainLegs', () => {
  const fullReader = (
    balance: bigint,
  ): { reader: CrossChainReader; seen: Array<{ account: string }> } => {
    const seen: Array<{ account: string }> = [];
    return {
      seen,
      reader: {
        async readErc20Balances(tokens) {
          seen.push(...tokens);
          return tokens.map(() => ({ balance, decimals: 18 }));
        },
      },
    };
  };

  it('reads every deployed uAsset + GenesisCredit token for the account and returns raw legs', async () => {
    const { reader, seen } = fullReader(10n ** 18n);
    const legs = await fetchCrossChainLegs(11155111, ACCOUNT, reader);
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((token) => token.account === ACCOUNT)).toBe(true);
    expect(legs!.length).toBe(seen.length);
    expect(legs!.every((leg) => leg.rawAmount === 10n ** 18n && leg.decimals === 18)).toBe(true);
    expect(legs!.every((leg) => ['UETH', 'UUSD', 'UBNB'].includes(leg.symbol))).toBe(true);
  });

  it('drops unreadable legs (null balance/decimals) instead of fabricating zeros', async () => {
    const reader: CrossChainReader = {
      async readErc20Balances(tokens) {
        return tokens.map((_, index) =>
          index === 0 ? { balance: null, decimals: 18 } : { balance: 5n, decimals: null },
        );
      },
    };
    const legs = await fetchCrossChainLegs(11155111, ACCOUNT, reader);
    expect(legs).toEqual([]);
  });

  it('a transport failure returns null (per-chain isolation, hook leaves the chain uncached)', async () => {
    const reader: CrossChainReader = {
      async readErc20Balances() {
        throw new Error('rate limited');
      },
    };
    await expect(fetchCrossChainLegs(11155111, ACCOUNT, reader)).resolves.toBeNull();
  });

  it('an unknown chain id contributes nothing without touching the reader', async () => {
    const { reader, seen } = fullReader(1n);
    await expect(fetchCrossChainLegs(999999, ACCOUNT, reader)).resolves.toEqual([]);
    expect(seen).toHaveLength(0);
  });
});
