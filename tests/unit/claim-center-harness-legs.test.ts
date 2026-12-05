// @vitest-environment jsdom
// ClaimCenter harness face: the LP card renders the aggregated four-pool legs in the
// ledger order (memecoin hero → uAsset → POL → PT), two legs per grid row, each leg's ≈$
// line locked inside its own cell — the 2026-11-03 four-pool aggregation must not collapse
// legs into one line or reorder them, and each leg's USD row must follow its own leg
// (2026-11-16: two-per-row grid, no "+" prefix). Harness mode (center.source !== 'real')
// renders SSR sample rows with inert CTAs, so the panel is exercisable without a wallet read.
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

import type { Locale } from '@/lib/data/site-data';
import { ClaimCenterPanel } from '../../components/verse/claim-center';

const state = vi.hoisted(() => ({
  source: 'harness' as 'real' | 'harness',
}));

const prices = {
  uAssetUsd: 1,
  memecoinUsd: 4,
  polUsd: 1.8,
  ptUsd: 0.48,
  ytNominalUsd: 1.5,
};

vi.mock('@/components/global/page-chain-provider', () => ({
  usePageChain: () => ({ pageChainId: 11155111, setPageChain: vi.fn() }),
}));
vi.mock('@/components/global/use-execution-chain', () => ({
  useEnsureExecutionChain: () => async () => true,
}));
vi.mock('@/lib/web3/browser-rpc', () => ({
  getBrowserReadClient: () => null,
}));
vi.mock('@/components/global/use-account-center', () => ({
  useAccountCenter: () => ({
    source: state.source,
    connected: false,
    address: null,
    chainId: null,
    chainSupported: true,
    connectAction: () => undefined,
  }),
}));

vi.mock('@/components/global/execution-reads', () => ({
  readVerseAddresses: async () => {
    throw new Error('not exercised in harness mode');
  },
  readPoolKey: async () => {
    throw new Error('not exercised');
  },
}));

vi.mock('@/lib/web3/active-provider', () => ({
  isWeb3Configured: () => true,
  getActiveEip1193Provider: () => null,
  useActiveEip1193Provider: () => null,
}));

vi.mock('@/components/global/use-tx-center', () => ({
  useTxCenter: () => ({
    active: false,
    display: 'idle',
    reviewing: false,
    running: false,
    context: { txHash: null, review: null, errorKind: undefined },
    reset: () => undefined,
    executeDirect: vi.fn(),
  }),
}));

vi.mock('@/components/global/use-tx-success', () => ({
  useTxSuccessGate: () => ({ successOpen: false, setSuccessOpen: () => undefined, receipt: null }),
}));

beforeEach(() => {
  state.source = 'harness';
});

afterEach(() => {
  cleanup();
});

