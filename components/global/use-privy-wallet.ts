'use client';

import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import type { useSign7702Authorization, useWallets } from '@privy-io/react-auth';

/**
 * Wallet-state seams consumed by the main tree. The Privy hooks cannot run outside
 * PrivyProvider (useWallets warns on every call), and the provider only mounts inside the
 * lazy wallet island after first paint. The island publishes the live wallet list and
 * authorization signer here; before it loads (and in builds without an App ID) these
 * seams answer empty/throwing exactly as the old unconfigured tree did.
 */
export type WalletRuntime = {
  wallets: ReturnType<typeof useWallets>['wallets'];
  ready: boolean;
  signAuthorization: ReturnType<typeof useSign7702Authorization>['signAuthorization'];
};

/** Never reached: every write path is gated by connection before it can sign. */
const signAuthorizationUnavailable: WalletRuntime['signAuthorization'] = async () => {
  throw new Error('wallet authorization requires NEXT_PUBLIC_PRIVY_APP_ID');
};

const DEFAULT_RUNTIME: WalletRuntime = {
  wallets: [],
  ready: false,
  signAuthorization: signAuthorizationUnavailable,
};

type WalletRuntimeContextValue = {
  runtime: WalletRuntime;
  publish: (patch: Partial<WalletRuntime>) => void;
};

const WalletRuntimeContext = createContext<WalletRuntimeContextValue | null>(null);

export function WalletRuntimeProvider({ children }: { children: ReactNode }) {
  const [runtime, setRuntime] = useState<WalletRuntime>(DEFAULT_RUNTIME);
  const publish = useCallback((patch: Partial<WalletRuntime>) => {
    setRuntime((current) => {
      const wallets = patch.wallets ?? current.wallets;
      const ready = patch.ready ?? current.ready;
      const signAuthorization = patch.signAuthorization ?? current.signAuthorization;
      if (
        current.wallets === wallets &&
        current.ready === ready &&
        current.signAuthorization === signAuthorization
      ) {
        return current;
      }
      return { wallets, ready, signAuthorization };
    });
  }, []);
  const value = useMemo(() => ({ runtime, publish }), [runtime, publish]);
  return createElement(WalletRuntimeContext.Provider, { value }, children);
}

export function usePublishWalletRuntime(): WalletRuntimeContextValue['publish'] {
  const context = useContext(WalletRuntimeContext);
  if (context === null) {
    throw new Error('outrun: wallet runtime requires the WalletRuntimeProvider mount');
  }
  return context.publish;
}

export function useWalletList(): ReturnType<typeof useWallets> {
  const runtime = useContext(WalletRuntimeContext)?.runtime ?? DEFAULT_RUNTIME;
  return { wallets: runtime.wallets, ready: runtime.ready } as ReturnType<typeof useWallets>;
}

export function useWalletAuthorization(): ReturnType<typeof useSign7702Authorization> {
  const runtime = useContext(WalletRuntimeContext)?.runtime ?? DEFAULT_RUNTIME;
  return {
    signAuthorization: runtime.signAuthorization,
  } as ReturnType<typeof useSign7702Authorization>;
}
