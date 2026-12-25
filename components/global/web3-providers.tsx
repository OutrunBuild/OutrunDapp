'use client';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { usePathname, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState, type ReactNode } from 'react';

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
 * Public web3 shell (architecture.md §6/§7): QueryClient + the lightweight AccountCenter
 * context + page chain + wallet-state seams. It imports no Privy/wagmi modules; the wallet
 * island (PrivyProvider + Privy/Wagmi providers + restore effects + wallet UI) is a
 * separate dynamically imported chunk warmed after first paint, on session hint, intent
 * or click. Without NEXT_PUBLIC_PRIVY_APP_ID no island is ever mounted and every wallet
 * hook keeps seeing Disconnected.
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
  // wagmi hooks (account/chain reads) require a query client even where no wallet ever connects.
  const [queryClient] = useState(() => new QueryClient());
  return (
    <QueryClientProvider client={queryClient}>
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
    </QueryClientProvider>
  );
}
