import { describe, expect, it } from 'vitest';

import { chainNameOf } from '@/lib/data/onchain-source';

// Nothing provisioned, as in a bare unit run: a deployed chain's RPC templates do not resolve.
const NO_ENV = {};
// Just enough for the Ethereum Sepolia deployment's RPC templates to resolve.
const SEPOLIA_ENV = { ALCHEMY_KEY_ETHEREUM_SEPOLIA: 'key', INFURA_KEY_ETHEREUM_SEPOLIA: 'key' };

// A chain that does not resolve has no product name. The id itself is shown — never a retired
// chain's name, which is what every unresolved id used to read as.
describe('chainNameOf', () => {
  it('returns the registered display name for a chain that resolves', () => {
    // An undeployed mainnet carries its name in the registry itself: no endpoint is needed.
    expect(chainNameOf(1, NO_ENV)).toBe('Ethereum');
    expect(chainNameOf(11155111, SEPOLIA_ENV)).toBe('Ethereum Sepolia');
  });

  it('falls back to the id for a chain that does not resolve', () => {
    // A retired chain, a stray id, and a deployed chain whose endpoints are unprovisioned.
    expect(chainNameOf(97, NO_ENV)).toBe('97');
    expect(chainNameOf(999_999, NO_ENV)).toBe('999999');
    expect(chainNameOf(11155111, NO_ENV)).toBe('11155111');
  });
});
