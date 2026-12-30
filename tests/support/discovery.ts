// DiscoveryBrowser component-test harness: routing stubs (unit scope is state rendering, not
// routing), the IntersectionObserver global jsdom lacks, and the 17-field props scaffold the
// suites share. Factories stay lazy so top-level `vi.mock(...)` calls keep Vitest's hoisting.
import { createElement } from 'react';
import { vi } from 'vitest';

import type { DiscoveryBrowser } from '../../components/discovery/discovery-browser';
import { sampleChains } from './verse';

type BrowserProps = Parameters<typeof DiscoveryBrowser>[0];

export function installIntersectionObserverStub(): void {
  class StubObserver {
    observe() {}
    disconnect() {}
  }
  vi.stubGlobal('IntersectionObserver', StubObserver);
}

export function discoveryLinkMock({ useLinkStatus = false } = {}) {
  return {
    default: (props: Record<string, unknown>) => createElement('a', props),
    ...(useLinkStatus ? { useLinkStatus: () => ({ pending: false }) } : {}),
  };
}

export function discoveryNavigationMock(
  router: {
    replace: () => unknown;
    prefetch: () => unknown;
    push: () => unknown;
    refresh?: () => unknown;
  } = {
    replace: vi.fn(),
    prefetch: vi.fn(),
    push: vi.fn(),
  },
) {
  return {
    usePathname: () => '/memeverse/explore',
    useRouter: () => router,
  };
}

export function discoveryBrowserProps(
  base: Partial<BrowserProps> = {},
  overrides: Partial<BrowserProps> = {},
): BrowserProps {
  const chainIds = base.chainIds ?? [];
  return {
    locale: 'en',
    verses: [],
    chains: sampleChains,
    chainIds,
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
    initialChain: String(chainIds[0] ?? 1),
    initialMode: 'all',
    initialQuery: '',
    ...base,
    ...overrides,
  };
}
