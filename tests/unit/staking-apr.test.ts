// Realized staking APR windows: simple annualization (the vault never reinvests its yield),
// window availability gated by the vault's age, and the degrade path when the age is unknown.
import { describe, expect, it } from 'vitest';

import { buildStakingApr, buildStakingAprFromVaultState } from '../../lib/data/staking-apr';

const DAY = 86_400;
const NOW = 1_800_000_000;

describe('buildStakingApr', () => {
  it('annualizes linearly: 10-day vault exposes 7D and inception only', () => {
    const apr = buildStakingApr({
      nowSec: NOW,
      inceptionSec: NOW - 10 * DAY,
      currentRate: 1.2145,
      startRates: { '7d': 1.1, '14d': 1.05, '30d': 1.02 },
    });
    expect(apr.degraded).toBe(false);
    expect(apr.windows.map((entry) => entry.key)).toEqual(['7d', 'inception']);
    expect(apr.windows[0].value).toBeCloseTo((1.2145 / 1.1 - 1) * (365 / 7), 12);
    // Inception annualizes the 10 days the vault has actually existed
    expect(apr.windows[1].value).toBeCloseTo((1.2145 - 1) * (365 / 10), 12);
  });

  it('a 40-day-old vault exposes every window in ascending span order', () => {
    const apr = buildStakingApr({
      nowSec: NOW,
      inceptionSec: NOW - 40 * DAY,
      currentRate: 1.2,
      startRates: { '7d': 1.18, '14d': 1.12, '30d': 1.05 },
    });
    expect(apr.windows.map((entry) => entry.key)).toEqual(['7d', '14d', '30d', 'inception']);
    expect(apr.windows[1].value).toBeCloseTo((1.2 / 1.12 - 1) * (365 / 14), 12);
  });

  it('annualization is simple, not compounded', () => {
    // +12.7% over 7 days: 662% linear vs 50,887% if the rate were compounded
    const apr = buildStakingApr({
      nowSec: NOW,
      inceptionSec: NOW - 30 * DAY,
      currentRate: 1.127,
      startRates: { '7d': 1 },
    });
    expect(apr.windows[0].value).toBeCloseTo(0.127 * (365 / 7), 12);
  });

  it('a window with no accrual before its cutoff starts at par', () => {
    const apr = buildStakingApr({
      nowSec: NOW,
      inceptionSec: NOW - 30 * DAY,
      currentRate: 1.05,
      startRates: { '7d': null, '14d': null, '30d': null },
    });
    expect(apr.windows[0].value).toBeCloseTo(0.05 * (365 / 7), 12);
  });

  it('zero yield in the window is a real 0, not a missing value', () => {
    const apr = buildStakingApr({
      nowSec: NOW,
      inceptionSec: NOW - 30 * DAY,
      currentRate: 1.2,
      startRates: { '7d': 1.2, '14d': 1.1, '30d': 1 },
    });
    expect(apr.degraded).toBe(false);
    expect(apr.windows[0].value).toBe(0);
  });

  it('a vault younger than a day has no window yet and is not degraded', () => {
    const apr = buildStakingApr({
      nowSec: NOW,
      inceptionSec: NOW - 3_600,
      currentRate: 1.01,
      startRates: {},
    });
    expect(apr).toEqual({ windows: [], degraded: false });
  });

  it('an unknown settlement time degrades instead of guessing the age', () => {
    const apr = buildStakingApr({
      nowSec: NOW,
      inceptionSec: null,
      currentRate: 1.2,
      startRates: { '7d': 1.1 },
    });
    expect(apr).toEqual({ windows: [], degraded: true });
  });

  it('a malformed start rate degrades instead of dividing by it', () => {
    const apr = buildStakingApr({
      nowSec: NOW,
      inceptionSec: NOW - 30 * DAY,
      currentRate: 1.2,
      startRates: { '7d': 0, '14d': 1.1, '30d': 1.05 },
    });
    expect(apr).toEqual({ windows: [], degraded: true });
  });
});

