// Preorder capacity ratio: a positive denominator is required. A zero-capacity verse (no
// genesis funds yet, or a zero configured ratio) has no percentage to show — a fabricated 0%
// would also render a meaningless "0 / 0" meter. A known 0% against a positive capacity is
// still the number 0 and must keep rendering (AGENTS §1.2).
import { describe, expect, it } from 'vitest';

import { preorderCapacityPercent } from '../../components/verse/participation-panel';

describe('preorder capacity ratio', () => {
  it('has no ratio when the capacity is zero or unread', () => {
    expect(preorderCapacityPercent(0, 0)).toBeNull();
    expect(preorderCapacityPercent(null, 0)).toBeNull();
  });

  it('keeps a known zero percent and computes an ordinary ratio', () => {
    expect(preorderCapacityPercent(1_000, 0)).toBe(0);
    expect(preorderCapacityPercent(1_000, 250)).toBe(25);
  });
});
