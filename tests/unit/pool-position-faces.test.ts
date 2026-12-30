// @vitest-environment jsdom
// Pool card face switch: the toggle and the mine face exist ONLY when a landed LP balance is
// positive; both faces ride the same stat-cell anatomy so the card geometry never changes.
// Covers: positionless invisibility (including live null), mine-face default, toggle
// interaction, and the estimate legs' independent degradation.
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import {
  PoolFaceToggle,
  PoolPositionProvider,
  PoolStatsFaces,
} from '../../components/verse/pool-position-faces';
import type { Locale } from '@/lib/data/site-data';
import type { PoolKind } from '../../components/verse/pool-position-faces';
import type { VerseBalances } from '../../components/verse/trade-balances';

const state = vi.hoisted(() => ({
  balances: null as VerseBalances | null,
}));

vi.mock('../../components/verse/trade-balances', () => ({
  useVerseBalances: () => state.balances,
}));

function landed(overrides: { lp?: number | null; supply?: number }): VerseBalances {
  return {
    memecoin: 0,
    uAsset: 0,
    pol: 0,
    pt: 0,
    yt: 0,
    lp: {
      // undefined defaults the float slot to the probe's zero face; explicit null = failed read
      main: overrides.lp === undefined ? 0 : overrides.lp,
      'pol-uasset': null,
      'pt-uasset': null,
      'pt-pol': null,
    },
    lpSupply: {
      main: overrides.supply ?? null,
      'pol-uasset': null,
      'pt-uasset': null,
      'pt-pol': null,
    },
    vault: null,
    exact: {
      memecoin: null,
      uAsset: null,
      pol: null,
      pt: null,
      yt: null,
      lp: { main: null, 'pol-uasset': null, 'pt-uasset': null, 'pt-pol': null },
      vault: null,
    },
  };
}

function renderCard(tvl: number | null) {
  return render(
    createElement(PoolPositionProvider, {
      locale: 'en' as Locale,
      verseId: '1',
      viewChain: 421614,
      pool: 'main' as PoolKind,
      tvl,
      children: createElement(
        'header',
        null,
        createElement(PoolFaceToggle),
        createElement(PoolStatsFaces, { tvl, volume24h: null }),
      ),
    }),
  );
}

/** Stat-cell value matcher: the dd element whose own text equals the value */
const cell = (label: string) =>
  screen.getByText((_, el) => el?.tagName === 'DD' && el.textContent === label);

const cellQuery = (label: string) =>
  screen.queryByText((_, el) => el?.tagName === 'DD' && el.textContent === label);

describe('pool card face switch', () => {
  it('positionless: no toggle, pool face only (TVL cell)', () => {
    state.balances = landed({});
    renderCard(2000);
    expect(screen.queryByRole('group')).toBeNull();
    expect(screen.getByText('TVL')).toBeTruthy();
    expect(cell('$2.00 K')).toBeTruthy();
    expect(screen.queryByText('My liquidity')).toBeNull();
  });

  it('null LP read stays positionless — unknown is not a position', () => {
    state.balances = landed({ lp: null });
    renderCard(2000);
    expect(screen.queryByRole('group')).toBeNull();
    expect(screen.queryByText('My liquidity')).toBeNull();
    expect(screen.queryByText('Pool share')).toBeNull();
  });

  it('position landed: toggle renders and the mine face is the default', () => {
    state.balances = landed({ lp: 50, supply: 1000 });
    renderCard(2000);
    // 50/1000 × $2,000 = $100 → formatMarketCap tier K keeps two decimals
    expect(screen.getByText('My liquidity')).toBeTruthy();
    expect(cell('≈ $100.00')).toBeTruthy();
    expect(cell('5%')).toBeTruthy();
    // Pool face is one tap away — its cells rest while the mine face shows
    expect(cellQuery('$2.00 K')).toBeNull();
    expect(screen.getByRole('button', { name: 'Pool' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Mine' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('toggling to the pool face swaps the cells back', () => {
    state.balances = landed({ lp: 50, supply: 1000 });
    renderCard(2000);
    fireEvent.click(screen.getByRole('button', { name: 'Pool' }));
    expect(cell('$2.00 K')).toBeTruthy();
    expect(screen.queryByText('My liquidity')).toBeNull();
    expect(screen.getByRole('button', { name: 'Pool' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('supply leg missing → mine hero demotes to the compact LP amount, no share cell', () => {
    state.balances = landed({ lp: 50, supply: undefined });
    renderCard(2000);
    expect(cell('50.00 LP')).toBeTruthy();
    expect(screen.queryByText('Pool share')).toBeNull();
  });

  it('TVL null → ≈$ sample absent, hero = compact LP, share cell stays', () => {
    state.balances = landed({ lp: 50, supply: 1000 });
    renderCard(null);
    expect(cell('50.00 LP')).toBeTruthy();
    expect(cell('5%')).toBeTruthy();
  });

  it('live null stays positionless: pool face only, no toggle', () => {
    state.balances = null;
    renderCard(2000);
    expect(screen.queryByRole('group')).toBeNull();
    expect(screen.queryByText('My liquidity')).toBeNull();
    expect(screen.getByText('TVL')).toBeTruthy();
    expect(cell('$2.00\u2009K')).toBeTruthy();
  });

  afterEach(cleanup);
});
