'use client';

import { usePathname, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, type ReactNode } from 'react';

import type { Locale } from '@/lib/data/types';
import { isWeb3Configured } from '@/lib/web3/active-provider';
import { captureReferrerFromUrl } from '@/lib/web3/referral-storage';

import { AccountCenterProvider } from './account-center-provider';
import { PageChainProvider } from './page-chain-provider';
import { WalletIslandBoundary } from './wallet-island-boundary';
import { WalletRuntimeProvider } from './use-privy-wallet';

/** Captures `?ref=0x...` or `/ref/0x...` on initial load and SPA navigations. */
function ReferralUrlCapture() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const search = searchParams ? searchParams.toString() : '';
  useEffect(() => {
    captureReferrerFromUrl(search ? `?${search}` : undefined, pathname ?? undefined);
  }, [pathname, search]);
  return null;
}

/**
 * Public web3 shell (architecture.md §6/§7): the lightweight AccountCenter context + page
 * chain + wallet-state seams. It imports no Privy/wagmi/React Query modules; the wallet island
 * (QueryClientProvider + PrivyProvider + Privy/Wagmi providers + restore effects + wallet UI)
 * is a separate dynamically imported chunk loaded after first paint on a session hint, or on
 * connect intent/click. Without NEXT_PUBLIC_PRIVY_APP_ID no island is ever mounted and every
 * wallet hook keeps seeing Disconnected.
 */
export function Web3Providers({
  children,
  locale,
  initialSessionHint = false,
}: {
  children: ReactNode;
  locale: Locale;
  initialSessionHint?: boolean;
}) {
  const configured = isWeb3Configured();
  return (
    <>
      <Suspense fallback={null}>
        <ReferralUrlCapture />
      </Suspense>
      <AccountCenterProvider locale={locale} initialSessionHint={configured && initialSessionHint}>
        <WalletRuntimeProvider>
          <PageChainProvider>{children}</PageChainProvider>
          {configured ? (
            <WalletIslandBoundary
              locale={locale}
              initialSessionHint={Boolean(initialSessionHint)}
            />
          ) : null}
        </WalletRuntimeProvider>
      </AccountCenterProvider>
    </>
  );
}
