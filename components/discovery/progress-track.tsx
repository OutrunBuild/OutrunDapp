import type { Locale } from '@/lib/data/site-data'

import { formatPercent } from '../global/signal-ui'

/** Progressbar track shared by economy-card bars. aria-valuenow is clamped to [0,100] per
 *  spec; the overflowing true value is announced via aria-valuetext (same semantics as the
 *  visual number). */
export function ProgressTrack({
  label,
  value,
  locale,
  className,
  reached = false,
  as: Tag = 'span',
}: {
  label: string
  value: number
  locale: Locale
  className: string
  reached?: boolean
  as?: 'span' | 'div'
}) {
  const bounded = Math.min(Math.max(value, 0), 100)
  return (
    <Tag
      className={className}
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(bounded)}
      aria-valuetext={`${formatPercent(value, locale)}%`}
    >
      <span
        data-reached={reached && value >= 100 ? 'true' : undefined}
        style={{ inlineSize: `${bounded}%` }}
      />
    </Tag>
  )
}
