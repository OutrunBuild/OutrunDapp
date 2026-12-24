// @vitest-environment jsdom
// Empty-state cause split: a filtered miss, an empty stage and an unreadable data path must not
// share one "No Matches" copy — with no filters its Clear action serializes the current URL back.
// An unreadable data path renders the error state (danger tone + Retry + the other chains), never
// silence and never a result-shaped assertion (patterns.md §5).
// next/link + next/navigation are stubbed (unit scope: state rendering, not routing).
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

vi.mock('next/link', () => ({
  default: (props: Record<string, unknown>) => createElement('a', props),
  // The empty-state CTA (NavCta) reads the link's navigation status; the stub keeps it idle.
  useLinkStatus: () => ({ pending: false }),
}));
// The error-state Retry re-reads through router.refresh(): share the router instance so the
// click can be asserted.
const { router } = vi.hoisted(() => ({
  router: { replace: vi.fn(), prefetch: vi.fn(), push: vi.fn(), refresh: vi.fn() },
}));
vi.mock('next/navigation', () => ({
  usePathname: () => '/memeverse/explore',
  useRouter: () => router,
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
  router.refresh.mockClear();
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

  it('renders an error state, never a no-match assertion, when every data rung failed', () => {
    const { container } = render(createElement(DiscoveryBrowser, emptyProps({ source: 'none' })));
    const alert = container.querySelector('[role="alert"]');
    expect(alert?.querySelector('h3')?.textContent).toBe('Could Not Load Communities');
    expect(alert?.querySelector('p')?.textContent).toBe(
      'We could not read the list right now. Retry in a moment, or try another chain.',
    );
    expect(container.querySelector('.empty-state:not([data-tone="danger"])')).toBeNull();
    expect(container.textContent).not.toContain('No Matches');
  });

  it('retries the read from the error state without leaving the page', () => {
    render(createElement(DiscoveryBrowser, emptyProps({ source: 'none' })));
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(router.refresh).toHaveBeenCalledOnce();
    expect(router.push).not.toHaveBeenCalled();
  });

  it('offers the other chains as the adjustment path out of a failed read', () => {
    const { container } = render(
      createElement(
        DiscoveryBrowser,
        emptyProps({ source: 'none', chainIds: sampleChains.map((chain) => chain.chainId) }),
      ),
    );
    const links = [...container.querySelectorAll('.discovery-results a')].map((anchor) => ({
      label: anchor.textContent?.trim(),
      href: anchor.getAttribute('href') ?? '',
    }));
    expect(links).toEqual([
      { label: 'Base Sepolia', href: expect.stringContaining('chain=84532') },
      { label: 'Ethereum Sepolia', href: expect.stringContaining('chain=11155111') },
    ]);
  });

  it('keeps the error state on a hard failure even while a filter is active', () => {
    const { container } = render(
      createElement(DiscoveryBrowser, emptyProps({ source: 'none', initialQuery: 'doge' })),
    );
    expect(container.querySelector('[role="alert"]')).not.toBeNull();
    expect(container.textContent).not.toContain('No Matches');
  });

  it('localizes the error state', () => {
    const { container } = render(
      createElement(DiscoveryBrowser, emptyProps({ locale: 'zh', source: 'none' })),
    );
    expect(container.querySelector('[role="alert"] h3')?.textContent).toBe('无法加载社区列表');
    expect(screen.getByRole('button', { name: '重试' })).toBeTruthy();
  });

  it('surfaces the error above the rows kept from earlier windows when a continuation fails', () => {
    const page1 = [
      sampleVerse({ id: '1', symbol: 'AAA' }),
      sampleVerse({ id: '2', symbol: 'BBB' }),
    ];
    const { container, rerender } = render(
      createElement(DiscoveryBrowser, emptyProps({ verses: page1, nextCursor: 'CURSOR-2' })),
    );
    expect(container.querySelector('[role="alert"]')).toBeNull();
    rerender(
      createElement(
        DiscoveryBrowser,
        emptyProps({ verses: [], initialCursor: 'CURSOR-2', nextCursor: null, source: 'none' }),
      ),
    );
    expect(container.querySelectorAll('.economy-card')).toHaveLength(2);
    expect(container.querySelector('[role="alert"] h3')?.textContent).toBe(
      'Could Not Load Communities',
    );
  });

  it('disables derived sort options silently (no banner) across genesis/locked/unlocked in en and zh', () => {
    const enView = render(
      createElement(
        DiscoveryBrowser,
        emptyProps({
          locale: 'en',
          initialStage: 'genesis',
          initialSort: 'createtime',
          derivedSortsDisabled: true,
        }),
      ),
    );
    expect(enView.container.querySelector('[role="alert"]')).toBeNull();
    const enTrigger = enView.container.querySelector('#discovery-sort') as HTMLElement;
    expect(enTrigger).not.toBeNull();
    expect(enTrigger.textContent).toContain('Created Time');
    fireEvent.keyDown(enTrigger, { key: 'ArrowDown' });
    const enOptions = screen.getAllByRole('option');
    const enSize = enOptions.find((el) => el.textContent?.includes('Total raised'));
    const enCreate = enOptions.find((el) => el.textContent?.includes('Created Time'));
    const enEnd = enOptions.find((el) => el.textContent?.toLowerCase().includes('deadline'));
    expect(enSize).toBeDefined();
    expect(enCreate).toBeDefined();
    expect(enEnd).toBeDefined();
    expect(enSize!.getAttribute('aria-disabled')).toBe('true');
    expect(enSize!.textContent).toContain('Unavailable');
    expect(enCreate!.getAttribute('aria-disabled')).not.toBe('true');
    expect(enEnd!.getAttribute('aria-disabled')).not.toBe('true');
    enView.unmount();

    const lockedView = render(
      createElement(
        DiscoveryBrowser,
        emptyProps({
          locale: 'en',
          initialStage: 'locked',
          initialSort: 'createtime',
          derivedSortsDisabled: true,
        }),
      ),
    );
    expect(lockedView.container.querySelector('[role="alert"]')).toBeNull();
    fireEvent.keyDown(lockedView.container.querySelector('#discovery-sort') as HTMLElement, {
      key: 'ArrowDown',
    });
    const lockedOptions = screen.getAllByRole('option');
    const lockedUnlock = lockedOptions.find((el) => el.textContent?.includes('Unlock Time'));
    const lockedMcap = lockedOptions.find((el) => el.textContent?.includes('Market Cap'));
    expect(lockedUnlock).toBeDefined();
    expect(lockedMcap).toBeDefined();
    expect(lockedUnlock!.getAttribute('aria-disabled')).not.toBe('true');
    expect(lockedMcap!.getAttribute('aria-disabled')).toBe('true');
    lockedView.unmount();

    const zhView = render(
      createElement(
        DiscoveryBrowser,
        emptyProps({
          locale: 'zh',
          initialStage: 'unlocked',
          initialSort: 'createtime',
          derivedSortsDisabled: true,
        }),
      ),
    );
    expect(zhView.container.querySelector('[role="alert"]')).toBeNull();
    const zhTrigger = zhView.container.querySelector('#discovery-sort') as HTMLElement;
    expect(zhTrigger).not.toBeNull();
    expect(zhTrigger.textContent).toContain('创建时间');
    fireEvent.keyDown(zhTrigger, { key: 'ArrowDown' });
    const zhOptions = screen.getAllByRole('option');
    const zhVol = zhOptions.find((el) => el.textContent?.includes('24h'));
    const zhCreate = zhOptions.find((el) => el.textContent?.includes('创建时间'));
    expect(zhVol).toBeDefined();
    expect(zhCreate).toBeDefined();
    expect(zhVol!.getAttribute('aria-disabled')).toBe('true');
    expect(zhVol!.textContent).toContain('暂不可用');
    expect(zhCreate!.getAttribute('aria-disabled')).not.toBe('true');
  });
});
