// @vitest-environment jsdom
// Refund-claim retirement store: a confirmed one-shot claim hides only the legs it actually
// claimed, so a leg omitted by an unreadable flag read can reappear when a later probe reads
// it. The set is account-scoped (a wallet switch must never inherit another wallet's claim),
// idempotent, and bounded for the browser session.
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  claimedRefundKinds,
  MAX_RETIRED_CLAIMS,
  refundClaimKey,
  refundLegsRemaining,
  resetRefundClaimRetirementsForTests,
  retireRefundClaim,
  useRetiredRefundClaims,
} from '../../components/global/refund-claim-retirement';

describe('refund-claim-retirement', () => {
  beforeEach(() => {
    resetRefundClaimRetirementsForTests();
  });

  it('retires the normalized (account, chain, verse) legs once', () => {
    const { result } = renderHook(() => useRetiredRefundClaims());
    expect(result.current.size).toBe(0);

    act(() => {
      retireRefundClaim({
        account: '0xABC',
        chainId: 11155111,
        verseId: '7',
        kinds: ['normal', 'preorder'],
      });
    });
    const claimed = claimedRefundKinds('0xabc', 11155111, '7', result.current);
    expect([...(claimed ?? [])].sort()).toEqual(['normal', 'preorder']);

    // The same legs confirmed twice cannot grow the entry.
    act(() => {
      retireRefundClaim({
        account: '0xabc',
        chainId: 11155111,
        verseId: '7',
        kinds: ['normal'],
      });
    });
    expect(result.current.size).toBe(1);
    expect(result.current.get(refundClaimKey('0xabc', 11155111, '7'))?.size).toBe(2);
  });

  it('is account-scoped: another wallet has not claimed the same verse', () => {
    retireRefundClaim({
      account: '0xaaa',
      chainId: 11155111,
      verseId: '7',
      kinds: ['normal'],
    });
    const { result } = renderHook(() => useRetiredRefundClaims());
    expect(claimedRefundKinds('0xaaa', 11155111, '7', result.current)).not.toBeNull();
    expect(claimedRefundKinds('0xbbb', 11155111, '7', result.current)).toBeNull();
    expect(claimedRefundKinds(null, 11155111, '7', result.current)).toBeNull();
  });

  it('leaves unretired legs in the row', () => {
    retireRefundClaim({
      account: '0xabc',
      chainId: 11155111,
      verseId: '7',
      kinds: ['normal'],
    });
    const { result } = renderHook(() => useRetiredRefundClaims());
    const claimed = claimedRefundKinds('0xabc', 11155111, '7', result.current);
    const legs = [
      { kind: 'normal' as const, amount: 10 },
      { kind: 'leverage' as const, amount: 5 },
      { kind: 'preorder' as const, amount: 1 },
    ];
    expect(refundLegsRemaining(legs, claimed).map((leg) => leg.kind)).toEqual([
      'leverage',
      'preorder',
    ]);
  });

  it('bounds the session set, evicting the oldest retirement', () => {
    for (let index = 0; index < MAX_RETIRED_CLAIMS + 1; index += 1) {
      retireRefundClaim({
        account: '0xaaa',
        chainId: 11155111,
        verseId: String(index),
        kinds: ['normal'],
      });
    }
    const { result } = renderHook(() => useRetiredRefundClaims());
    expect(result.current.size).toBe(MAX_RETIRED_CLAIMS);
    expect(claimedRefundKinds('0xaaa', 11155111, '0', result.current)).toBeNull();
    expect(
      claimedRefundKinds('0xaaa', 11155111, String(MAX_RETIRED_CLAIMS), result.current),
    ).not.toBeNull();
  });
});
