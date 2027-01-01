// @vitest-environment jsdom
// b12-7: the settlement banner's Finalize button is a real direct write through the shared
// transaction pipeline (permissionless GovernanceCycleIncentivizer.finalizeCurrentCycle), not
// an enabled no-op. docs/page-briefs/verse-governance.md:11 lists 触发周期结算 as a user task
// and :44-46 places it in the clickable main write flow. Covers
// components/verse/finalize-cycle-button.tsx#FinalizeCycleButton.
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { decodeFunctionData, type Hex } from 'viem';

import { accountCenterMock } from '../support/click-path';
import { sampleVerse } from '../support/verse';
import { DaoPanel } from '../../components/verse/verse-tab-panels';
import { getCopy } from '../../components/global/copy';
import { incentivizerAbi } from '../../lib/web3/abis';
import type { GovernanceState } from '@/lib/data/site-data';

const CHAIN = 421614;
const INCENTIVIZER = '0x8888888888888888888888888888888888888888' as Hex;

const H = vi.hoisted(() => ({
  spec: null as unknown,
  requestCalls: 0,
  requestRejects: false,
  requestDeferred: null as null | {
    promise: Promise<void>;
    resolve: () => void;
    reject: (error: Error) => void;
  },
  confirmOpen: false,
  txRunning: false,
  alignOk: true,
}));

vi.mock('@/components/global/use-account-center', () => accountCenterMock());
vi.mock('@/components/global/use-tx-center', () => ({
  useTxCenter: () => ({
    display: 'idle',
    running: H.txRunning,
    active: false,
    reset: () => undefined,
    context: { txHash: null, chainId: null, errorKind: null, submitted: false },
    executeDirect: vi.fn(async () => undefined),
    executeSession: vi.fn(async () => undefined),
  }),
  useClearOnConfirmed: () => undefined,
}));
vi.mock('@/components/global/tx-confirm-dialog', () => ({
  TxConfirmDialog: () => null,
  useTxConfirm: () => ({
    request: async (spec: unknown) => {
      H.requestCalls += 1;
      H.spec = spec;
      if (H.requestDeferred != null) {
        return await H.requestDeferred.promise;
      }
      if (H.requestRejects) throw new Error('reverted');
      return undefined;
    },
    preparing: false,
    open: H.confirmOpen,
    reset: () => undefined,
    prewarm: () => undefined,
  }),
}));
vi.mock('@/components/global/use-tx-success', () => ({
  useTxSuccessGate: () => ({ successOpen: false, setSuccessOpen: () => undefined, receipt: null }),
}));
vi.mock('@/components/global/tx-progress-dialog', () => ({ TxProgressDialog: () => null }));
vi.mock('@/components/global/tx-success-dialog', () => ({ TxSuccessDialog: () => null }));
vi.mock('@/components/global/use-execution-chain', () => ({
  useEnsureExecutionChain: () => async () => H.alignOk,
}));
vi.mock('@/lib/web3/active-provider', () => ({
  getActiveEip1193Provider: () => ({ request: async () => '0x1' }),
  useActiveEip1193Provider: () => null,
}));
vi.mock('next/navigation', () => ({ useParams: () => ({ verseId: '1' }) }));
vi.mock('@/lib/web3/chains', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/web3/chains')>();
  const chain = 421614;
  const deployed = {
    status: 'ok',
    config: {
      viemChain: { id: chain, name: 'Test Chain' },
      kernel7702Implementation: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      contracts: {
        status: 'deployed',
        abiVersion: 'test',
        addresses: {},
      },
    },
  };
  return {
    ...actual,
    getClientChainConfig: (chainId: number) =>
      chainId === chain ? deployed : actual.getClientChainConfig(chainId),
  };
});

afterEach(() => {
  cleanup();
  H.spec = null;
  H.requestCalls = 0;
  H.requestRejects = false;
  H.requestDeferred = null;
  H.confirmOpen = false;
  H.txRunning = false;
  H.alignOk = true;
});

