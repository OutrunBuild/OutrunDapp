// The sample chain fixture must mirror the wallet chain set, not a hand copy: a copied list can
// drift when a chain leaves the set.
import { describe, expect, it } from 'vitest';

import { WALLET_CHAINS } from '@/lib/web3/wallet-chains';
import { sampleChains } from '../support/verse';

describe('sample chain fixture', () => {
  it('mirrors the wallet chain set id for id, name for name and symbol for symbol', () => {
    expect(sampleChains.map((chain) => chain.chainId)).toEqual(
      WALLET_CHAINS.map((chain) => chain.id),
    );
    expect(sampleChains.map((chain) => chain.name)).toEqual(
      WALLET_CHAINS.map((chain) => chain.name),
    );
    expect(sampleChains.map((chain) => chain.nativeSymbol)).toEqual(
      WALLET_CHAINS.map((chain) => chain.nativeCurrency.symbol),
    );
  });
});
