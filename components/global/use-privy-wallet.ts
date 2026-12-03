'use client';

import { useSign7702Authorization, useWallets } from '@privy-io/react-auth';

import { isWeb3Configured } from '@/lib/web3/active-provider';

/**
 * Privy wallet-state seams. Without NEXT_PUBLIC_PRIVY_APP_ID the provider shell never
 * mounts PrivyProvider; the SDK's useWallets answers every call from that tree with a
 * console.warn, and useSign7702Authorization reaches the same hook internally. The
 * stand-ins keep consumers on one unconditional hook call (no conditional hooks) and make
 * the unconfigured tree silent.
 */
const useEmptyWalletList = (): ReturnType<typeof useWallets> => ({ wallets: [], ready: false });

/** Never reached: every write path is gated by isWeb3Configured() before it can sign. */
const signAuthorizationUnavailable = async (): Promise<never> => {
  throw new Error('wallet authorization requires NEXT_PUBLIC_PRIVY_APP_ID');
};
const useEmptyWalletAuthorization = (): ReturnType<typeof useSign7702Authorization> => ({
  signAuthorization: signAuthorizationUnavailable,
});

/** NEXT_PUBLIC_* is inlined at build time, so these picks are frozen per build — never a
 *  render-time branch. A direct Privy hook import in this tree re-opens the warning. */
export const useWalletList: typeof useWallets = isWeb3Configured() ? useWallets : useEmptyWalletList;

export const useWalletAuthorization: typeof useSign7702Authorization = isWeb3Configured()
  ? useSign7702Authorization
  : useEmptyWalletAuthorization;
