// Participations-zone ledger decode: viem multicall with allowFailure wraps every entry as
// {status, result}; a reverted leg must unwrap to null (one bad verse skips its row, never
// poisons the scan) and a row summing to zero holds nothing and is skipped rather than rendered
// as an empty position.
import { describe, expect, it } from 'vitest';

import {
  foldRetiredRefundRows,
  multicallLeg,
  participationHoldings,
  participationTotals,
  stageFromChain,
  unrefundedPrincipal,
} from '../../components/portfolio/participations-zone';
import { refundClaimKey } from '../../components/global/refund-claim-retirement';
import type { ParticipationRow } from '@/lib/data/site-data';

describe('multicallLeg (allowFailure unwrap)', () => {
  it('unwraps a successful entry', () => {
    expect(multicallLeg({ status: 'success', result: [1n, true, false] })).toEqual([
      1n,
      true,
      false,
    ]);
    expect(multicallLeg({ status: 'success', result: 5n })).toBe(5n);
  });

  it('nulls a reverted leg, a success without a result, and an absent leg', () => {
    expect(multicallLeg({ status: 'failure' })).toBeNull();
    expect(multicallLeg({ status: 'revert', result: undefined })).toBeNull();
    expect(multicallLeg(undefined)).toBeNull();
  });
});

describe('participationTotals (ledger row math)', () => {
  it("converts the three legs at the token's decimals and sums them", () => {
    // 1.5 genesis + 1.0 leveraged debt + 0.5 preorder, 6-dec uAsset
    const totals = participationTotals(1_500_000n, 500_000n, 1_000_000n, 6);
    expect(totals).toEqual({ normal: 1.5, leverage: 1, preorder: 0.5, total: 3 });
  });

  it('keeps exact uAsset units at 18 decimals', () => {
    expect(participationTotals(2_000_000_000_000_000_000n, 0n, 0n, 18)).toEqual({
      normal: 2,
      leverage: 0,
      preorder: 0,
      total: 2,
    });
  });

  it('returns null for a row summing to zero (nothing held, nothing owed)', () => {
    expect(participationTotals(0n, 0n, 0n, 6)).toBeNull();
  });
});

describe('unrefundedPrincipal (refund rows)', () => {
  const piece = (
    chainId: number,
    normal: number,
    preorder: number,
    flags: { normal: boolean; preorder: boolean },
  ) => ({
    chainId,
    genesis: { total: normal + preorder, normal, leverage: 0, preorder, stakeRoute: false },
    refundFlags: flags,
  });

  const claimsFor = (kinds: readonly ('normal' | 'preorder' | 'leverage')[]) =>
    new Map([[refundClaimKey('0xabc', 11155111, '7'), new Set(kinds)]]);

  it('sums only the unrefunded launcher legs', () => {
    const pieces = [
      piece(11155111, 10, 1, { normal: false, preorder: false }),
      piece(421614, 5, 2, { normal: true, preorder: false }),
    ];
    expect(unrefundedPrincipal(pieces, null, '7', new Map())).toBe(13);
  });

  it('zeroes only the retired kind, even when the RPC read is behind', () => {
    const pieces = [
      piece(11155111, 10, 1, { normal: false, preorder: false }),
      piece(421614, 5, 2, { normal: true, preorder: false }),
    ];
    const retired = claimsFor(['normal']);
    expect(unrefundedPrincipal(pieces, '0xabc', '7', retired)).toBe(3);
    // Another wallet has not claimed: the raw read stands.
    expect(unrefundedPrincipal(pieces, '0xdef', '7', retired)).toBe(13);
  });

  it('drops an unreadable flag read instead of counting it as unrefunded', () => {
    const pieces = [
      { ...piece(11155111, 10, 1, { normal: false, preorder: false }), refundFlags: null },
    ];
    expect(unrefundedPrincipal(pieces, null, '7', new Map())).toBeNull();
  });

  it('a fully retired chain is zero even when this scan could not read its flags', () => {
    const pieces = [
      { ...piece(11155111, 10, 1, { normal: false, preorder: false }), refundFlags: null },
    ];
    expect(unrefundedPrincipal(pieces, '0xabc', '7', claimsFor(['normal', 'preorder']))).toBe(0);
  });

  it('a partially retired chain with unreadable flags stays unknown for the unclaimed leg', () => {
    const pieces = [
      { ...piece(11155111, 10, 1, { normal: false, preorder: false }), refundFlags: null },
    ];
    expect(unrefundedPrincipal(pieces, '0xabc', '7', claimsFor(['normal']))).toBeNull();
  });

  it('re-folds only refund rows from the last scan pieces', () => {
    const pieces = [piece(11155111, 10, 1, { normal: false, preorder: false })];
    const row = {
      verse: { id: '7', stage: 'refund' },
      genesis: null,
      holdings: null,
      chains: null,
      totalUAsset: null,
      unrefundedTotal: 11,
    } as unknown as ParticipationRow;
    const genesisRow = {
      ...row,
      verse: { ...row.verse, stage: 'genesis' },
      unrefundedTotal: undefined,
    } as ParticipationRow;
    const next = foldRetiredRefundRows(
      [row, genesisRow],
      new Map([['7', { pieces }]]),
      '0xabc',
      claimsFor(['normal']),
    );
    expect(next[0].unrefundedTotal).toBe(1);
    // Non-refund rows keep their identity (the fold only touches refund rows).
    expect(next[1]).toBe(genesisRow);
  });
});

