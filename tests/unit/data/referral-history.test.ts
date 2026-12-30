import { getAddress } from 'viem';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { clearReferralHistoryCache, loadReferralHistory } from '@/lib/data/graph/referral-history';
import type { GraphPort } from '@/lib/data/graph/graph-port';

vi.hoisted(() => {
  process.env.ALCHEMY_KEY_ETHEREUM_SEPOLIA ??= 'test-key';
  process.env.INFURA_KEY_ETHEREUM_SEPOLIA ??= 'test-key';
  process.env.SUBGRAPH_ENDPOINT_ETHEREUM_SEPOLIA ??= 'http://subgraph.test';
});

const VALID_ADDR = '0x1111111111111111111111111111111111111111';
const FRIEND_ADDR = '0x2222222222222222222222222222222222222222';
const SEPOLIA = 11155111;

describe('loadReferralHistory', () => {
  it('returns invalid for malformed address or non-integer chain', async () => {
    const port: GraphPort = { query: vi.fn() };
    expect(await loadReferralHistory({ address: 'bad', chainId: SEPOLIA }, port)).toEqual({
      status: 'invalid',
    });
    expect(await loadReferralHistory({ address: VALID_ADDR, chainId: Number.NaN }, port)).toEqual({
      status: 'invalid',
    });
    expect(port.query).not.toHaveBeenCalled();
  });

  it('returns not-found for unknown chain ids', async () => {
    const port: GraphPort = { query: vi.fn() };
    expect(await loadReferralHistory({ address: VALID_ADDR, chainId: 999999 }, port)).toEqual({
      status: 'not-found',
    });
  });

  it('returns unavailable when the subgraph port throws', async () => {
    const port: GraphPort = {
      query: vi.fn().mockRejectedValue(new Error('network down')),
    };
    expect(await loadReferralHistory({ address: VALID_ADDR, chainId: SEPOLIA }, port)).toEqual({
      status: 'unavailable',
    });
  });

  it('maps unique rebate ids, leaves unindexed friend USD slots null, and preserves exact count <= 100', async () => {
    const port: GraphPort = {
      query: vi.fn().mockResolvedValue({
        data: {
          referralBindings: [
            { referee: FRIEND_ADDR, boundAt: '1700000000', firstTradeAt: '1700000100' },
          ],
          referralRebates: [
            {
              id: '11155111-rebate-accrued-0xtx-1',
              referee: FRIEND_ADDR,
              currency: '0x0000000000000000000000000000000000000001',
              amount: '1500000000000000000',
              blockTimestamp: '1700000200',
              tx: '0xtx',
            },
            {
              id: '11155111-rebate-accrued-0xtx-2',
              referee: FRIEND_ADDR,
              currency: '0x0000000000000000000000000000000000000001',
              amount: '500000000000000000',
              blockTimestamp: '1700000200',
              tx: '0xtx',
            },
          ],
          referralDiscounts: [
            {
              currency: '0xF772439787041648c5C107033dA8B3A32EbB3f09',
              amount: '2500000000000000000',
            },
            {
              currency: '0xF772439787041648c5C107033dA8B3A32EbB3f09',
              amount: '1500000000000000000',
            },
            {
              currency: '0x63fE838Ec38aae56006748356b6406f7Fc2811A2',
              amount: '50000000000000000',
            },
          ],
        },
      }),
    };
    const res = await loadReferralHistory({ address: VALID_ADDR, chainId: SEPOLIA }, port);
    expect(res.status).toBe('ok');
    if (res.status !== 'ok') return;
    expect(res.data.friendsCount).toBe(1);
    expect(res.data.friends[0]?.volumeUsd).toBeNull();
    expect(res.data.friends[0]?.earnedUsd).toBeNull();
    expect(res.data.transactions.map((t) => t.id)).toEqual([
      '11155111-rebate-accrued-0xtx-1',
      '11155111-rebate-accrued-0xtx-2',
    ]);
    expect(res.data.savedFees).toEqual([
      {
        currency: '0x63fe838ec38aae56006748356b6406f7fc2811a2',
        symbol: 'UETH',
        amount: 0.05,
      },
      {
        currency: '0xf772439787041648c5c107033da8b3a32ebb3f09',
        symbol: 'UUSD',
        amount: 4,
      },
    ]);
  });

  it('returns friendsCount: null and caps friends at 100 when 101 rows come back', async () => {
    const rows = Array.from({ length: 101 }, (_, i) => ({
      referee: `0x${(i + 1).toString(16).padStart(40, '0')}`,
      boundAt: String(1700000000 + i),
      firstTradeAt: null,
    }));
    const port: GraphPort = {
      query: vi.fn().mockResolvedValue({
        data: { referralBindings: rows, referralRebates: [] },
      }),
    };
    const res = await loadReferralHistory({ address: VALID_ADDR, chainId: SEPOLIA }, port);
    expect(res.status).toBe('ok');
    if (res.status !== 'ok') return;
    expect(res.data.friends).toHaveLength(100);
    expect(res.data.friendsCount).toBeNull();
  });

  it('fails closed when a referralDiscounts row has an empty amount', async () => {
    const port: GraphPort = {
      query: vi.fn().mockResolvedValue({
        data: {
          referralBindings: [],
          referralRebates: [],
          referralDiscounts: [
            {
              currency: '0xF772439787041648c5C107033dA8B3A32EbB3f09',
              amount: '',
            },
          ],
        },
      }),
    };
    await expect(
      loadReferralHistory({ address: VALID_ADDR, chainId: SEPOLIA }, port),
    ).resolves.toEqual({ status: 'unavailable' });
  });

  it('fails closed when a referralDiscounts row lacks the non-null amount field', async () => {
    const port: GraphPort = {
      query: vi.fn().mockResolvedValue({
        data: {
          referralBindings: [],
          referralRebates: [],
          referralDiscounts: [
            {
              currency: '0xF772439787041648c5C107033dA8B3A32EbB3f09',
            },
          ],
        },
      }),
    };
    await expect(
      loadReferralHistory({ address: VALID_ADDR, chainId: SEPOLIA }, port),
    ).resolves.toEqual({ status: 'unavailable' });
  });
});

