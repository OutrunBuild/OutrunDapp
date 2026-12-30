// @vitest-environment jsdom
// b05-5: the verse contract (components/design-system/contracts/verse.md:40) defines the
// one-click preorder cap ratio as probe-first (VerseAggregatesLedger.preorderCapRatioBps once
// the probe lands; the SSR overlay only as fallback). participation-panel resolves capRatio
// probe-first for capText/exactCapBase/the note, but preorderCap — the one-click preorder cap
// shown as the limit and gating both the cap line and the over-cap FieldError — reads the raw
// SSR preorderCapacityRatio prop (components/verse/participation-panel.tsx:436-439, 2159-2186).
// When the probe landed with a ratio and the SSR prop is null/stale, the cap display newly
// hides and the over-cap error disappears even though exactCapBase knows the right cap.
import { createElement } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { Asset, Locale } from '@/lib/data/site-data';

const CHAIN_ID = 421614;
const E18 = 10n ** 18n;

const live = vi.hoisted(() => ({
  value: {
    viewChainId: 421614,
    dataChainId: 421614,
    chainRow: null as null | Record<string, number>,
    aggregates: null as null | {
      normalBase: bigint;
      interestBase: bigint;
      debtBase: bigint;
      interestRateBase: bigint;
      debtCapBase: bigint;
      remainingPreorderBase: bigint;
      preorderCapRatioBps: bigint;
    },
    writeNonce: 0,
    afterWrite: () => undefined,
  },
}));

vi.mock('next/navigation', () => ({ useParams: () => ({ verseId: '123' }) }));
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
    active: false,
    display: 'idle',
    running: false,
    context: { txHash: null, review: null, errorKind: undefined },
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
    prewarm: () => undefined,
  }),
  TxConfirmDialog: () => null,
}));
vi.mock('@/components/global/use-tx-success', () => ({
  useTxSuccessGate: () => ({ successOpen: false, setSuccessOpen: () => undefined, receipt: null }),
}));
vi.mock('@/components/global/use-execution-chain', () => ({
  useEnsureExecutionChain: () => async () => true,
}));
vi.mock('@/lib/web3/active-provider', () => ({
  getActiveEip1193Provider: () => null,
  useActiveEip1193Provider: () => null,
}));
vi.mock('@/lib/web3/browser-rpc', () => ({ getBrowserReadClient: () => null }));
vi.mock('@/components/verse/genesis-live', () => ({ useVerseLive: () => live.value }));

import { ParticipationPanel } from '../../components/verse/participation-panel';

const RAISE: Asset = {
  id: 'uasset:UUSD',
  symbol: 'UUSD',
  name: 'Mock UUSD',
  sourceRef: 'test',
  decimals: 18,
};

function setProbe(ratioBps: bigint | null) {
  live.value = {
    viewChainId: CHAIN_ID,
    dataChainId: CHAIN_ID,
    chainRow: null,
    aggregates:
      ratioBps == null
        ? null
        : {
            normalBase: 500n * E18,
            interestBase: 0n,
            debtBase: 0n,
            interestRateBase: 0n,
            debtCapBase: 0n,
            remainingPreorderBase: 0n,
            preorderCapRatioBps: ratioBps,
          },
    writeNonce: 0,
    afterWrite: () => undefined,
  };
}

function renderPanel(opts: { ssrRatio: number | null; ssrRatioBps: number | null }) {
  render(
    createElement(ParticipationPanel, {
      locale: 'en' as Locale,
      viewChain: CHAIN_ID,
      raiseAsset: RAISE,
      reserves: [],
      yieldSourceRegistry: [],
      creditAsset: null,
      normalRaised: 0,
      preorderRaised: 0,
      preorderCapacityRatio: opts.ssrRatio,
      leverageInterestRate: null,
      leverageDebtCap: null,
      leverageInterestRateWad: null,
      preorderCapRatioBps: opts.ssrRatioBps,
      preorderRemainingBase: null,
      leverageInterestRaised: 0,
      walletBalances: {},
      sourceRef: 'test',
    }),
  );
}

function fill(amount: string, preorder?: string) {
  const input = document.querySelector<HTMLInputElement>('#participation-amount');
  if (input == null) throw new Error('amount input not mounted');
  fireEvent.change(input, { target: { value: amount } });
  fireEvent.click(screen.getByRole('button', { name: 'One-Click Preorder' }));
  if (preorder != null) {
    const preorderInput = document.querySelector<HTMLInputElement>('#preorder-amount');
    if (preorderInput == null) throw new Error('preorder input not mounted');
    fireEvent.change(preorderInput, { target: { value: preorder } });
  }
}

afterEach(cleanup);

describe('b05-5: one-click preorder cap follows the probe-first ratio', () => {
  it('renders the cap line from the landed probe when the SSR ratio prop is null', () => {
    setProbe(2500n);
    renderPanel({ ssrRatio: null, ssrRatioBps: null });
    // 100 uAsset genesis funds × 70% × 25% = 17.5 uAsset cap
    fill('100');

    const description = Array.from(
      document.querySelectorAll('[data-slot="field-description"]'),
    ).find((node) => node.textContent?.includes('Preorder Cap'));
    expect(description).toBeDefined();
    expect(description?.textContent).toContain('17.5');
  });

  it('shows the over-cap FieldError when the cap is known only from the probe', () => {
    setProbe(2500n);
    renderPanel({ ssrRatio: null, ssrRatioBps: null });
    fill('100', '18');

    // 18 > 17.5 → submission is blocked; the user must see why.
    expect(screen.getByText(/Exceeds your preorder cap — at most 17\.5 UUSD\./)).toBeDefined();
  });

  it('uses the probe ratio (not a stale SSR ratio) for the displayed cap', () => {
    setProbe(2500n);
    // The SSR overlay carried a stale 10% ratio; the probe re-read the chain at 25%.
    renderPanel({ ssrRatio: 0.1, ssrRatioBps: 1000 });
    fill('100');

    const description = Array.from(
      document.querySelectorAll('[data-slot="field-description"]'),
    ).find((node) => node.textContent?.includes('Preorder Cap'));
    expect(description).toBeDefined();
    expect(description?.textContent).toContain('17.5');
    expect(description?.textContent).not.toMatch(/\b7(\.0)?\s*UUSD/);
  });

  it('keeps a zero probe ratio as a real 0 cap (only null hides)', () => {
    setProbe(0n);
    renderPanel({ ssrRatio: null, ssrRatioBps: null });
    fill('100', '1');

    const description = Array.from(
      document.querySelectorAll('[data-slot="field-description"]'),
    ).find((node) => node.textContent?.includes('Preorder Cap'));
    expect(description).toBeDefined();
    expect(description?.textContent).toContain('0');
    expect(screen.getByText(/Exceeds your preorder cap — at most 0 UUSD\./)).toBeDefined();
  });
});
