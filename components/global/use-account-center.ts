'use client';

import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useAccount, useBytecode, useSwitchChain } from 'wagmi';
import { usePrivy } from '@privy-io/react-auth';

import { CHAIN_IDS, getClientChainConfig } from '@/lib/web3/chains';
import {
  advanceAccount,
  detectCodeCapability,
  type AccountEvent,
  type AccountState,
} from '@/lib/web3/account';
import {
  getActiveEip1193Provider,
  isWeb3Configured,
  setActiveEip1193Provider,
  type Eip1193ProviderLike,
} from '@/lib/web3/active-provider';
import { readWalletLink, rememberWalletLink } from '@/lib/web3/session-hint';
import { readChainPreference, rememberChainPreference } from '@/lib/web3/chain-preference';
import { rememberLastLogin } from '@/lib/web3/login-identity';

import { openWalletSelector } from './wallet-selector-dialog';

// The wagmi connector settles its switch only when a chainChanged event (or its own
// eth_chainId re-read) confirms the target chain; a wallet that answers the request
// without switching would pend forever. The deadline bounds that wait at the app's
// only seam around the connector, generous enough for slow user approval.
const SWITCH_CHAIN_DEADLINE_MS = 15_000;

// Embedded (Privy) wallet connectors are registered as `io.privy.wallet.<address>`;
// external wallets keep their own connector id (`io.metamask`, …).
const EMBEDDED_WALLET_CONNECTOR_PREFIX = 'io.privy.wallet.';

// Chain restoration after a reload: Privy's connect settle can land after an early
// switch, so the stored chain is re-asserted a few times before accepting the live one.
const RESTORE_CHAIN_MAX_ATTEMPTS = 4;
const RESTORE_CHAIN_RETRY_MS = 700;