function makeGraphFetchResponse(friendsCount = 1): Response {
  const referralBindings = Array.from({ length: friendsCount }, (_, index) => ({
    referee: `0x${(index + 1).toString(16).padStart(40, '0')}`,
    boundAt: '1700000000',
    firstTradeAt: '1700000100',
  }));
  return new Response(
    JSON.stringify({
      data: {
        referralBindings,
        referralRebates: [],
        referralDiscounts: [],
        _meta: { block: { number: '100' }, hasIndexingErrors: false },
      },
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );
}

describe('loadReferralHistory origin cache and in-flight deduplication', () => {
  afterEach(() => {
    clearReferralHistoryCache();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('deduplicates 5 concurrent requests for the same address across mixed casings into 1 Graph query', async () => {
    const lower = '0xabcdef0123456789abcdef0123456789abcdef01';
    const checksum = getAddress(lower);
    let releaseFetch!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseFetch = resolve;
    });
    const fetchMock = vi.fn().mockImplementation(async () => {
      await gate;
      return makeGraphFetchResponse(2);
    });
    vi.stubGlobal('fetch', fetchMock);

    const pending = Promise.all([
      loadReferralHistory({ address: lower, chainId: SEPOLIA }),
      loadReferralHistory({ address: checksum, chainId: SEPOLIA }),
      loadReferralHistory({ address: lower, chainId: SEPOLIA }),
      loadReferralHistory({ address: checksum, chainId: SEPOLIA }),
      loadReferralHistory({ address: lower, chainId: SEPOLIA }),
    ]);
    await Promise.resolve();
    releaseFetch();
    const results = await pending;

    expect(fetchMock).toHaveBeenCalledTimes(1);
    for (const result of results) {
      expect(result.status).toBe('ok');
      if (result.status === 'ok') {
        expect(result.data.friendsCount).toBe(2);
      }
    }
  });

  it('serves repeated sequential requests within 15s from cache (including mixed case) and refreshes after TTL', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
    const lower = '0x1234567890abcdef1234567890abcdef12345678';
    const checksum = getAddress(lower);
    const fetchMock = vi.fn().mockImplementation(async () => makeGraphFetchResponse(1));
    vi.stubGlobal('fetch', fetchMock);

    const first = await loadReferralHistory({ address: checksum, chainId: SEPOLIA });
    expect(first.status).toBe('ok');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(14_999);
    const second = await loadReferralHistory({ address: lower, chainId: SEPOLIA });
    expect(second).toEqual(first);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(1);
    const third = await loadReferralHistory({ address: lower, chainId: SEPOLIA });
    expect(third.status).toBe('ok');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('does not cache failed queries and retries cleanly on the next request', async () => {
    const address = '0x2222222222222222222222222222222222222222';
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new Error('upstream timeout'))
      .mockResolvedValueOnce(makeGraphFetchResponse(3));
    vi.stubGlobal('fetch', fetchMock);

    const failed = await loadReferralHistory({ address, chainId: SEPOLIA });
    expect(failed).toEqual({ status: 'unavailable' });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const retried = await loadReferralHistory({ address, chainId: SEPOLIA });
    expect(retried.status).toBe('ok');
    if (retried.status === 'ok') {
      expect(retried.data.friendsCount).toBe(3);
    }
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('bypasses the module cache when a custom port is provided', async () => {
    const address = '0x3333333333333333333333333333333333333333';
    const fetchMock = vi.fn().mockImplementation(async () => makeGraphFetchResponse(1));
    vi.stubGlobal('fetch', fetchMock);

    const cached = await loadReferralHistory({ address, chainId: SEPOLIA });
    expect(cached.status).toBe('ok');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const customPort: GraphPort = {
      query: vi.fn().mockResolvedValue({
        data: { referralBindings: [], referralRebates: [], referralDiscounts: [] },
        meta: { block: { number: 1, hasIndexingErrors: false } },
      }),
    };
    const direct = await loadReferralHistory({ address, chainId: SEPOLIA }, customPort);
    expect(direct.status).toBe('ok');
    if (direct.status === 'ok') {
      expect(direct.data.friendsCount).toBe(0);
    }
    expect(customPort.query).toHaveBeenCalledTimes(1);

    const cachedAgain = await loadReferralHistory({ address, chainId: SEPOLIA });
    expect(cachedAgain).toEqual(cached);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('bounds the cache at 256 entries and evicts the least-recently-used key', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
    const fetchMock = vi.fn().mockImplementation(async () => makeGraphFetchResponse(1));
    vi.stubGlobal('fetch', fetchMock);

    const addressFor = (index: number) => `0x${(index + 1).toString(16).padStart(40, '0')}`;
    for (let index = 0; index < 256; index += 1) {
      const res = await loadReferralHistory({ address: addressFor(index), chainId: SEPOLIA });
      expect(res.status).toBe('ok');
    }
    expect(fetchMock).toHaveBeenCalledTimes(256);

    await loadReferralHistory({ address: addressFor(0), chainId: SEPOLIA });
    expect(fetchMock).toHaveBeenCalledTimes(256);

    await loadReferralHistory({ address: addressFor(256), chainId: SEPOLIA });
    expect(fetchMock).toHaveBeenCalledTimes(257);

    await loadReferralHistory({ address: addressFor(0), chainId: SEPOLIA });
    expect(fetchMock).toHaveBeenCalledTimes(257);

    await loadReferralHistory({ address: addressFor(1), chainId: SEPOLIA });
    expect(fetchMock).toHaveBeenCalledTimes(258);
  });
});
