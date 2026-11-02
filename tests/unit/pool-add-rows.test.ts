// Success-dialog supplied legs: the settled amounts replace the click-time budgets once the
// receipt decodes, and both branches render through the same formatting convention.
import { describe, expect, it } from 'vitest';

import { buildAddSuppliedRows } from '../../components/verse/pool-add-rows';

const base = { baseSymbol: 'TEST', quoteSymbol: 'UUSD', label: 'You supplied' };

describe('buildAddSuppliedRows', () => {
  it('settled amounts win, formatted through the exact-amount convention', () => {
    expect(
      buildAddSuppliedRows({
        ...base,
        locale: 'en',
        fallback: { base: '0.0332516', quote: '<0.00001' },
        settled: { base: 33_251_648_277_138_499n, quote: 509_419_846_784n },
        settlement: { baseDecimals: 18, quoteDecimals: 18 },
      }),
    ).toEqual([
      { label: 'You supplied', value: '0.0332516', symbol: 'TEST' },
      { label: 'You supplied', value: '<0.00001', symbol: 'UUSD' },
    ]);
  });

  it('falls back to the click-time budgets when the receipt has not settled', () => {
    expect(
      buildAddSuppliedRows({
        ...base,
        locale: 'en',
        fallback: { base: '0.0332516', quote: '<0.00001' },
        settled: null,
        settlement: { baseDecimals: 18, quoteDecimals: 18 },
      }),
    ).toEqual([
      { label: 'You supplied', value: '0.0332516', symbol: 'TEST' },
      { label: 'You supplied', value: '<0.00001', symbol: 'UUSD' },
    ]);
  });

  it('renders nothing before the click (no snapshot, no settlement)', () => {
    expect(
      buildAddSuppliedRows({
        ...base,
        locale: 'en',
        fallback: null,
        settled: null,
        settlement: null,
      }),
    ).toEqual([]);
  });

  it('uses the locale grouping for settled amounts', () => {
    expect(
      buildAddSuppliedRows({
        ...base,
        locale: 'zh',
        fallback: null,
        settled: { base: 12_345_678_000_000_000_000_000n, quote: 1n },
        settlement: { baseDecimals: 18, quoteDecimals: 6 },
      })[0].value,
    ).toBe('12,345.68');
  });
});