export type AccountCenter = {
  source: 'real' | 'harness';
  connected: boolean;
  address: string | null;
  /** Wallet chain id (view chain stays independent, §5). */
  chainId: number | null;
  /** False for off-chainset networks (writes disabled + switch guidance, never a popup). */
  chainSupported: boolean;
  /** Session write path reports a provider refusing an authorization/type-4 RPC (§16 fallback). */
  reportProviderLimitation: () => void;
  dispatchAccount: (event: AccountEvent) => void;
  /** Harness-only connect toggle (e2e click path; onchain builds open the selector instead). */
  toggleHarness: (() => void) | null;
  /** Harness-only chain switch (e2e chain dialog path). */
  switchHarnessChain: ((chainId: number) => void) | null;
  /** Connect entry point for every CTA: selector onchain, harness toggle otherwise. */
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
  /** True while no authoritative wallet chain exists yet: Privy has not booted
   * (`ready` false), or the embedded wallet is being put back on the chain the user
   * picked last session (`outrun:wallet-chain`). The selector holds its placeholder
   * through this window so the configured default never flashes. False in the harness,
   * for external wallets, and in builds without an app id. */
  chainRestoring: boolean;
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
 * Privy boot is covered by `!ready`. Two restore windows remain: the wallet link
 * after Privy auth (setActiveWallet retries, or wagmi reconnecting an injected
 * wallet), and the MetaMask path, which has no Privy auth — its persisted wagmi
 * connection is restored asynchronously after hydration, so `storedSession` holds
 * the skeleton until it lands. A visitor with neither releases immediately; the 7s
 * link budget caps every window so a wedged restore degrades to the Login button.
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

function useRealAccountCenter(): AccountCenter {
  const { address, chainId: walletChainId, connector, isConnected, status } = useAccount();
  const { ready: privyReady, authenticated } = usePrivy();
  const { switchChainAsync } = useSwitchChain();
  const { data: code } = useBytecode({
    address,
    chainId: walletChainId,
    query: { enabled: isConnected && !!address },
  });
  // Nine-state machine and the reactive provider-limitation flag stay live for the
  // pending §6.2 capability-gate wiring; their values stay unprojected until that
  // gate has consumers (architecture.md §6.2 实现状态).
  const [, setAccountState] = useState<AccountState>('Disconnected');
  const [, setProviderLimited] = useState(false);
  // Restore-window deadline: the link effect retries setActiveWallet every 500ms up
  // to 12 tries (login-session-restore.ts), so 7s covers the full retry budget plus
  // slack. Past it, a session that never lands degrades to the Login button instead
  // of holding the skeleton forever.
  const [restoreWindowClosed, setRestoreWindowClosed] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setRestoreWindowClosed(true), 7000);
    return () => window.clearTimeout(timer);
  }, []);
  // Captured once at first client render: after the callback lands, Privy strips
  // the params and the (authenticated && !isConnected) disjunct carries the window.
  const [oauthLanding] = useState(() =>
    typeof window === 'undefined' ? false : isPrivyOAuthLanding(window.location.search),
  );
  // Read live (not captured): Privy clears its credentials and Disconnect clears the
  // badge synchronously, so an intentional logout cannot keep the skeleton up.
  const sessionRestoring = resolveSessionRestoring({
    authenticated,
    isConnected,
    status,
    oauthLanding,
    storedSession: readWalletLink() !== null,
    restoreWindowClosed,
  });

  // Account propagation to the server: the onchain adapter's account-scoped reads (wallet
  // balances, faucet my-balances, referral) follow this cookie; router.refresh() re-renders
  // the RSC data so the connected wallet's values replace the accountless view.
  const router = useRouter();
  useEffect(() => {
    const cookieName = 'outrun_account=';
    const current =
      document.cookie
        .split(/;\s*/)
        .find((entry) => entry.startsWith(cookieName))
        ?.slice(cookieName.length) ?? '';
    if (current === (address ?? '')) return;
    if (address) {
      document.cookie = `${cookieName}${address}; path=/; samesite=lax`;
    } else {
      document.cookie = `${cookieName}; path=/; max-age=0; samesite=lax`;
    }
    router.refresh();
  }, [address, router]);

  const dispatchAccount = useCallback((event: AccountEvent) => {
    setAccountState((state) => advanceAccount(state, event));
  }, []);

  const connectAction = useCallback(() => openWalletSelector(), []);
  // Wallet chain switch: resolves true on success, false on failure (user refusal,
  // unsupported chain, or a deadline without a confirmed switch). Failures surface as
  // switchChainError with retry copy. Rejections keep the current chain; nothing
  // here writes URL state.
  const [switchChainError, setSwitchChainError] = useState<string | null>(null);
  const clearSwitchChainError = useCallback(() => setSwitchChainError(null), []);
  const switchChainAction = useCallback(
    async (chainId: number): Promise<boolean> => {
      let deadline: number | undefined;
      try {
        const outcome = await Promise.race([
          switchChainAsync({ chainId }).then(() => 'switched' as const),
          new Promise<'deadline'>((resolve) => {
            deadline = window.setTimeout(() => resolve('deadline'), SWITCH_CHAIN_DEADLINE_MS);
          }),
        ]);
        if (outcome === 'deadline') {
          // Classify by the live chain, not by the timeout itself: an approval that
          // landed late is a success; anything else stays a retryable failure.
          const provider = getActiveEip1193Provider();
          const live = provider
            ? await provider
                .request({ method: 'eth_chainId' })
                .then((value) => Number.parseInt(String(value), 16))
                .catch(() => null)
            : null;
          if (live === chainId) {
            rememberChainPreference(chainId);
            setSwitchChainError(null);
            return true;
          }
          setSwitchChainError('switch-failed');
          return false;
        }
        rememberChainPreference(chainId);
        setSwitchChainError(null);
        return true;
      } catch {
        setSwitchChainError('switch-failed');
        return false;
      } finally {
        window.clearTimeout(deadline);
      }
    },
    [switchChainAsync],
  );

  // Back the provider registry from the active connector (drives capability reads).
  useEffect(() => {
    let cancelled = false;
    if (!connector) {
      setActiveEip1193Provider(null);
      return;
    }
    connector
      .getProvider()
      .then((provider) => {
        if (cancelled) return;
        setActiveEip1193Provider(
          provider !== null &&
            typeof provider === 'object' &&
            typeof (provider as { request?: unknown }).request === 'function'
            ? (provider as Eip1193ProviderLike)
            : null,
        );
      })
      .catch(() => {
        if (!cancelled) setActiveEip1193Provider(null);
      });
    return () => {
      cancelled = true;
    };
  }, [connector]);

  // Record the injected link as soon as it is live. wagmi's persisted connection is
  // wiped at config creation (see lib/web3/session-hint.ts), so this marker is what
  // the next load restores from; it also pins the identity label to the address.
  useEffect(() => {
    if (!isConnected || !address || connector?.id !== 'io.metamask') return;
    rememberWalletLink('metamask');
    rememberLastLogin('metamask');
  }, [isConnected, address, connector]);

  // Put the embedded wallet back on the chain the user picked last session. Privy
  // starts every rebuilt session on its configured `defaultChain` (BSC Testnet), and
  // its late connect settle can overwrite an early switch — so this is a bounded
  // reconciliation, not a one-shot: re-assert until the wallet reports the stored
  // chain, then stop. Only the embedded wallet is app-owned state; an external wallet
  // already held its chain and must never be switched behind the user's back.
  const restoreSwitchRef = useRef(switchChainAsync);
  restoreSwitchRef.current = switchChainAsync;
  const restoreAttempts = useRef(0);
  const restoreTarget = useRef<number | null>(null);
  const [restoringChain, setRestoringChain] = useState(false);
  const [restoreTick, setRestoreTick] = useState(0);
  useEffect(() => {
    if (!isConnected || !connector || walletChainId === undefined) {
      setRestoringChain(false);
      restoreAttempts.current = 0;
      restoreTarget.current = null;
      return;
    }
    if (sessionRestoring) return;
    if (!connector.id.startsWith(EMBEDDED_WALLET_CONNECTOR_PREFIX)) {
      setRestoringChain(false);
      return;
    }
    const preferred = readChainPreference();
    if (preferred === null || preferred === walletChainId) {
      setRestoringChain(false);
      restoreAttempts.current = 0;
      restoreTarget.current = null;
      return;
    }
    if (restoreTarget.current !== preferred) {
      // A new target (the user picked another chain) gets its own retry budget.
      restoreTarget.current = preferred;
      restoreAttempts.current = 0;
    }
    if (restoreAttempts.current >= RESTORE_CHAIN_MAX_ATTEMPTS) {
      // Never wedge the header on a wallet that keeps refusing: show the live chain.
      // The warn is the only record of a restoration that lost — it names the two
      // chain ids so a repeat can be diagnosed without instrumenting the browser.
      console.warn('[chain-restore] giving up on the stored chain', {
        preferred,
        walletChainId,
        connector: connector.id,
      });
      setRestoringChain(false);
      return;
    }
    restoreAttempts.current += 1;
    setRestoringChain(true);
    void restoreSwitchRef
      .current({ chainId: preferred })
      .catch((error: unknown) =>
        console.warn('[chain-restore] switch attempt failed', { chainId: preferred, error }),
      );
    // A switch that never reports a chain change still gets retried (and a late
    // Privy default re-application gets corrected) instead of leaving the wrong chain.
    const retry = window.setTimeout(() => setRestoreTick((tick) => tick + 1), RESTORE_CHAIN_RETRY_MS);
    return () => window.clearTimeout(retry);
  }, [isConnected, connector, walletChainId, sessionRestoring, restoreTick]);
  // Privy boot is part of the same window: before `ready` the wallet chain is not
  // knowable, so the header must not name the display fallback. Builds without an
  // app id never mount Privy and keep the plain fallback.
  const chainRestoring = isWeb3Configured() && (!privyReady || restoringChain);

  const wasConnected = useRef(false);
  useEffect(() => {
    if (isConnected && !wasConnected.current) {
      wasConnected.current = true;
      setProviderLimited(false);
      dispatchAccount({ type: 'connect' });
    } else if (!isConnected && wasConnected.current) {
      wasConnected.current = false;
      setProviderLimited(false);
      dispatchAccount({ type: 'disconnect' });
    }
  }, [isConnected, dispatchAccount]);

  const seenChain = useRef<number | null>(null);
  useEffect(() => {
    if (!isConnected || walletChainId === undefined) return;
    if (seenChain.current === null) {
      seenChain.current = walletChainId;
      return;
    }
    if (seenChain.current !== walletChainId) {
      seenChain.current = walletChainId;
      setProviderLimited(false);
      dispatchAccount({ type: 'chain-changed' });
    }
  }, [isConnected, walletChainId, dispatchAccount]);

  useEffect(() => {
    if (!isConnected || code === undefined || walletChainId === undefined) return;
    const manifest = getClientChainConfig(walletChainId);
    const implementation =
      manifest.status === 'ok' ? manifest.config.kernel7702Implementation : '';
    dispatchAccount({
      type: 'delegation-observed',
      supported: detectCodeCapability(code, implementation) === 'kernel-delegated',
    });
  }, [isConnected, code, walletChainId, dispatchAccount]);

  const chainSupported =
    walletChainId !== undefined && (CHAIN_IDS as readonly number[]).includes(walletChainId);

  return {
    source: 'real',
    connected: isConnected && !!address,
    address: address ?? null,
    chainId: walletChainId ?? null,
    chainSupported,
    reportProviderLimitation: () => setProviderLimited(true),
    dispatchAccount,
    toggleHarness: null,
    switchHarnessChain: null,
    connectAction,
    switchChainAction,
    switchChainError,
    clearSwitchChainError,
    sessionRestoring,
    chainRestoring,
  };
}

/** The single AccountCenter instance, hosted by AccountCenterProvider (web3-providers shell). */
export const AccountCenterContext = createContext<AccountCenter | null>(null);

/**
 * Provider-only instance runner: consumer code goes through useAccountCenter (context
 * read), never calls this directly.
 */
export const useAccountCenterImpl = useRealAccountCenter;

/** Unified account view: the real wallet hooks. */
export function useAccountCenter(): AccountCenter {
  const shared = useContext(AccountCenterContext);
  if (shared === null) {
    throw new Error(
      'outrun: useAccountCenter requires the AccountCenterProvider mount (web3-providers shell)',
    );
  }
  return shared;
}
