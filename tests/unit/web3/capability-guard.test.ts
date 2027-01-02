import { describe, expect, it } from 'vitest';
import {
  CapabilityError,
  requireActiveChain,
  requireChainCapability,
  requireEnvironmentCapability,
  requireWritableChain,
} from '../../../lib/web3/capability-guard';
import { activeChainIds, hubChainId } from '../../../lib/web3/environment';

describe('capability guard', () => {
  it('accepts active environment chains and their declared capabilities', () => {
    for (const chainId of activeChainIds()) {
      expect(() => requireActiveChain(chainId)).not.toThrow();
      expect(() => requireWritableChain(chainId)).not.toThrow();
      expect(() => requireChainCapability(chainId, 'read')).not.toThrow();
    }
    expect(() => requireEnvironmentCapability('faucet')).not.toThrow();
    expect(hubChainId()).toBe(11155111);
  });

  it('rejects chains outside the active environment (mainnet ids are not write targets on testnet)', () => {
    for (const chainId of [1, 8453, 56, 999999]) {
      expect(() => requireWritableChain(chainId)).toThrow(CapabilityError);
      expect(() => requireActiveChain(chainId)).toThrow(/active testnet environment/);
    }
  });

  it('rejects a capability the chain does not declare', () => {
    expect(() => requireChainCapability(11155111, 'registration')).toThrow(CapabilityError);
    expect(() => requireEnvironmentCapability('airdrop')).not.toThrow();
  });
});
