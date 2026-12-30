import type { Locale, VerseStage } from '@/lib/data/site-data'
import { dateTimeFormat, numberFormat } from '@/lib/web3/intl-formatters'

import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

import { getCopy } from './copy'

/** Compact tier suffixes (K/M/B/T) take one THIN space (U+2009) before them: the figure and its unit
 *  read as two objects instead of one cramped token (the mono data face made
 *  `8.15K` collide). Applies to compact readouts only; plain grouped numbers are untouched. */
const withTierSpace = (formatted: string) => formatted.replace(/(\d)([KMBT])$/, '$1\u2009$2')

export function formatAmount(value: number, locale: Locale, compact = false) {
  const formatted = numberFormat(
    // Compact pins to en-US: zh-CN compact emits CJK large-number units (万/亿),
    // which the site's number convention forbids — K/M/B/T stay international in
    // both locales (same convention as fmtTiered and formatMarketCap).
    compact ? 'en-US' : locale === 'zh' ? 'zh-CN' : 'en-US',
    {
      maximumFractionDigits: value < 1 ? 6 : 2,
      // compact always uses two decimals — avoids mixing 45K/122.83K/2.1K
      // in one column (min=max=2)
      ...(compact ? { notation: 'compact' as const, minimumFractionDigits: 2 } : {}),
    },
  ).format(value)
  return compact ? withTierSpace(formatted) : formatted
}

/** Claim-card compact amounts: fixed K/M/B/T tiers with 3 decimals once the value reaches
 *  1,000 — the same fixed-tier convention as formatMarketCap (Intl compact would render
 *  zh as 万/亿, which the site's number convention forbids); below 1,000 the value keeps
 *  the standard formatAmount path (a K/M/B tier cannot represent 17.33 without going 0.017M) */
export function formatCompactAmount(value: number, locale: Locale) {
  if (value < 1_000) return formatAmount(value, locale)
  return formatTiered(value, 3)
}

export function formatPercent(value: number, locale: Locale, fractionDigits?: number) {
  return numberFormat(locale === 'zh' ? 'zh-CN' : 'en-US', {
    maximumFractionDigits: fractionDigits ?? 1,
    // Callers that need a fixed precision (price impact) get padded trailing zeros too;
    // the default one-decimal callers keep dropping them.
    ...(fractionDigits == null ? {} : { minimumFractionDigits: fractionDigits }),
  }).format(value)
}

/** Address/tx-hash truncation: site-wide `0x1234…abcd` (first 6 + … + last 4);
 * pass head/tail to widen (e.g. roomy dialog rows) — defaults keep every
 * existing call site unchanged */
export function formatHex(value: string, head = 6, tail = 4) {
  return `${value.slice(0, head)}…${value.slice(-tail)}`
}

/** Fixed K/M/B/T tier ladder, largest first — the one table behind every compact figure
 *  (formatMarketCap / formatCount / formatCompactAmount). Intl's own compact notation is
 *  not used: zh-CN would emit CJK large-number units (万/亿), which the site forbids. */
const TIERS: Array<[suffix: string, scale: number]> = [
  ['T', 1_000_000_000_000],
  ['B', 1_000_000_000],
  ['M', 1_000_000],
  ['K', 1_000],
]

/** Divide into the largest tier at or below the value and fix the decimals. A quotient that
 *  rounds up to 1000 at its own tier is promoted instead of printing "1000.00 K" — the tier
 *  below must never render four integer digits (999_995 → "1.00 M"). Values under K keep the
 *  bare decimal form. */
function formatTiered(value: number, fractionDigits: number) {
  const carryTarget = `1000.${'0'.repeat(fractionDigits)}`
  let index = TIERS.findIndex(([, scale]) => value >= scale)
  if (index < 0) return value.toFixed(fractionDigits)
  while (index > 0 && (value / TIERS[index]![1]).toFixed(fractionDigits) === carryTarget) {
    index -= 1
  }
  const [suffix, scale] = TIERS[index]!
  return `${(value / scale).toFixed(fractionDigits)}\u2009${suffix}`
}

/** Compact market-cap format: fixed T/B/M/K abbreviations + two decimals; no locale-based
 *  conversion to zh-style large-number units */
export function formatMarketCap(value: number) {
  return formatTiered(value, 2)
}

/** Count formatting: counts such as participant numbers are
 *  naturally integers — a decimal point below the unit tier defies common sense, so
 *  decimals are only allowed alongside K/M/B; at tier, same behavior as formatMarketCap
 *  (K/M/B with two decimals, no locale-based conversion, unified stat-bar units) */
export function formatCount(value: number) {
  if (value < 1_000) {
    return numberFormat('en-US', { maximumFractionDigits: 0 }).format(value)
  }
  return formatMarketCap(value)
}

/** Compact timestamp for cards: sample moments are fixed UTC; display uniformly shifts
 * to UTC+8 (YYYY-MM-DD HH:mm) */
