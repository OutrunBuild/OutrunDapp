// Realized staking APR windows for the Memecoin yield vault.
//
// Why simple annualization: the vault never reinvests what it earns. `accumulateYields` moves the
// memecoin into `totalAssets` and leaves it idle (no strategy, no re-deploy), so one share's claim
// grows by a fixed amount per accrual instead of compounding on a growing base. Annualizing the
// 7-day share-price ratio with a power would overstate a high-yield vault by orders of magnitude
// (7d +12.7% is 662% linear vs 50,887% compounded), so every window is `growth × 365 / days`.
//
// Windows are trailing and nested: [now − W, now]. The share price only moves on an accrual, so a
// window's start value is the exchange rate of the last accrual at or before its cutoff — no
// interpolation needed. Before the first accrual the price is exactly par (1), because deposits
// mint at the current rate.

/** Trailing windows in ascending span order plus the lifetime "since inception" window */
export type StakingAprWindow = '7d' | '14d' | '30d' | 'inception';

export type StakingAprValue = {
  key: StakingAprWindow;
  /** Ratio, e.g. 0.127 = 12.7% */
  value: number;
};

export type StakingApr = {
  /** Available windows in display order; a window shorter than the vault's age is absent */
  windows: StakingAprValue[];
  /** True when the history read failed — the cell renders '--' instead of a stale/fabricated number */
  degraded: boolean;
};

export const APR_WINDOW_DAYS = { '7d': 7, '14d': 14, '30d': 30 } as const;

/** Inception is annualized only past one day: a shorter span turns a single accrual into a
 *  four-digit headline that says nothing about the vault. */
export const INCEPTION_MIN_AGE_SEC = 86_400;

const DAY_SEC = 86_400;

/** Per-window start-price resolution for the shared window builder: a positive rate, an honest
 *  zero (latest accrual predates the window), or degraded. */
type AprStartResolution = number | 'zero' | 'degraded';

/** Shared window driver: ascending 7d/14d/30d age gates, linear annualization and the inception
 *  window. Callers supply only their start-rate policy through `startOf`. */
function buildAprWindows(args: {
  ageSec: number;
  currentRate: number;
  startOf: (key: keyof typeof APR_WINDOW_DAYS, days: number) => AprStartResolution;
}): StakingApr {
  const { ageSec, currentRate, startOf } = args;
  const windows: StakingAprValue[] = [];
  for (const key of ['7d', '14d', '30d'] as const) {
    const days = APR_WINDOW_DAYS[key];
    if (ageSec < days * DAY_SEC) continue;
    const start = startOf(key, days);
    if (start === 'degraded') return { windows: [], degraded: true };
    if (start === 'zero') {
      windows.push({ key, value: 0 });
      continue;
    }
    windows.push({ key, value: (currentRate / start - 1) * (365 / days) });
  }
  if (ageSec >= INCEPTION_MIN_AGE_SEC) {
    windows.push({ key: 'inception', value: (currentRate - 1) * (365 / (ageSec / DAY_SEC)) });
  }
  return { windows, degraded: false };
}

/**
 * Builds the available windows from the vault's age, its current share price and the price at
 * each cutoff. `startRates[key]` is the last accrual's rate at or before that window's cutoff;
 * null/absent = no accrual before the cutoff, i.e. the vault was still at par.
 */
export function buildStakingApr(args: {
  nowSec: number;
  /** Settlement (vault deployment) timestamp; null = history unavailable → degraded */
  inceptionSec: number | null;
  /** Current assets per one whole share (1 = launch par) */
  currentRate: number;
  startRates: Partial<Record<keyof typeof APR_WINDOW_DAYS, number | null>>;
}): StakingApr {
  const { nowSec, inceptionSec, currentRate, startRates } = args;
  if (inceptionSec == null || !(currentRate > 0)) return { windows: [], degraded: true };
  return buildAprWindows({
    ageSec: nowSec - inceptionSec,
    currentRate,
    startOf: (key) => {
      const start = startRates[key] ?? 1;
      // A zero/negative baseline can only come from a malformed read: degrade instead of dividing
      return start > 0 ? start : 'degraded';
    },
  });
}

/** The mapping-maintained `Vault` row: window samples resolved at the latest accrual. */
export type VaultAprState = {
  nowSec: number;
  /** DeployYieldVault event time = settlement = the inception age anchor */
  deployedAtSec: number;
  /** Latest accrual's block timestamp */
  lastRateAtSec: number;
  /** Latest share price (assets per one whole share) */
  lastRate: number;
  /** Share price at (lastRateAt − W), resolved by the indexer; absent = pre-first-accrual par */
  startRates: Partial<Record<'7d' | '14d' | '30d', number>>;
};

/**
 * Same windows and annualization as {@link buildStakingApr}, fed from the indexer-precomputed
 * `Vault` row instead of per-window history lookups — the list path reads one entity per card.
 *
 * As-of-last-accrual semantics (the approved market pattern, cf. Lido's per-rebase APR): the
 * stored start price was resolved when the latest accrual landed, so a window whose accruals
 * stopped inside the window reads the growth frozen at that accrual. One honest correction is
 * applied at read time: when the latest accrual predates the window start, the share price did
 * not move within the window at all — that is a real 0, not missing data.
 */
export function buildStakingAprFromVaultState(input: VaultAprState): StakingApr {
  const { nowSec, deployedAtSec, lastRateAtSec, lastRate, startRates } = input;
  if (!(deployedAtSec > 0) || !(lastRate > 0) || !(lastRateAtSec >= deployedAtSec)) {
    return { windows: [], degraded: true };
  }
  return buildAprWindows({
    ageSec: nowSec - deployedAtSec,
    currentRate: lastRate,
    startOf: (key, days) => {
      if (lastRateAtSec <= nowSec - days * DAY_SEC) {
        // The latest accrual is older than the window start: the share price did not move within
        // the window -> the realized return over it is exactly zero.
        return 'zero';
      }
      const start = startRates[key];
      // Missing start price on a live window = the indexer row predates this feature: degrade
      // instead of assuming par (a fabricated par would overstate the growth).
      return start != null && start > 0 ? start : 'degraded';
    },
  });
}
