// Shared render harness for ClaimCenterProvider + ClaimCenterPanel suites.
import { createElement } from 'react';
import { render } from '@testing-library/react';

import type { Locale } from '@/lib/data/site-data';
import { ClaimCenterPanel, ClaimCenterProvider } from '../../components/verse/claim-center';

export function renderClaimCenter({
  chainId,
  memecoinSymbol,
  uAssetSymbol = 'UUSD',
  locale = 'en' as Locale,
  verseIdParam = '123',
}: {
  chainId: number;
  memecoinSymbol: string;
  uAssetSymbol?: string;
  locale?: Locale;
  verseIdParam?: string;
}): void {
  const panelProps = {
    locale,
    verseIdParam,
    governanceChain: chainId,
    viewChain: chainId,
    deployedChainIds: null,
    harness: null,
    prices: null,
    pendingFees: null,
    memecoinSymbol,
    uAssetSymbol,
  };
  render(
    createElement(ClaimCenterProvider, {
      verseIdParam,
      governanceChain: chainId,
      viewChain: chainId,
      deployedChainIds: null,
      memecoinSymbol,
      uAssetSymbol,
      // children rides the props object: the provider's children prop is required and
      // createElement's third argument does not join the props-type match.
      children: createElement(ClaimCenterPanel, panelProps),
    }),
  );
}
