// @vitest-environment jsdom
// Add Liquidity ≈$ rows: the base side must convert at the SAME ratio the settled pair uses —
// the live pool ratio while a read has landed, SSR samples only as fallback. Converting the
// live-linked pair at a stale sample made the two rows diverge right after a pool-moving trade
// (base undervalued, quote at face value) until the page data rebuilt; these suites pin the
// equality on both the live path and the fallback path.
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import { PoolAddLiquidityDialog } from '../../components/verse/pool-add-liquidity-dialog';

const EOA = '0x00000000000000000000000000000000000000cc';

const state = vi.hoisted(() => ({
  /** Live pool ratio read (quote per base); null = no read landed (fallback to samples) */
  liveRatio: null as number | null,
  livePending: false,
  liveFailed: false,
}));

vi.mock('next/navigation', () => ({
  useParams: () => ({ verseId: '1' }),
}));

vi.mock('@/components/global/use-account-center', () => ({
  useAccountCenter: () => ({
    source: 'real',
    connected: true,
    address: EOA,
    chainId: 421614,
    chainSupported: true,
    connectAction: () => undefined,
    switchChainAction: async () => true,
  }),
}));

vi.mock('@/components/global/use-tx-center', () => ({
  useTxCenter: () => ({
    display: 'idle',
    active: false,
    running: false,
    context: { txHash: null, chainId: null, errorKind: null, submitted: false },
    reset: () => undefined,
  }),
  useClearOnConfirmed: () => undefined,
}));

vi.mock('@/components/global/tx-confirm-dialog', () => ({
  useTxConfirm: () => ({
    request: async () => undefined,
    preparing: false,
    open: false,
    reset: () => undefined,
  }),
  TxConfirmDialog: () => null,
}));

vi.mock('@/components/global/use-tx-success', () => ({
  useTxSuccessGate: () => ({
    successOpen: false,
    setSuccessOpen: () => undefined,
    receipt: null,
  }),
}));

vi.mock('@/lib/web3/active-provider', () => ({
  getActiveEip1193Provider: () => null,
  useActiveEip1193Provider: () => null,
}));

vi.mock('../../components/verse/trade-balances', () => ({
  useVerseBalances: () => null,
}));

vi.mock('../../components/verse/pool-live-ratio', () => ({
  usePoolLiveRatio: () => ({
    ratio: state.liveRatio,
    pending: state.livePending,
    failed: state.liveFailed,
    readRatio: async () => state.liveRatio,
  }),
}));

vi.mock('@/components/global/write-session', () => ({
  getTokenDecimals: async () => 18,
  getVerseSession: async () => {
    throw new Error('not exercised in render suites');
  },
}));

vi.mock('@/components/global/use-execution-chain', () => ({
  useEnsureExecutionChain: () => async () => true,
}));

vi.mock('../../components/verse/view-exec-chain', () => ({
  useVerseExecChain: () => ({ execChain: 421614 }),
}));

const polFixture = {
  polAddress: '0x00000000000000000000000000000000000000p0',
  polSupply: 1_000_000,
  uAssetPerPol: 0.003,
  nominalValuePerPol: 0.003,
  // Stale SSR sample: the page data was built before the pool moved (the divergence window)
  marketPricePerPol: 0.0031623,
  marketPricePerPt: 0.0029,
  marketPricePerYt: null,
  flashUserFeeRate: 0.003,
  myPol: 268_725.74,
  myPt: null,
  myYt: null,
  myMemecoin: null,
  myUAsset: 432_490.22,
  myReserve: null,
  myLp: { main: null, 'pol-uasset': null, 'pt-uasset': null, 'pt-pol': null },
  claimableYt: null,
  ytRedeemUAssetPerUnit: null,
  ytRedeemMemecoinPerUnit: null,
  claimablePreorder: null,
  claimedPreorder: null,
  preorderTotal: null,
  preorderProgress: null,
  claimableUAssetFee: null,
  claimablePtFee: null,
  claimableLpMeme: null,
  claimableLpUAsset: null,
};

const poolFixture = {
  id: 'pool-1',
  sourceRef: 'test',
  verseId: '1',
  pool: 'pol-uasset',
  tvl: 1_000,
  feeState: 'dynamic',
  feeRate: 0.008,
  volume24h: null,
  apr7d: null,
  lpPerQuote: 17.77,
  baseSymbol: 'POL-RGAS3',
  quoteSymbol: 'UUSD',
} as const;

function mount() {
  return render(
    createElement(PoolAddLiquidityDialog, {
      locale: 'en',
      pool: poolFixture,
      pol: polFixture,
      price: null,
      uAssetUsd: 1,
      viewChain: 421614,
    }),
  );
}

async function typeBaseAndReadRows(amount: string) {
  mount();
  fireEvent.click(screen.getByText('Add'));
  const input = await screen.findByLabelText('Add Liquidity POL-RGAS3');
  fireEvent.change(input, { target: { value: amount } });
  await waitFor(() => {
    if (document.querySelectorAll('.swap-panel__field-usd').length < 2) {
      throw new Error('usd rows not rendered yet');
    }
  });
  return [...document.querySelectorAll('.swap-panel__field-usd')].map((row) => row.textContent);
}

beforeEach(() => {
  state.liveRatio = null;
  state.livePending = false;
  state.liveFailed = false;
});

afterEach(cleanup);

describe('PoolAddLiquidityDialog ≈$ rows', () => {
  it('converts the base side at the live ratio the settled pair uses (the stale sample does not diverge)', async () => {
    // The screenshot scenario: pair linked at the live pool ratio 0.00429192 while the page
    // data still carries the pre-trade sample 0.0031623 — both rows must agree.
    state.liveRatio = 0.00429192;
    const rows = await typeBaseAndReadRows('168725.74107868630461517');
    expect(rows[0]).toBe('≈ $724.16');
    expect(rows[1]).toBe('≈ $724.16');
  });

  it('keeps both rows on the sample fallback path when no live read has landed', async () => {
    // Disconnected builds / pools that cannot quote: activeRatio falls back to the sample —
    // the rows must still render and still agree (fallback price == linkage price).
    state.liveFailed = true;
    const rows = await typeBaseAndReadRows('1000');
    expect(rows[0]).toBe('≈ $3.16');
    expect(rows[1]).toBe('≈ $3.16');
  });
});
