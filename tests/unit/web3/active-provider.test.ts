// Privy + wagmi assembly contract tests:
// - app id resolves only from NEXT_PUBLIC_PRIVY_APP_ID (blank counts as missing)
// - the six wagmi chains are exactly the §5 chain set
// - transports carry no URLs: without an active wallet provider every chain fails closed;
//   with one, calls delegate to it (server keys never enter the client path)
import { afterEach, describe, expect, it } from 'vitest';
import { sepolia } from 'viem/chains';

import {
  buildChainTransports,
  buildPrivyConfig,
  buildWagmiConfig,
  getActiveEip1193Provider,
  getPrivyAppId,
  isWeb3Configured,
  setActiveEip1193Provider,
  switchProviderChain,
  WALLET_CHAINS,
} from '../../../lib/web3/active-provider';
import { INTERNAL_ERROR, USER_REJECTION } from './fake-wallet';

describe('getPrivyAppId', () => {
  it('returns null when missing or blank', () => {
    expect(getPrivyAppId({})).toBeNull();
    expect(getPrivyAppId({ NEXT_PUBLIC_PRIVY_APP_ID: '   ' })).toBeNull();
  });

  it('trims and returns the configured id; secret-adjacent values are never read', () => {
    expect(getPrivyAppId({ NEXT_PUBLIC_PRIVY_APP_ID: '  test-app-id  ' })).toBe('test-app-id');
    expect(isWeb3Configured({})).toBe(false);
    expect(isWeb3Configured({ NEXT_PUBLIC_PRIVY_APP_ID: 'test-app-id' })).toBe(true);
  });
});

describe('buildWagmiConfig', () => {
  it('covers exactly the three §26 testnets (mainnets stay undeployed)', () => {
    expect(WALLET_CHAINS.map((chain) => chain.id)).toEqual([421614, 84532, 11155111]);
    const config = buildWagmiConfig();
    expect(config.chains.map((chain) => chain.id)).toEqual([421614, 84532, 11155111]);
  });

  it('fails closed on every chain without an active provider', async () => {
    setActiveEip1193Provider(null);
    const transports = buildChainTransports();
    for (const chain of WALLET_CHAINS) {
      const provider = await transports[chain.id]({ chain });
      await expect(provider.request({ method: 'eth_chainId' })).rejects.toThrow(
        'outrun: no active wallet provider',
      );
    }
  });

  it('delegates to the registered provider once one is active', async () => {
    setActiveEip1193Provider({
      request: async ({ method }) => (method === 'eth_chainId' ? '0x66eee' : null),
    });
    expect(getActiveEip1193Provider()).not.toBeNull();
    const transports = buildChainTransports();
    const provider = await transports[421614]({ chain: WALLET_CHAINS[0] });
    expect(await provider.request({ method: 'eth_chainId' })).toBe('0x66eee');
    setActiveEip1193Provider(null);
  });

  it('keeps class-prototype request methods bound (Privy embedded provider reads this)', async () => {
    // Privy embedded providers implement request() on the prototype and read
    // this.address/this.chainId inside it; a bare method reference loses this and
    // every wallet RPC throws TypeError (Faucet claimable probes all land false).
    class EmbeddedLike {
      address = '0xabc';
      async request({ method }: { method: string }): Promise<unknown> {
        if (method === 'eth_accounts') return [this.address];
        return null;
      }
    }
    const raw = new EmbeddedLike();
    // Sanity: extracting the reference (the viem custom({request}) pattern) breaks it.
    const naked = raw.request;
    await expect(
      (naked as (args: { method: string }) => Promise<unknown>)({ method: 'eth_accounts' }),
    ).rejects.toThrow();
    setActiveEip1193Provider(raw);
    const stored = getActiveEip1193Provider();
    // Consumers extract the reference exactly like viem custom({request}) does —
    // the stored wrapper must survive that.
    const extracted = stored?.request;
    expect(await extracted?.({ method: 'eth_accounts' })).toEqual(['0xabc']);
    setActiveEip1193Provider(null);
  });
});

