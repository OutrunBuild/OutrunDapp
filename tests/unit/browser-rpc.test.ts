import { describe, expect, it } from 'vitest';

import { TESTNET_CHAIN_IDS } from '../../lib/web3/chains';
import {
  browserReadChainIds,
  browserRpcOrigins,
  browserRpcUrls,
  getBrowserReadClient,
} from '../../lib/web3/browser-rpc';

// Decision-log 2026-10-31: the browser read-channel table carries exactly the deployed
// testnet chains — a mainnet row may only land with the deployment certification round.
describe('browser RPC endpoint table', () => {
  it('carries exactly the deployed testnet chains', () => {
    expect([...browserReadChainIds()].sort((a, b) => a - b)).toEqual(
      [...TESTNET_CHAIN_IDS].sort((a, b) => a - b),
    );
  });

  it("names one chain's endpoints in failover order and nothing outside the table", () => {
    const origins = browserRpcOrigins();
    for (const chainId of TESTNET_CHAIN_IDS) {
      const urls = browserRpcUrls(chainId);
      expect(urls.length).toBeGreaterThan(0);
      expect(urls.every((url) => origins.includes(new URL(url).origin))).toBe(true);
    }
    expect(browserRpcUrls(1)).toEqual([]);
    expect(browserRpcUrls(999)).toEqual([]);
  });

  it('returns null outside the table (fail-closed; undeployed mainnet)', () => {
    expect(getBrowserReadClient(1)).toBeNull();
    expect(getBrowserReadClient(8453)).toBeNull();
    expect(getBrowserReadClient(999)).toBeNull();
  });

  it('caches one client per chain', () => {
    // non-null precondition: toBe on two nulls would pass vacuously and hide a
    // deployment-resolution regression (the only guard for it in this file)
    expect(getBrowserReadClient(11155111)).not.toBeNull();
    expect(getBrowserReadClient(11155111)).toBe(getBrowserReadClient(11155111));
  });
});