describe('buildStakingAprFromVaultState', () => {
  const state = (overrides?: Partial<Parameters<typeof buildStakingAprFromVaultState>[0]>) => ({
    nowSec: NOW,
    deployedAtSec: NOW - 10 * DAY,
    lastRateAtSec: NOW - 2 * 3_600,
    lastRate: 1.2145,
    startRates: { '7d': 1.1, '14d': 1.05, '30d': 1.02 },
    ...overrides,
  });

  it('a 10-day-old vault reads 7D and inception off the stored samples', () => {
    const apr = buildStakingAprFromVaultState(state());
    expect(apr.degraded).toBe(false);
    expect(apr.windows.map((entry) => entry.key)).toEqual(['7d', 'inception']);
    expect(apr.windows[0].value).toBeCloseTo((1.2145 / 1.1 - 1) * (365 / 7), 12);
    expect(apr.windows[1].value).toBeCloseTo((1.2145 - 1) * (365 / 10), 12);
  });

  it('a window whose latest accrual predates its start reads a real 0, not missing data', () => {
    const apr = buildStakingAprFromVaultState(
      state({ deployedAtSec: NOW - 40 * DAY, lastRateAtSec: NOW - 10 * DAY }),
    );
    const byKey = new Map(apr.windows.map((entry) => [entry.key, entry.value]));
    expect(byKey.get('7d')).toBe(0);
    // 14D/30D still span the last accrual → live growth off the stored start prices
    expect(byKey.get('14d')).toBeCloseTo((1.2145 / 1.05 - 1) * (365 / 14), 12);
    expect(byKey.get('30d')).toBeCloseTo((1.2145 / 1.02 - 1) * (365 / 30), 12);
  });

  it('inception stays fresh: the denominator grows with now, the numerator with the last accrual', () => {
    const apr = buildStakingAprFromVaultState(
      state({ deployedAtSec: NOW - 300 * DAY, lastRateAtSec: NOW - 2 * 3_600 }),
    );
    const inception = apr.windows.find((entry) => entry.key === 'inception')!.value;
    expect(inception).toBeCloseTo((1.2145 - 1) * (365 / 300), 12);
  });

  it('a live window without a stored start price degrades instead of assuming par', () => {
    const apr = buildStakingAprFromVaultState(state({ startRates: { '14d': 1.05, '30d': 1.02 } }));
    expect(apr).toEqual({ windows: [], degraded: true });
  });

  it('a malformed row (deployment after the read) degrades', () => {
    const apr = buildStakingAprFromVaultState(state({ deployedAtSec: NOW + DAY }));
    expect(apr).toEqual({ windows: [], degraded: true });
  });
});

// Cross-repo parity with the rollup lane (finding F-073): the ranked card stores the 7D ratio
// the site derives from the same `Vault` row, truncated at the numeric(20,6) column — the two
// surfaces must never disagree at the same instant. The mirrored fixtures live on the backend
// side in OutrunBackend/tests/vault-apr-parity.test.ts; a formula drift (window start,
// divisor, annualization) on either side turns one of the two suites red.
describe('7D ratio contract with the rollup lane', () => {
  const PARITY_NOW = 1_760_000_000;

  const parityState = (
    overrides?: Partial<Parameters<typeof buildStakingAprFromVaultState>[0]>,
  ) => ({
    nowSec: PARITY_NOW,
    deployedAtSec: PARITY_NOW - 30 * DAY,
    lastRateAtSec: PARITY_NOW,
    lastRate: 1.05,
    startRates: { '7d': 1.0, '14d': 1.0, '30d': 1.0 },
    ...overrides,
  });

  it('the stored staking_apr is the site 7D ratio truncated at the 6th decimal (+5% over 7 days)', () => {
    const ratio = buildStakingAprFromVaultState(parityState()).windows.find(
      (entry) => entry.key === '7d',
    )!.value;
    expect(ratio).toBeCloseTo(0.05 * (365 / 7), 12);
    expect(Math.trunc(ratio * 1e6) / 1e6).toBe(2.607142);
  });

  it('an accrual older than the whole window stores a real 0, not a stale growth', () => {
    const apr = buildStakingAprFromVaultState(
      parityState({ lastRateAtSec: PARITY_NOW - 10 * DAY }),
    );
    expect(apr.windows.find((entry) => entry.key === '7d')!.value).toBe(0);
  });

  it('a vault younger than the window stores null (no 7D window)', () => {
    const apr = buildStakingAprFromVaultState(
      parityState({ deployedAtSec: PARITY_NOW - 3 * DAY, lastRateAtSec: PARITY_NOW - 3 * DAY }),
    );
    expect(apr.windows.find((entry) => entry.key === '7d')).toBeUndefined();
  });
});
