import { describe, expect, it } from 'vitest';

import { TESTNET_CHAIN_IDS } from '../../lib/web3/chains';
import { browserReadChainIds, getBrowserReadClient } from '../../lib/web3/browser-rpc';

// Decision-log 2026-10-31: the browser read-channel table carries exactly the deployed
// testnet chains — a mainnet row may only land with the deployment certification round.
describe('browser RPC endpoint table', () => {
  it('carries exactly the deployed testnet chains', () => {
    expect([...browserReadChainIds()].sort((a, b) => a - b)).toEqual(
      [...TESTNET_CHAIN_IDS].sort((a, b) => a - b),
    );
  });

  it('returns null outside the table (fail-closed; undeployed mainnet)', () => {
    expect(getBrowserReadClient(1)).toBeNull();
    expect(getBrowserReadClient(8453)).toBeNull();
    expect(getBrowserReadClient(999)).toBeNull();
  });

  it('caches one client per chain', () => {
    expect(getBrowserReadClient(97)).toBe(getBrowserReadClient(97));
  });
});