export function formatStamp(value: string) {
  const shifted = new Date(new Date(value).getTime() + 8 * 3_600_000)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${shifted.getUTCFullYear()}-${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())} ${pad(shifted.getUTCHours())}:${pad(shifted.getUTCMinutes())}`
}

/** Date-only form for redemption lists (e.g. Dec 25, 2024); same UTC+8 convention as
 * formatStamp */
export function formatDay(value: string, locale: Locale) {
  const shifted = new Date(new Date(value).getTime() + 8 * 3_600_000)
  return dateTimeFormat(locale === 'zh' ? 'zh-CN' : 'en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  }).format(shifted)
}

export function SourceRef(_: { value: string; id?: string }) {
  // Provenance stays attached to sample data for internal review, never in the public interface.
  return null
}

/** Genesis countdown text shared by the stage-advance CTA and any future deadline
 * readouts: wall-clock remaining until endsAt as day/hour/minute words — the finest
 * tier is minutes (no seconds readout; the caller's unlock tick stays per-second).
 * A pending span never displays zero minutes. */
export function formatCountdown(remainingMs: number, locale: Locale): string {
  const t = getCopy(locale).common
  const left = Math.max(0, remainingMs)
  const days = Math.floor(left / 86_400_000)
  const hours = Math.floor((left % 86_400_000) / 3_600_000)
  const minutes = Math.floor((left % 3_600_000) / 60_000)
  if (days > 0) {
    return t.countdownDh.replace('{days}', String(days)).replace('{hours}', String(hours))
  }
  if (hours > 0) {
    return t.countdownHm.replace('{hours}', String(hours)).replace('{minutes}', String(minutes))
  }
  const minutesLeft = left <= 0 ? 0 : Math.max(1, minutes)
  return t.countdownM.replace('{minutes}', String(minutesLeft))
}

/** Deadline urgency tone shared by countdown CTAs and cards: <72h warning, <24h danger,
 *  else normal (null = no deadline → normal). Tone is data (the date is near), never glow. */
export function deadlineTone(remainingMs: number | null): 'danger' | 'warning' | 'normal' {
  if (remainingMs == null) return 'normal'
  if (remainingMs < 24 * 3_600_000) return 'danger'
  if (remainingMs < 72 * 3_600_000) return 'warning'
  return 'normal'
}

export function StageBadge({ stage, locale }: { stage: VerseStage; locale: Locale }) {
  const copy = getCopy(locale)
  return (
    <span className="stage-badge" data-stage={stage}>
      <span className="stage-badge__mark" aria-hidden="true" />
      {copy.common.stages[stage]}
    </span>
  )
}

/** Fast Genesis badge: cyan functional signal; call sites gate on the verse's
    fastGenesis flag (Genesis stage only);
    when note is passed, the whole badge = hover bubble trigger (button semantics,
    keyboard reachable, same pattern as term-gloss) */
export function FastBadge({ label, note }: { label: string; note?: string }) {
  if (!note) {
    return (
      <span className="fast-badge">
        <span className="fast-badge__mark" aria-hidden="true" />
        {label}
      </span>
    )
  }
  return (
    <Tooltip>
      <TooltipTrigger className="fast-badge">
        <span className="fast-badge__mark" aria-hidden="true" />
        {label}
      </TooltipTrigger>
      <TooltipContent>{note}</TooltipContent>
    </Tooltip>
  )
}

export function SectionHeading({
  title,
  description,
  aside,
  id,
}: {
  title: string
  description?: string
  aside?: React.ReactNode
  id?: string
}) {
  return (
    <header className="section-heading ax-echo-bar">
      <div className="section-heading__row">
        <h2 id={id}>{title}</h2>
        {aside ? <div className="section-heading__aside">{aside}</div> : null}
      </div>
      {description ? <p>{description}</p> : null}
    </header>
  )
}

export function ProgressMeter({
  label,
  value,
  amount,
  threshold,
  unit,
  locale,
}: {
  label: string
  /** null = the threshold needed for the ratio is unavailable → the unavailable slot, never
   *  a fabricated 0% (AGENTS §4: a missing field stays null) */
  value: number | null
  amount: number
  threshold: number | null
  /** Quote unit: display the specific uAsset symbol (e.g. UETH), not the generic name;
   * null = raise asset unresolved (deployment-table miss) → the generic name; default =
   * the generic name (used only by the design-system showcase) */
  unit?: string | null
  locale: Locale
}) {
  const copy = getCopy(locale)
  if (value == null || threshold == null) {
    return (
      <div className="progress-meter">
        <div className="progress-meter__label">
          <span>{label}</span>
          <span>{copy.verse.unavailable}</span>
        </div>
      </div>
    )
  }
  const bounded = Math.min(Math.max(value, 0), 100)
  const unitLabel = unit ?? 'uAsset'

  return (
    <div className="progress-meter">
      <div className="progress-meter__label">
        <span>{label}</span>
        <span data-numeric>{formatPercent(value, locale)}%</span>
      </div>
      {/* aria-valuenow is clamped to [0,100] per spec; the true overflowing value is
          announced via aria-valuetext (same convention as the visual number) */}
      <div
        className="progress-meter__track"
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(bounded)}
        aria-valuetext={`${formatPercent(value, locale)}%`}
      >
        <span data-reached={value >= 100 ? 'true' : undefined} style={{ inlineSize: `${bounded}%` }} />
      </div>
      <div className="progress-meter__values" data-numeric>
        <span>{formatAmount(amount, locale)}</span>
        <span>/ {formatAmount(threshold, locale)} {unitLabel}</span>
      </div>
    </div>
  )
}
