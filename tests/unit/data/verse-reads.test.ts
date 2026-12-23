// Cross-chain account reads: the server action is the callers' only way to see a sibling chain's
// balance. Two contracts matter at this layer — a pseudo address must never reach the RPC, and a
// failed leg must be ABSENT from the map (callers render '--'); a fabricated 0 would read as
// "you hold nothing on that chain".
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getAccountGenesisFunds: vi.fn(),
  getInterestRefundClaimed: vi.fn(),
  getVerseLockedAt: vi.fn(),
  getVerseUnlockedAt: vi.fn(),
  getVerseDetail: vi.fn<(chainId: number, verseId: bigint) => Promise<unknown>>(),
}));

vi.mock('@/lib/data/repository', () => ({
  getOnchainRepository: () => ({
    getAccountGenesisFunds: mocks.getAccountGenesisFunds,
    getInterestRefundClaimed: mocks.getInterestRefundClaimed,
  }),
}));
vi.mock('@/lib/data/graph/graph-repository', () => ({
  getGraphRepository: () => ({ getVerseDetail: mocks.getVerseDetail }),
}));
vi.mock('@/lib/data/onchain-source', () => ({
  getVerseLockedAt: mocks.getVerseLockedAt,
  getVerseUnlockedAt: mocks.getVerseUnlockedAt,
}));

import {
  readGenesisFundsByChain,
  readInterestRefundClaimed,
  readVerseLockedAt,
  readVerseTitle,
  readVerseUnlockedAt,
} from '../../../lib/data/verse-reads';

const ACCOUNT = '0x1111111111111111111111111111111111111111';
const okGraph = (data: unknown) => ({ status: 'ok' as const, data });

const view = (chainId: number, name: string, omnichainIds: bigint[] = [11155111n]) => ({
  chainId,
  verseId: 42n,
  name,
  symbol: 'OSMK',
  description: null,
  stage: 'locked' as const,
  flashGenesis: false,
  uAsset: ACCOUNT,
  memecoin: null,
  pol: null,
  yieldVault: null,
  governor: null,
  incentivizer: null,
  endTime: 0n,
  unlockTime: 0n,
  omnichainIds,
  communities: [],
  registeredAt: 0n,
  raised: { genesis: 0n, leveraged: 0n, leveragedDebt: 0n, preorder: 0n },
  participantCount: 0,
});

beforeEach(() => {
  mocks.getAccountGenesisFunds.mockReset();
  mocks.getInterestRefundClaimed.mockReset();
  mocks.getVerseLockedAt.mockReset();
  mocks.getVerseUnlockedAt.mockReset();
  mocks.getVerseDetail.mockReset();
});

describe('bounded verse reads', () => {
  it('rejects invalid shapes and uint256 overflow before dispatch', async () => {
    const verseId = (2n ** 256n).toString();
    const input = { chainId: 11155111, account: ACCOUNT, verseId, chains: [11155111] };
    await expect(readGenesisFundsByChain(input)).resolves.toEqual({});
    await expect(readGenesisFundsByChain(null as never)).resolves.toEqual({});
    await expect(
      readGenesisFundsByChain({ ...input, verseId: '23', chains: null as never }),
    ).resolves.toEqual({});
    await expect(readVerseLockedAt(input)).resolves.toBeNull();
    await expect(readVerseUnlockedAt(input)).resolves.toBeNull();
    await expect(readInterestRefundClaimed(input)).resolves.toBeNull();
    await expect(readVerseTitle(`verse-${verseId}`)).resolves.toBeNull();
    expect(mocks.getVerseDetail).not.toHaveBeenCalled();
    expect(mocks.getVerseLockedAt).not.toHaveBeenCalled();
    expect(mocks.getVerseUnlockedAt).not.toHaveBeenCalled();
    expect(mocks.getInterestRefundClaimed).not.toHaveBeenCalled();
    expect(mocks.getAccountGenesisFunds).not.toHaveBeenCalled();
  });

  it('never sends duplicate chain reads, preserves a real zero and bounds list size', async () => {
    mocks.getAccountGenesisFunds.mockResolvedValue({ status: 'ok', data: 0n });
    const input = { verseId: '7', account: ACCOUNT, chains: [11155111, 11155111] };
    await expect(readGenesisFundsByChain(input)).resolves.toEqual({ 11155111: '0' });
    expect(mocks.getAccountGenesisFunds).toHaveBeenCalledTimes(1);
    await expect(
      readGenesisFundsByChain({ ...input, chains: Array(50).fill(11155111) }),
    ).resolves.toEqual({});
    expect(mocks.getAccountGenesisFunds).toHaveBeenCalledTimes(1);
  });
});

describe('readGenesisFundsByChain', () => {
  it('rejects a pseudo address before any RPC read', async () => {
    const out = await readGenesisFundsByChain({ verseId: '1', chains: [97], account: '0x1234' });
    expect(out).toEqual({});
    expect(mocks.getAccountGenesisFunds).not.toHaveBeenCalled();
  });

  it('rejects a non-numeric verse id', async () => {
    const out = await readGenesisFundsByChain({
      verseId: 'verse-021',
      chains: [97],
      account: ACCOUNT,
    });
    expect(out).toEqual({});
    expect(mocks.getAccountGenesisFunds).not.toHaveBeenCalled();
  });

  it('keeps only the ok legs — a failed chain is absent, never a zero', async () => {
    mocks.getAccountGenesisFunds.mockImplementation((chainId: number) =>
      Promise.resolve(
        chainId === 97
          ? { status: 'ok', data: 5n * 10n ** 18n }
          : { status: 'unavailable', reason: 'rpc-error' },
      ),
    );
    const out = await readGenesisFundsByChain({
      verseId: '7',
      chains: [97, 84532],
      account: ACCOUNT,
    });
    expect(out).toEqual({ '97': (5n * 10n ** 18n).toString() });
    expect(Object.keys(out)).toEqual(['97']);
    expect(mocks.getAccountGenesisFunds).toHaveBeenCalledWith(97, 7n, ACCOUNT);
  });
});