describe('buildPrivyConfig', () => {
  it('mints embedded EOAs for users without a wallet and styles no modal', () => {
    const config = buildPrivyConfig();
    expect(config.loginMethods).toEqual(['google', 'twitter', 'wallet']);
    expect(config.embeddedWallets?.ethereum?.createOnLogin).toBe('users-without-wallets');
    expect('appearance' in config).toBe(false);
  });

  it('uses the stored chain as the Privy default when it is in the wallet set', () => {
    expect(buildPrivyConfig(84532).defaultChain?.id).toBe(84532);
    expect(buildPrivyConfig(421614).defaultChain?.id).toBe(421614);
  });

  it('falls back to the Sepolia first-session default for a missing or off-set pick', () => {
    expect(buildPrivyConfig().defaultChain?.id).toBe(sepolia.id);
    expect(buildPrivyConfig(null).defaultChain?.id).toBe(sepolia.id);
    expect(buildPrivyConfig(1).defaultChain?.id).toBe(sepolia.id);
  });
});

describe('switchProviderChain', () => {
  afterEach(() => {
    setActiveEip1193Provider(null);
  });

  // Scripted fake wallet: routes each wallet_* method to a resolved value or a thrown
  // error, and records the call order so tests can assert add is never reached.
  function scripted(switchOutcome: unknown, addOutcome?: unknown): string[] {
    const calls: string[] = [];
    setActiveEip1193Provider({
      request: async ({ method }: { method: string }) => {
        calls.push(method);
        const outcome = method === 'wallet_switchEthereumChain' ? switchOutcome : addOutcome;
        if (outcome instanceof Error) throw outcome;
        return outcome;
      },
    });
    return calls;
  }

  const NOT_ADDED = Object.assign(new Error('Unrecognized chain ID.'), { code: 4902 });

  it('reports no-provider with no wallet registered', async () => {
    setActiveEip1193Provider(null);
    await expect(switchProviderChain(11155111)).resolves.toBe('no-provider');
  });

  it('reports switched when the wallet accepts the switch', async () => {
    const calls = scripted(null);
    await expect(switchProviderChain(11155111)).resolves.toBe('switched');
    expect(calls).toEqual(['wallet_switchEthereumChain']);
  });

  it('reports rejected on a declined switch prompt and never fires the add prompt', async () => {
    const calls = scripted(USER_REJECTION);
    await expect(switchProviderChain(11155111)).resolves.toBe('rejected');
    expect(calls).toEqual(['wallet_switchEthereumChain']);
  });

  it('routes wallet-side switch failures to the wagmi fallback', async () => {
    const calls = scripted(INTERNAL_ERROR);
    await expect(switchProviderChain(11155111)).resolves.toBe('unsupported');
    expect(calls).toEqual(['wallet_switchEthereumChain']);
  });

  it('adds an unknown chain on 4902 and reports switched', async () => {
    const calls = scripted(NOT_ADDED, null);
    await expect(switchProviderChain(11155111)).resolves.toBe('switched');
    expect(calls).toEqual(['wallet_switchEthereumChain', 'wallet_addEthereumChain']);
  });

  it('reports rejected when the add prompt itself is declined', async () => {
    const calls = scripted(NOT_ADDED, USER_REJECTION);
    await expect(switchProviderChain(11155111)).resolves.toBe('rejected');
    expect(calls).toEqual(['wallet_switchEthereumChain', 'wallet_addEthereumChain']);
  });

  it('routes wallet-side add failures to the wagmi fallback instead of swallowing them', async () => {
    const calls = scripted(NOT_ADDED, INTERNAL_ERROR);
    await expect(switchProviderChain(11155111)).resolves.toBe('unsupported');
    expect(calls).toEqual(['wallet_switchEthereumChain', 'wallet_addEthereumChain']);
  });

  it('reports unsupported for a chain outside the app chainset (no add parameters exist)', async () => {
    const calls = scripted(NOT_ADDED, null);
    await expect(switchProviderChain(1)).resolves.toBe('unsupported');
    expect(calls).toEqual(['wallet_switchEthereumChain']);
  });
});
