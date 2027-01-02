import { describe, expect, it, vi } from 'vitest';

import {
  CURSOR_VERSION,
  decodeCursor,
  encodeCursor,
  verseListFingerprint,
} from '../../../lib/data/cursor';
import {
  MetricsApiClientError,
  type MetricsApiClient,
  type MetricsApiRankedRequest,
  type MetricsApiRankedResponse,
} from '../../../lib/data/metrics-api-client';
import {
  createMetricsRepository,
  selectMetricsSource,
  type MetricsRepositoryDeps,
} from '../../../lib/data/metrics-repository';

const CHAIN = 421614;
const CURSOR_KEY = 'repository-test-cursor-key';

function rawRow(id: number, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    verse_id: String(id),
    chain_id: CHAIN,
    stage: 'genesis',
    raise_asset: 'UUSD',
    sort_text: `${id}.000000`,
    created_at: '2026-01-01T00:00:00.000000Z',
    ends_at: null,
    unlocks_at: null,
    flash_genesis: false,
    landed_chain_ids: [CHAIN],
    market_cap_uasset: '1000000000000000000',
    size_uasset: null,
    omni_raised: null,
    omni_holders: null,
    partial_holders: null,
    volume_uasset_24h: '0',
    staking_apr: null,
    treasury_usd: null,
    genesis_raised: '0',
    leverage_interest: '0',
    preorder_raised: '0',
    local_holders: 0,
    progress_sort: `${id}.000000`,
    ...overrides,
  };
}

function rowsResponse(
  rows: Record<string, unknown>[],
  overrides: Partial<Extract<MetricsApiRankedResponse, { kind: 'rows' }>> = {},
): MetricsApiRankedResponse {
  return {
    kind: 'rows',
    sortApplied: 'progress',
    fallbackToDefault: false,
    rankedAssets: null,
    rows,
    prices: { UUSD: '1.00000000', UETH: '2.00000000', UBNB: null },
    ...overrides,
  };
}

function repository(apiClient: MetricsApiClient, overrides: Partial<MetricsRepositoryDeps> = {}) {
  return createMetricsRepository({
    sourceMode: 'api',
    apiClient,
    cursorKey: CURSOR_KEY,
    loadCards: async () => new Map(),
    livePage: async () => ({ rows: [], hasMore: false }),
    now: () => 1_000_000,
    ...overrides,
  });
}