describe('readVerseLockedAt', () => {
  it('rejects a non-numeric verse id without any read', async () => {
    expect(await readVerseLockedAt({ chainId: 97, verseId: 'x' })).toBeNull();
    expect(mocks.getVerseLockedAt).not.toHaveBeenCalled();
  });

  it('delegates the numeric verse id as a bigint (RPC-primary source lives in onchain-source)', async () => {
    mocks.getVerseLockedAt.mockResolvedValue(1_770_000_000);
    expect(await readVerseLockedAt({ chainId: 97, verseId: '12' })).toBe(1_770_000_000);
    expect(mocks.getVerseLockedAt).toHaveBeenCalledWith(97, 12n);
  });
});

describe('readVerseUnlockedAt', () => {
  it('rejects a non-numeric verse id without any read', async () => {
    expect(await readVerseUnlockedAt({ chainId: 97, verseId: 'x' })).toBeNull();
    expect(mocks.getVerseUnlockedAt).not.toHaveBeenCalled();
  });

  it('delegates the numeric verse id as a bigint', async () => {
    mocks.getVerseUnlockedAt.mockResolvedValue(1_825_226_760);
    expect(await readVerseUnlockedAt({ chainId: 97, verseId: '12' })).toBe(1_825_226_760);
    expect(mocks.getVerseUnlockedAt).toHaveBeenCalledWith(97, 12n);
  });
});

describe('readInterestRefundClaimed', () => {
  it('rejects a pseudo address before any RPC read', async () => {
    expect(
      await readInterestRefundClaimed({ chainId: 97, verseId: '7', account: '0x1234' }),
    ).toBeNull();
    expect(mocks.getInterestRefundClaimed).not.toHaveBeenCalled();
  });

  it('a failed log read folds to null — the caller decides, never a fabricated "not claimed"', async () => {
    mocks.getInterestRefundClaimed.mockResolvedValue({
      status: 'unavailable',
      reason: 'rpc-error',
    });
    expect(
      await readInterestRefundClaimed({ chainId: 97, verseId: '7', account: ACCOUNT }),
    ).toBeNull();
  });

  it('passes the on-chain answer through', async () => {
    mocks.getInterestRefundClaimed.mockResolvedValue({ status: 'ok', data: true });
    expect(await readInterestRefundClaimed({ chainId: 97, verseId: '7', account: ACCOUNT })).toBe(
      true,
    );
    expect(mocks.getInterestRefundClaimed).toHaveBeenCalledWith(97, 7n, ACCOUNT);
  });
});

describe('readVerseTitle', () => {
  it('rejects a malformed verse id without any graph read', async () => {
    await expect(readVerseTitle('verse-abc')).resolves.toBeNull();
    expect(mocks.getVerseDetail).not.toHaveBeenCalled();
  });

  it('picks the governance-chain copy name, matching getVerse(verseId, undefined)', async () => {
    // found[0] is the lowest testnet chain with a copy; its omnichainIds[0] names governance.
    mocks.getVerseDetail.mockImplementation((chainId: number) => {
      if (chainId === 421614) {
        return Promise.resolve(okGraph(view(chainId, 'Spoke Copy', [11155111n, 421614n])));
      }
      if (chainId === 11155111) {
        return Promise.resolve(okGraph(view(chainId, '星际猫')));
      }
      return Promise.resolve(okGraph(null));
    });

    await expect(readVerseTitle('0042')).resolves.toBe('星际猫');
    expect(
      mocks.getVerseDetail.mock.calls.map(([chainId]) => chainId).sort((a, b) => a - b),
    ).toEqual([84532, 421614, 11155111]);
  });

  it('falls back to the first landed copy when governance had no row', async () => {
    mocks.getVerseDetail.mockImplementation((chainId: number) =>
      Promise.resolve(
        chainId === 421614
          ? okGraph(view(chainId, 'First Landed', [11155111n, 421614n]))
          : okGraph(null),
      ),
    );
    await expect(readVerseTitle('42')).resolves.toBe('First Landed');
  });

  it('returns null when no chain landed a copy, skipping unavailable legs', async () => {
    mocks.getVerseDetail.mockImplementation((chainId: number) =>
      Promise.resolve(
        chainId === 84532
          ? { status: 'unavailable', reason: 'rpc-error', detail: 'down' }
          : okGraph(null),
      ),
    );
    await expect(readVerseTitle('42')).resolves.toBeNull();
  });

  it('keeps the name from a landed chain when a sibling read failed', async () => {
    mocks.getVerseDetail.mockImplementation((chainId: number) => {
      if (chainId === 421614) {
        return Promise.resolve({ status: 'unavailable', reason: 'rpc-error', detail: 'down' });
      }
      if (chainId === 11155111) {
        return Promise.resolve(okGraph(view(chainId, 'Still There')));
      }
      return Promise.resolve(okGraph(null));
    });
    await expect(readVerseTitle('verse-42')).resolves.toBe('Still There');
  });
});
