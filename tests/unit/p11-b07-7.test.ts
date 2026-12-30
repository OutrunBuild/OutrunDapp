// b07-7: in a multi-chain row the chain-tab strip coerced the active chain's USD total with
// `?? 0`, so an unpriced chain (uAssetUsd null, e.g. Base which has no native feed) rendered a
// fabricated `≈ $0`. ChainSection's own head hides a null total.
import { createElement } from 'react';
import { describe, expect, it } from 'vitest';
import { renderToString } from 'react-dom/server';

import { ParticipationRowItem } from '../../components/portfolio/participations-zone';
import type { ParticipationRow } from '@/lib/data/site-data';

const PRICES = {
  uAssetUsd: 1,
  memecoinUAsset: 0.42,
  polUAsset: 1.26,
  ptUAsset: 1.0,
  ytUAsset: 0.26,
};
const UNPRICED_PRICES = { ...PRICES, uAssetUsd: null };

function entitlements() {
  return {
    feeUAsset: null,
    feePt: null,
    lpSharesValueUAsset: null,
    lpFeesLegs: null,
    lpFeesValueUAsset: null,
    ownAuxLpValueUAsset: null,
    leveragedPendingYt: null,
    settlementResidualUAsset: null,
    preorder: null,
  };
}

function chain(chainId: number, prices: typeof PRICES | typeof UNPRICED_PRICES) {
  return {
    chainId,
    stage: 'locked' as const,
    modes: ['standard' as const],
    holdings: null,
    memecoinBalance: 0,
    valueUAsset: 500,
    entitlements: entitlements(),
    prices,
  };
}

function row(chainA: ReturnType<typeof chain>, chainB: ReturnType<typeof chain>): ParticipationRow {
  return {
    verse: {
      id: 'verse-950',
      symbol: 'TABS',
      name: 'ChainTabTest',
      stage: 'locked',
      raiseAsset: 'UETH',
      endsAt: '2026-06-01T00:00:00Z',
      unlockAt: '2027-06-01T00:00:00Z',
      unlockedAt: null,
      execChain: null,
    },
    genesis: null,
    holdings: null,
    chains: [chainA, chainB],
    totalUAsset: 1000,
  };
}

function renderTabStrip(r: ParticipationRow): string {
  const html = renderToString(
    createElement(ParticipationRowItem, { locale: 'en', row: r, defaultExpanded: true }),
  ).replace(/<!-- -->/g, '');
  return (
    html.split('pf-participation-card__chain-tabs')[1]?.split('pf-participation-card__swap')[0] ??
    ''
  );
}

describe('p11 b07-7: multi-chain tab strip chain total', () => {
  it('renders the priced active chain total (positive control)', () => {
    const tabs = renderTabStrip(row(chain(11155111, PRICES), chain(84532, PRICES)));
    expect(tabs).toContain('≈ $500');
  });

  it('does not fabricate $0 when the active chain is unpriced', () => {
    const tabs = renderTabStrip(row(chain(84532, UNPRICED_PRICES), chain(11155111, PRICES)));
    // Positive control: both chain tabs render and the unpriced chain is the active tab.
    expect(tabs).toContain('Base Sepolia');
    expect(tabs).toContain('Ethereum Sepolia');
    expect(tabs).toMatch(/class="pf-participation-card__chain-tab"[^>]*aria-pressed="true"/);
    // AGENTS.md §4: a missing field stays null — never a fabricated 0. ChainSection hides
    // its null total; the tab strip must not print a made-up ≈ $0.
    expect(tabs).not.toContain('pf-participation-card__chain-total');
    expect(tabs).not.toMatch(/≈\s*\$0(?![.\d])/);
  });
});
