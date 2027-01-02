// Lazy wallet-island provider assembly (Privy + wagmi). Imported only by the dynamic
// wallet island so the SDK never enters the initial client chunk or runs a third-party
// request before first paint.
import type { PrivyProvider } from '@privy-io/react-auth';
import { createConfig } from '@privy-io/wagmi';
import { custom, type Chain, type Transport } from 'viem';

import { getActiveEip1193Provider } from './active-provider';
import { defaultPageChainId } from './environment';
import { WALLET_CHAINS, walletChainById } from './wallet-chains';

async function registryRequest(args: { method: string; params?: unknown }): Promise<unknown> {
  const provider = getActiveEip1193Provider();
  if (!provider) throw new Error('outrun: no active wallet provider');
  return provider.request(args);
}

/** One provider-backed transport per active-environment chain. */
export function buildChainTransports(): Record<number, Transport> {
  const transport = () =>
    custom(
      {
        request: registryRequest,
      },
      // Fail-closed must be immediate: no silent retries when no wallet is connected.
      { retryCount: 0 },
    );
  return Object.fromEntries(WALLET_CHAINS.map((chain) => [chain.id, transport()]));
}

export function buildWagmiConfig(): ReturnType<typeof createConfig> {
  return createConfig({
    chains: WALLET_CHAINS as readonly [Chain, ...Chain[]],
    transports: buildChainTransports() as Record<number, Transport>,
  });
}

type PrivyConfig = NonNullable<Parameters<typeof PrivyProvider>[0]['config']>;

/**
 * Minimal Privy client config: Google/X OAuth + external wallets only (no email OTP).
 * Embedded EOAs auto-mint on OAuth login for users without a wallet; no login modal
 * styling and no wallet list here — the product Login dialog is our own UI (§7),
 * never the third-party default modal.
 *
 * `defaultChainId` is the chain the user picked last session (frozen once per page
 * load by the provider shell). Passing `defaultChain` also turns on Privy's
 * switch-on-connect enforcement; pointing it at the stored pick keeps that
 * enforcement from resetting the environment default.
 */
export function buildPrivyConfig(defaultChainIdValue?: number | null): PrivyConfig {
  const fallback = walletChainById(defaultPageChainId()) ?? WALLET_CHAINS[0]!;
  const preferred = defaultChainIdValue == null ? null : walletChainById(defaultChainIdValue);
  return {
    loginMethods: ['google', 'twitter', 'wallet'],
    supportedChains: [...WALLET_CHAINS],
    defaultChain: preferred ?? fallback,
    // Our own Login dialog renders the wallet rows; keeping Privy's default modal list would
    // make its ConnectorManager eagerly load unused Coinbase/Base/WalletConnect SDKs.
    appearance: {
      walletList: ['detected_wallets'],
    },
    externalWallets: {
      walletConnect: { enabled: false },
    },
    embeddedWallets: {
      // Privy's own wallet popup is off site-wide: embedded signing is
      // silent and every write reports through the product's own surfaces instead.
      showWalletUIs: false,
      ethereum: {
        createOnLogin: 'users-without-wallets',
      },
    },
  };
}
