import { describe, expect, it, vi } from 'vitest';

import { loadReferralHistory } from '@/lib/data/graph/referral-history';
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
              currency: '0x0C59169421884871504b7Ce14bDde58fc89b0540',
              amount: '2500000000000000000',
            },
            {
              currency: '0x0C59169421884871504b7Ce14bDde58fc89b0540',
              amount: '1500000000000000000',
            },
            {
              currency: '0x814186654b4C36b56Ee1094114a6D94a63Abd48c',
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
        currency: '0x814186654b4c36b56ee1094114a6d94a63abd48c',
        symbol: 'UETH',
        amount: 0.05,
      },
      {
        currency: '0x0c59169421884871504b7ce14bdde58fc89b0540',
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
});
