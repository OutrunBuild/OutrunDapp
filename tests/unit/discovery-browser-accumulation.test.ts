// @vitest-environment jsdom
// Cross-page infinite scroll: the next window must accumulate prior windows instead of
// replacing them. Ranked lists continue when this page's cursor equals the previous page's
// nextCursor; keyword search keeps the page axis (page N+1 continues page N).
// Pinned at the component layer — the href-level key pin lives in discovery-browser-key.test.ts.
// next/link + next/navigation are stubbed (unit scope: accumulation state, not routing).
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';

import {
  discoveryBrowserProps,
  discoveryLinkMock,
  discoveryNavigationMock,
  installIntersectionObserverStub,
} from '../support/discovery';

vi.mock('next/link', () => discoveryLinkMock());
vi.mock('next/navigation', () => discoveryNavigationMock());

// jsdom has no IntersectionObserver: stub the sentinel observer (unit scope covers the
// accumulation state, not the scroll trigger itself).
installIntersectionObserverStub();

import { DiscoveryBrowser } from '../../components/discovery/discovery-browser';
import { sampleVerse } from '../support/verse';
import type { Verse } from '@/lib/data/site-data';

const ALL_VERSES: Verse[] = ['AAA', 'BBB', 'CCC', 'DDD'].map((symbol, index) =>
  sampleVerse({ id: String(index + 1), symbol, name: `Verse ${symbol}` }),
);

afterEach(() => {
  cleanup();
});

type BrowserProps = Parameters<typeof DiscoveryBrowser>[0];

function browserProps(overrides: Partial<BrowserProps> = {}): BrowserProps {
  const verses = ALL_VERSES.slice(0, 3);
  return discoveryBrowserProps(
    {
      verses,
      chainIds: [verses[0]?.chainId ?? 1],
      source: 'db',
      nextCursor: 'CURSOR-2',
      initialChain: String(verses[0]?.chainId ?? 1),
    },
    overrides,
  );
}

function cardTickers(container: HTMLElement) {
  return [...container.querySelectorAll('.economy-card')].map((card) =>
    card.querySelector('.economy-card__identity h3')?.textContent?.trim(),
  );
}

describe('DiscoveryBrowser cursor accumulation', () => {
  it('keeps page-1 rows when the incoming cursor equals the previous nextCursor', () => {
    const page1 = ALL_VERSES.slice(0, 2);
    const page2 = ALL_VERSES.slice(2, 4);

    const { container, rerender } = render(
      createElement(
        DiscoveryBrowser,
        browserProps({ verses: page1, initialCursor: null, nextCursor: 'CURSOR-2' }),
      ),
    );
    expect(cardTickers(container)).toHaveLength(2);

    rerender(
      createElement(
        DiscoveryBrowser,
        browserProps({ verses: page2, initialCursor: 'CURSOR-2', nextCursor: null }),
      ),
    );
    const after = cardTickers(container);
    for (const verse of page1) {
      expect(after.some((ticker) => ticker?.includes(verse.symbol))).toBe(true);
    }
    expect(after).toHaveLength(4);
  });

  it('resets the accumulation when the incoming cursor does not continue the previous page', () => {
    const page1 = ALL_VERSES.slice(0, 2);
    const page3 = ALL_VERSES.slice(2, 4);

    const { container, rerender } = render(
      createElement(
        DiscoveryBrowser,
        browserProps({ verses: page1, initialCursor: null, nextCursor: 'CURSOR-2' }),
      ),
    );
    rerender(
      createElement(
        DiscoveryBrowser,
        browserProps({ verses: page3, initialCursor: 'CURSOR-3', nextCursor: null }),
      ),
    );
    expect(cardTickers(container)).toHaveLength(2);
  });
});

describe('DiscoveryBrowser keyword search keeps the page axis', () => {
  it('accumulates the contiguous next ?page= window', () => {
    const page1 = ALL_VERSES.slice(0, 2);
    const page2 = ALL_VERSES.slice(2, 4);

    const { container, rerender } = render(
      createElement(
        DiscoveryBrowser,
        browserProps({
          verses: page1,
          initialQuery: 'doge',
          initialPage: 1,
          initialCursor: null,
          nextCursor: null,
          hasMore: true,
        }),
      ),
    );
    expect(cardTickers(container)).toHaveLength(2);

    rerender(
      createElement(
        DiscoveryBrowser,
        browserProps({
          verses: page2,
          initialQuery: 'doge',
          initialPage: 2,
          initialCursor: null,
          nextCursor: null,
          hasMore: false,
        }),
      ),
    );
    expect(cardTickers(container)).toHaveLength(4);
  });
});
