'use client';

// Lazy wallet island: PrivyProvider + Privy/Wagmi providers + live restores + wallet UI.
// Loaded only by the post-first-paint boundary (or explicit intent); never imported by
// the initial client graph.
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { PrivyProvider, usePrivy, useSign7702Authorization, useWallets } from '@privy-io/react-auth';
import { WagmiProvider as PrivyWagmiProvider } from '@privy-io/wagmi';
import { useAccount } from 'wagmi';

import type { Locale } from '@/lib/data/types';
import { getPrivyAppId } from '@/lib/web3/active-provider';
import { readChainPreference } from '@/lib/web3/chain-preference';
import { readLastLogin, resolveLoginIdentity } from '@/lib/web3/login-identity';
import { buildPrivyConfig, buildWagmiConfig } from '@/lib/web3/wallet-provider-config';

import { AccountCenterBridge } from './account-center-runtime';
import { AccountMenu } from './account-menu';
import { InjectedSessionRestore } from './injected-session-restore';
import { LoginSessionRestore } from './login-session-restore';
import { formatHex } from './signal-ui';
import { useAccountCenter } from './use-account-center';
import { usePublishWalletRuntime } from './use-privy-wallet';
import { useWalletControlSlot } from './wallet-control-slot';
import { WalletSelectorHost } from './wallet-selector-dialog';

let cachedConfig: ReturnType<typeof buildWagmiConfig> | null = null;

function getConfig(): ReturnType<typeof buildWagmiConfig> {
  if (!cachedConfig) cachedConfig = buildWagmiConfig();
  return cachedConfig;
}

/**
 * Publishes the live Privy wallet list and 7702 signer into the public wallet-state seams
 * (useWalletList/useWalletAuthorization) so the main tree never calls Privy hooks directly.
 */
function WalletRuntimeBridge(): null {
  const { wallets, ready } = useWallets();
  const { signAuthorization } = useSign7702Authorization();
  const publish = usePublishWalletRuntime();
  const signRef = useRef(signAuthorization);
  signRef.current = signAuthorization;
  const stableSign = useCallback(
    (...args: Parameters<typeof signAuthorization>) => signRef.current(...args),
    [],
  );
  const walletsRef = useRef(wallets);
  walletsRef.current = wallets;
  const walletsKey = wallets
    .map((wallet) => `${wallet.walletClientType}:${wallet.address.toLowerCase()}`)
    .join('|');
  useEffect(() => {
    publish({ wallets: walletsRef.current, ready });
  }, [walletsKey, ready, publish]);
  useEffect(() => {
    publish({ signAuthorization: stableSign });
  }, [stableSign, publish]);
  return null;
}

/** Portals the connected account menu into the header WalletControl slot. */
function AccountMenuPortal({ locale }: { locale: Locale }): ReactNode {
  const { connected, address } = useAccountCenter();
  const slot = useWalletControlSlot();
  const { user, authenticated } = usePrivy();
  const { address: activeAddress } = useAccount();
  if (!connected || !slot) return null;
  const fallback = activeAddress ?? address;
  if (!fallback) return null;
  const identity = resolveLoginIdentity(
    authenticated ? user : null,
    fallback,
    readLastLogin(),
  );
  const display = identity?.name ?? formatHex(fallback);
  return createPortal(<AccountMenu locale={locale} display={display} />, slot);
}

export function Web3WalletIsland({ locale }: { locale: Locale }) {
  const appId = getPrivyAppId();
  const config = getConfig();
  const [initialChainId] = useState<number | null>(() =>
    typeof window === 'undefined' ? null : readChainPreference(),
  );
  const [privyConfig] = useState(() => buildPrivyConfig(initialChainId));
  const [queryClient] = useState(() => new QueryClient());
  if (!appId) return null;
  return (
    <PrivyProvider appId={appId} config={privyConfig}>
      <QueryClientProvider client={queryClient}>
        <PrivyWagmiProvider config={config} reconnectOnMount>
          <WalletRuntimeBridge />
          <AccountCenterBridge />
          <LoginSessionRestore />
          <InjectedSessionRestore />
          <WalletSelectorHost locale={locale} />
          <AccountMenuPortal locale={locale} />
        </PrivyWagmiProvider>
      </QueryClientProvider>
    </PrivyProvider>
  );
}