describe('metrics repository api mode', () => {
  it('returns hydrated rows with zero price lookups and sends fixed overfetch', async () => {
    const ranked = vi.fn(async (_request: MetricsApiRankedRequest) =>
      rowsResponse([
        rawRow(1, {
          raise_asset: 'UETH',
          market_cap_uasset: '1000000000000000000',
        }),
      ]),
    );
    const priceOf = vi.fn(async () => 99);
    const repo = repository({ ranked, totals: vi.fn() }, { priceOf });
    const result = await repo.getRankedVerseRows({
      chainId: CHAIN,
      stage: 'genesis',
      sort: 'marketcap',
      order: 'desc',
      limit: 24,
    });
    expect(result.source).toBe('api');
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]?.id).toBe('1');
    expect(result.rows[0]?.marketCapUsd).toBe(2);
    expect(result.rows[0]?.sourceRef).toBe(`postgres:${CHAIN}`);
    expect(priceOf).not.toHaveBeenCalled();
    expect(ranked).toHaveBeenCalledWith(
      expect.objectContaining({
        chainId: CHAIN,
        stage: 'genesis',
        mode: 'all',
        sort: 'marketcap',
        order: 'desc',
        limit: 24,
        overfetch: 8,
        position: null,
      }),
    );
  });

  it('encodes a cursor from raw rows and forwards its boundary on the next page', async () => {
    const rows = Array.from({ length: 12 }, (_, index) => rawRow(index + 1));
    const ranked = vi
      .fn<(request: MetricsApiRankedRequest) => Promise<MetricsApiRankedResponse>>()
      .mockResolvedValueOnce(rowsResponse(rows))
      .mockResolvedValueOnce(rowsResponse([rawRow(3)]));
    const repo = repository({ ranked, totals: vi.fn() });
    const first = await repo.getRankedVerseRows({
      chainId: CHAIN,
      stage: 'genesis',
      sort: 'progress',
      order: 'desc',
      limit: 2,
    });
    expect(first.source).toBe('api');
    expect(first.rows.map((row) => row.id)).toEqual(['1', '2']);
    expect(first.nextCursor).not.toBeNull();
    const decoded = decodeCursor(first.nextCursor, CURSOR_KEY);
    expect(decoded?.seg['*']).toEqual({ v: '2.000000', id: '2' });

    const second = await repo.getRankedVerseRows({
      chainId: CHAIN,
      stage: 'genesis',
      sort: 'progress',
      order: 'desc',
      limit: 2,
      cursor: first.nextCursor,
    });
    expect(second.source).toBe('api');
    expect(ranked).toHaveBeenCalledTimes(2);
    expect(ranked.mock.calls[1]?.[0]).toMatchObject({
      position: { seg: { '*': { v: '2.000000', id: '2' } } },
    });
  });

  it('keeps negative progress boundaries valid, rejects negatives elsewhere, and canonicalizes cache keys', async () => {
    const ranked = vi.fn(async (_request: MetricsApiRankedRequest) => rowsResponse([rawRow(3)]));
    const repo = repository({ ranked, totals: vi.fn() });
    const fp = verseListFingerprint({
      chainId: CHAIN,
      stage: 'genesis',
      mode: 'all',
      query: '',
      sort: 'progress',
      order: 'desc',
    });
    const negativeCursor = encodeCursor(
      {
        v: CURSOR_VERSION,
        fp,
        seg: { '*': { v: '-5.000000', id: '2' } },
      },
      CURSOR_KEY,
    );
    await repo.getRankedVerseRows({
      chainId: CHAIN,
      stage: 'genesis',
      sort: 'progress',
      order: 'desc',
      cursor: negativeCursor,
    });
    expect(ranked.mock.calls[0]?.[0]).toMatchObject({
      position: { seg: { '*': { v: '-5.000000', id: '2' } } },
    });

    const treasuryFp = verseListFingerprint({
      chainId: CHAIN,
      stage: 'genesis',
      mode: 'all',
      query: '',
      sort: 'treasury',
      order: 'desc',
    });
    const badNegative = encodeCursor(
      { v: CURSOR_VERSION, fp: treasuryFp, seg: { '*': { v: '-5', id: '2' } } },
      CURSOR_KEY,
    );
    await repo.getRankedVerseRows({
      chainId: CHAIN,
      stage: 'genesis',
      sort: 'treasury',
      order: 'desc',
      cursor: badNegative,
    });
    expect(ranked.mock.calls[1]?.[0]).toMatchObject({ position: null });

    const invalidDate = encodeCursor(
      {
        v: CURSOR_VERSION,
        fp: verseListFingerprint({
          chainId: CHAIN,
          stage: 'genesis',
          mode: 'all',
          query: '',
          sort: 'createtime',
          order: 'desc',
        }),
        seg: { '*': { v: '2026-02-31T00:00:00Z', id: '2' } },
      },
      CURSOR_KEY,
    );
    await repo.getRankedVerseRows({
      chainId: CHAIN,
      stage: 'genesis',
      sort: 'createtime',
      order: 'desc',
      cursor: invalidDate,
    });
    expect(ranked.mock.calls[2]?.[0]).toMatchObject({ position: null });

    const overflowId = encodeCursor(
      {
        v: CURSOR_VERSION,
        fp,
        seg: { '*': { v: '5.000000', id: (2n ** 256n).toString() } },
      },
      CURSOR_KEY,
    );
    await repo.getRankedVerseRows({
      chainId: CHAIN,
      stage: 'genesis',
      sort: 'progress',
      order: 'desc',
      cursor: overflowId,
    });
    expect(ranked.mock.calls[3]?.[0]).toMatchObject({ position: null });

    // Two spellings of the same position share one cache entry.
    const spellingA = encodeCursor(
      { v: CURSOR_VERSION, fp, seg: { '*': { v: '-05.0', id: '2' } } },
      CURSOR_KEY,
    );
    const spellingB = encodeCursor(
      { v: CURSOR_VERSION, fp, seg: { '*': { v: '-5', id: '2' } } },
      CURSOR_KEY,
    );
    const freshRanked = vi.fn(async (_request: MetricsApiRankedRequest) =>
      rowsResponse([rawRow(3)]),
    );
    const freshRepo = repository({ ranked: freshRanked, totals: vi.fn() });
    await freshRepo.getRankedVerseRows({
      chainId: CHAIN,
      stage: 'genesis',
      sort: 'progress',
      order: 'desc',
      cursor: spellingA,
    });
    await freshRepo.getRankedVerseRows({
      chainId: CHAIN,
      stage: 'genesis',
      sort: 'progress',
      order: 'desc',
      cursor: spellingB,
    });
    expect(freshRanked).toHaveBeenCalledTimes(1);
  });

  it('returns nextCursor null when the backend falls back to default order', async () => {
    const ranked = vi.fn(async () =>
      rowsResponse([rawRow(1)], { fallbackToDefault: true, sortApplied: 'createtime' }),
    );
    const repo = repository({ ranked, totals: vi.fn() });
    const result = await repo.getRankedVerseRows({
      chainId: CHAIN,
      stage: 'genesis',
      sort: 'progress',
      order: 'desc',
    });
    expect(result.source).toBe('api');
    expect(result.nextCursor).toBeNull();
    expect(result.rows.map((row) => row.id)).toEqual(['1']);
  });

  it('passes rankedAssets into cross-asset cursor construction', async () => {
    const rows = Array.from({ length: 11 }, (_, index) =>
      rawRow(index + 1, {
        raise_asset: index % 2 === 0 ? 'UUSD' : 'UETH',
        sort_text: `${index + 1}`,
      }),
    );
    const rankedBoth = vi.fn(async (_request: MetricsApiRankedRequest) =>
      rowsResponse(rows, { rankedAssets: ['UUSD', 'UETH'] }),
    );
    const repoBoth = repository({ ranked: rankedBoth, totals: vi.fn() });
    const both = await repoBoth.getRankedVerseRows({
      chainId: CHAIN,
      stage: 'genesis',
      sort: 'marketcap',
      order: 'desc',
      limit: 2,
    });
    const decodedBoth = decodeCursor(both.nextCursor, CURSOR_KEY);
    expect(decodedBoth?.seg.UUSD).toEqual({ v: '1', id: '1' });
    expect(decodedBoth?.seg.UETH).toEqual({ v: '2', id: '2' });

    const rowsOne = rows.map((row, index) =>
      rawRow(index + 1, { raise_asset: 'UUSD', sort_text: `${index + 1}` }),
    );
    const rankedOne = vi.fn(async (_request: MetricsApiRankedRequest) =>
      rowsResponse(rowsOne, { rankedAssets: ['UUSD'] }),
    );
    const repoOne = repository({ ranked: rankedOne, totals: vi.fn() });
    const one = await repoOne.getRankedVerseRows({
      chainId: CHAIN,
      stage: 'genesis',
      sort: 'marketcap',
      order: 'desc',
      limit: 2,
    });
    const decodedOne = decodeCursor(one.nextCursor, CURSOR_KEY);
    expect(decodedOne?.seg.UUSD).toEqual({ v: '2', id: '2' });
    expect(decodedOne?.seg.UETH).toBeNull();
  });

  it('degrades unpriced-asset fallback to live and treats it as answered', async () => {
    const ranked = vi.fn(
      async (_request: MetricsApiRankedRequest): Promise<MetricsApiRankedResponse> => ({
        kind: 'fallback',
        reason: 'unpriced-asset',
      }),
    );
    const livePage = vi.fn(async () => ({ rows: [], hasMore: false }));
    const repo = repository({ ranked, totals: vi.fn() }, { livePage });
    const first = await repo.getRankedVerseRows({
      chainId: CHAIN,
      stage: 'genesis',
      sort: 'marketcap',
      order: 'desc',
    });
    expect(first.source).toBe('live');
    repo.invalidatePages();
    const second = await repo.getRankedVerseRows({
      chainId: CHAIN,
      stage: 'genesis',
      sort: 'marketcap',
      order: 'desc',
    });
    expect(second.source).toBe('live');
    expect(ranked).toHaveBeenCalledTimes(2);
    expect(livePage).toHaveBeenCalled();
  });

  it('caches NOT_READY for the gate TTL, clears totals cache, and bypasses it for a half-open probe', async () => {
    let nowMs = 1_000_000;
    const ranked = vi
      .fn<(request: MetricsApiRankedRequest) => Promise<MetricsApiRankedResponse>>()
      .mockRejectedValueOnce(new MetricsApiClientError('not_ready'))
      .mockRejectedValueOnce(new MetricsApiClientError('unavailable'))
      .mockResolvedValueOnce(rowsResponse([rawRow(1)]));
    const totals = vi.fn(async () => ({ deployedVerseCount: 7 }));
    const repo = repository({ ranked, totals }, { now: () => nowMs });
    expect(await repo.getMetricTotals()).toEqual({ deployedVerseCount: 7 });
    const blocked = await repo.getRankedVerseRows({
      chainId: CHAIN,
      stage: 'genesis',
      sort: 'progress',
      order: 'desc',
    });
    expect(blocked.source).toBe('live');
    expect(ranked).toHaveBeenCalledTimes(1);
    expect(await repo.getMetricTotals()).toBeNull();
    expect(totals).toHaveBeenCalledTimes(1);
    nowMs += 10_001;
    const stillBlocked = await repo.getRankedVerseRows({
      chainId: CHAIN,
      stage: 'genesis',
      sort: 'progress',
      order: 'desc',
    });
    expect(stillBlocked.source).toBe('live');
    expect(ranked).toHaveBeenCalledTimes(1);
    nowMs += 20_000;
    const attempted = await repo.getRankedVerseRows({
      chainId: CHAIN,
      stage: 'genesis',
      sort: 'progress',
      order: 'desc',
    });
    expect(attempted.source).toBe('live');
    expect(ranked).toHaveBeenCalledTimes(2);
    nowMs += 30_001;
    const recovered = await repo.getRankedVerseRows({
      chainId: CHAIN,
      stage: 'genesis',
      sort: 'progress',
      order: 'desc',
    });
    expect(recovered.source).toBe('api');
    expect(ranked).toHaveBeenCalledTimes(3);
  });

  it('opens the breaker after three timeouts and lets a half-open probe settle', async () => {
    let nowMs = 1_000_000;
    const ranked = vi.fn(
      async (_request: MetricsApiRankedRequest): Promise<MetricsApiRankedResponse> => {
        throw new MetricsApiClientError('timeout');
      },
    );
    const repo = repository({ ranked, totals: vi.fn() }, { now: () => nowMs });
    const request = () => {
      repo.invalidatePages();
      return repo.getRankedVerseRows({
        chainId: CHAIN,
        stage: 'genesis',
        sort: 'progress',
        order: 'desc',
      });
    };
    for (let index = 0; index < 4; index += 1) {
      const result = await request();
      expect(result.source).toBe('live');
    }
    expect(ranked).toHaveBeenCalledTimes(3);
    nowMs += 30_000;
    const probe = await request();
    expect(probe.source).toBe('live');
    expect(ranked).toHaveBeenCalledTimes(4);
  });

  it('releases a half-open probe on BUSY and recovers on the next cooldown', async () => {
    let nowMs = 1_000_000;
    const ranked = vi
      .fn<(request: MetricsApiRankedRequest) => Promise<MetricsApiRankedResponse>>()
      .mockRejectedValueOnce(new MetricsApiClientError('unavailable'))
      .mockRejectedValueOnce(new MetricsApiClientError('busy'))
      .mockResolvedValueOnce(rowsResponse([rawRow(1)]));
    const repo = repository({ ranked, totals: vi.fn() }, { now: () => nowMs });
    const request = () => {
      repo.invalidatePages();
      return repo.getRankedVerseRows({
        chainId: CHAIN,
        stage: 'genesis',
        sort: 'progress',
        order: 'desc',
      });
    };
    const failed = await request();
    expect(failed.source).toBe('live');
    const blocked = await request();
    expect(blocked.source).toBe('live');
    expect(ranked).toHaveBeenCalledTimes(1);
    nowMs += 30_000;
    const probe = await request();
    expect(probe.source).toBe('live');
    expect(ranked).toHaveBeenCalledTimes(2);
    const stillBlocked = await request();
    expect(stillBlocked.source).toBe('live');
    expect(ranked).toHaveBeenCalledTimes(2);
    nowMs += 30_000;
    const recovered = await request();
    expect(recovered.source).toBe('api');
    expect(recovered.rows.map((row) => row.id)).toEqual(['1']);
    expect(ranked).toHaveBeenCalledTimes(3);
  });

  it('retries an INVALID_REQUEST cursor once from the first page', async () => {
    const ranked = vi
      .fn<(request: MetricsApiRankedRequest) => Promise<MetricsApiRankedResponse>>()
      .mockRejectedValueOnce(new MetricsApiClientError('invalid_request'))
      .mockResolvedValueOnce(rowsResponse([rawRow(1)]));
    const repo = repository({ ranked, totals: vi.fn() });
    const fp = verseListFingerprint({
      chainId: CHAIN,
      stage: 'genesis',
      mode: 'all',
      query: '',
      sort: 'progress',
      order: 'desc',
    });
    const cursor = encodeCursor(
      { v: CURSOR_VERSION, fp, seg: { '*': { v: '5.000000', id: '2' } } },
      CURSOR_KEY,
    );
    const result = await repo.getRankedVerseRows({
      chainId: CHAIN,
      stage: 'genesis',
      sort: 'progress',
      order: 'desc',
      cursor,
    });
    expect(result.source).toBe('api');
    expect(result.rows.map((row) => row.id)).toEqual(['1']);
    expect(ranked).toHaveBeenCalledTimes(2);
    expect(ranked.mock.calls[0]?.[0]).toMatchObject({
      position: { seg: { '*': { v: '5.000000', id: '2' } } },
    });
    expect(ranked.mock.calls[1]?.[0]).toMatchObject({ position: null });
  });

  it('caches totals, clears them on NOT_READY, and degrades errors to null', async () => {
    let nowMs = 1_000_000;
    const ranked = vi.fn(async () => rowsResponse([rawRow(1)]));
    const totals = vi
      .fn()
      .mockResolvedValueOnce({ deployedVerseCount: 9 })
      .mockRejectedValueOnce(new MetricsApiClientError('timeout'));
    const repo = repository({ ranked, totals }, { now: () => nowMs });
    expect(await repo.getMetricTotals()).toEqual({ deployedVerseCount: 9 });
    expect(await repo.getMetricTotals()).toEqual({ deployedVerseCount: 9 });
    expect(totals).toHaveBeenCalledTimes(1);
    nowMs += 60_001;
    expect(await repo.getMetricTotals()).toBeNull();
    expect(totals).toHaveBeenCalledTimes(2);
  });
});

