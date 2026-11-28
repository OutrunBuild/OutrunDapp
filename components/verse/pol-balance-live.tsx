'use client'

// POL card balance readout (client half of the Tokenization tab's server PolPanel): the SSR
// carries the accountless slot and the market/nominal figures; the connected wallet's POL
// balance lands here through the shared wallet-provider probe. The ≈ valuation rides the same
// probe value through the passed market price and uAsset USD sample.
import type { Locale } from '@/lib/data/site-data'

import { fmtTokenAmountExact } from '../global/amount-format'
import { formatMarketCap, formatAmount } from '../global/signal-ui'

import { useVerseBalances } from './trade-balances'

export function PolBalanceLive({
  locale,
  verseId,
  viewChain,
  fallback,
  market,
  uAssetUsd,
}: {
  locale: Locale
  verseId: string
  /** Detail page view chain for the shared wallet probe (POL is chain-local) */
  viewChain: number
  /** SSR slot value (sample; null on onchain builds) */
  fallback: number | null
  /** POL/uAsset pool market price; 0=empty pool, null=read failed (unknown — hides the ≈ valuation) */
  market: number | null
  /** uAsset USD sample; null=hides the ≈ valuation */
  uAssetUsd: number | null
}) {
  const live = useVerseBalances({ verseId, chainId: viewChain })
  const myPol = live?.pol ?? fallback
  // Exact read wins for the balance display (the float alias only feeds the ≈ valuation,
  // an estimate by construction)
  const polExact = live?.exact.pol ?? null
  const estUsd =
    uAssetUsd != null && myPol != null && market != null
      ? `$${formatMarketCap(myPol * market * uAssetUsd)}`
      : null
  return (
    <strong className="pol-card__amount" data-numeric>
      {polExact != null
        ? fmtTokenAmountExact(polExact.base, polExact.decimals, locale)
        : myPol != null
          ? formatAmount(myPol, locale)
          : '--'}
      {estUsd != null ? (
        <span className="pol-card__est">
          {/* ≈ is the separator; a "· ≈"
              double punctuation would leave a stranded · at line start after
              wrapping on mobile */}
          ≈ {estUsd}
        </span>
      ) : null}
    </strong>
  )
}

/** PT/YT twin-well balance row (same probe as PolBalanceLive; the wells' nominal rows are
 * server-rendered, the wallet's PT/YT holdings land client-side only). Absent PT/YT
 * deployments read as the probe's zero leg — an honest 0, never '--'. */
export function PtYtBalanceLive({
  locale,
  verseId,
  viewChain,
  kind,
  fallback,
  symbol,
}: {
  locale: Locale
  verseId: string
  /** Detail page view chain for the shared wallet probe (PT/YT are chain-local) */
  viewChain: number
  /** Which twin-well leg to read */
  kind: 'pt' | 'yt'
  /** SSR slot value (null on onchain builds; account-scoped by data boundary) */
  fallback: number | null
  /** Unit ticker shown after the amount (PT-/YT-<verse symbol>) */
  symbol: string
}) {
  const live = useVerseBalances({ verseId, chainId: viewChain })
  const exact = live?.exact[kind] ?? null
  const alias = live?.[kind] ?? fallback
  return (
    <span className="pol-twin__balance-value" data-numeric>
      {exact != null
        ? fmtTokenAmountExact(exact.base, exact.decimals, locale)
        : alias != null
          ? formatAmount(alias, locale)
          : '--'}
      <span className="ax-ticker">{symbol}</span>
    </span>
  )
}
