// @vitest-environment jsdom
// DAO account-leg probe + cycle-reward claim click path (covers DaoClaimRewardSlot): the
// account views ride the browser read channel once per scope, and the claim click is a §29
// direct write (claimReward) through the shared confirmation — no on-chain read round on the
// click itself beyond the provider-scoped alignment probe (mocked here).
import { createElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { decodeFunctionData, type Hex } from 'viem';

import {
  CLICK,
  accountCenterMock,
  chainConfigMock,
  clickPathChain,
  installClickPathHooks,
  silentComponentsMock,
  snapshotAtRequest,
  txSuccessGateMock,
  VERSE_ADDRESSES,
  type ClickPathChain,
} from '../support/click-path';
import { sampleVerse } from '../support/verse';
import type { GovernanceState } from '@/lib/data/site-data';
import { DaoPanel } from '../../components/verse/verse-tab-panels';
import { getCopy } from '../../components/global/copy';
import { incentivizerAbi } from '../../lib/web3/abis';

const CHAIN = CLICK.CHAIN;
const INCENTIVIZER = '0x8888888888888888888888888888888888888888' as Hex;
const E = 10n ** 18n;

const H = vi.hoisted(() => ({
  request: vi.fn(async (_spec: unknown) => undefined),
  onRequest: null as null | (() => void),
  reader: null as null | { client: unknown; reader: unknown; addresses: Record<string, string> },
}));

vi.mock('@/components/global/use-account-center', () => accountCenterMock());
vi.mock('@/lib/web3/chains', () => chainConfigMock(VERSE_ADDRESSES));
vi.mock('@/components/global/use-tx-center', () => ({
  useTxCenter: () => ({
    display: 'idle',
    running: false,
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
    request: H.request,
    preparing: false,
    open: false,
    reset: () => undefined,
    prewarm: () => undefined,
  }),
}));
vi.mock('@/components/global/use-tx-success', () => txSuccessGateMock());
vi.mock('@/components/global/tx-progress-dialog', () => silentComponentsMock('TxProgressDialog'));
vi.mock('@/components/global/tx-success-dialog', () => silentComponentsMock('TxSuccessDialog'));
vi.mock('@/components/global/use-execution-chain', () => ({
  useEnsureExecutionChain: () => async () => true,
}));
vi.mock('@/lib/web3/active-provider', () => ({
  getActiveEip1193Provider: () => ({ request: async () => '0x1' }),
  useActiveEip1193Provider: () => null,
  setActiveEip1193Provider: () => undefined,
}));
vi.mock('@/components/global/wallet-provider-reader', () => ({
  useBrowserReader: () => H.reader,
}));
vi.mock('next/navigation', () => ({ useParams: () => ({ verseId: '1' }) }));

installClickPathHooks(H, {
  after: () => {
    H.onRequest = null;
    H.reader = null;
  },
});

const verse = sampleVerse({ stage: 'locked', governanceChain: CHAIN });
const copy = getCopy('en');

const governance: GovernanceState = {
  cycleNumber: '3',
  cycleDurationDays: 90,
  cycleEndsAt: '2099-01-01T00:00:00Z',
  finalized: false,
  claimWindowEndsAt: '2099-01-01T00:00:00Z',
  currentCycleRewardPoolUsd: 1_000,
  governorAddress: '0x7777777777777777777777777777777777777777',
  incentivizerAddress: INCENTIVIZER,
  delegates: null,
  totalVotingPower: null,
  treasuryUAsset: null,
  rewardRatioBps: 2500,
  cumulativeIncentivePool: null,
  treasuryAssets: null,
  currentCycleVotes: { total: 100 },
  lastCycle: {
    number: '2',
    treasuryUAsset: null,
    treasuryAssets: null,
    remainingRewards: 500,
    rewardAssets: [{ symbol: 'UUSD', name: 'UUSD', amount: 500, usdValue: 500 }],
    totalVotes: 115,
  },
  proposalCount: null,
};

function renderPanel() {
  render(createElement(DaoPanel, { locale: 'en', verse, governance }));
}

function claimButton(): HTMLButtonElement {
  return screen.getByRole('button', { name: copy.verseDesk.claimRewards }) as HTMLButtonElement;
}

let chain: ClickPathChain;

/** Browser-read march: multicall over the incentivizer's explicit-account views. */
function readerFor(values: { current: bigint; last: bigint; claimable: [string[], bigint[]] }) {
  return {
    client: {
      multicall: async ({
        contracts,
      }: {
        contracts: Array<{ functionName: string; args?: unknown[] }>;
      }) =>
        contracts.map((call) => {
          if (call.functionName === 'getUserVotesCount') {
            const cycle = call.args?.[1];
            return { status: 'success', result: cycle === 3n ? values.current : values.last };
          }
          if (call.functionName === 'getClaimableReward') {
            return { status: 'success', result: values.claimable };
          }
          return { status: 'failure', error: new Error(`unexpected read ${call.functionName}`) };
        }),
    },
    reader: { read: async () => null },
    addresses: VERSE_ADDRESSES,
  };
}

beforeEach(() => {
  chain = clickPathChain(CHAIN, []);
  H.reader = readerFor({
    current: 20n * E,
    last: 22n * E,
    claimable: [[CLICK.UASSET], [100n * E]],
  });
});

describe('DAO cycle rewards account legs + claim click', () => {
  it('reads account legs on the browser channel and sends a direct claimReward write', async () => {
    renderPanel();
    // current votes 20 / 100 × 1,000 pool = 200; claimable 22 / 115 × 500 = 95.65
    await waitFor(() => expect(document.body.textContent ?? '').toContain('$95.65'));
    const text = document.body.textContent ?? '';
    expect(text).toContain('~$200');
    expect(claimButton().disabled).toBe(false);
    await chain.idle();

    const snap = snapshotAtRequest(chain);
    H.onRequest = snap.onRequest;
    chain.reset();
    fireEvent.click(claimButton());
    await waitFor(() => expect(H.request).toHaveBeenCalledTimes(1));

    // The click itself issues no chain read (alignment mocked, no session build for a direct call).
    expect(snap.seen[0]).toEqual({ probes: 0, rounds: 0, calls: [] });
    const spec = H.request.mock.calls[0]![0] as {
      direct?: { to: Hex; data: Hex };
      expectedChainId: number;
      writeScope?: { kind: string; chainId: number; verseId: string };
    };
    expect(spec.expectedChainId).toBe(CHAIN);
    expect(spec.direct?.to).toBe(INCENTIVIZER);
    expect(spec.writeScope).toEqual({ kind: 'verse', chainId: CHAIN, verseId: verse.id });
    const decoded = decodeFunctionData({ abi: incentivizerAbi, data: spec.direct!.data });
    expect(decoded.functionName).toBe('claimReward');
    expect(decoded.args ?? []).toEqual([]);
  });

  it('opens the per-token claimable breakdown dialog and sends claim from its CTA', async () => {
    renderPanel();
    await waitFor(() => expect(document.body.textContent ?? '').toContain('$95.65'));
    fireEvent.click(screen.getByText(copy.verseDesk.yourClaimable));
    await waitFor(() =>
      expect(screen.getByText(copy.verseDesk.claimableDetailsTitle)).toBeTruthy(),
    );
    const dialog = screen.getByRole('dialog');
    expect(dialog.textContent ?? '').toContain('UUSD');
    fireEvent.click(within(dialog).getByRole('button', { name: copy.verseDesk.claimRewards }));
    await waitFor(() => expect(H.request).toHaveBeenCalledTimes(1));
    const spec = H.request.mock.calls[0]![0] as { direct?: { data: Hex } };
    expect(decodeFunctionData({ abi: incentivizerAbi, data: spec.direct!.data }).functionName).toBe(
      'claimReward',
    );
  });

  it('disables the claim button when the account has a proven zero claimable', async () => {
    H.reader = readerFor({
      current: 0n,
      last: 0n,
      claimable: [[CLICK.UASSET], [0n]],
    });
    renderPanel();
    await waitFor(() => expect(claimButton().disabled).toBe(true));
    expect(document.body.textContent ?? '').toContain('$0');
  });
});
