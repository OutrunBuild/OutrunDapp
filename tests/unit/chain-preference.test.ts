// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';

import { readChainPreference, rememberChainPreference } from '../../lib/web3/chain-preference';

afterEach(() => {
  window.localStorage.clear();
});

describe('chain preference', () => {
  it('round-trips a chain from the wallet set', () => {
    rememberChainPreference(84532);
    expect(readChainPreference()).toBe(84532);
  });

  it('never stores a chain outside the wallet set', () => {
    rememberChainPreference(1);
    expect(window.localStorage.getItem('outrun:wallet-chain')).toBeNull();
    expect(readChainPreference()).toBeNull();
  });

  it('ignores malformed stored values', () => {
    window.localStorage.setItem('outrun:wallet-chain', '84532abc');
    expect(readChainPreference()).toBeNull();
  });

  it('reads null when nothing was stored', () => {
    expect(readChainPreference()).toBeNull();
  });
});
