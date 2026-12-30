// Discovery page wiring: ranked lists advance by cursor (Task 12 repository), keyword search
// keeps the page axis, and old ?page= links fall back to the first ranked page.
// The server component is called directly (no DOM render) and its DiscoveryBrowser props are
// inspected — this pins the cursor handed to the data layer and the props handed to the client.
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const dataMock = vi.hoisted(() => ({
  getDisplayAccount: vi.fn(),
  getChains: vi.fn(),
  getChainVersePage: vi.fn(),
  getRankedVerseRows: vi.fn(),
  getDiscoveryChainOptions: vi.fn(),
  chainPageSource: vi.fn(),
}));

vi.mock('@/lib/data/site-data', () => dataMock);

import { DiscoveryBrowser } from '../../components/discovery/discovery-browser';
import { DiscoveryPage } from '../../components/discovery/discovery-page';
import { sampleVerse } from '../support/verse';

const CHAIN = 11155111;
const verse = sampleVerse({ id: '42', symbol: 'OMNI', stage: 'locked' });

function findBrowser(node: ReactNode): ReactElement<Record<string, unknown>> | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findBrowser(child);
      if (found) return found;
    }
    return null;
  }
  if (!isValidElement(node)) return null;
  if (node.type === DiscoveryBrowser) return node as ReactElement<Record<string, unknown>>;
  return findBrowser((node.props as { children?: ReactNode }).children);
}

async function renderPage(searchParams: Record<string, string | string[] | undefined>) {
  const element = await DiscoveryPage({ locale: 'en', searchParams });
  const browser = findBrowser(element);
  if (!browser) throw new Error('DiscoveryBrowser not found in the page tree');
  return browser.props;
}

beforeEach(() => {
  dataMock.getDisplayAccount.mockReset().mockResolvedValue({ address: '', sourceRef: 'test' });
  dataMock.getChains.mockReset().mockResolvedValue([]);
  dataMock.getChainVersePage
    .mockReset()
    .mockImplementation((_chainId: number) =>
      Promise.resolve({ rows: [], hasMore: false, chainIds: [CHAIN] }),
    );
  dataMock.getRankedVerseRows
    .mockReset()
    .mockResolvedValue({ rows: [verse], nextCursor: 'CURSOR-NEXT', source: 'db' });
  dataMock.getDiscoveryChainOptions
    .mockReset()
    .mockReturnValue([{ chainId: CHAIN, available: true }]);
  dataMock.chainPageSource
    .mockReset()
    .mockImplementation((page: { chainIds: number[] }) =>
      page.chainIds.length === 0 ? 'none' : 'graph',
    );
});

