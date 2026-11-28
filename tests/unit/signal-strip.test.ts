// @vitest-environment jsdom
// The page-head KPI band carries exactly two signals: to-dos and claimable verses. Cross-chain
// transfer state is not one of them — it lives on the assets card's status button and window — so
// the band must never grow a third chip, however late a transfer runs.
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';

import { getCopy } from '../../components/global/copy';
import { LiveSignalStrip } from '../../components/portfolio/live-zones';

// The band reads the shared all-chain ledger; the SSR face is what this suite pins.
vi.mock('../../components/portfolio/live-balances', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../components/portfolio/live-balances')>();
  return {
    ...actual,
    useAllChainLedger: () => ({ landed: false }),
  };
});

const S = getCopy('en').portfolio.signals;

const strip = (ssrSignals: { actionCount: number; claimableVerses: number }) =>
  render(
    createElement(LiveSignalStrip, {
      locale: 'en' as const,
      ssrSignals,
      usdPrices: {},
      verseHeads: [],
      graphEndpoints: {},
    }),
  );

afterEach(() => {
  cleanup();
});

describe('KPI signal band', () => {
  it('renders the two count chips in order, with no third chip', () => {
    strip({ actionCount: 2, claimableVerses: 3 });
    const band = document.querySelector('.pf-kpi')!;
    const chips = Array.from(band.querySelectorAll('a'));
    expect(chips).toHaveLength(2);
    expect(chips[0]!.getAttribute('href')).toBe('#pf-actions');
    expect(chips[0]!.getAttribute('data-tone')).toBe('warning');
    expect(chips[0]!.textContent).toContain(S.todo);
    expect(chips[0]!.querySelector('strong')!.textContent).toBe('2');
    expect(chips[1]!.getAttribute('href')).toBe('#pf-participations');
    expect(chips[1]!.getAttribute('data-tone')).toBe('success');
    expect(chips[1]!.textContent).toContain(S.claimable);
    expect(chips[1]!.querySelector('strong')!.textContent).toBe('3');
    expect(band.querySelector('[data-transit]')).toBeNull();
  });
  it('still shows both chips when only one count is non-zero', () => {
    strip({ actionCount: 0, claimableVerses: 3 });
    const chips = Array.from(document.querySelectorAll('.pf-kpi a'));
    expect(chips).toHaveLength(2);
    expect(chips[0]!.hasAttribute('data-zero')).toBe(true);
    expect(chips[1]!.hasAttribute('data-zero')).toBe(false);
  });
  it('collapses entirely when both counts are zero', () => {
    strip({ actionCount: 0, claimableVerses: 0 });
    expect(document.querySelector('.pf-kpi')).toBeNull();
  });
});
