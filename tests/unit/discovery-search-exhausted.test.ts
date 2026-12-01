// @vitest-environment jsdom
// Search cap notice: the 20-page cap must be announced only when it actually truncated the
// results. A search whose last row lands on page 20 shows its final rows without the
// "refine keywords" notice; a truncated search shows it; earlier pages never show it.
// next/link + next/navigation are stubbed (unit scope: notice gating, not routing).
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';

vi.mock('next/link', () => ({
  default: (props: Record<string, unknown>) => createElement('a', props),
}));
vi.mock('next/navigation', () => ({
  usePathname: () => '/memeverse/explore',
  useRouter: () => ({ replace: vi.fn(), prefetch: vi.fn(), push: vi.fn() }),
}));

class StubObserver {
  observe() {}
  disconnect() {}
}
vi.stubGlobal('IntersectionObserver', StubObserver);

import { DiscoveryBrowser } from '../../components/discovery/discovery-browser';
import { sampleChains, sampleVerse } from '../support/verse';

afterEach(() => {
  cleanup();
});

type BrowserProps = Parameters<typeof DiscoveryBrowser>[0];

const CHAIN_ID = sampleChains[0]!.chainId;

function browserProps(overrides: Partial<BrowserProps> = {}): BrowserProps {
  return {
    locale: 'en',
    verses: [sampleVerse({ id: '42', symbol: 'OMNI' })],
    chains: sampleChains,
    chainIds: [CHAIN_ID],
    unavailableChainIds: [],
    hasMore: false,
    truncated: false,
    initialPage: 1,
    initialCursor: null,
    nextCursor: null,
    source: 'graph',
    initialStage: 'genesis',
    initialSort: 'createtime',
    initialOrder: 'desc',
    initialChain: String(CHAIN_ID),
    initialMode: 'all',
    initialQuery: 'doge',
    ...overrides,
  };
}

function capNotice(container: HTMLElement) {
  return container.querySelector('.economy-card__signal-note');
}

describe('DiscoveryBrowser search cap notice', () => {
  it('hides the notice when the results end at the cap page', () => {
    const { container } = render(
      createElement(DiscoveryBrowser, browserProps({ initialPage: 20 })),
    );
    expect(capNotice(container)).toBeNull();
  });

  it('shows the notice when the cap actually truncated the results', () => {
    const { container } = render(
      createElement(DiscoveryBrowser, browserProps({ initialPage: 20, truncated: true })),
    );
    expect(capNotice(container)?.textContent).toContain('Refine your keywords');
  });

  it('keeps the notice off before the cap even when rows remain', () => {
    const { container } = render(
      createElement(DiscoveryBrowser, browserProps({ initialPage: 3, truncated: true })),
    );
    expect(capNotice(container)).toBeNull();
  });
});
