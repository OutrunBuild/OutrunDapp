// Privy + wagmi assembly (architecture.md §6.1/§6.2/§7).
// - App id comes only from NEXT_PUBLIC_PRIVY_APP_ID (the secret never enters the frontend, §14).
// - wagmi transports carry no RPC URLs and no keys: every chain's transport delegates to the
//   active wallet's EIP-1193 provider and fails closed when nothing is connected. Server-side
//   reads keep using the resolved Alchemy/Infura endpoints (public-client.ts); the wallet
//   provider only serves the connected account's own calls (code/balance/simulation/send).
import { useSyncExternalStore } from 'react';

import { PrivyProvider } from '@privy-io/react-auth';
import { createConfig } from '@privy-io/wagmi';
import { custom, type Transport } from 'viem';
import { arbitrumSepolia, baseSepolia } from 'viem/chains';

import { ETH_SEPOLIA, WALLET_CHAINS } from './wallet-chains';

// Re-exported here because this module is the provider registry's public seam; the
// canonical list lives in wallet-chains.ts so light validators can import it alone.
export { WALLET_CHAINS } from './wallet-chains';

export type Eip1193Request = (args: { method: string; params?: unknown }) => Promise<unknown>;
export type Eip1193ProviderLike = { request: Eip1193Request };

let activeProvider: Eip1193ProviderLike | null = null;
let providerRevision = 0;
const providerListeners = new Set<() => void>();

function emitProvider(): void {
  providerListeners.forEach((listener) => listener());
}

/**
 * Register (or clear) the active wallet's EIP-1193 provider backing all six transports.
 * The stored wrapper binds request to the instance: Privy embedded providers implement
 * request() on the prototype and read this inside it, and every consumer extracts the
 * reference (viem custom({request})) — an unbound store turns every wallet RPC into a
 * TypeError that read probes silently swallow as "not claimable".
 */
export function setActiveEip1193Provider(provider: Eip1193ProviderLike | null): void {
  activeProvider = provider === null ? null : { request: (args) => provider.request(args) };
  providerRevision += 1;
  emitProvider();
}

export function getActiveEip1193Provider(): Eip1193ProviderLike | null {
  return activeProvider;
}

function subscribeProvider(listener: () => void): () => void {
  providerListeners.add(listener);
  return () => {
    providerListeners.delete(listener);
  };
}

/**
 * Subscribable provider readiness: returns the active provider (or null). Components
 * that read it inside effects must include the revision in their deps so a late
 * connector.getProvider() registration re-runs probes instead of leaving them stale.
 */
export function useActiveEip1193Provider(): Eip1193ProviderLike | null {
  useSyncExternalStore(
    subscribeProvider,
    () => providerRevision,
    () => providerRevision,
  );
  return getActiveEip1193Provider();
}

async function registryRequest(args: { method: string; params?: unknown }): Promise<unknown> {
  if (!activeProvider) throw new Error('outrun: no active wallet provider');
  return activeProvider.request(args);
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
    [arbitrumSepolia.id]: transport(),
    [baseSepolia.id]: transport(),
    [ETH_SEPOLIA.id]: transport(),
  };
}

export function buildWagmiConfig(): ReturnType<typeof createConfig> {
  return createConfig({
    chains: WALLET_CHAINS,
    transports: buildChainTransports(),
  });
}

export function getPrivyAppId(env?: Record<string, string | undefined>): string | null {
  // Default (no-arg) path must use static member access so Next inlines
  // NEXT_PUBLIC_PRIVY_APP_ID into the client bundle at build time; dynamic
  // env['…'] lookups are never inlined (Next docs: environment-variables).
  const raw =
    env === undefined ? process.env.NEXT_PUBLIC_PRIVY_APP_ID : env['NEXT_PUBLIC_PRIVY_APP_ID'];
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  return trimmed ? trimmed : null;
}

/** False in e2e / any build without an app id: the providers shell then
 * renders children unwrapped and the account machine rests at Disconnected. */
export function isWeb3Configured(env?: Record<string, string | undefined>): boolean {
  return getPrivyAppId(env) !== null;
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
