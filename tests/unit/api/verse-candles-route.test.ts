import { beforeEach, describe, expect, it, vi } from 'vitest';

const getVerseCandlesMock = vi.fn();

vi.mock('@/lib/data/candle-repository', async () => {
  const actual = await vi.importActual<typeof import('@/lib/data/candle-repository')>(
    '@/lib/data/candle-repository',
  );
  return {
    ...actual,
    getVerseCandles: (...args: unknown[]) => getVerseCandlesMock(...args),
  };
});

import { GET } from '@/app/api/verses/[chainId]/[verseId]/candles/route';

function makeContext(chainId: string, verseId: string) {
  return { params: Promise.resolve({ chainId, verseId }) };
}

describe('GET /api/verses/[chainId]/[verseId]/candles', () => {
  beforeEach(() => {
    getVerseCandlesMock.mockReset();
  });

  it('rejects unsupported chainId, non-numeric verseId, invalid tf, and malformed ints', async () => {
    const cases: Array<{ url: string; chainId: string; verseId: string; error: string }> = [
      {
        url: 'http://localhost/api/verses/1/42/candles?tf=1h',
        chainId: '1',
        verseId: '42',
        error: 'invalid chainId',
      },
      {
        url: 'http://localhost/api/verses/421614/abc/candles?tf=1h',
        chainId: '421614',
        verseId: 'abc',
        error: 'invalid verseId',
      },
      {
        url: 'http://localhost/api/verses/421614/42/candles?tf=3m',
        chainId: '421614',
        verseId: '42',
        error: 'invalid tf',
      },
      {
        url: 'http://localhost/api/verses/421614/42/candles?tf=1h&before=-1',
        chainId: '421614',
        verseId: '42',
        error: 'invalid before',
      },
      {
        url: 'http://localhost/api/verses/421614/42/candles?tf=1h&limit=0',
        chainId: '421614',
        verseId: '42',
        error: 'invalid limit',
      },
    ];

    for (const testCase of cases) {
      const response = await GET(
        new Request(testCase.url),
        makeContext(testCase.chainId, testCase.verseId),
      );
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: testCase.error });
    }
    expect(getVerseCandlesMock).not.toHaveBeenCalled();
  });

  it('forwards validated params and sets SWR Cache-Control for fine vs coarse granularities', async () => {
    getVerseCandlesMock.mockResolvedValue({
      candles: [{ t: '2023-11-14T22:13:20.000Z', o: 1, h: 1.2, l: 0.9, c: 1.1, v: 50 }],
      hasMore: true,
      indexedThroughTs: 1_700_003_600,
      source: 'db',
    });

    // Client-supplied pwStart/pwEnd must be ignored; before & limit must be normalized.
    const fineRes = await GET(
      new Request(
        'http://localhost/api/verses/421614/42/candles?tf=5m&before=1700003625&limit=100&pwStart=1700000000&pwEnd=1700086400',
      ),
      makeContext('421614', '42'),
    );

    expect(fineRes.status).toBe(200);
    expect(fineRes.headers.get('Cache-Control')).toBe(
      'public, s-maxage=15, stale-while-revalidate=30',
    );
    expect(getVerseCandlesMock).toHaveBeenCalledWith({
      chainId: 421614,
      verseId: '42',
      granularity: '5m',
      before: 1_700_003_400,
      limit: 120,
    });

    getVerseCandlesMock.mockResolvedValue({
      candles: [],
      hasMore: false,
      indexedThroughTs: null,
      source: 'empty',
    });

    const coarseRes = await GET(
      new Request('http://localhost/api/verses/84532/7/candles'),
      makeContext('84532', '7'),
    );
    expect(coarseRes.status).toBe(200);
    expect(coarseRes.headers.get('Cache-Control')).toBe(
      'public, s-maxage=60, stale-while-revalidate=120',
    );
    expect(getVerseCandlesMock).toHaveBeenLastCalledWith({
      chainId: 84532,
      verseId: '7',
      granularity: '1h',
      before: undefined,
      limit: 240,
    });
  });
});
