'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';

import { isWeb3Configured } from '@/lib/web3/active-provider';
import type { PrivyAvailability } from '@/lib/web3/privy-availability';

import { openWalletSelector } from './wallet-selector-state';
import { preloadWalletIsland } from './wallet-island-loader';
import { AccountCenterContext } from './account-center-context';
import type { AccountCenter } from './use-account-center';

/** The session-restore link budget (setActiveWallet retries 12 × 500ms + slack). */
const RESTORE_WINDOW_MS = 7_000;

export type AccountCenterSnapshot = {
  connected: boolean;
  address: string | null;
  switchChainError: string | null;
  sessionRestoring: boolean;
  privyAvailability: PrivyAvailability;
};

type RuntimeActions = {
  switchChainAction: ((chainId: number) => Promise<boolean>) | null;
  clearSwitchChainError: (() => void) | null;
};

export type AccountCenterShellValue = {
  /** Server-known returning-session hint (or false when the wallet layer is unconfigured). */
  initialSessionHint: boolean;
  /** True once the 7s restore budget elapsed; caps every pre-connection skeleton. */
  restoreWindowClosed: boolean;
  publishSnapshot: (snapshot: AccountCenterSnapshot) => void;
  registerSwitchChainAction: (action: ((chainId: number) => Promise<boolean>) | null) => void;
  registerClearSwitchChainError: (action: (() => void) | null) => void;
};

const AccountCenterShellContext = createContext<AccountCenterShellValue | null>(null);

export function useAccountCenterShell(): AccountCenterShellValue {
  const shell = useContext(AccountCenterShellContext);
  if (shell === null) {
    throw new Error('outrun: useAccountCenterShell requires the AccountCenterProvider mount');
  }
  return shell;
}

function sameSnapshot(a: AccountCenterSnapshot, b: AccountCenterSnapshot): boolean {
  return (
    a.connected === b.connected &&
    a.address === b.address &&
    a.switchChainError === b.switchChainError &&
    a.sessionRestoring === b.sessionRestoring &&
    a.privyAvailability === b.privyAvailability
  );
}

const noop = (): void => undefined;

/**
 * Public AccountCenter shell: renders before any wallet SDK and stays the single
 * AccountCenter instance for the tree. The lazy wallet island publishes the live snapshot
 * and registers the chain-switch runtime through this context; until it loads the shell
 * answers the disconnected default (or the returning-session skeleton when hinted).
 */
export function AccountCenterProvider({
  children,
  initialSessionHint = false,
}: {
  children: ReactNode;
  initialSessionHint?: boolean;
}) {
  const configured = isWeb3Configured();
  const sessionHint = configured && initialSessionHint;
  const [restoreWindowClosed, setRestoreWindowClosed] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setRestoreWindowClosed(true), RESTORE_WINDOW_MS);
    return () => window.clearTimeout(timer);
  }, []);

  const [snapshot, setSnapshot] = useState<AccountCenterSnapshot | null>(null);
  const actionsRef = useRef<RuntimeActions>({
    switchChainAction: null,
    clearSwitchChainError: null,
  });

  const publishSnapshot = useCallback((next: AccountCenterSnapshot): void => {
    setSnapshot((current) =>
      current !== null && sameSnapshot(current, next) ? current : next,
    );
  }, []);
  const registerSwitchChainAction = useCallback(
    (action: ((chainId: number) => Promise<boolean>) | null): void => {
      actionsRef.current.switchChainAction = action;
    },
    [],
  );
  const registerClearSwitchChainError = useCallback(
    (action: (() => void) | null): void => {
      actionsRef.current.clearSwitchChainError = action;
    },
    [],
  );

  const connectAction = useCallback(() => {
    openWalletSelector();
    if (configured) void preloadWalletIsland().catch(() => undefined);
  }, [configured]);
  const switchChainAction = useCallback(async (chainId: number): Promise<boolean> => {
    const action = actionsRef.current.switchChainAction;
    return action ? action(chainId) : false;
  }, []);
  const clearSwitchChainError = useCallback(() => {
    actionsRef.current.clearSwitchChainError?.();
  }, []);

  const visibleSessionRestoring =
    snapshot !== null ? snapshot.sessionRestoring : sessionHint && !restoreWindowClosed;
  const visibleAvailability: PrivyAvailability =
    snapshot !== null ? snapshot.privyAvailability : configured ? 'booting' : 'ready';

  const value = useMemo<AccountCenter>(
    () => ({
      source: 'real',
      connected: snapshot?.connected ?? false,
      address: snapshot?.address ?? null,
      reportProviderLimitation: noop,
      dispatchAccount: noop,
      connectAction,
      switchChainAction,
      switchChainError: snapshot?.switchChainError ?? null,
      clearSwitchChainError,
      sessionRestoring: visibleSessionRestoring,
      privyAvailability: visibleAvailability,
    }),
    [
      snapshot,
      connectAction,
      switchChainAction,
      clearSwitchChainError,
      visibleSessionRestoring,
      visibleAvailability,
    ],
  );

  const shell = useMemo<AccountCenterShellValue>(
    () => ({
      initialSessionHint: sessionHint,
      restoreWindowClosed,
      publishSnapshot,
      registerSwitchChainAction,
      registerClearSwitchChainError,
    }),
    [
      sessionHint,
      restoreWindowClosed,
      publishSnapshot,
      registerSwitchChainAction,
      registerClearSwitchChainError,
    ],
  );

  return (
    <AccountCenterShellContext.Provider value={shell}>
      <AccountCenterContext.Provider value={value}>{children}</AccountCenterContext.Provider>
    </AccountCenterShellContext.Provider>
  );
}