describe('metrics source selection', () => {
  it('selects API when the URL is set, otherwise DB when configured, otherwise live', () => {
    expect(selectMetricsSource({})).toEqual({ mode: 'live', apiClient: null });
    expect(selectMetricsSource({ DATABASE_URL: 'postgres://example/db' })).toEqual({
      mode: 'auto',
      apiClient: null,
    });
    const api = selectMetricsSource({
      OUTRUN_METRICS_API_URL: 'https://metrics.example',
      OUTRUN_METRICS_API_TOKEN: 'token',
      DATABASE_URL: 'postgres://example/db',
    });
    expect(api.mode).toBe('api');
    expect(api.apiClient).not.toBeNull();
  });

  it('treats invalid API config as API-intent unavailable rather than falling back to DB', () => {
    const selected = selectMetricsSource({
      OUTRUN_METRICS_API_URL: 'https://metrics.example/v1/metrics',
      OUTRUN_METRICS_API_TOKEN: 'token',
      DATABASE_URL: 'postgres://example/db',
    });
    expect(selected).toEqual({ mode: 'api', apiClient: null, configError: 'invalid_url' });
  });

  it('honours explicit db, live, and api modes', () => {
    const env = {
      OUTRUN_METRICS_MODE: 'db',
      OUTRUN_METRICS_API_URL: 'https://metrics.example',
      OUTRUN_METRICS_API_TOKEN: 'token',
    };
    expect(selectMetricsSource(env)).toEqual({ mode: 'db', apiClient: null });
    expect(selectMetricsSource({ ...env, OUTRUN_METRICS_MODE: 'live' })).toEqual({
      mode: 'live',
      apiClient: null,
    });
    expect(selectMetricsSource({ OUTRUN_METRICS_MODE: 'api' })).toEqual({
      mode: 'api',
      apiClient: null,
      configError: 'missing_url',
    });
  });
});

