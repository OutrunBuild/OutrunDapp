// SSR render helper for the discovery economy card: the suites below pin presentation over the
// same fixed locale/onOpen shape and vary only verse, chain set and optional viewChain.
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';

import { EconomyCard } from '../../components/discovery/economy-card';
import type { ChainInfo, Verse } from '@/lib/data/site-data';

export function economyCardHtml(
  verse: Verse,
  { chains = [], viewChain }: { chains?: ChainInfo[]; viewChain?: string } = {},
): string {
  return renderToString(
    createElement(EconomyCard, {
      locale: 'en',
      verse,
      chains,
      ...(viewChain != null ? { viewChain } : {}),
      onOpen: () => undefined,
    }),
  );
}
