// /api/referral-history route: a blank or whitespace-only `chain` query must be rejected as
// invalid_params (400), never coerced to chain 0 and answered as not_found (404). Missing or
// non-numeric chain values stay 400; unknown integers and explicit chain=0 stay 404.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const load = vi.hoisted(() => ({ impl: vi.fn() }));

vi.mock('@/lib/data/graph/referral-history', () => ({
  loadReferralHistory: (input: { address: string; chainId: number }) => load.impl(input),
}));

import { GET } from '../../app/api/referral-history/route';

const VALID_ADDR = '0x1111111111111111111111111111111111111111';
const SEPOLIA = 11155111;

function get(query: string) {
  return GET(new Request(`http://localhost/api/referral-history?${query}`));
}

beforeEach(() => {
  load.impl.mockReset();
  load.impl.mockImplementation(async ({ address, chainId }) => {
    if (address !== VALID_ADDR || !Number.isInteger(chainId)) return { status: 'invalid' };
    if (chainId !== SEPOLIA) return { status: 'not-found' };
    return {
      status: 'ok',
      data: {
        chainId,
        chainName: 'Ethereum Sepolia',
        friendsCount: 0,
        transactions: [],
        friends: [],
        savedFees: [],
      },
    };
  });
});

describe('GET /api/referral-history chain parameter validation', () => {
  it('rejects a missing chain parameter as invalid_params (400)', async () => {
    const res = await get(`address=${VALID_ADDR}`);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'invalid_params' });
    expect(load.impl).toHaveBeenCalledWith({ address: VALID_ADDR, chainId: NaN });
  });

  it('rejects a blank or whitespace-only chain parameter as invalid_params (400), not as chain 0', async () => {
    for (const query of [`address=${VALID_ADDR}&chain=`, `address=${VALID_ADDR}&chain=%20`]) {
      const res = await get(query);
      expect(res.status, query).toBe(400);
      expect(await res.json(), query).toEqual({ error: 'invalid_params' });
      expect(load.impl, query).toHaveBeenLastCalledWith({ address: VALID_ADDR, chainId: NaN });
    }
  });

  it('rejects a non-numeric chain parameter as invalid_params (400)', async () => {
    const res = await get(`address=${VALID_ADDR}&chain=abc`);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'invalid_params' });
  });

  it('keeps chain=0 and unknown integer chains as not_found (404)', async () => {
    for (const chain of ['0', '999999']) {
      const res = await get(`address=${VALID_ADDR}&chain=${chain}`);
      expect(res.status, chain).toBe(404);
      expect(await res.json(), chain).toEqual({ error: 'not_found' });
    }
  });

  it('passes a valid chain through to the loader and returns its payload', async () => {
    const res = await get(`address=${VALID_ADDR}&chain=${SEPOLIA}`);
    expect(res.status).toBe(200);
    expect(load.impl).toHaveBeenCalledWith({ address: VALID_ADDR, chainId: SEPOLIA });
    expect(await res.json()).toMatchObject({ chainId: SEPOLIA, chainName: 'Ethereum Sepolia' });
  });
});
