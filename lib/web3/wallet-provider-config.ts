// Lazy wallet-island provider assembly (Privy + wagmi). Imported only by the dynamic
// wallet island so the SDK never enters the initial client chunk or runs a third-party
// request before first paint.
import type { PrivyProvider } from '@privy-io/react-auth';
import { createConfig } from '@privy-io/wagmi';
import { custom, type Transport } from 'viem';

import { getActiveEip1193Provider } from './active-provider';
import { ETH_SEPOLIA, WALLET_CHAINS } from './wallet-chains';

async function registryRequest(args: { method: string; params?: unknown }): Promise<unknown> {
  const provider = getActiveEip1193Provider();
  if (!provider) throw new Error('outrun: no active wallet provider');
  return provider.request(args);
}

/** One provider-backed transport per chain (own seam: unit tests pin this, not wagmi internals). */
export function buildChainTransports(): Record<(typeof WALLET_CHAINS)[number]['id'], Transport> {
  const transport = () =>
    custom(
      {
        request: registryRequest,
      },
      // Fail-closed must be immediate: no silent retries when no wallet is connected.
      { retryCount: 0 },
    );
  return {
    [WALLET_CHAINS[0].id]: transport(),
    [WALLET_CHAINS[1].id]: transport(),
    [WALLET_CHAINS[2].id]: transport(),
  };
}

export function buildWagmiConfig(): ReturnType<typeof createConfig> {
  return createConfig({
    chains: WALLET_CHAINS,
    transports: buildChainTransports(),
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
 * enforcement from resetting a Base/Arbitrum choice back to the Sepolia default.
 */
export function buildPrivyConfig(defaultChainId?: number | null): PrivyConfig {
  const preferred =
    defaultChainId == null ? null : (WALLET_CHAINS.find((c) => c.id === defaultChainId) ?? null);
  return {
    loginMethods: ['google', 'twitter', 'wallet'],
    // Testnets only: keeps the embedded wallet off mainnet (mainnet.rpc.privy.systems 400).
    supportedChains: [...WALLET_CHAINS],
    // First session: Sepolia (the registration hub — launch reads and quotes live there).
    // Later loads: the stored pick, so the wallet comes up where the user left it.
    defaultChain: preferred ?? ETH_SEPOLIA,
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
