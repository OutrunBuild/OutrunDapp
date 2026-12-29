'use client'

/**
 * Mobile zone tab deck: below ≤54rem, a four-segment bar sticky under the top bar
 * (to-do / assets / positions / participations; three when there are no to-dos), showing one
 * zone at a time; the KPI signal band
 * yields to tab badges at narrow viewports (the "summary as navigation" semantics is unchanged,
 * counts stay permanently visible with the tabs). Desktop ≥54rem: the tab bar is display:none
 * and the four zones show sequentially in full (spacing rhythm unified, see globals.css) — the
 * deck is only a layout wrapper, adding one transparent block to
 * the DOM hierarchy with zero visual change.
 * All zones stay resident in the DOM (RSC straight-out). The to-do zone's own face follows
 * the live ledger — the zone component renders nothing when it has no rows — but its wrap is
 * never unmounted: the zone owns a write flow (the in-place refund claim), and the claimed row
 * retires on the confirmed outcome, a beat before the ledger re-read lands with the flipped
 * flags; unmounting the wrap with the last row would tear down the receipt the user is still
 * reading. The to-do TAB does follow the row count. Without JS no zone is hidden (graceful degradation); #pf-* in-page anchors inside the deck (the vault
 * signpost card CTA etc.) may
 * target hidden zones — a native anchor cannot scroll without a box in the layout, so the deck
 * takes over as zone switch + scroll into place; page-head KPI anchors sit outside the deck and
 * keep native behavior.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react'

import type { Locale, PortfolioAction } from '@/lib/data/site-data'

import { getCopy } from '../global/copy'
import { useLivePresence, useLiveZoneState } from '../global/live-presence'
import { PortfolioConnectError, PortfolioConnectSkeleton } from './portfolio-connect-handoff'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import {
  useAllChainLedger,
  usePortfolioLedgerContext,
  type AllChainLedger,
  type UsdPriceTable,
  type VerseHead,
} from './live-balances'
import type { GraphEndpoints } from './live-zones'
import { clearPortfolioHash } from './section-anchor'

export type PfZoneKey = 'action' | 'money' | 'positions' | 'participations'

/** #pf-* anchor → owning zone */
const ANCHOR_ZONES: Record<string, PfZoneKey> = {
  'pf-actions': 'action',
  'pf-assets': 'money',
  'pf-savings': 'money',
  'pf-positions': 'positions',
  'pf-vault': 'positions',
  'pf-participations': 'participations',
}

type PortfolioZoneTabsProps = {
  locale: Locale
  initialZone: PfZoneKey
  emptyState?: ReactNode
  ssrActions: PortfolioAction[]
  ssrSignals: { actionCount: number; claimableVerses: number }
  usdPrices: UsdPriceTable
  verseHeads: VerseHead[]
  graphEndpoints: GraphEndpoints
  children: Record<PfZoneKey, ReactNode>
}

