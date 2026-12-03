// CDP position-hint discovery: the pure payload parser (junk drops, sp lowercases, row order
// preserved) and the TTL/inflight cache around the graph round trip (null = index unavailable →
// the ledger's sweep fallback; failures are never cached). Module state is process-wide, so
// every test starts from resetCdpHintsCache().
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  cdpHintsCacheKey,
  fetchOpenCdpPositions,
  parseCdpPositionHints,
  resetCdpHintsCache,
} from '../../components/portfolio/cdp-position-hints';
import type { GraphPort, GraphResponse } from '@/lib/data/graph/graph-port';

const ENDPOINT = 'https://api.studio.thegraph.com/query/1/outrun--sepolia/1.0.0';
const OWNER = '0xAbC0000000000000000000000000000000000001';
const DAY0 = 1_704_067_200_000;

type FakeReply = { ok: true; data: unknown } | { ok: false };

function fakePort(replies: FakeReply[]): {
  port: GraphPort;
  calls: () => number;
  documents: () => string[];
} {
  let count = 0;
  const documents: string[] = [];
  return {
    port: {
      async query<T>(endpoint: string, document: string): Promise<GraphResponse<T>> {
        count += 1;
        documents.push(document);
        const reply = replies[Math.min(count - 1, replies.length - 1)];
        if (!reply.ok) throw new Error('graph endpoint HTTP 502');
        return { data: reply.data as T, meta: { block: { number: 1, hasIndexingErrors: false } } };
      },
    },
    calls: () => count,
    documents: () => documents,
  };
}

beforeEach(() => {
  resetCdpHintsCache();
  vi.restoreAllMocks();
});

describe('parseCdpPositionHints', () => {
  it('keeps valid (sp, positionId) rows, lowercases sp and preserves order', () => {
    const hints = parseCdpPositionHints({
      cdpPositions: [
        { sp: '0xAbC0000000000000000000000000000000000002', positionId: '7' },
        { sp: '0xAbC0000000000000000000000000000000000003', positionId: 3 },
        { sp: '0xAbC0000000000000000000000000000000000004', positionId: '12' },
      ],
    });
    expect(hints).toEqual([
      { sp: '0xabc0000000000000000000000000000000000002', positionId: 7 },
      { sp: '0xabc0000000000000000000000000000000000003', positionId: 3 },
      { sp: '0xabc0000000000000000000000000000000000004', positionId: 12 },
    ]);
  });

  it('drops junk rows: missing fields, non-hex sp, zero/negative/fractional ids, non-array payload', () => {
    expect(
      parseCdpPositionHints({
        cdpPositions: [
          { positionId: '7' },
          { sp: 'not-hex', positionId: '7' },
          { sp: '0xabc0000000000000000000000000000000000002', positionId: '0' },
          { sp: '0xabc0000000000000000000000000000000000002', positionId: '-2' },
          { sp: '0xabc0000000000000000000000000000000000002', positionId: '1.5' },
          { sp: '0xabc0000000000000000000000000000000000002', positionId: '9' },
        ],
      }),
    ).toEqual([{ sp: '0xabc0000000000000000000000000000000000002', positionId: 9 }]);
    expect(parseCdpPositionHints(null)).toEqual([]);
    expect(parseCdpPositionHints({ cdpPositions: 'nope' })).toEqual([]);
  });
});

describe('fetchOpenCdpPositions', () => {
  it('returns null without a round trip when no endpoint is provisioned', async () => {
    const { port, calls } = fakePort([]);
    await expect(fetchOpenCdpPositions(null, OWNER, { port })).resolves.toBeNull();
    expect(calls()).toBe(0);
  });

  it('queries the owner-scoped document once and serves the TTL window from cache', async () => {
    const { port, calls, documents } = fakePort([
      {
        ok: true,
        data: {
          cdpPositions: [{ sp: '0xabc0000000000000000000000000000000000002', positionId: '7' }],
        },
      },
    ]);
    let clock = DAY0;
    const now = () => clock;
    const first = await fetchOpenCdpPositions(ENDPOINT, OWNER, { port, now });
    expect(first).toEqual([{ sp: '0xabc0000000000000000000000000000000000002', positionId: 7 }]);
    expect(documents()[0]).toContain('cdpPositions');
    // Lifetime positions, newest first: a page-cap truncation sacrifices dead ids, not new ones
    expect(documents()[0]).toContain('orderBy: positionId');
    expect(documents()[0]).toContain('orderDirection: desc');
    const cached = await fetchOpenCdpPositions(ENDPOINT, OWNER, { port, now });
    expect(cached).toEqual(first);
    expect(calls()).toBe(1);

    clock = DAY0 + 31_000; // past TTL → refetch
    await fetchOpenCdpPositions(ENDPOINT, OWNER, { port, now });
    expect(calls()).toBe(2);
  });

  it('keys the cache by endpoint+account so a second wallet re-queries', async () => {
    const { port, calls } = fakePort([{ ok: true, data: { cdpPositions: [] } }]);
    const now = () => DAY0;
    await fetchOpenCdpPositions(ENDPOINT, OWNER, { port, now });
    await fetchOpenCdpPositions(ENDPOINT, '0xAbC0000000000000000000000000000000000002', {
      port,
      now,
    });
    expect(calls()).toBe(2);
    expect(cdpHintsCacheKey(ENDPOINT, OWNER, '')).not.toBe(
      cdpHintsCacheKey(ENDPOINT, '0xabc0000000000000000000000000000000000002', ''),
    );
  });

  it('a write bust re-queries immediately (own-write freshness beats the TTL)', async () => {
    const { port, calls } = fakePort([{ ok: true, data: { cdpPositions: [] } }]);
    const now = () => DAY0;
    await fetchOpenCdpPositions(ENDPOINT, OWNER, { port, now });
    await fetchOpenCdpPositions(ENDPOINT, OWNER, { port, now, bust: '3' });
    expect(calls()).toBe(2);
  });

  it('a failed query yields null and is not cached — the next run retries', async () => {
    const { port, calls } = fakePort([{ ok: false }, { ok: true, data: { cdpPositions: [] } }]);
    const now = () => DAY0;
    await expect(fetchOpenCdpPositions(ENDPOINT, OWNER, { port, now })).resolves.toBeNull();
    await expect(fetchOpenCdpPositions(ENDPOINT, OWNER, { port, now })).resolves.toEqual([]);
    expect(calls()).toBe(2);
  });
});
