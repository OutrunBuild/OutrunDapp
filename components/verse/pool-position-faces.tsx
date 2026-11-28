'use client'

// Pool card face switch (client trio around the server-rendered pool card): when the
// connected wallet holds this pool's LP, a small 池/我的 segmented toggle lands in the head
// row and the stats zone flips between the pool face (TVL/24h volume, server data) and the
// mine face (≈$ valuation / pool share) — the two faces share the exact stat-cell anatomy,
// so the card's geometry never changes (2026-11-20 user direction: fixed card size, switch
// the display inside). Positionless visitors never see the toggle; their card is the plain
// pool face, identical for everyone else.
//
// Composition: PoolPositionProvider (this file) hosts the shared wallet probe + face state
// and wraps the server card children; PoolFaceToggle (head slot) and PoolStatsFaces (stats
// slot) consume the context. The probe rides the same shared run as the Add/Remove dialogs.
import { createContext, useContext, useMemo, useState, type ReactNode } from 'react'

import type { Locale } from '@/lib/data/site-data'

import { getCopy } from '../global/copy'
import { formatAmount, formatMarketCap, formatPercent } from '../global/signal-ui'
import { useVerseBalances, type VerseBalances } from './trade-balances'

export type PoolKind = 'main' | 'pol-uasset' | 'pt-uasset' | 'pt-pol'

/** Mine-face readouts, preformatted; null legs drop their cell (never a fabricated value) */
type PoolPositionState = {
  locale: Locale
  positioned: boolean
  face: 'pool' | 'mine'
  setFace: (face: 'pool' | 'mine') => void
  estUsd: string | null
  sharePct: string | null
  lpCompact: string | null
}

const PoolPositionContext = createContext<PoolPositionState | null>(null)

function readPosition(input: {
  locale: Locale
  live: VerseBalances | null
  fallback: number | null
  pool: PoolKind
  tvl: number | null
}): { positioned: boolean; estUsd: string | null; sharePct: string | null; lpCompact: string | null } {
  const { locale, live, fallback, pool, tvl } = input
  const lp = live?.lp[pool] ?? fallback
  if (lp == null || lp <= 0) return { positioned: false, estUsd: null, sharePct: null, lpCompact: null }
  const supply = live?.lpSupply[pool] ?? null
  const share = supply != null && supply > 0 ? lp / supply : null
  // ≈$ = LP share × the card's own TVL sample (the same TVL face the pool side shows)
  const estUsd = share != null && tvl != null ? `≈ $${formatMarketCap(share * tvl)}` : null
  return {
    positioned: true,
    estUsd,
    sharePct: share != null ? `${formatPercent(share * 100, locale)}%` : null,
    // Compact LP amount only feeds the no-$ hero fallback (exact figures live in the dialogs)
    lpCompact: `${formatAmount(lp, locale, true)} LP`,
  }
}

export function PoolPositionProvider({
  locale,
  verseId,
  viewChain,
  pool,
  tvl,
  fallback,
  children,
}: {
  locale: Locale
  /** Detail verse id (probe scope) */
  verseId: string
  /** Detail page view chain for the shared wallet probe (LP tokens are chain-local) */
  viewChain: number
  /** Which pool card this provider scopes */
  pool: PoolKind
  /** The card's server TVL (may be null) — feeds the ≈$ valuation */
  tvl: number | null
  /** SSR slot value (null on onchain builds; parity with the dialogs' fallback) */
  fallback: number | null
  children: ReactNode
}) {
  const live = useVerseBalances({ verseId, chainId: viewChain })
  // Face state starts on the mine side: the toggle only renders once a position landed, so
  // the first visible frame already shows the visitor's own numbers; flipping back to the
  // pool face is one tap and persists for the card's lifetime
  const [face, setFace] = useState<'pool' | 'mine'>('mine')
  const value = useMemo<PoolPositionState>(
    () => ({ locale, ...readPosition({ locale, live, fallback, pool, tvl }), face, setFace }),
    [locale, live, fallback, pool, tvl, face],
  )
  return <PoolPositionContext.Provider value={value}>{children}</PoolPositionContext.Provider>
}

/** Head-slot segmented toggle: renders ONLY when a position landed (pool face otherwise) */
export function PoolFaceToggle() {
  const ctx = useContext(PoolPositionContext)
  if (ctx == null || !ctx.positioned) return null
  const copy = getCopy(ctx.locale).verseDesk
  const opts: Array<{ key: 'pool' | 'mine'; label: string }> = [
    { key: 'pool', label: copy.poolFacePool },
    { key: 'mine', label: copy.poolFaceMine },
  ]
  return (
    <div className="pool-card__face-toggle" role="group">
      {opts.map((opt) => (
        <button
          key={opt.key}
          type="button"
          className="pool-card__face-opt"
          data-active={ctx.face === opt.key ? 'true' : undefined}
          aria-pressed={ctx.face === opt.key}
          onClick={() => ctx.setFace(opt.key)}
        >
          {opt.label}
        </button>
      ))}
    </div>
  )
}

/** Stats-slot dual face: the mine cells reuse the pool cells' dt/dd anatomy one-to-one, so
 * the card's rows, heights and dividers are identical on both faces */
export function PoolStatsFaces({
  tvl,
  volume24h,
}: {
  /** Server TVL (pool face cell 1); null = cell not rendered, same as before */
  tvl: number | null
  /** Server 24h volume (pool face cell 2); null = cell not rendered */
  volume24h: number | null
}) {
  const ctx = useContext(PoolPositionContext)
  const copy = getCopy(ctx?.locale ?? 'en').verseDesk
  const showMine = ctx?.positioned === true && ctx.face === 'mine'
  if (showMine && ctx != null) {
    // Hero cell: ≈$ valuation, demoting to the compact LP amount when no sample — the
    // cell always exists on the mine face (a blank hero reads as broken)
    const hero = ctx.estUsd ?? ctx.lpCompact
    return (
      <dl className="pool-card__stats" data-numeric>
        <div>
          <dt>{copy.myLiquidity}</dt>
          <dd>{hero}</dd>
        </div>
        {ctx.sharePct != null ? (
          <div>
            <dt>{copy.poolShare}</dt>
            <dd>{ctx.sharePct}</dd>
          </div>
        ) : null}
      </dl>
    )
  }
  return (
    <dl className="pool-card__stats" data-numeric>
      {tvl != null ? (
        <div>
          <dt>TVL</dt>
          <dd>{`$${formatMarketCap(tvl)}`}</dd>
        </div>
      ) : null}
      {volume24h != null ? (
        <div>
          <dt>{copy.liquidityVolume}</dt>
          <dd>{`$${formatMarketCap(volume24h)}`}</dd>
        </div>
      ) : null}
    </dl>
  )
}
