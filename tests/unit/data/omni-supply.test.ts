// Omnichain supply discipline: every landed chain's totalSupply is that chain's local
// circulation, so the global figure sums the chains whose read answered — the same
// readable-chain rule as every other cross-chain slot. A failed leg contributes nothing; only
// "nothing answered" is unknown (the renderer then omits the row).
import { describe, expect, it } from 'vitest';

import { sumReadableSupplies } from '../../../lib/data/onchain-source';

describe('sumReadableSupplies', () => {
  it('sums every leg when all reads landed', () => {
    expect(sumReadableSupplies([1n, 2n, 3n])).toBe(6n);
  });

  it('sums the legs that answered and skips a failed one', () => {
    expect(sumReadableSupplies([1n, null, 3n])).toBe(4n);
    expect(sumReadableSupplies([null, null, 7n])).toBe(7n);
  });

  it('keeps an honest zero: a chain that answered 0 is a readable leg', () => {
    // A chain that has not locked yet reports totalSupply 0 — that is a real leg of the sum.
    expect(sumReadableSupplies([5n, 0n])).toBe(5n);
    expect(sumReadableSupplies([0n, 0n])).toBe(0n);
  });

  it('reports null rather than 0 when no leg is readable', () => {
    // An empty array means "no chain resolved", not "supply is zero" — 0n would render a real
    // number on the market-cap row; so would a set of failed reads.
    expect(sumReadableSupplies([])).toBeNull();
    expect(sumReadableSupplies([null, null])).toBeNull();
  });
});
