'use client'

import { useState } from 'react'
import { ChevronDown } from 'lucide-react'

import type { Locale, StakingApr, StakingAprWindow } from '@/lib/data/fixture-repository'

import { getCopy } from '../global/copy'
import { formatPercent } from '../global/signal-ui'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '../ui/dropdown-menu'

const WINDOW_COPY = {
  '7d': 'aprWindow7d',
  '14d': 'aprWindow14d',
  '30d': 'aprWindow30d',
  inception: 'aprWindowInception',
} as const

/**
 * Realized staking APR cell with a window switch. Default = 7D (the most recent rate, and the one
 * every verse shows once it is a week old); a vault younger than a week falls back to the
 * longest window it has, which is `inception`. Windows the vault is too young for are absent from
 * the menu — the copy discipline forbids explaining an absence, so the option simply does not
 * exist. An empty (degraded) read renders the bare label and `--`, never a stale number.
 */
export function VaultAprStat({ locale, apr }: { locale: Locale; apr: StakingApr }) {
  const copy = getCopy(locale).verseDesk
  const [selected, setSelected] = useState<StakingAprWindow>(() =>
    apr.windows.some((entry) => entry.key === '7d') ? '7d' : 'inception',
  )
  const active = apr.windows.find((entry) => entry.key === selected) ?? apr.windows[0]
  if (active == null) {
    return (
      <div>
        <dt>{copy.stakingAprLabel}</dt>
        <dd>--</dd>
      </div>
    )
  }
  const label = (key: StakingAprWindow) => copy[WINDOW_COPY[key]]
  return (
    <div>
      <dt>
        {apr.windows.length > 1 ? (
          <DropdownMenu>
            <DropdownMenuTrigger
              className="vault-apr__trigger"
              aria-label={`${copy.stakingAprLabel} (${label(active.key)})`}
            >
              <span>{`${copy.stakingAprLabel} (${label(active.key)})`}</span>
              <ChevronDown aria-hidden="true" className="size-3.5" data-size="14" />
            </DropdownMenuTrigger>
            <DropdownMenuContent className="vault-apr__content" align="start">
              {apr.windows.map((entry) => (
                <DropdownMenuItem
                  key={entry.key}
                  className="vault-apr__item"
                  data-selected={entry.key === active.key ? 'true' : undefined}
                  onClick={() => setSelected(entry.key)}
                >
                  {label(entry.key)}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : (
          <span>{`${copy.stakingAprLabel} (${label(active.key)})`}</span>
        )}
      </dt>
      <dd>{formatPercent(active.value * 100, locale)}%</dd>
    </div>
  )
}