describe('ClaimCenterPanel harness LP legs', () => {
  it('renders the aggregated four-pool LP legs two per row in ledger order', () => {
    render(
      createElement(ClaimCenterPanel, {
        locale: 'en' as Locale,
        verseIdParam: '123',
        governanceChain: 11155111,
        viewChain: 11155111,
        deployedChainIds: null,
        harness: {
          memecoinSymbol: 'CACTUS',
          uAssetSymbol: 'UUSD',
          lp: { meme: 320.6, uAsset: 4.1, pol: 2.2, pt: 1.05 },
        },
        prices,
        pendingFees: null,
        memecoinSymbol: 'CACTUS',
        uAssetSymbol: 'UUSD',
      }),
    );

    const card = document.querySelector('.claim-card[data-kind="lp"]');
    expect(card).not.toBeNull();
    const amounts = Array.from(card?.querySelectorAll('[data-numeric]') ?? []).map(
      (node) => node.textContent,
    );
    // Legs flow two per row in display order, each leg's ≈$ row locked inside its cell
    // (DOM order: amount → usd → next leg; no "+" prefix, no hero/extra split on the face).
    expect(amounts).toEqual([
      '320.6 CACTUS',
      '≈ $1,282.4',
      '4.1 UUSD',
      '≈ $4.1',
      '2.2 POL-CACTUS',
      '≈ $3.96',
      '1.05 PT-CACTUS',
      '≈ $0.504',
    ]);
    // Harness CTAs stay inert.
    const cta = screen.getByRole('button', { name: 'Claim' }) as HTMLButtonElement;
    expect(cta.disabled).toBe(true);
  });

  it('renders the fee-distribution card with per-token legs and ≈$ rows from a landed snapshot', () => {
    render(
      createElement(ClaimCenterPanel, {
        locale: 'en' as Locale,
        verseIdParam: '123',
        governanceChain: 11155111,
        viewChain: 11155111,
        deployedChainIds: null,
        harness: null,
        prices,
        pendingFees: {
          meme: 19.48,
          uAsset: 16.69,
          pol: 0.073,
          pt: null,
          lzFeeNative: '109338704596558',
          executorRewardUAsset: 0.471,
          destinations: {
            vaultMeme: 19.48,
            treasuryUAsset: 15.69,
            treasuryPt: null,
            participantsUAsset: 1,
            participantsPt: null,
            burnPol: 0.073,
            splitUnknown: false,
          },
        },
        memecoinSymbol: 'CACTUS',
        uAssetSymbol: 'UUSD',
      }),
    );

    const card = document.querySelector('.claim-card[data-kind="fee-settle"]');
    expect(card).not.toBeNull();
    const amounts = Array.from(card?.querySelectorAll('[data-numeric]') ?? []).map(
      (node) => node.textContent,
    );
    // Snapshot-driven card: renders with NO wallet entitlements — protocol-level legs
    // only, each with its ≈$ row; null pt leg drops.
    expect(amounts).toEqual([
      '19.48 CACTUS',
      '≈ $77.92',
      '16.69 UUSD',
      '≈ $16.69',
      '0.073 POL-CACTUS',
      '≈ $0.1314',
      // Sweep decision meta (2026-11-17): native cross-chain cost + executor reward ride
      // the card before the CTA — the caller sees both halves of the net cost.
      'Cross-chain fee≈ 0.000109 ETH',
      'Executor reward≈ 0.471 UUSD',
    ]);
    // The fee row carries the ⊙ why-cross-chain tip (vault+treasury live on the governance
    // chain); a local (zero) quote drops the row entirely (user adjudication 2026-11-17).
    const tip = card?.querySelector('.claim-card__meta .create-info');
    expect(tip?.getAttribute('aria-label')).toContain('governance chain');
    // The sweep CTA stays inert in harness mode.
    const cta = screen.getAllByRole('button', { name: 'Settle fees' })[0] as HTMLButtonElement;
    expect(cta.disabled).toBe(true);
  });

  it('prices the YT card at the nominal derivation and carries the ⊙ tip', () => {
    render(
      createElement(ClaimCenterPanel, {
        locale: 'en' as Locale,
        verseIdParam: '123',
        governanceChain: 11155111,
        viewChain: 11155111,
        deployedChainIds: null,
        harness: { memecoinSymbol: 'CACTUS', uAssetSymbol: 'UUSD', yt: { claimable: 512 } },
        prices,
        pendingFees: null,
        memecoinSymbol: 'CACTUS',
        uAssetSymbol: 'UUSD',
      }),
    );

    const card = document.querySelector('.claim-card[data-kind="yt"]');
    expect(card).not.toBeNull();
    const usd = card?.querySelector('.claim-card__usd');
    // 512 YT × $1.5 nominal per unit — the ⊙ tip rides the same row (tooltip content is
    // portal-rendered, so the row's text is the figure alone).
    expect(usd?.textContent).toBe('≈ $768');
    const tip = usd?.querySelector('[aria-label]');
    expect(tip?.getAttribute('aria-label')).toContain('Nominal value');
  });

  it('keeps the note copy pool-agnostic (no main-pool qualifier)', () => {
    render(
      createElement(ClaimCenterPanel, {
        locale: 'en' as Locale,
        verseIdParam: '123',
        governanceChain: 11155111,
        viewChain: 11155111,
        deployedChainIds: null,
        harness: { memecoinSymbol: 'CACTUS', uAssetSymbol: 'UUSD', lp: { meme: 1, uAsset: 0 } },
        prices: null,
        pendingFees: null,
        memecoinSymbol: 'CACTUS',
        uAssetSymbol: 'UUSD',
      }),
    );

    expect(
      screen.getByText('Pool swap fees: your LP maker fees plus your genesis aux-pool fee share.'),
    ).toBeDefined();
  });

  it('drops the fee-distribution card when the snapshot read is null (no data = no card)', () => {
    render(
      createElement(ClaimCenterPanel, {
        locale: 'en' as Locale,
        verseIdParam: '123',
        governanceChain: 11155111,
        viewChain: 11155111,
        deployedChainIds: null,
        harness: { memecoinSymbol: 'CACTUS', uAssetSymbol: 'UUSD', yt: { claimable: 512 } },
        prices,
        pendingFees: null,
        memecoinSymbol: 'CACTUS',
        uAssetSymbol: 'UUSD',
      }),
    );

    // User adjudication 2026-12-05: the card follows its data. A null read (environment
    // failure, or a genesis/refund verse with no pools) is no data, so the card is absent;
    // the personal YT card still renders.
    expect(document.querySelector('.claim-card[data-kind="fee-settle"]')).toBeNull();
    expect(document.querySelector('.claim-card[data-kind="yt"]')).not.toBeNull();
  });

  it('keeps the fee-distribution card on a landed snapshot with zero fees (a state, not absence)', () => {
    render(
      createElement(ClaimCenterPanel, {
        locale: 'en' as Locale,
        verseIdParam: '123',
        governanceChain: 11155111,
        viewChain: 11155111,
        deployedChainIds: null,
        harness: null,
        prices,
        pendingFees: {
          meme: 0,
          uAsset: 0,
          pol: 0,
          pt: null,
          lzFeeNative: '0',
          executorRewardUAsset: 0,
          destinations: {
            vaultMeme: 0,
            treasuryUAsset: 0,
            treasuryPt: null,
            participantsUAsset: 0,
            participantsPt: null,
            burnPol: 0,
            splitUnknown: false,
          },
        },
        memecoinSymbol: 'CACTUS',
        uAssetSymbol: 'UUSD',
      }),
    );

    const card = document.querySelector('.claim-card[data-kind="fee-settle"]');
    expect(card).not.toBeNull();
    // Every leg is zero → the leg grid is empty and the '--' readout stands; the CTA stays
    // disabled (connection gate / no fees to sweep).
    expect(card?.querySelector('.claim-card__legs')).toBeNull();
    expect(card?.querySelector('.claim-card__amount')?.textContent).toBe('--');
  });
});
