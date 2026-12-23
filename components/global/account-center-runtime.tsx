'use client';

// Real AccountCenter runtime + bridge: mounted only inside the lazy wallet island's
// Privy/Wagmi providers. It publishes the live snapshot and chain-switch runtime into the
// public AccountCenter shell so the rest of the app never calls wagmi/Privy hooks directly.
import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useAccount, useSwitchChain } from 'wagmi';
import { usePrivy } from '@privy-io/react-auth';

import type { AccountEvent } from '@/lib/web3/account';
import {
  getActiveEip1193Provider,
  setActiveEip1193Provider,
  type Eip1193ProviderLike,
} from '@/lib/web3/active-provider';
import { rememberChainPreference } from '@/lib/web3/chain-preference';
import { isDisconnecting } from '@/lib/web3/disconnect-guard';
import { rememberLastLogin } from '@/lib/web3/login-identity';
import {
  forgetSessionMarker,
  readSessionMarker,
  readWalletLink,
  rememberSessionMarker,
  rememberWalletLink,
} from '@/lib/web3/session-hint';

import { useAccountCenterShell } from './account-center-provider';
import { openWalletSelector } from './wallet-selector-state';
import {
  isPrivyOAuthLanding,
  resolveSessionRestoring,
  type AccountCenter,
} from './use-account-center';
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

function useRealAccountCenter({
  initialSessionHint,
  restoreWindowClosed,
}: {
  initialSessionHint: boolean;
  restoreWindowClosed: boolean;
}): AccountCenter {
  const { address, chainId: walletChainId, connector, isConnected, status } = useAccount();
  const { authenticated, ready: privyReady, error: privyError } = usePrivy();
  const privyAvailability = usePrivyAvailability();
  const { switchChainAsync } = useSwitchChain();
  // Capture the callback before Privy strips it. Once the session lands, neither
  // the callback nor the initial marker may restart restoration on disconnect.
  const [hint, setHint] = useState<'oauth' | 'session' | null>(() => {
    if (typeof window !== 'undefined' && isPrivyOAuthLanding(window.location.search)) return 'oauth';
    return initialSessionHint || readSessionMarker() ? 'session' : null;
  });
  const disconnecting = isDisconnecting();
  const oauthLanding = hint === 'oauth';
  useEffect(() => {
    if (authenticated || isConnected || disconnecting) {
      setHint(null);
      return;
    }
    // Reconcile on an auth verdict, not when startOAuth swaps the injected link
    // for a fresh redirect marker. A boot error is not a signed-out verdict.
    if (!privyReady || privyError !== null || oauthLanding || readWalletLink() !== null) return;
    if (readSessionMarker()) forgetSessionMarker();
    setHint(null);
  }, [oauthLanding, authenticated, isConnected, disconnecting, privyReady, privyError]);
  const hasStoredSession =
    readWalletLink() !== null || (hint === 'session' && privyAvailability === 'booting');
  // A transient wagmi `reconnecting` while the island warms must not swap an
  // anonymous visitor's clickable Login into the restore skeleton; it is a restore
  // signal only alongside a real session hint/auth/link/oauth landing.
  const restoreSignal = authenticated || oauthLanding || hasStoredSession;
  const sessionRestoring =
    !disconnecting &&
    resolveSessionRestoring({
      authenticated,
      isConnected,
      status: restoreSignal ? status : 'disconnected',
      oauthLanding,
      storedSession: hasStoredSession,
      restoreWindowClosed,
    });

  // Account propagation to the server: the onchain adapter's account-scoped reads (wallet
  // balances, faucet my-balances) follow this cookie; router.refresh() re-renders the RSC
  // data so the connected wallet's values replace the accountless view. Referral KPI reads
  // are still accountless (getReferral passes the zero address), so this does not move them.
  const router = useRouter();
  useEffect(() => {
    const cookieName = 'outrun_account=';
    const currentAccount = () => document.cookie
      .split(/;\s*/)
      .find((entry) => entry.startsWith(cookieName))
      ?.slice(cookieName.length) ?? '';
    try {
      if (currentAccount() === (address ?? '')) return;
      // `secure` on both writes (set and clear): the address must only travel over HTTPS, matching
      // the HSTS production origin; a plain-http origin that is not localhost cannot store it.
      if (address) {
        document.cookie = `${cookieName}${address}; path=/; samesite=lax; secure`;
      } else {
        document.cookie = `${cookieName}; path=/; max-age=0; samesite=lax; secure`;
      }
      if (currentAccount() !== (address ?? '')) return;
    } catch {
      // Cookies are optional: keep the live client account without refreshing stale RSC data.
      return;
    }
    router.refresh();
  }, [address, router]);

  // Live-session marker: survives the session cookie so a returning visit renders the
  // restore skeleton immediately while the island loads; explicit disconnect clears it.
  useEffect(() => {
    // Explicit logout clears the marker and sets the disconnect guard before wagmi/Privy
    // settle; never re-write it from the transient authenticated/isConnected states.
    if (isDisconnecting()) return;
    if (authenticated || (isConnected && address)) rememberSessionMarker();
  }, [authenticated, isConnected, address]);

  const dispatchAccount = useCallback((_event: AccountEvent) => undefined, []);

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

  return {
    source: 'real',
    connected: isConnected && !!address,
    address: address ?? null,
    reportProviderLimitation: () => undefined,
    dispatchAccount,
    connectAction,
    switchChainAction,
    switchChainError,
    clearSwitchChainError,
    sessionRestoring,
    privyAvailability,
  };
}

/** Publishes the live AccountCenter runtime into the public shell context. */
export function AccountCenterBridge(): null {
  const shell = useAccountCenterShell();
  const center = useRealAccountCenter({
    initialSessionHint: shell.initialSessionHint,
    restoreWindowClosed: shell.restoreWindowClosed,
  });

  useEffect(() => {
    shell.registerSwitchChainAction(center.switchChainAction);
    shell.registerClearSwitchChainError(center.clearSwitchChainError);
    return () => {
      shell.registerSwitchChainAction(null);
      shell.registerClearSwitchChainError(null);
    };
  }, [shell, center.switchChainAction, center.clearSwitchChainError]);

  useEffect(() => {
    shell.publishSnapshot({
      connected: center.connected,
      address: center.address,
      switchChainError: center.switchChainError,
      sessionRestoring: center.sessionRestoring,
      privyAvailability: center.privyAvailability,
    });
  }, [
    shell,
    center.connected,
    center.address,
    center.switchChainError,
    center.sessionRestoring,
    center.privyAvailability,
  ]);

  return null;
}
