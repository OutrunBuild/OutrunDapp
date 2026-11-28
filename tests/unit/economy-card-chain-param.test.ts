// Discovery card links carry the filter chain into the detail page (?chain=), so the
// verse opens on the chain the list was filtered by; no viewChain = param-less canonical.
import { createElement } from 'react';
import { describe, expect, it } from 'vitest';
import { renderToString } from 'react-dom/server';

import { EconomyCard } from '../../components/discovery/economy-card';
import type { ChainInfo } from '@/lib/data/site-data';
import { sampleVerse } from '../support/verse';

const chains: ChainInfo[] = [
  {
    chainId: 421614,
    name: 'Arbitrum Sepolia',
    env: 'testnet',
    nativeSymbol: 'ETH',
    sourceRef: 'test',
  },
  { chainId: 84532, name: 'Base Sepolia', env: 'testnet', nativeSymbol: 'ETH', sourceRef: 'test' },
];

function renderCard(viewChain?: string): string {
  return renderToString(
    createElement(EconomyCard, {
      locale: 'en',
      verse: sampleVerse(),
      chains,
      ...(viewChain != null ? { viewChain } : {}),
      onOpen: () => undefined,
    }),
  );
}

describe('EconomyCard link chain param', () => {
  it('the title and media links carry the filter chain', () => {
    const html = renderCard('421614');
    const hrefs = [...html.matchAll(/href="([^"]*)"/g)].map((match) => match[1]);
    expect(hrefs.filter((href) => href.startsWith('/memeverse/'))).toEqual([
      '/memeverse/1?chain=421614',
      '/memeverse/1?chain=421614',
    ]);
  });

  it('an explicit governance id is echoed verbatim (the mirror reads the presence)', () => {
    const html = renderCard('84532');
    expect(html).toContain('/memeverse/1?chain=84532');
  });

  it('no viewChain keeps the param-less canonical link', () => {
    const html = renderCard();
    expect(html).toContain('href="/memeverse/1"');
    expect(html).not.toContain('?chain=');
  });
});
