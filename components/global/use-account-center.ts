'use client';

import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useAccount, useBytecode, useSwitchChain } from 'wagmi';
import { usePrivy } from '@privy-io/react-auth';

import { getClientChainConfig } from '@/lib/web3/chains';
import {
  advanceAccount,
  detectCodeCapability,
  type AccountEvent,
  type AccountState,
} from '@/lib/web3/account';
import {
  getActiveEip1193Provider,
  setActiveEip1193Provider,
  type Eip1193ProviderLike,
} from '@/lib/web3/active-provider';
import { readWalletLink, rememberWalletLink } from '@/lib/web3/session-hint';
import { rememberChainPreference } from '@/lib/web3/chain-preference';
import { rememberLastLogin } from '@/lib/web3/login-identity';
import type { PrivyAvailability } from '@/lib/web3/privy-availability';

import { openWalletSelector } from './wallet-selector-dialog';
import { usePrivyAvailability } from './use-privy-availability';

// The wagmi connector settles its switch only when a chainChanged event (or its own
// eth_chainId re-read) confirms the target chain; a wallet that answers the request
// without switching would pend forever. The deadline bounds that wait at the app's
// only seam around the connector, generous enough for slow user approval.
const SWITCH_CHAIN_DEADLINE_MS = 15_000;

// A wallet (the Privy embedded track) can resolve the switch request while its
// eth_chainId / chainChanged reflections still lag, which once misclassified a real
// switch as failed and left wallet, wagmi cache and preference each holding a
// different chain. Success is therefore decided by polling the LIVE provider chain,
// and wagmi's cache is forced to converge afterwards — never trusted directly.
const SWITCH_LIVE_POLL_MS = 300;
const SWITCH_LIVE_POLLS = 12;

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
  const { authenticated } = usePrivy();
  const privyAvailability = usePrivyAvailability();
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
  // balances, faucet my-balances) follow this cookie; router.refresh() re-renders the RSC
  // data so the connected wallet's values replace the accountless view. Referral KPI reads
  // are still accountless (getReferral passes the zero address), so this does not move them.
  const router = useRouter();
  useEffect(() => {
    const cookieName = 'outrun_account=';
    const current =
      document.cookie
        .split(/;\s*/)
        .find((entry) => entry.startsWith(cookieName))
        ?.slice(cookieName.length) ?? '';
    if (current === (address ?? '')) return;
    // `secure` on both writes (set and clear): the address must only travel over HTTPS, matching
    // the HSTS production origin; a plain-http origin that is not localhost cannot store it.
    if (address) {
      document.cookie = `${cookieName}${address}; path=/; samesite=lax; secure`;
    } else {
      document.cookie = `${cookieName}; path=/; max-age=0; samesite=lax; secure`;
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
      const readLiveChainId = () => {
        const provider = getActiveEip1193Provider();
        return provider
          ? provider
              .request({ method: 'eth_chainId' })
              .then((value) => Number.parseInt(String(value), 16))
              .catch(() => null)
          : Promise.resolve(null);
      };
      let deadline: number | undefined;
      try {
        // A 4001 rejection is final (the user said no — the wallet cannot have moved);
        // any other throw still falls through to the live poll, because a wallet-side
        // transient may have switched before failing the read-back.
        await Promise.race([
          switchChainAsync({ chainId }).catch((error: unknown) => {
            if ((error as { code?: number }).code === 4001) throw error;
          }),
          new Promise<'deadline'>((resolve) => {
            deadline = window.setTimeout(() => resolve('deadline'), SWITCH_CHAIN_DEADLINE_MS);
          }),
        ]);
      } catch {
        setSwitchChainError('switch-failed');
        return false;
      } finally {
        window.clearTimeout(deadline);
      }
      // The live provider chain is the only verdict: the connector's resolve, wagmi's
      // cache and the wallet's own event reflections all lag on the embedded track.
      for (let poll = 0; poll < SWITCH_LIVE_POLLS; poll += 1) {
        if ((await readLiveChainId()) === chainId) {
          // Force wagmi's cache to converge: a switch to the chain the wallet already
          // sits on resolves silently (no prompt) and the connector's eth_chainId
          // re-read emits the change event. Fire-and-forget — the live chain is
          // already confirmed, and a wedged connector must not hold success hostage.
          if (walletChainId !== chainId) {
            void switchChainAsync({ chainId }).catch(() => {});
          }
          rememberChainPreference(chainId);
          setSwitchChainError(null);
          return true;
        }
        await new Promise((resolve) => window.setTimeout(resolve, SWITCH_LIVE_POLL_MS));
      }
      setSwitchChainError('switch-failed');
      return false;
    },
    [switchChainAsync, walletChainId],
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

  return {
    source: 'real',
    connected: isConnected && !!address,
    address: address ?? null,
    reportProviderLimitation: () => setProviderLimited(true),
    dispatchAccount,
    connectAction,
    switchChainAction,
    switchChainError,
    clearSwitchChainError,
    sessionRestoring,
    privyAvailability,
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
