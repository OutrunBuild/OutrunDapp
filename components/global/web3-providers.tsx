'use client';

import { usePathname, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, type ReactNode } from 'react';

import type { Locale } from '@/lib/data/types';
import { isWeb3Configured } from '@/lib/web3/active-provider';
import {
  captureReferrerFromUrl,
  extractReferralShortCodeFromLocation,
  getStoredReferrer,
  parseReferrerParam,
  storeReferrer,
} from '@/lib/web3/referral-storage';

import { AccountCenterProvider } from './account-center-provider';
import { PageChainProvider } from './page-chain-provider';
import { WalletIslandBoundary } from './wallet-island-boundary';
import { WalletRuntimeProvider } from './use-privy-wallet';

/**
 * Captures `?ref=0x...`, `/ref/0x...`, `?ref=<CODE>`, or `/ref/<CODE>` on initial load and SPA
 * navigations. Short codes resolve asynchronously through `/api/referral/resolve/<code>` and
 * obey first-touch persistence without exposing the referrer's raw address in the URL bar.
 */
function ReferralUrlCapture() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const search = searchParams ? searchParams.toString() : '';

  useEffect(() => {
    const formattedSearch = search ? `?${search}` : '';
    const direct = captureReferrerFromUrl(formattedSearch, pathname ?? '');
    if (direct) return;
    if (getStoredReferrer() !== null) return;

    const shortCode = extractReferralShortCodeFromLocation(formattedSearch, pathname ?? '');
    if (!shortCode) return;

    const controller = new AbortController();
    void fetch(`/api/referral/resolve/${encodeURIComponent(shortCode)}`, {
      signal: controller.signal,
    })
      .then((res) => (res.ok ? (res.json() as Promise<{ address?: unknown }>) : null))
      .then((payload) => {
        if (controller.signal.aborted || !payload || typeof payload.address !== 'string') return;
        const resolved = parseReferrerParam(payload.address);
        if (!resolved) return;
        if (getStoredReferrer() === null) {
          storeReferrer(resolved);
        }
      })
      .catch(() => {
        // Invalid/unconfigured/offline short code degrades silently without blocking navigation.
      });

    return () => {
      controller.abort();
    };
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
