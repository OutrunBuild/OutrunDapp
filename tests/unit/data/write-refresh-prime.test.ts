import { describe, expect, it, vi } from 'vitest';

const getVerse = vi.hoisted(() => vi.fn(async () => null));

vi.mock('next/server', () => ({ after: vi.fn() }));
vi.mock('../../../lib/data/onchain-source', () => ({
  clearDiscoveryListCache: vi.fn(),
  getVerse,
  invalidateVerseConfig: vi.fn(),
}));
vi.mock('../../../lib/data/graph/graph-repository', () => ({ getGraphRepository: vi.fn() }));
vi.mock('../../../lib/data/metrics-repository', () => ({ invalidateRankedPages: vi.fn() }));
vi.mock('../../../lib/data/repository', () => ({ getOnchainRepository: vi.fn() }));
vi.mock('../../../lib/data/recompute', () => ({ recomputeVerse: vi.fn() }));
vi.mock('../../../lib/data/write-refresh-core', () => ({
  orchestrateVerseRefresh: async (
    deps: { primeVerse: (verseId: string) => Promise<unknown> },
    input: { verseId: string },
  ) => {
    await deps.primeVerse(input.verseId);
  },
}));

import { refreshVerseAfterWrite } from '../../../lib/data/write-refresh';

describe('refreshVerseAfterWrite prime', () => {
  it('warms the verse once with the write chain rather than loading two full copies', async () => {
    getVerse.mockClear();
    await refreshVerseAfterWrite({ chainId: 11155111, verseId: '42' });
    expect(getVerse).toHaveBeenCalledTimes(1);
    expect(getVerse).toHaveBeenCalledWith('42', 11155111);
  });
});
