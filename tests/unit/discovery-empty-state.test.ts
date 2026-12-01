// @vitest-environment jsdom
// Empty-state cause split: a filtered miss, an empty stage and an unreadable data path must not
// share one "No Matches" copy — with no filters its Clear action serializes the current URL back.
// next/link + next/navigation are stubbed (unit scope: empty-state rendering, not routing).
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
import { sampleChains } from '../support/verse';

afterEach(() => {
  cleanup();
});

type BrowserProps = Parameters<typeof DiscoveryBrowser>[0];

const CHAIN_ID = sampleChains[0].chainId;

function emptyProps(overrides: Partial<BrowserProps> = {}): BrowserProps {
  return {
    locale: 'en',
    verses: [],
    chains: sampleChains,
    chainIds: [CHAIN_ID],
    unavailableChainIds: [],
    hasMore: false,
    truncated: false,
    initialPage: 1,
    initialCursor: null,
    nextCursor: null,
    source: 'db',
    initialStage: 'genesis',
    initialSort: 'createtime',
    initialOrder: 'desc',
    initialChain: String(CHAIN_ID),
    initialMode: 'all',
    initialQuery: '',
    ...overrides,
  };
}

function emptyState(container: HTMLElement) {
  return container.querySelector('.empty-state');
}

describe('DiscoveryBrowser empty state', () => {
  it('zero genesis data offers the create CTA instead of a no-op clear', () => {
    const { container } = render(createElement(DiscoveryBrowser, emptyProps()));
    const empty = emptyState(container);
    expect(empty?.querySelector('h3')?.textContent).toBe('No Genesis Verse Yet');
    expect(empty?.querySelector('p')?.textContent).toBe(
      'Be the first to launch one on this chain.',
    );
    expect(empty?.querySelector('a')?.getAttribute('href')).toBe('/memeverse/launch');
  });

  it('a filtered miss keeps No Matches and a clear action that drops the query', () => {
    const { container } = render(
      createElement(DiscoveryBrowser, emptyProps({ initialQuery: 'doge' })),
    );
    const empty = emptyState(container);
    expect(empty?.querySelector('h3')?.textContent).toBe('No Matches');
    expect(empty?.querySelector('p')?.textContent).toBe(
      'Try another keyword, or reset the filters.',
    );
    const href = empty?.querySelector('a')?.getAttribute('href') ?? '';
    expect(href).not.toContain('query=');
    expect(href).toContain('stage=genesis');
  });

  it('a mode-only filter counts as a filtered miss', () => {
    const { container } = render(
      createElement(DiscoveryBrowser, emptyProps({ initialMode: 'fast' })),
    );
    const empty = emptyState(container);
    expect(empty?.querySelector('h3')?.textContent).toBe('No Matches');
    expect(empty?.querySelector('a')?.getAttribute('href') ?? '').not.toContain('mode=');
  });

  it('an empty locked stage points back to genesis rather than to create', () => {
    const { container } = render(
      createElement(DiscoveryBrowser, emptyProps({ initialStage: 'locked' })),
    );
    const empty = emptyState(container);
    expect(empty?.querySelector('h3')?.textContent).toBe('No Verse at This Stage Yet');
    expect(empty?.querySelector('p')?.textContent).toBe(
      'Communities show up here once they reach this stage.',
    );
    const href = empty?.querySelector('a')?.getAttribute('href') ?? '';
    expect(href).toContain('stage=genesis');
    expect(href).not.toContain('/memeverse/launch');
  });

  it('a readable live page keeps the zero-data copy (live only answers when the subgraph did)', () => {
    const { container } = render(createElement(DiscoveryBrowser, emptyProps({ source: 'live' })));
    expect(emptyState(container)?.querySelector('h3')?.textContent).toBe('No Genesis Verse Yet');
  });

  it('localizes the create CTA', () => {
    const { container } = render(createElement(DiscoveryBrowser, emptyProps({ locale: 'zh' })));
    const empty = emptyState(container);
    expect(empty?.querySelector('h3')?.textContent).toBe('还没有创世中的 Verse');
    expect(empty?.querySelector('a')?.getAttribute('href')).toBe('/zh/memeverse/launch');
  });

  it('renders no assertion when every data rung failed', () => {
    const { container } = render(createElement(DiscoveryBrowser, emptyProps({ source: 'none' })));
    expect(emptyState(container)).toBeNull();
  });

  it('renders no assertion on a hard failure even while a filter is active', () => {
    const { container } = render(
      createElement(DiscoveryBrowser, emptyProps({ source: 'none', initialQuery: 'doge' })),
    );
    expect(emptyState(container)).toBeNull();
  });
});
