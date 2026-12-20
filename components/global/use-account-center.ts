'use client';

import { useContext } from 'react';

import { AccountCenterContext } from './account-center-context';

import type { AccountEvent } from '@/lib/web3/account';
import type { PrivyAvailability } from '@/lib/web3/privy-availability';

export type AccountCenter = {
  source: 'real' | 'harness';
  connected: boolean;
  address: string | null;
  /** Session write path reports a provider refusing an authorization/type-4 RPC (§16 fallback). */
  reportProviderLimitation: () => void;
  dispatchAccount: (event: AccountEvent) => void;
  /** Connect entry point for every CTA: the wallet selector. */
  connectAction: () => void;
  /**
   * Wallet chain switch (user-confirmed click; rejections keep the current chain).
   * Resolves true on success, false on failure (refusal, unsupported chain, or a
   * deadline without a live-chain confirmation). Nothing here writes URL state.
   */
  switchChainAction: (chainId: number) => Promise<boolean>;
  /** Last wallet chain-switch failure (null when idle/success); selector surfaces it. */
  switchChainError: string | null;
  clearSwitchChainError: () => void;
  /** True while a stored session may still land as a connection: Privy authenticated
   * but the wallet link (setActiveWallet retries) has not reached wagmi yet, wagmi
   * auto-reconnecting an injected wallet, an OAuth landing whose `?privy_oauth_*`
   * callback Privy has not consumed yet, or the MetaMask path waiting for its
   * persisted wagmi connection to reconnect (no Privy auth there at all). The wallet
   * button keeps its placeholder through this window — releasing at Privy `ready`
   * alone flashes Login between the skeleton and the restored label. Bounded by the
   * 7s link budget; false in the harness. */
  sessionRestoring: boolean;
  /** Privy layer verdict: `booting` holds the placeholder, `unavailable` releases it
   * because the injected track neither needs Privy auth nor its servers. */
  privyAvailability: PrivyAvailability;
};

/** True while the URL still carries Privy OAuth callback params (`?privy_oauth_*`):
 * the SDK flips `ready` before consuming them, so in that gap `authenticated` is
 * still false and the button would drop to Login for a beat before the skeleton
 * resumes (OAuth-return flash). */
export function isPrivyOAuthLanding(search: string): boolean {
  if (!search) return false;
  for (const key of new URLSearchParams(search).keys()) {
    if (key.startsWith('privy_oauth')) return true;
  }
  return false;
}

export type SessionRestoreSignals = {
  authenticated: boolean;
  isConnected: boolean;
  status: string;
  oauthLanding: boolean;
  /** First-party wallet-link marker survives refresh (MetaMask path: plain wagmi,
   * no Privy auth, so `authenticated` stays false). */
  storedSession: boolean;
  /** The 7s restore budget has elapsed (setActiveWallet retries 12 × 500ms). */
  restoreWindowClosed: boolean;
};

/**
 * Whether the wallet button must keep its placeholder instead of releasing it.
 *
 * Returning sessions hold the skeleton while Privy auth or the wallet link lands
 * (authenticated/wagmi reconnecting/OAuth landing) or while a first-party session hint
 * (`storedSession`) is pending; anonymous visitors keep the clickable Login button
 * through background warm. The 7s link budget caps every window so a wedged restore
 * degrades to the Login button.
 */
export function resolveSessionRestoring(signals: SessionRestoreSignals): boolean {
  if (signals.isConnected || signals.restoreWindowClosed) return false;
  return (
    signals.authenticated ||
    signals.status === 'reconnecting' ||
    signals.oauthLanding ||
    signals.storedSession
  );
}

/** The single AccountCenter instance, hosted by AccountCenterProvider (web3-providers shell). */
export { AccountCenterContext };

/** Unified account view: the public shell context, fed by the lazy wallet island. */
export function useAccountCenter(): AccountCenter {
  const shared = useContext(AccountCenterContext);
  if (shared === null) {
    throw new Error(
      'outrun: useAccountCenter requires the AccountCenterProvider mount (web3-providers shell)',
    );
  }
  return shared;
}
