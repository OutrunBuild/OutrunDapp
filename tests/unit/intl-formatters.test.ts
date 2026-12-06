// Guard for the shared formatter intern cache. Three properties matter and none is visible
// from the call sites: the same locale+options shape must reuse one instance (construction
// dominates format, which is why the cache exists); the table must hold the whole product
// shape set without eviction; and a data-derived shape must fall back to a fresh instance
// once the table is full instead of growing the cache without bound.
import { describe, expect, it } from 'vitest';
import { dateTimeFormat, numberFormat } from '../../lib/web3/intl-formatters';

describe('numberFormat', () => {
  it('reuses one instance for the same locale+options shape', () => {
    const first = numberFormat('en-US', { maximumFractionDigits: 0 });
    const second = numberFormat('en-US', { maximumFractionDigits: 0 });
    expect(second).toBe(first);
  });

  it('keeps shapes and locales apart, and formats like a freshly built instance', () => {
    const grouped = numberFormat('en-US', { maximumFractionDigits: 0 });
    const twoDecimals = numberFormat('en-US', { maximumFractionDigits: 2 });
    const zhTwoDecimals = numberFormat('zh-CN', { maximumFractionDigits: 2 });

    expect(twoDecimals).not.toBe(grouped);
    expect(zhTwoDecimals).not.toBe(twoDecimals);
    expect(grouped.format(1.234)).toBe('1');
    expect(twoDecimals.format(1.234)).toBe('1.23');
    expect(zhTwoDecimals.format(12345.678)).toBe(
      new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 }).format(12345.678),
    );
  });

  it('reads options by name: written order is not a separate shape', () => {
    const maxFirst = numberFormat('en-US', { maximumFractionDigits: 2, minimumFractionDigits: 2 });
    const minFirst = numberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    expect(minFirst).toBe(maxFirst);
  });

  it('holds the whole product shape set without eviction', () => {
    // One shape per formatter call site in the product (both locales collapse to the same
    // options object here: the callers pick the locale tag per render). Inserting them
    // twice must return the same instances — a lowered table limit fails this, silently
    // restoring the per-call construction the cache exists to remove.
    const productShapes: Intl.NumberFormatOptions[] = [
      { maximumFractionDigits: 0 },
      { maximumFractionDigits: 2 },
      { maximumFractionDigits: 6 },
      { maximumFractionDigits: 1 },
      { maximumFractionDigits: 2, minimumFractionDigits: 2 },
      { maximumFractionDigits: 2, notation: 'compact', minimumFractionDigits: 2 },
      { maximumFractionDigits: 6, notation: 'compact', minimumFractionDigits: 2 },
      { maximumFractionDigits: 2, notation: 'scientific' },
      { maximumFractionDigits: 2, notation: 'compact' },
      { maximumSignificantDigits: 6 },
    ];
    const first = productShapes.map((options) => numberFormat('fr-FR', options));
    productShapes.forEach((options, index) => {
      expect(numberFormat('fr-FR', { ...options })).toBe(first[index]);
    });
  });

  it('caps the table: past the limit a data-derived shape falls back to a fresh instance', () => {
    const first = numberFormat('en-GB', { notation: 'standard', maximumFractionDigits: 0 });
    expect(numberFormat('en-GB', { notation: 'standard', maximumFractionDigits: 0 })).toBe(first);

    for (const notation of ['standard', 'compact', 'scientific'] as const) {
      for (let digits = 0; digits <= 20; digits += 1) {
        numberFormat('en-GB', { notation, maximumFractionDigits: digits });
      }
    }

    const last = { notation: 'scientific', maximumFractionDigits: 20 } as const;
    expect(numberFormat('en-GB', last)).not.toBe(numberFormat('en-GB', last));
  });
});

describe('dateTimeFormat', () => {
  it('reuses one instance for the same locale+options shape', () => {
    const options = { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' } as const;
    expect(dateTimeFormat('en-US', options)).toBe(dateTimeFormat('en-US', options));
    expect(dateTimeFormat('zh-CN', options)).not.toBe(dateTimeFormat('en-US', options));
  });
});
