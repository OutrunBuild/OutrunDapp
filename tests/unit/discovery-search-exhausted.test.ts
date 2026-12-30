// @vitest-environment jsdom
// Search cap notice: the 20-page cap must be announced only when it actually truncated the
// results. A search whose last row lands on page 20 shows its final rows without the
// "refine keywords" notice; a truncated search shows it; earlier pages never show it.
// next/link + next/navigation are stubbed (unit scope: notice gating, not routing).
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';

import {
  discoveryBrowserProps,
  discoveryLinkMock,
  discoveryNavigationMock,
  installIntersectionObserverStub,
} from '../support/discovery';
import { sampleChains, sampleVerse } from '../support/verse';

vi.mock('next/link', () => discoveryLinkMock());
vi.mock('next/navigation', () => discoveryNavigationMock());

installIntersectionObserverStub();

import { DiscoveryBrowser } from '../../components/discovery/discovery-browser';

afterEach(() => {
  cleanup();
});

type BrowserProps = Parameters<typeof DiscoveryBrowser>[0];

const CHAIN_ID = sampleChains[0]!.chainId;

function browserProps(overrides: Partial<BrowserProps> = {}): BrowserProps {
  return discoveryBrowserProps(
    {
      verses: [sampleVerse({ id: '42', symbol: 'OMNI' })],
      chainIds: [CHAIN_ID],
      source: 'graph',
      initialQuery: 'doge',
    },
    overrides,
  );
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