describe('metrics api half-open gate bypass', () => {
  it('lets a half-open totals probe bypass a cached NOT_READY gate', async () => {
    let nowMs = 1_000_000;
    const ranked = vi.fn(
      async (_request: MetricsApiRankedRequest): Promise<MetricsApiRankedResponse> => {
        throw new MetricsApiClientError('not_ready');
      },
    );
    const totals = vi
      .fn()
      .mockRejectedValueOnce(new MetricsApiClientError('unavailable'))
      .mockResolvedValueOnce({ deployedVerseCount: 4 });
    const repo = repository(
      { ranked, totals },
      { now: () => nowMs, gateTtlMs: 60_000, breakerCooldownMs: 30_000 },
    );
    expect(await repo.getMetricTotals()).toBeNull();
    expect(totals).toHaveBeenCalledTimes(1);
    await repo.getRankedVerseRows({
      chainId: CHAIN,
      stage: 'genesis',
      sort: 'progress',
      order: 'desc',
    });
    expect(await repo.getMetricTotals()).toBeNull();
    expect(totals).toHaveBeenCalledTimes(1);
    nowMs += 30_000;
    expect(await repo.getMetricTotals()).toEqual({ deployedVerseCount: 4 });
    expect(totals).toHaveBeenCalledTimes(2);
  });
});