function PortfolioZoneTabsConnected({
  locale,
  initialZone,
  emptyState,
  ssrActions,
  ssrSignals,
  children,
  all,
}: PortfolioZoneTabsProps & { all: AllChainLedger }) {
  const copy = getCopy(locale).portfolio.tabs
  // To-do presence follows the live ledger — the same face contract as every Live*Zone
  // wrapper on this page. SSR personal data is always empty, so a gate on
  // `ssrActions` alone hid the to-do tab while the probe's rows were computed but
  // stranded. The ledger is all-chain, so a to-do on any chain shows the tab regardless of the
  // chain selector. The count is the zone's own (protection reminders + refund rows), the same
  // number the KPI chip shows. It drives the tab only — the wrap below stays mounted.
  const signals = all.landed ? all.signals : ssrSignals
  const hasAction = all.landed ? all.signals.actionCount > 0 : ssrActions.length > 0
  const [zone, setZone] = useState<PfZoneKey>(initialZone)
  // data-js lands in the DOM only after mount: SSR/no-JS output lacks it, so the CSS zone hiding
  // never takes effect
  const [js, setJs] = useState(false)
  const deckRef = useRef<HTMLDivElement>(null)
  useEffect(() => setJs(true), [])
  // The to-do wrap leaves with the last to-do row (a confirmed claim retires it). A deck left
  // selected on a zone with no box shows nothing at ≤54rem — fall back to Assets.
  useEffect(() => {
    if (!hasAction) setZone((current) => (current === 'action' ? 'money' : current))
  }, [hasAction])

  // Scroll after zone switch: a double rAF waits for React's commit before positioning (the
  // scroll-margin sticky offset lives on the CSS side)
  const reveal = (next: PfZoneKey, target?: Element | null) => {
    setZone(next)
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        ;(
          target ?? deckRef.current?.querySelector(`[data-zone-wrap='${next}']`)
        )?.scrollIntoView({ block: 'start' })
      })
    })
  }

  // In-page anchor takeover: if the target zone is hidden, the native anchor jump is a no-op
  useEffect(() => {
    if (!js) return
    const deck = deckRef.current
    if (!deck) return
    const onClick = (event: Event) => {
      const anchor = (event.target as HTMLElement | null)?.closest?.("a[href^='#pf-']")
      if (!anchor) return
      const id = (anchor as HTMLAnchorElement).getAttribute('href')?.slice(1)
      if (!id) return
      const next = ANCHOR_ZONES[id]
      const target = id ? document.getElementById(id) : null
      if (!next || !target) return
      event.preventDefault()
      clearPortfolioHash()
      reveal(next, target)
    }
    deck.addEventListener('click', onClick)
    return () => deck.removeEventListener('click', onClick)
  }, [js])

  const presence = useLivePresence()
  const liveState = useLiveZoneState()
  const state = emptyState == null || hasAction ? 'present' : liveState
  return (
    <div className="pf-deck" ref={deckRef} data-zone={zone} data-js={js || undefined}>
      {state === 'pending' ? <PortfolioConnectSkeleton locale={locale} /> : null}
      {state === 'error' ? <PortfolioConnectError locale={locale} onRetry={presence.retry} /> : null}
      {state === 'empty' ? emptyState : null}
      {state === 'present' ? (
        <nav className="pf-zone-tabs" aria-label={copy.group}>
          <ToggleGroup
            className="pf-zone-tabs__bar"
            value={[zone]}
            onValueChange={(value) => {
              if (value[0]) reveal(value[0] as PfZoneKey)
            }}
          >
            {hasAction ? (
              <ToggleGroupItem value="action">
                {copy.action}
                {signals.actionCount > 0 ? (
                  <strong className="pf-zone-tabs__badge" data-tone="warning" data-numeric>
                    {signals.actionCount}
                  </strong>
                ) : null}
              </ToggleGroupItem>
            ) : null}
            <ToggleGroupItem value="money">{copy.money}</ToggleGroupItem>
            <ToggleGroupItem value="positions">{copy.positions}</ToggleGroupItem>
            <ToggleGroupItem value="participations">
              {copy.participations}
              {signals.claimableVerses > 0 ? (
                <strong className="pf-zone-tabs__badge" data-tone="success" data-numeric>
                  {signals.claimableVerses}
                </strong>
              ) : null}
            </ToggleGroupItem>
          </ToggleGroup>
        </nav>
      ) : null}
      <div data-zone-wrap="action">{children.action}</div>
      <div data-zone-wrap="money" className="pf-zone-group">
        {children.money}
      </div>
      {/* Positions/participations share the desktop tail group but each holds a mobile tab — the
          outer group is kept; the inner sub grid gap uses the same step as the group gap (step
          chosen per breakpoint, see globals.css) */}
      <div className="pf-zone-group pf-deck__tail">
        <div data-zone-wrap="positions" className="pf-zone-sub">
          {children.positions}
        </div>
        <div data-zone-wrap="participations" className="pf-zone-sub">
          {children.participations}
        </div>
      </div>
    </div>
  )
}

function PortfolioZoneTabsStandalone(props: PortfolioZoneTabsProps) {
  const all = useAllChainLedger(props.usdPrices, props.verseHeads, props.graphEndpoints)
  return <PortfolioZoneTabsConnected {...props} all={all} />
}

export function PortfolioZoneTabs(props: PortfolioZoneTabsProps) {
  const shared = usePortfolioLedgerContext()
  return shared ? (
    <PortfolioZoneTabsConnected {...props} all={shared} />
  ) : (
    <PortfolioZoneTabsStandalone {...props} />
  )
}