const verse = sampleVerse({ stage: 'locked', governanceChain: CHAIN });
const copy = getCopy('en');
const desk = copy.verseDesk;

const governance: GovernanceState = {
  cycleNumber: '3',
  cycleDurationDays: 14,
  // Past relative to the audit run date: the settlement window is open.
  cycleEndsAt: '2026-01-01T00:00:00Z',
  finalized: false,
  claimWindowEndsAt: null,
  currentCycleRewardPoolUsd: null,
  governorAddress: '0x7777777777777777777777777777777777777777',
  incentivizerAddress: INCENTIVIZER,
  delegates: null,
  totalVotingPower: null,
  treasuryUAsset: null,
  rewardRatioBps: null,
  cumulativeIncentivePool: null,
  treasuryAssets: null,
  currentCycleVotes: null,
  lastCycle: null,
  proposalCount: null,
};

function renderPanel() {
  render(createElement(DaoPanel, { locale: 'en', verse, governance }));
}

function finalizeButton(): HTMLButtonElement {
  return screen.getByRole('button', { name: desk.finalize }) as HTMLButtonElement;
}

describe('DaoPanel settlement banner Finalize control (b12-7)', () => {
  it('clicking Finalize dispatches a direct finalizeCurrentCycle write on the governance chain', async () => {
    renderPanel();
    expect(document.querySelector('.cycle-card__settle')).not.toBeNull();
    const button = finalizeButton();
    expect(button.disabled).toBe(false);
    fireEvent.click(button);

    await waitFor(() => expect(H.spec).not.toBeNull());
    const spec = H.spec as {
      direct?: { to: Hex; data: Hex };
      batchCallData: Hex;
      expectedChainId: number;
      writeScope?: { kind: string; chainId: number; verseId: string };
      review?: { functionName: string };
    };
    expect(spec.expectedChainId).toBe(CHAIN);
    expect(spec.direct?.to).toBe(INCENTIVIZER);
    expect(spec.batchCallData).toBe(spec.direct?.data);
    expect(spec.writeScope).toEqual({ kind: 'verse', chainId: CHAIN, verseId: verse.id });
    expect(spec.review?.functionName).toBe('finalizeCurrentCycle');
    const decoded = decodeFunctionData({ abi: incentivizerAbi, data: spec.direct!.data });
    expect(decoded.functionName).toBe('finalizeCurrentCycle');
    expect(decoded.args ?? []).toEqual([]);
  });

  it('disables the button while the confirmation is open or a transaction is running', () => {
    H.confirmOpen = true;
    renderPanel();
    expect(finalizeButton().disabled).toBe(true);
    cleanup();
    H.confirmOpen = false;
    H.txRunning = true;
    renderPanel();
    expect(finalizeButton().disabled).toBe(true);
  });

  it('locks re-entry while the request is pending', async () => {
    let resolveRequest!: () => void;
    let rejectRequest!: (error: Error) => void;
    const promise = new Promise<void>((resolve, reject) => {
      resolveRequest = resolve;
      rejectRequest = (error) => reject(error);
    });
    H.requestDeferred = {
      promise,
      resolve: () => resolveRequest(),
      reject: rejectRequest,
    };
    renderPanel();
    fireEvent.click(finalizeButton());
    await waitFor(() => expect(H.requestCalls).toBe(1));
    const trigger = document.querySelector<HTMLButtonElement>('.cycle-card__settle-trigger')!;
    await waitFor(() => expect(trigger.getAttribute('aria-busy')).toBe('true'));
    fireEvent.click(trigger);
    expect(H.requestCalls).toBe(1);
    H.requestDeferred.resolve();
    await waitFor(() => expect(trigger.getAttribute('aria-busy')).toBeNull());
  });

  it('surfaces a failed alignment through the shared error bucket', async () => {
    H.alignOk = false;
    renderPanel();
    fireEvent.click(finalizeButton());
    await waitFor(() => expect(screen.getByText(copy.common.degrade.errorBody)).toBeDefined());
    expect(H.requestCalls).toBe(0);
  });
});
