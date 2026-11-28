// @vitest-environment jsdom
// Shared refund flow wiring: the confirmed outcome (both wallet routes settle through
// `confirm.request`'s onOutcome) must retire the clicked row in the ledger store. This is the
// optimistic half of the write path — the ledger probe's visibility poll is the other half.
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useRefundClaim } from '../../components/verse/refund-claim';
import {
  claimedRefundKinds,
  resetRefundClaimRetirementsForTests,
  useRetiredRefundClaims,
} from '../../components/global/refund-claim-retirement';

const EOA = '0xAbCdEf0123456789aBcDeF0123456789AbCdEf01';

const H = vi.hoisted(() => ({
  confirmRequest: vi.fn(),
}));

vi.mock('@/lib/web3/active-provider', () => ({
  getActiveEip1193Provider: () => ({ request: async () => '0x1' }),
}));

vi.mock('../../components/global/use-account-center', () => ({
  useAccountCenter: () => ({ source: 'real', connected: true, address: EOA }),
}));

vi.mock('../../components/global/use-execution-chain', () => ({
  useEnsureExecutionChain: () => async () => true,
}));

vi.mock('../../components/global/write-session', () => ({
  getVerseSession: async () => ({
    launcher: '0x1111111111111111111111111111111111111111',
    contracts: { POLend: '0x2222222222222222222222222222222222222222' },
    kernel: '0x3333333333333333333333333333333333333333',
    manifestVersion: 'v1',
    chainId: 11155111,
  }),
}));

vi.mock('../../components/global/use-tx-center', () => ({
  useTxCenter: () => ({
    display: 'idle',
    running: false,
    active: false,
    context: { txHash: null, chainId: null },
    reset: () => undefined,
  }),
}));

vi.mock('../../components/global/tx-confirm-dialog', () => ({
  useTxConfirm: () => ({
    request: H.confirmRequest,
    open: false,
    preparing: false,
    reset: () => undefined,
  }),
  TxConfirmDialog: () => null,
}));

vi.mock('../../components/global/use-tx-success', () => ({
  useTxSuccessGate: () => ({
    successOpen: false,
    setSuccessOpen: () => undefined,
    receipt: null,
  }),
}));

vi.mock('../../components/global/tx-progress-dialog', () => ({ TxProgressDialog: () => null }));
vi.mock('../../components/global/tx-success-dialog', () => ({ TxSuccessDialog: () => null }));
vi.mock('../../components/global/signal-ui', () => ({ formatAmount: () => '0' }));

describe('refund claim retirement wiring', () => {
  beforeEach(() => {
    resetRefundClaimRetirementsForTests();
    H.confirmRequest.mockReset();
  });

  it('retires the clicked (account, chain, verse) row on the confirmed outcome', async () => {
    H.confirmRequest.mockImplementation(
      async (_spec: unknown, options?: { onOutcome?: (outcome: string) => void }) => {
        options?.onOutcome?.('confirmed');
        return 'confirmed';
      },
    );

    const { result } = renderHook(() => ({
      claim: useRefundClaim('en'),
      retired: useRetiredRefundClaims(),
    }));

    await act(async () => {
      await result.current.claim.startClaim({
        chainId: 11155111,
        verseId: '7',
        legs: [{ kind: 'normal', amount: 10_000 }],
      });
    });

    expect(H.confirmRequest).toHaveBeenCalledTimes(1);
    const claimed = claimedRefundKinds(EOA, 11155111, '7', result.current.retired);
    expect([...(claimed ?? [])]).toEqual(['normal']);
  });

  it('does not retire anything for a cancelled or reverted outcome', async () => {
    H.confirmRequest.mockImplementation(
      async (_spec: unknown, options?: { onOutcome?: (outcome: string) => void }) => {
        options?.onOutcome?.('cancelled');
        return 'cancelled';
      },
    );

    const { result } = renderHook(() => ({
      claim: useRefundClaim('en'),
      retired: useRetiredRefundClaims(),
    }));

    await act(async () => {
      await result.current.claim.startClaim({
        chainId: 11155111,
        verseId: '7',
        legs: [{ kind: 'normal', amount: 10_000 }],
      });
    });

    expect(result.current.retired.size).toBe(0);
  });
});