describe('DiscoveryPage ranked list axis', () => {
  it('passes the cursor through verbatim and relays each fresh window', async () => {
    const verseB = sampleVerse({ id: '43', symbol: 'OMNI', stage: 'locked' });
    dataMock.getRankedVerseRows
      .mockResolvedValueOnce({ rows: [verse], nextCursor: 'CURSOR-NEXT', source: 'db' })
      .mockResolvedValueOnce({ rows: [verseB], nextCursor: 'CURSOR-LATER', source: 'live' });
    const params = { stage: 'locked', sort: 'marketcap', chain: String(CHAIN), cursor: 'CURSOR-1' };
    const first = await renderPage(params);
    const second = await renderPage(params);

    const calls = dataMock.getRankedVerseRows.mock.calls;
    expect(calls).toHaveLength(2);
    expect(calls[0]![0]).toEqual(
      expect.objectContaining({
        chainId: CHAIN,
        stage: 'locked',
        sort: 'marketcap',
        cursor: 'CURSOR-1',
      }),
    );
    expect(calls[1]![0]).toEqual(
      expect.objectContaining({
        chainId: CHAIN,
        stage: 'locked',
        sort: 'marketcap',
        cursor: 'CURSOR-1',
      }),
    );
    expect(first.verses).toEqual([verse]);
    expect(second.verses).toEqual([verseB]);
    expect(first.initialCursor).toBe('CURSOR-1');
    expect(second.initialCursor).toBe('CURSOR-1');
    expect(first.nextCursor).toBe('CURSOR-NEXT');
    expect(second.nextCursor).toBe('CURSOR-LATER');
    expect(first.source).toBe('db');
    expect(second.source).toBe('live');
  });

  it('treats an old ?page= link without a cursor as the first ranked page', async () => {
    const props = await renderPage({ stage: 'genesis', page: '4' });

    expect(dataMock.getRankedVerseRows).toHaveBeenCalledWith(
      expect.objectContaining({ cursor: null, limit: 24 }),
    );
    expect(props.initialPage).toBe(1);
    expect(props.initialCursor).toBeNull();
  });

  it('advances a ranked list by cursor only (never writes page state)', async () => {
    const props = await renderPage({ stage: 'locked', chain: String(CHAIN), cursor: 'CURSOR-2' });
    expect(props.initialPage).toBe(1);
    expect(props.initialCursor).toBe('CURSOR-2');
  });

  it('defaults to the first indexed chain and marks unindexed ones unavailable', async () => {
    const indexed = 84532;
    dataMock.getDiscoveryChainOptions.mockReturnValue([
      { chainId: CHAIN, available: false },
      { chainId: indexed, available: true },
    ]);

    const props = await renderPage({ stage: 'genesis' });

    expect(props.initialChain).toBe(String(indexed));
    expect(props.unavailableChainIds).toEqual([CHAIN]);
    expect(dataMock.getRankedVerseRows).toHaveBeenCalledWith(
      expect.objectContaining({ chainId: indexed }),
    );
  });

  it('never reports keyword truncation on the ranked axis', async () => {
    const props = await renderPage({ stage: 'locked', chain: String(CHAIN) });

    expect(props.truncated).toBe(false);
  });

  it('redirects to canonical effectiveSort URL (dropping stale cursor) when live falls back from a capped derived sort', async () => {
    dataMock.getRankedVerseRows.mockResolvedValueOnce({
      rows: [verse],
      nextCursor: 'CURSOR-CREATETIME',
      source: 'live',
      effectiveSort: 'createtime',
      derivedSortsDisabled: true,
    });

    let caught: unknown = null;
    try {
      await renderPage({
        stage: 'genesis',
        sort: 'size',
        order: 'asc',
        mode: 'fast',
        chain: String(CHAIN),
        cursor: 'STALE-DERIVED',
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toBe('NEXT_REDIRECT');
    const digest = (caught as { digest?: string }).digest ?? '';
    const target = digest.split(';')[2] ?? '';
    const url = new URL(target, 'https://outrun.test');
    expect(url.pathname).toBe('/memeverse/explore');
    expect(url.searchParams.get('stage')).toBe('genesis');
    expect(url.searchParams.get('sort')).toBe('createtime');
    expect(url.searchParams.get('order')).toBe('asc');
    expect(url.searchParams.get('mode')).toBe('fast');
    expect(url.searchParams.get('chain')).toBe(String(CHAIN));
    expect(url.searchParams.has('cursor')).toBe(false);
  });

  it('forwards derivedSortsDisabled on createtime when cap is active without redirecting', async () => {
    dataMock.getRankedVerseRows.mockResolvedValueOnce({
      rows: [verse],
      nextCursor: 'CURSOR-CREATETIME',
      source: 'live',
      derivedSortsDisabled: true,
    });

    const props = await renderPage({ stage: 'locked', sort: 'createtime', chain: String(CHAIN) });

    expect(props.initialSort).toBe('createtime');
    expect(props.derivedSortsDisabled).toBe(true);
    expect(props.nextCursor).toBe('CURSOR-CREATETIME');
  });
});

describe('DiscoveryPage keyword search axis', () => {
  it('keeps ?page= for search and never calls the ranked repository', async () => {
    const props = await renderPage({ query: 'doge', page: '3' });

    expect(dataMock.getRankedVerseRows).not.toHaveBeenCalled();
    expect(dataMock.getChainVersePage).toHaveBeenCalledWith(
      CHAIN,
      { query: 'doge' },
      24,
      48,
      'createtime',
      'desc',
    );
    expect(props.initialPage).toBe(3);
    expect(props.initialQuery).toBe('doge');
    expect(props.initialCursor).toBeNull();
  });

  it('clamps search to the 20-page cap', async () => {
    const props = await renderPage({ query: 'doge', page: '99' });

    expect(dataMock.getChainVersePage).toHaveBeenCalledWith(
      CHAIN,
      { query: 'doge' },
      24,
      456,
      'createtime',
      'desc',
    );
    expect(props.initialPage).toBe(20);
  });

  it('carries the truncation fact beside the capped continuation flag', async () => {
    dataMock.getChainVersePage.mockResolvedValueOnce({
      rows: [],
      hasMore: true,
      chainIds: [CHAIN],
    });

    const props = await renderPage({ query: 'doge', page: '20' });

    expect(props.initialPage).toBe(20);
    expect(props.truncated).toBe(true);
    // The continuation flag still folds in the cap so the scroll cannot advance past page 20
    expect(props.hasMore).toBe(false);
  });

  it('does not report truncation when the results end at the cap page', async () => {
    const props = await renderPage({ query: 'doge', page: '20' });

    expect(props.initialPage).toBe(20);
    expect(props.truncated).toBe(false);
    expect(props.hasMore).toBe(false);
  });
});
