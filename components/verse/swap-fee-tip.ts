import type { LaunchFeeWindow, Locale } from '@/lib/data/site-data'
import { trimFractionZeros } from '../global/amount-input'
import type { MemeTokenId } from './swap-live-quote'

/** True while the pool is inside its on-chain opening-fee decay window
 *  (DynamicFeeMath.quoteLaunchFeeBps: `launchTimestamp > 0 && elapsed < decayDurationSeconds`,
 *  and the opening ceiling actually exceeds the post-decay floor). Rejects non-finite and
 *  out-of-range bps so malformed values fail closed instead of printing `NaN%`. */
export function isLaunchFeeDecayActive(
  window: LaunchFeeWindow | null | undefined,
  nowSec: number,
): boolean {
  if (window == null || !Number.isFinite(nowSec)) return false
  const { launchTimestamp, decayDurationSeconds, startFeeBps, minFeeBps } = window
  if (
    !Number.isFinite(launchTimestamp) ||
    !Number.isFinite(decayDurationSeconds) ||
    !Number.isFinite(startFeeBps) ||
    !Number.isFinite(minFeeBps)
  ) {
    return false
  }
  if (launchTimestamp <= 0 || decayDurationSeconds <= 0) return false
  if (startFeeBps < 0 || minFeeBps < 0 || startFeeBps > 10_000 || minFeeBps > 10_000) return false
  if (startFeeBps <= minFeeBps) return false
  return nowSec < launchTimestamp + decayDurationSeconds
}

/** Milliseconds until the opening-fee decay window ends, or null when already inactive. */
export function msUntilLaunchFeeDecayEnds(
  window: LaunchFeeWindow | null | undefined,
  nowMs: number,
): number | null {
  if (window == null) return null
  if (!isLaunchFeeDecayActive(window, Math.floor(nowMs / 1000))) return null
  return Math.max(0, (window.launchTimestamp + window.decayDurationSeconds) * 1000 - nowMs)
}

function formatBpsPercent(bps: number): string {
  return trimFractionZeros((bps / 100).toFixed(2))
}

function formatDecayMinutes(seconds: number): string {
  return trimFractionZeros((seconds / 60).toFixed(1))
}

export type SwapFeeTipCopy = {
  swapFeeTipDynamic: string
  swapFeeTipStatic: string
  swapFeeTipOpening: string
}

/** Tooltip copy for the Swap card's Fee rate row.
 *  - Primary pool (`meme`): always explains dynamic fee (equilibrium-restoring trades pay base fee;
 *    volatility / impact adds dynamic fee).
 *  - Auxiliary pools (`pol` / `pt`): always explains static base fee (no dynamic components).
 *  - During the on-chain opening decay window, appends the opening-decay explanation parameterized
 *    from `poolLaunchTimestamp` + `defaultLaunchFeeConfig` (never hardcoded defaults). */
export function formatSwapFeeTip(input: {
  locale: Locale
  memeTokenId: MemeTokenId
  launchFeeWindow: LaunchFeeWindow | null | undefined
  openingDecayActive: boolean
  copy: SwapFeeTipCopy
}): string {
  const base =
    input.memeTokenId === 'meme' ? input.copy.swapFeeTipDynamic : input.copy.swapFeeTipStatic
  if (!input.openingDecayActive || !input.launchFeeWindow) return base
  const opening = input.copy.swapFeeTipOpening
    .replace('{start}', formatBpsPercent(input.launchFeeWindow.startFeeBps))
    .replace('{min}', formatBpsPercent(input.launchFeeWindow.minFeeBps))
    .replace('{minutes}', formatDecayMinutes(input.launchFeeWindow.decayDurationSeconds))
  return input.locale === 'zh' ? `${base}${opening}` : `${base} ${opening}`
}