describe('participationHoldings (settled-verse voucher row math)', () => {
  const full = {
    polBalance: 1_000_000_000_000_000_000n,
    ptBalance: 500_000_000_000_000_000n,
    ytBalance: 250_000_000_000_000_000n,
    userFund: 4_000_000_000_000_000_000n,
    totalNormalFunds: 8_000_000_000_000_000_000n,
    totalNormalClaimableYT: 100_000_000_000_000_000_000n,
    ytClaimed: false as const,
  };

  it('converts the trio at 18 decimals and derives the unclaimed pro-rata YT', () => {
    // 1 POL + 0.5 PT + 0.25 YT; claimable = 100 × 4 ÷ 8 = 50 YT
    expect(participationHoldings(full)).toEqual({
      status: 'ok',
      pol: 1,
      pt: 0.5,
      yt: 0.25,
      claimableYt: 50,
    });
  });

  it('zeroes the claim once the one-shot flag reads claimed', () => {
    expect(participationHoldings({ ...full, ytClaimed: true })).toMatchObject({
      status: 'ok',
      claimableYt: 0,
    });
  });

  it('leaves the claim slot null when the flag or the pro-rata base is unreadable', () => {
    expect(participationHoldings({ ...full, ytClaimed: null })).toMatchObject({
      status: 'ok',
      claimableYt: null,
    });
    expect(participationHoldings({ ...full, totalNormalFunds: 0n })).toMatchObject({
      status: 'ok',
      claimableYt: null,
    });
    // a null userFund leaves the balance row unknown — the pro-rata base is a required leg
    expect(participationHoldings({ ...full, userFund: null })).toEqual({ status: 'unknown' });
  });

  it('reports unknown on any failed balance leg (never a partial row)', () => {
    expect(participationHoldings({ ...full, ptBalance: null })).toEqual({ status: 'unknown' });
    expect(participationHoldings({ ...full, polBalance: null })).toEqual({ status: 'unknown' });
    expect(participationHoldings({ ...full, ytBalance: null })).toEqual({ status: 'unknown' });
    expect(participationHoldings({ ...full, totalNormalClaimableYT: null })).toEqual({
      status: 'unknown',
    });
  });

  it('skips an all-zero row but keeps a zero-balance row that still owes the claim', () => {
    const empty = {
      polBalance: 0n,
      ptBalance: 0n,
      ytBalance: 0n,
      userFund: 4_000_000_000_000_000_000n,
      totalNormalFunds: 8_000_000_000_000_000_000n,
      totalNormalClaimableYT: 100_000_000_000_000_000_000n,
      ytClaimed: false as const,
    };
    expect(participationHoldings({ ...empty, ytClaimed: true })).toEqual({ status: 'empty' });
    expect(participationHoldings(empty)).toEqual({
      status: 'ok',
      pol: 0,
      pt: 0,
      yt: 0,
      claimableYt: 50,
    });
  });
});

describe('stageFromChain (on-chain Stage enum → VerseStage)', () => {
  it('maps the launcher Stage enum positions 0-3', () => {
    expect(stageFromChain(0)).toBe('genesis');
    expect(stageFromChain(1)).toBe('refund');
    expect(stageFromChain(2)).toBe('locked');
    expect(stageFromChain(3)).toBe('unlocked');
    expect(stageFromChain(2n)).toBe('locked');
  });

  it('nulls failed or out-of-enum reads so the caller falls back to the head stage', () => {
    expect(stageFromChain(4)).toBeNull();
    expect(stageFromChain(-1)).toBeNull();
    expect(stageFromChain(undefined)).toBeNull();
    expect(stageFromChain('locked')).toBeNull();
  });
});
