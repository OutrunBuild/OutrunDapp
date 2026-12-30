// @vitest-environment jsdom
// b12-8: Liquidity overview renders an unregistered '--' for null TVL.
// Spec: AGENTS.md §4 (null slots omit the whole slot; unavailable placeholders only where
// registered in component-contract.md), the panel's own header contract
// (components/verse/verse-tab-panels.tsx:42-45 "missing fields → that row not rendered —
// null renders nothing"), and the sibling 24h-volume row / PoolStatsFaces which omit the
// cell on null. tvlTotal is null whenever the uAsset USD feed is missing (domain.ts:235-237)
// or the composition read failed (pools: [] in onchain-source.ts:2511).
import {
  VERSE_ADDRESSES,
  accountCenterMock,
  chainConfigMock,
  silentComponentsMock,
  txCenterMock,
  txConfirmMock,
  txSuccessGateMock,
} from '../support/click-path';
import { sampleVerse } from '../support/verse';
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';

import { LiquidityPanel } from '../../components/verse/verse-tab-panels';
import { getCopy } from '../../components/global/copy';
import type { VerseTrade } from '@/lib/data/site-data';

vi.mock('@/components/global/use-account-center', () => accountCenterMock());
vi.mock('@/components/global/use-tx-center', () => txCenterMock());
vi.mock('@/components/global/tx-confirm-dialog', () => txConfirmMock(async () => undefined));
vi.mock('@/components/global/use-tx-success', () => txSuccessGateMock());
vi.mock('@/components/global/tx-progress-dialog', () => silentComponentsMock('TxProgressDialog'));
vi.mock('@/components/global/tx-success-dialog', () => silentComponentsMock('TxSuccessDialog'));
vi.mock('@/lib/web3/chains', () => chainConfigMock(VERSE_ADDRESSES));
vi.mock('next/navigation', () => ({ useParams: () => ({ verseId: '1' }) }));
vi.mock('../../components/verse/trade-balances', () => ({
  useVerseBalances: () => null,
}));
vi.mock('@/components/verse/pool-mint-quote', () => ({
  usePoolMintQuote: () => ({ quote: null }),
}));
vi.mock('@/components/verse/pool-remove-quote', () => ({
  usePoolRemoveQuote: () => ({ quote: null }),
}));

afterEach(() => cleanup());

const verse = sampleVerse({ stage: 'locked', raiseAsset: 'UUSD' });
const copy = getCopy('en').verseDesk;

function trade(tvl: number | null, pools: number): VerseTrade {
  return {
    candles: [],
    fineCandles: null,
    tokenStats: {
      price: null,
      change24h: null,
      marketCap: null,
      liquidity: null,
      volume24h: null,
      holders: null,
      totalSupply: null,
      tokenAddress: null,
    },
    pools: Array.from({ length: pools }, (_, index) => ({
      id: `1-pool-${index}`,
      sourceRef: 'test',
      verseId: '1',
      pool: 'main' as const,
      tvl,
      feeState: 'normal',
      feeRate: null,
      volume24h: null,
      apr7d: null,
      lpPerQuote: null,
      baseSymbol: 'SMPL',
      quoteSymbol: 'UUSD',
    })),
  };
}

describe('LiquidityPanel overview null TVL (b12-8)', () => {
  it('omits the Total value locked row when the USD feed is missing (pool tvl null)', () => {
    const { container } = render(
      createElement(LiquidityPanel, {
        locale: 'en',
        verse,
        trade: trade(null, 1),
        pol: null,
        uAssetUsd: null,
      }),
    );
    const overview = container.querySelector('.liquidity-panel__overview');
    expect(overview).toBeNull();
    const text = container.querySelector('.liquidity-panel')?.textContent ?? '';
    expect(text).not.toContain('--');
    expect(text).not.toContain(copy.totalValueLocked);
  });

  it('omits the Total value locked row when the composition read failed (pools empty)', () => {
    const { container } = render(
      createElement(LiquidityPanel, {
        locale: 'en',
        verse,
        trade: trade(null, 0),
        pol: null,
        uAssetUsd: 1,
      }),
    );
    const overview = container.querySelector('.liquidity-panel__overview');
    expect(overview).toBeNull();
    const text = container.querySelector('.liquidity-panel')?.textContent ?? '';
    expect(text).not.toContain('--');
    expect(text).not.toContain(copy.totalValueLocked);
  });

  it('still renders the dollar total when all pools carry a TVL sample', () => {
    const { container } = render(
      createElement(LiquidityPanel, {
        locale: 'en',
        verse,
        trade: trade(1234, 1),
        pol: null,
        uAssetUsd: 1,
      }),
    );
    const text = container.querySelector('.liquidity-panel__overview')?.textContent ?? '';
    expect(text).toContain(copy.totalValueLocked);
    expect(text).toMatch(/\$1\.23/);
  });
});
