// DAO overview stats: the Delegates chip only renders when a real count exists (the slot stays
// absent otherwise), and the tool slot is a neutral pending placeholder (no Cactus branding).
import { createElement } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';

import { DaoPanel } from '../../components/verse/verse-tab-panels';
import { getCopy } from '../../components/global/copy';
import type { GovernanceState } from '@/lib/data/site-data';
import { sampleVerse } from '../support/verse';

vi.mock('@/components/global/use-account-center', () => ({
  useAccountCenter: () => ({
    source: 'harness',
    connected: false,
    address: null,
    connectAction: () => undefined,
    switchChainAction: async () => true,
    switchChainError: null,
    clearSwitchChainError: () => undefined,
    sessionRestoring: false,
    reportProviderLimitation: () => undefined,
    dispatchAccount: () => undefined,
  }),
}));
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
    request: vi.fn(async () => undefined),
    preparing: false,
    open: false,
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
  useEnsureExecutionChain: () => async () => true,
}));
vi.mock('@/lib/web3/active-provider', () => ({
  getActiveEip1193Provider: () => ({ request: async () => '0x1' }),
  useActiveEip1193Provider: () => null,
}));
vi.mock('next/navigation', () => ({ useParams: () => ({ verseId: '1' }) }));

const verse = sampleVerse({ stage: 'locked' });
const copy = getCopy('en');

const BASE: GovernanceState = {
  cycleNumber: '3',
  cycleDurationDays: 90,
  cycleEndsAt: '2099-01-01T00:00:00Z',
  finalized: false,
  claimWindowEndsAt: '2099-01-01T00:00:00Z',
  currentCycleRewardPoolUsd: null,
  governorAddress: '0x7777777777777777777777777777777777777777',
  incentivizerAddress: '0x8888888888888888888888888888888888888888',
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
    remainingRewards: null,
    rewardAssets: null,
    totalVotes: 115,
  },
  proposalCount: null,
};

function renderPanel(overrides: Partial<GovernanceState> = {}): string {
  return renderToString(
    createElement(DaoPanel, {
      locale: 'en',
      verse,
      governance: { ...BASE, ...overrides },
    }),
  );
}

describe('DaoPanel overview stats', () => {
  it('renders the Active delegates chip with its scope tooltip when a count exists', () => {
    const html = renderPanel({ delegates: 5191 });
    expect(html).toContain(copy.verseDesk.delegates);
    expect(html).toContain(copy.verseDesk.delegatesNote);
    expect(html).toContain('5,191');
  });

  it('renders an observed zero delegate count instead of hiding the slot', () => {
    const html = renderPanel({ delegates: 0 });
    expect(html).toContain(copy.verseDesk.delegates);
    expect(html).toContain('>0<');
  });

  it('omits the Active delegates chip when the count is unavailable', () => {
    const html = renderPanel({ delegates: null });
    expect(html).not.toContain(copy.verseDesk.delegates);
  });

  it('renders the neutral governance tool placeholder without Cactus branding', () => {
    const html = renderPanel();
    expect(html).toContain(copy.verseDesk.tallyCard);
    expect(html).toContain(copy.verseDesk.tallyEnter);
    expect(html).not.toContain('Cactus');
  });
});
