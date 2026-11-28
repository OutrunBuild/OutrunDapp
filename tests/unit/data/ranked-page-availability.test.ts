// Ranked-page availability: a failed chain subgraph reaches the live loader as an empty page with
// an empty chain option set. That must reach the discovery page as `none` (silent), never as an
// empty result set — the empty state keys "no Verse yet" off a non-`none` source. An empty page is
// also never kept as last-good, so a later outage cannot replay it as a readable empty page.
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../lib/data/onchain-source', () => ({
  getChainVersePage: vi.fn(),
}));

import { getChainVersePage } from '../../../lib/data/onchain-source';
import { chainPageSource, createMetricsRepository } from '../../../lib/data/metrics-repository';
import type { Verse } from '../../../lib/data/domain';

const params = { chainId: 421614, stage: 'genesis' };
const chainPage = (rows: Verse[], chainIds: number[]) => ({
  rows,
  hasMore: false,
  chainIds,
});

function repository(now: () => number) {
  return createMetricsRepository({
    sourceMode: 'live',
    now,
    priceOf: async () => null,
    loadCards: async () => new Map(),
  });
}

beforeEach(() => {
  vi.mocked(getChainVersePage).mockReset();
});

describe('ranked page availability', () => {
  it('labels a direct chain-page read: unavailable is none, readable is graph', () => {
    expect(chainPageSource({ chainIds: [] })).toBe('none');
    expect(chainPageSource({ chainIds: [421614] })).toBe('graph');
  });

  it('reports none when the chain subgraph is unavailable', async () => {
    vi.mocked(getChainVersePage).mockResolvedValue(chainPage([], []));
    const result = await repository(Date.now).getRankedVerseRows(params);
    expect(result).toEqual({ rows: [], nextCursor: null, source: 'none' });
  });

  it('reports live for a readable empty page', async () => {
    vi.mocked(getChainVersePage).mockResolvedValue(chainPage([], [421614]));
    const result = await repository(Date.now).getRankedVerseRows(params);
    expect(result.source).toBe('live');
    expect(result.rows).toEqual([]);
  });

  it('does not replay a readable empty page after a later outage', async () => {
    let now = 1_000;
    const repo = repository(() => now);
    vi.mocked(getChainVersePage).mockResolvedValueOnce(chainPage([], [421614]));
    expect((await repo.getRankedVerseRows(params)).source).toBe('live');

    now += 11_000; // past the 10 s page cache, still inside the last-good LRU
    vi.mocked(getChainVersePage).mockResolvedValueOnce(chainPage([], []));
    expect((await repo.getRankedVerseRows(params)).source).toBe('none');
  });
});
