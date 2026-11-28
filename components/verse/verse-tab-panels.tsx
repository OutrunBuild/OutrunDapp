import type {
  Locale,
  GovernanceState,
  PolPosition,
  Verse,
  VerseTrade,
} from '@/lib/data/site-data'

import { useId } from 'react'
import { getAssetUsdPrice } from '@/lib/data/site-data'

import { Info } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { CactusLogo } from './cactus-logo'
import { PolBalanceLive, PtYtBalanceLive } from './pol-balance-live'
import { CopyAddress } from '../global/copy-address'
import { DaoDots, DaoFundDialog } from './dao-fund-dialog'
import { getCopy } from '../global/copy'
import { PoolAddLiquidityDialog } from './pool-add-liquidity-dialog'
import { PoolRemoveLiquidityDialog } from './pool-remove-liquidity-dialog'
import { PolMintDialog } from './pol-mint-dialog'
import { PolRedeemLpDialog } from './pol-redeem-lp-dialog'
import { PolFlashSwapDialog } from './pol-flash-swap-dialog'
import { PolRedeemPtYtDialog } from './pol-redeem-pt-yt-dialog'
import { PolSplitMergeDialog } from './pol-split-merge-dialog'
import { PoolFaceToggle, PoolPositionProvider, PoolStatsFaces } from './pool-position-faces'
import { ytWellValues } from './pol-values'
import { PendingDeployment } from './pending-deployment'
import { formatAmount, formatDay, formatMarketCap, formatPercent, SourceRef } from '../global/signal-ui'

/** Pool-type letter plates (one hue per derivative family, keyed to the POL
 *  panel's token plates: POL cyan / PT yellow / YT magenta); the main pool
 *  trades the memecoin itself — neutral plate, "LP" = the LP token it mints */
const POOL_GLYPH: Record<'main' | 'pol-uasset' | 'pt-uasset' | 'pt-pol', string> = {
  main: 'LP',
  'pol-uasset': 'POL',
  'pt-uasset': 'PT',
  'pt-pol': 'PT·POL',
}

/** Liquidity tab: four-pool overview + pool cards (APR=7d LP fee APR from the subgraph's
 *  windowed PoolFee(lp) sums, feeUsd/tvl both uAsset-denominated (poolFeeApr7d); 24h
 *  volume still a null slot until the indexed PoolSwap history lands;
 *  missing fields → that row not rendered — null renders nothing);
 *  the pool cards' Add/Remove buttons open dialogs
 *  (PoolAddLiquidityDialog/PoolRemoveLiquidityDialog,
 *  mechanism layering see each component's header note) */
export async function LiquidityPanel({
  locale,
  verse,
  trade,
  pol,
}: {
  locale: Locale
  verse: Verse
  trade: VerseTrade
  pol: PolPosition | null
}) {
  const copy = getCopy(locale).verseDesk
  // Overview=four-pool totals; the stats bar's Liq/Vol is main-pool scope, the two have different sources
  const volumeTotal = trade.pools.reduce(
    (sum, pool) => (pool.volume24h != null ? sum + pool.volume24h : sum),
    0,
  )
  const hasVolume = trade.pools.some((pool) => pool.volume24h != null)
  // A USD sample missing on ANY pool (feed failure / unresolved raise asset) nulls the total —
  // summing the remaining pools would dress a partial number as the four-pool total
  const tvlTotal =
    trade.pools.length > 0 && trade.pools.every((pool) => pool.tvl != null)
      ? trade.pools.reduce((sum, pool) => sum + (pool.tvl ?? 0), 0)
      : null
  // ≈$ conversion is paired with the main pool (same uAssetUsd/price sources as PolPanel)
  const uAssetUsd = await getAssetUsdPrice(verse.raiseAsset)

  return (
    <div className="liquidity-panel">
      <dl className="liquidity-panel__overview" data-numeric>
        <div>
          <dt>{copy.totalValueLocked}</dt>
          {tvlTotal != null ? (
            <dd>{`$${formatMarketCap(tvlTotal)}`}</dd>
          ) : (
            <dd>--</dd>
          )}
        </div>
        {hasVolume ? (
          <div>
            <dt>{copy.liquidityVolume}</dt>
            <dd>{`$${formatMarketCap(volumeTotal)}`}</dd>
          </div>
        ) : null}
      </dl>
      <h3 className="panel-title">{copy.poolsTitle}</h3>
      <ul className="liquidity-panel__pools">
        {trade.pools.map((pool) => (
          <li key={pool.id} className="pool-card" data-pool={pool.pool}>
            {/* Three stacked sections (a single row of 6 elements squeezed at ~480px card width:
                stat cells crushed to 54px, values wrapping, four cards uneven in height):
                head row=glyph plate+pair+APR readout,
                data row=TVL+24h volume, bottom row=full-width equal-split dual buttons.
                Card geometry is FIXED for every visitor; a connected LP holder gets the
                池/我的 face toggle in the head and the stats zone flips its content
                (PoolPositionProvider scope) — positionless visitors see the plain pool face */}
            <PoolPositionProvider
              locale={locale}
              verseId={verse.id}
              viewChain={verse.chainId}
              pool={pool.pool}
              tvl={pool.tvl}
              fallback={pol?.myLp[pool.pool] ?? null}
            >
              <header className="pool-card__head">
                <strong className="pool-card__pair" data-numeric>
                  <span className="pool-card__glyph" aria-hidden="true">
                    {POOL_GLYPH[pool.pool]}
                  </span>
                  {pool.quoteSymbol ? (
                    <>
                      {pool.baseSymbol}
                      <span className="pool-card__pair-sep">/</span>
                      {pool.quoteSymbol}
                    </>
                  ) : (
                    pool.baseSymbol
                  )}
                </strong>
                {pool.apr7d != null ? (
                  <span className="pool-card__apr">
                    <span className="pool-card__apr-label">{copy.aprLabel}</span>
                    <strong className="pool-card__apr-value" data-numeric>
                      {`${formatPercent(pool.apr7d * 100, locale)}%`}
                    </strong>
                  </span>
                ) : null}
                <PoolFaceToggle />
              </header>
              <PoolStatsFaces tvl={pool.tvl} volume24h={pool.volume24h} />
              {/* Pool card dual buttons Add/Remove (Remove for
                  liquidity removal, Add uses the short copy);
                  both join a full-width equal-split row (same as the POL terminal
                  card's full-row button language) */}
              <div className="pool-card__actions">
                <PoolAddLiquidityDialog
                  locale={locale}
                  pool={pool}
                  pol={pol}
                  price={trade.tokenStats.price}
                  uAssetUsd={uAssetUsd}
                  viewChain={verse.chainId}
                />
                <PoolRemoveLiquidityDialog
                  locale={locale}
                  pool={pool}
                  pol={pol}
                  price={trade.tokenStats.price}
                  uAssetUsd={uAssetUsd}
                  viewChain={verse.chainId}
                />
              </div>
            </PoolPositionProvider>
          </li>
        ))}
      </ul>
      <SourceRef value="docs/page-briefs/source-map.md#M5" />
    </div>
  )
}

/** Tokenization tab "split terminal":
 * POL asset card (balance as primary readout + market price↔nominal value gauge) ⇢ seam
 * (Y-shaped split glyph=mechanism metaphor) ⇢ PT/YT derivative cards.
 * Mechanism: Mint/Redeem=POL tokens;
 * Split/Merge=1 POL⇄1 PT+1 YT
 * only during the locked period (merge=burning equal PT+YT for POL
 * 1:1; after unlock/settled it is
 * AlreadyUnlocked); Redeem PT/YT=burn-and-redeem after the unlocked settlement
 * (in the unlocked state the PT/YT card's action bar shows the two Redeem buttons); Claim YT=one-time claim pro rata
 * to contribution after the genesis lock
 * (leverage participants claim via claimLeveragedYT by interest
 * share);
 * nominal value=2×uAsset side. */
export async function PolPanel({
  locale,
  verse,
  pol,
  price,
}: {
  locale: Locale
  verse: Verse
  pol: PolPosition | null
  /** Main-pool price (trade.tokenStats.price): source of the Mint dialog's ratio and the Rate row; null=no sample */
  price: number | null
}) {
  const copy = getCopy(locale).verseDesk
  const unlocked = verse.stage === 'unlocked'
  // Symbol conventions: POL-/PT-/YT- prefixed with the memecoin symbol
  const polSymbol = `POL-${verse.symbol}`
  const ptSymbol = `PT-${verse.symbol}`
  const ytSymbol = `YT-${verse.symbol}`

  // Deviation comparison scale: this is a comparison of two prices
  // (measure vs target), not a slider —
  // language=bullet chart semantics: the axis is a linear "deviation from nominal value" scale,
  // the end labels −D%/+D% anchor the scale
  // (D starts at 50; when |Δ| exceeds the bound it widens
  // automatically to 100/200/400 with the end labels synced),
  // baseline=0 (parity, magenta datum), the market mark's position is always the linear landing
  // spot Δ/(2D)+50%, and the deviation bar between them is the ink of |Δ|
  const nominal = pol?.nominalValuePerPol ?? null
  // A failed pool read is unknown, not worthless — the gauge slots (no mark/span/readout,
  // '--' in the label) instead of plotting a fabricated −100% deviation
  const market = pol?.marketPricePerPol ?? null
  const deltaPct =
    market != null && nominal != null && nominal > 0 ? ((market - nominal) / nominal) * 100 : null
  const domainPct = [50, 100, 200, 400].find((d) => Math.abs(deltaPct ?? 0) <= d) ?? 400
  const marketPos =
    deltaPct != null ? Math.min(1, Math.max(0, 0.5 + deltaPct / (domainPct * 2))) : 0.5
  const spanWidth = deltaPct != null ? Math.abs(marketPos - 0.5) : 0
  const deltaLabel =
    deltaPct != null
      ? `${deltaPct < 0 ? '−' : '+'}${formatPercent(Math.abs(deltaPct), locale)}%`
      : '--'

  // Denomination=USD (pricing unified to the $ scope, consistent with
  // the trade desk stats bar/Liquidity panel;
  // rate=asset usdPrice — same uAssetUsd source as SwapPanel; no sample → slot state.
  // Market cap/total supply not shown — no real value to users)
  const uAssetUsd = await getAssetUsdPrice(verse.raiseAsset)
  const marketUsd =
    uAssetUsd != null && market != null ? `$${formatAmount(market * uAssetUsd, locale)}` : null
  const nominalUsd =
    uAssetUsd != null && pol && nominal != null && nominal > 0
      ? `$${formatAmount(nominal * uAssetUsd, locale)}`
      : null
  // POL nominal dual legs (same anatomy as the YT well): the two token amounts behind one POL,
  // from the same live composition the nominal derives from — uAsset leg=half the nominal,
  // memecoin leg=that ÷ main-pool price. Legs slot independently ('--') when their own
  // denominator is unknown.
  const polUAssetLeg = nominal != null ? nominal / 2 : null
  const polMemeLeg =
    polUAssetLeg != null && price != null && price > 0 ? polUAssetLeg / price : null
  // Per-unit mechanism values of PT/YT (well readout):
  // PT leg=fixed redemption anchor uAssetPerPol (registered once at genesis lock, immutable by
  // contract — determined in both locked/unlocked, not 1:1);
  // YT legs + nominal = the shared well derivation (pol-values.ts — one formula also feeding
  // the claim center's YT pricing)
  const ptLeg = pol ? pol.uAssetPerPol : null
  const { memeLeg: ytMemeLeg, uAssetLeg: ytUAssetLeg, nominalUAsset: ytNominal } = ytWellValues(
    pol,
    price,
    unlocked,
  )
  // Well-head market column, each token on the pool it actually trades on: PT market=the
  // PT/uAsset pool's own read (NOT the PT/POL×POL/uAsset composite — that prices PT through a
  // route users don't trade); YT market=the Flash Swap channel's implied price ((1 − PT/POL
  // ratio) × POL uAsset market — the 1 POL=1 PT+1 YT identity on the venue YT actually
  // executes against; 2026-11-06 用户裁定, replaces the POL−PT cross-pool subtraction that
  // priced YT through pools that never trade it). Compare=market vs nominal Δ% (the gauge's
  // caliber); missing pool read → null → '--' slot.
  const ptMarket = pol?.marketPricePerPt ?? null
  const ytMarket = pol?.marketPricePerYt ?? null
  const ptCompare =
    ptMarket != null && ptLeg != null && ptLeg > 0 ? ((ptMarket - ptLeg) / ptLeg) * 100 : null
  // YT nominal in uAsset terms rides in ytWellValues' nominalUAsset (see above)
  // $ tier under the legs (same two-tier read as the POL gauge's nominal legend)
  const ytUsd =
    uAssetUsd != null && ytNominal != null && ytNominal > 0
      ? `$${formatAmount(ytNominal * uAssetUsd, locale)}`
      : null
  const ytCompare =
    ytMarket != null && ytNominal != null && ytNominal > 0
      ? ((ytMarket - ytNominal) / ytNominal) * 100
      : null
  // Same sign/percent format as the gauge's deltaLabel, wrapped in parens; trend color rides
  // data-trend (same success/danger pairing as the gauge readout)
  const compareLabel = (value: number | null) =>
    value != null
      ? `(${value < 0 ? '−' : '+'}${formatPercent(Math.abs(value), locale)}%)`
      : '--'

  return (
    <div className="pol-panel">
      {/* No panel title here (the tab already shows it, redundant) */}
      {pol ? (
        <div className="pol-panel__grid">
          <section className="pol-card" data-token="pol">
            <header className="pol-card__head">
              <span className="pol-glyph">POL</span>
              <strong className="pol-card__symbol ax-ticker" data-numeric>
                {polSymbol}
              </strong>
              <span className="pol-card__tag">{copy.polTag}</span>
            </header>
            <div className="pol-card__balance">
              <span className="pol-label">{copy.polBalance}</span>
              {/* symbol already shown in the card head, not repeated on the balance row; valuation
                  trails inline — client half: the wallet probe fills the accountless slot */}
              <PolBalanceLive
                locale={locale}
                verseId={verse.id}
                viewChain={verse.chainId}
                fallback={pol.myPol}
                market={market}
                uAssetUsd={uAssetUsd}
              />
            </div>
            <div
              className="pol-gauge"
              role="img"
              data-numeric
              aria-label={`${copy.marketPrice} ${marketUsd ?? (market != null ? `${market.toFixed(4)} ${verse.raiseAsset ?? ''}` : '--')} · ${copy.nominalValue} ${nominalUsd ?? (nominal != null ? `${nominal.toFixed(4)} ${verse.raiseAsset ?? ''}` : '--')} · ${deltaLabel} ${copy.vsNominal} · ${copy.polScaleNote.replace('{n}', String(domainPct))}`}
            >
              <div className="pol-gauge__row">
                <span className="pol-gauge__legend pol-gauge__legend--market">
                  <span className="pol-gauge__legend-label">{copy.marketPrice}</span>
                  {marketUsd != null ? (
                    <strong className="pol-gauge__value pol-gauge__value--market">{marketUsd}</strong>
                  ) : null}
                </span>
                {deltaPct != null && (
                  <span className="pol-gauge__readout" data-trend={deltaPct < 0 ? 'down' : 'up'}>
                    <em>{copy.vsNominal}</em>
                    <strong>{deltaLabel}</strong>
                  </span>
                )}
              </div>
              <div className="pol-gauge__axis">
                {/* Z order=deviation bar → market mark → nominal datum: near parity the datum sits
                    above the mark so the 0 point never disappears */}
                {deltaPct != null && spanWidth > 0.004 && (
                  <span
                    className="pol-gauge__span"
                    data-trend={deltaPct < 0 ? 'down' : 'up'}
                    style={{
                      insetInlineStart: `${(Math.min(marketPos, 0.5) * 100).toFixed(1)}%`,
                      inlineSize: `${(spanWidth * 100).toFixed(1)}%`,
                    }}
                  />
                )}
                {deltaPct != null && (
                  <span
                    className="pol-gauge__mark"
                    style={{ insetInlineStart: `${(marketPos * 100).toFixed(1)}%` }}
                  />
                )}
                <span className="pol-gauge__datum" style={{ insetInlineStart: '50%' }} />
                {/* End labels + midpoint anchor the scale: linear deviation scale
                    −D%~+D%, 0=parity */}
                <span className="pol-gauge__scale" aria-hidden="true">
                  <span data-numeric>{`−${domainPct}%`}</span>
                  <span data-numeric>0</span>
                  <span data-numeric>{`+${domainPct}%`}</span>
                </span>
              </div>
              <div className="pol-gauge__row">
                <span className="pol-gauge__legend pol-gauge__legend--nominal">
                  <span className="pol-gauge__legend-label">
                    {copy.nominalValue}
                    <Tooltip>
                      <TooltipTrigger className="create-info" aria-label={copy.nominalNote}>
                        <Info aria-hidden="true" />
                      </TooltipTrigger>
                      <TooltipContent>{copy.nominalNote}</TooltipContent>
                    </Tooltip>
                  </span>
                  {/* Dual legs = the two token amounts behind 1 POL (same anatomy as the YT
                      well); the $ valuation rides the same line in parens (user ruling
                      2026-11-04) — the deviation scale still reads market-$ vs nominal-$ */}
                  <div className="pol-twin__legs" data-numeric>
                    <span>
                      {polMemeLeg != null ? (
                        <>
                          {`${formatAmount(polMemeLeg, locale)} `}
                          <span className="ax-ticker">{verse.symbol}</span>
                        </>
                      ) : (
                        '--'
                      )}
                    </span>
                    <span className="pol-twin__leg-extra">
                      +{' '}
                      {polUAssetLeg != null ? (
                        <>
                          {`${formatAmount(polUAssetLeg, locale)} `}
                          {verse.raiseAsset ? (
                            <span className="ax-ticker">{verse.raiseAsset}</span>
                          ) : null}
                        </>
                      ) : (
                        '--'
                      )}
                    </span>
                    {nominalUsd != null ? (
                      <span className="pol-twin__leg-extra">{`(${nominalUsd})`}</span>
                    ) : null}
                  </div>
                </span>
              </div>
            </div>
            <div className="pol-card__actions">
              <div className="pol-card__btns">
                {/* Mint opens a dialog (dual-token supply → POL,
                    mechanism same as mintNote;
                    the in-dialog CTA arms the real pipeline —
                    prepare → Type-4 / wallet_sendCalls) */}
                <PolMintDialog
                  locale={locale}
                  verse={verse}
                  pol={pol}
                  price={price}
                  uAssetUsd={uAssetUsd}
                />
                {/* Redeem is a dialog
                    (PolRedeemLpDialog — burn POL
                    for main-pool LP tokens 1:1, mechanism see that component's header note);
                    unlocked only (contract NotUnlockedStage
                    gate; the sample pol position only has locked/unlocked);
                    locked skips rendering a disabled button and Mint spans the row;
                    no note row, no title hover */}
                {unlocked ? (
                  <PolRedeemLpDialog locale={locale} verse={verse} pol={pol} />
                ) : null}
              </div>
            </div>
          </section>

          <div className="pol-seam" aria-hidden="true">
            <span className="pol-seam__line" />
            <span className="pol-seam__glyph">
              <svg viewBox="0 0 16 16" fill="none">
                <path d="M1.5 8H6L14.5 3M6 8l8.5 5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="square" />
              </svg>
            </span>
            <span className="pol-seam__line" />
          </div>

          <section className="pol-card" data-token="pt-yt">
            {/* Twin wells (pure-read symmetry — identity head +
                nominal rows + balance rows, no buttons at the well bottom;
                the mechanism equation lives in the well-group header (with the left seam
                forming "symbol left, formula right"); actions unified in a full-width bar under
                the well group:
                locked=Flash Swap/Split/Merge three equal-width, unlocked=Redeem PT/YT two equal-width */}
            <p className="pol-twin__equation">
              <span data-numeric>{`1 ${polSymbol} = 1 PT + 1 YT`}</span>
              <Tooltip>
                <TooltipTrigger className="create-info" aria-label={copy.splitNote}>
                  <Info aria-hidden="true" />
                </TooltipTrigger>
                <TooltipContent>{copy.splitNote}</TooltipContent>
              </Tooltip>
            </p>
            <div className="pol-twin">
              <div className="pol-twin__well" data-token="pt">
                <div className="pol-twin__head">
                  <span className="pol-glyph pol-glyph--pt">PT</span>
                  <div className="pol-twin__id">
                    <strong className="pol-twin__symbol" data-numeric>
                      {ptSymbol}
                    </strong>
                    {/* The one-line mechanism note keeps only the full name; the explanation
                        lives in the ⊙ bubble */}
                    <span className="pol-twin__desc">
                      {copy.ptFullName}
                      <Tooltip>
                        <TooltipTrigger
                          className="create-info"
                          aria-label={copy.ptTip.replace('{asset}', verse.raiseAsset ?? '')}
                        >
                          <Info aria-hidden="true" />
                        </TooltipTrigger>
                        <TooltipContent>{copy.ptTip.replace('{asset}', verse.raiseAsset ?? '')}</TooltipContent>
                      </Tooltip>
                    </span>
                  </div>
                  {/* Market column: price row aligns with the symbol row, Compare row with the
                      name row (twin grids share the same row heights and 2px gap) */}
                  <div className="pol-twin__market">
                    <span className="pol-twin__price" data-numeric>
                      {ptMarket != null ? (
                        <>
                          {`${formatAmount(ptMarket, locale)} `}
                          {verse.raiseAsset ? (
                            <span className="ax-ticker">{verse.raiseAsset}</span>
                          ) : null}
                        </>
                      ) : (
                        '--'
                      )}
                    </span>
                    <span className="pol-twin__compare">
                      {copy.compare}
                      <span
                        data-numeric
                        data-trend={ptCompare != null ? (ptCompare < 0 ? 'down' : 'up') : undefined}
                      >
                        {compareLabel(ptCompare)}
                      </span>
                    </span>
                  </div>
                </div>
                <div className="pol-twin__quote">
                  {/* Account row=nominal value scope (must be explicit
                      that it is not the market price) */}
                  <span className="pol-label">
                    {copy.nominalValue}
                    <Tooltip>
                      <TooltipTrigger className="create-info" aria-label={copy.ptNominalTip}>
                        <Info aria-hidden="true" />
                      </TooltipTrigger>
                      <TooltipContent>{copy.ptNominalTip}</TooltipContent>
                    </Tooltip>
                  </span>
                  <div className="pol-twin__legs" data-numeric>
                    <span>
                      {ptLeg != null ? (
                        <>
                          {`${formatAmount(ptLeg, locale)} `}
                          {verse.raiseAsset ? (
                            <span className="ax-ticker">{verse.raiseAsset}</span>
                          ) : null}
                        </>
                      ) : (
                        '--'
                      )}
                    </span>
                  </div>
                </div>
                {/* Balance row: the wallet's PT holding (client probe fills the accountless
                    SSR slot) — the ledger row's second line, replacing the redundant ≈$ echo */}
                <div className="pol-twin__balance">
                  <span className="pol-label">{copy.balance}</span>
                  <PtYtBalanceLive
                    locale={locale}
                    verseId={verse.id}
                    viewChain={verse.chainId}
                    kind="pt"
                    fallback={pol.myPt}
                    symbol={ptSymbol}
                  />
                </div>
              </div>
              <div className="pol-twin__well" data-token="yt">
                <div className="pol-twin__head">
                  <span className="pol-glyph pol-glyph--yt">YT</span>
                  <div className="pol-twin__id">
                    <strong className="pol-twin__symbol" data-numeric>
                      {ytSymbol}
                    </strong>
                    <span className="pol-twin__desc">
                      {copy.ytFullName}
                      <Tooltip>
                        <TooltipTrigger
                          className="create-info"
                          aria-label={copy.ytTip.replace('{asset}', verse.raiseAsset ?? '')}
                        >
                          <Info aria-hidden="true" />
                        </TooltipTrigger>
                        <TooltipContent>{copy.ytTip.replace('{asset}', verse.raiseAsset ?? '')}</TooltipContent>
                      </Tooltip>
                    </span>
                  </div>
                  <div className="pol-twin__market">
                    <span className="pol-twin__price" data-numeric>
                      {ytMarket != null ? (
                        <>
                          {`${formatAmount(ytMarket, locale)} `}
                          {verse.raiseAsset ? (
                            <span className="ax-ticker">{verse.raiseAsset}</span>
                          ) : null}
                        </>
                      ) : (
                        '--'
                      )}
                    </span>
                    <span className="pol-twin__compare">
                      {copy.compare}
                      <span
                        data-numeric
                        data-trend={ytCompare != null ? (ytCompare < 0 ? 'down' : 'up') : undefined}
                      >
                        {compareLabel(ytCompare)}
                      </span>
                    </span>
                  </div>
                </div>
                <div className="pol-twin__quote">
                  {/* Account row=nominal value scope (must be explicit
                      that it is not the market price);
                      dual legs: unlocked=settlement truth; locked=derived meme leg + live
                      residual uAsset leg (see above) */}
                  <span className="pol-label">
                    {copy.nominalValue}
                    <Tooltip>
                      <TooltipTrigger className="create-info" aria-label={copy.ytNominalTip}>
                        <Info aria-hidden="true" />
                      </TooltipTrigger>
                      <TooltipContent>{copy.ytNominalTip}</TooltipContent>
                    </Tooltip>
                  </span>
                  <div className="pol-twin__legs" data-numeric>
                    <span>
                      {ytMemeLeg != null ? (
                        <>
                          {`${formatAmount(ytMemeLeg, locale)} `}
                          <span className="ax-ticker">{verse.symbol}</span>
                        </>
                      ) : (
                        '--'
                      )}
                    </span>
                    {/* uAsset leg: unlocked=settlement truth; locked=live residual over the
                        PT anchor, floored at 0 (see above) */}
                    <span className="pol-twin__leg-extra">
                      +{' '}
                      {ytUAssetLeg != null ? (
                        <>
                          {`${formatAmount(ytUAssetLeg, locale)} `}
                          {verse.raiseAsset ? (
                            <span className="ax-ticker">{verse.raiseAsset}</span>
                          ) : null}
                        </>
                      ) : (
                        '--'
                      )}
                    </span>
                    {ytUsd != null ? (
                      <span className="pol-twin__leg-extra">{`(${ytUsd})`}</span>
                    ) : null}
                  </div>
                </div>
                {/* Balance row: same probe discipline as the PT well */}
                <div className="pol-twin__balance">
                  <span className="pol-label">{copy.balance}</span>
                  <PtYtBalanceLive
                    locale={locale}
                    verseId={verse.id}
                    viewChain={verse.chainId}
                    kind="yt"
                    fallback={pol.myYt}
                    symbol={ytSymbol}
                  />
                </div>
              </div>
            </div>
            {/* Full-width action area (well bottoms cleared to pure read; actions
                unified in a full-width bar under the well group — position consistent across
                stages;
                locked=Flash Swap/Split/Merge, Flash Swap slightly wider (YT single channel,
                longest label; flex-grow skew see globals.css),
                unlocked=Redeem PT/YT two equal-width; dialog Balance/Max still gates each action) */}
            <div className="pol-card__btns" data-stage={unlocked ? 'unlocked' : 'locked'}>
              {unlocked ? (
                <>
                  <PolRedeemPtYtDialog
                    locale={locale}
                    verse={verse}
                    pol={pol}
                    mode="pt"
                    price={price}
                    uAssetUsd={uAssetUsd}
                  />
                  <PolRedeemPtYtDialog
                    locale={locale}
                    verse={verse}
                    pol={pol}
                    mode="yt"
                    price={price}
                    uAssetUsd={uAssetUsd}
                  />
                </>
              ) : (
                <>
                  <PolFlashSwapDialog
                    locale={locale}
                    verse={verse}
                    uAssetUsd={uAssetUsd}
                    polPriceUAsset={pol?.marketPricePerPol ?? null}
                    ytNominalUAsset={ytNominal}
                  />
                  <PolSplitMergeDialog locale={locale} verse={verse} pol={pol} mode="split" />
                  <PolSplitMergeDialog locale={locale} verse={verse} pol={pol} mode="merge" />
                </>
              )}
            </div>
          </section>
        </div>
      ) : null}
      <SourceRef value="docs/page-briefs/source-map.md#M14" />
    </div>
  )
}

/** DAO tab: overview + Cactus (formerly Tally) external-link card + current/last cycle incentives (no proposal list) */
export function DaoPanel({
  locale,
  verse,
  governance,
}: {
  locale: Locale
  verse: Verse
  governance: GovernanceState | null
}) {
  const copy = getCopy(locale).verseDesk
  const finalizeNoteId = useId()
  if (!governance) {
    return (
      <div className="dao-panel">
        <header className="dao-panel__head" data-pending="true">
          <h3 className="panel-title">{copy.daoTitle.replace('{symbol}', verse.symbol)}</h3>
          <dl className="dao-panel__head-live" data-numeric>
            <dt>{copy.deploysOn}</dt>
            <dd>{verse.governanceChainName}</dd>
          </dl>
        </header>
        <PendingDeployment
          label={copy.pendingDeploymentLabel}
          note={copy.pendingDeploymentNote}
        />
      </div>
    )
  }

  return (
    <div className="dao-panel">
      <section className="dao-overview">
        <header className="dao-panel__head">
          <h3 className="panel-title">{copy.daoTitle.replace('{symbol}', verse.symbol)}</h3>
          <div className="dao-panel__head-governor" data-numeric>
            {governance.governorAddress ? (
              <>
                {copy.governorLabel}: <CopyAddress locale={locale} value={governance.governorAddress} />
              </>
            ) : null}
          </div>
          <dl className="dao-panel__head-live" data-numeric>
            <dt>{copy.liveIn}</dt>
            <dd>{verse.governanceChainName}</dd>
          </dl>
        </header>
        <dl className="dao-panel__stats" data-numeric>
          {governance.delegates != null ? (
            <div>
              <dt>{copy.delegates}</dt>
              <dd>{formatAmount(governance.delegates, locale)}</dd>
            </div>
          ) : null}
          {governance.proposalCount ? (
            <div>
              <dt>{copy.proposals}</dt>
              <dd>
                {governance.proposalCount.total}{' '}
                <span className="stat-flag">
                  ({copy.activeCount.replace('{n}', String(governance.proposalCount.active))})
                </span>
              </dd>
            </div>
          ) : null}
          {governance.totalVotingPower != null ? (
            <div>
              <dt>{copy.votingPower}</dt>
              <dd>
                {formatMarketCap(governance.totalVotingPower)}{' '}
                <span className="ax-ticker">{`s${verse.symbol}`}</span>
              </dd>
            </div>
          ) : null}
          <div className="dao-panel__tally">
            <dt className="dao-panel__tally-label">
              {copy.tallyCard}
              <Tooltip>
                <TooltipTrigger className="create-info" aria-label={copy.tallyNote}>
                  <Info aria-hidden="true" />
                </TooltipTrigger>
                <TooltipContent>{copy.tallyNote}</TooltipContent>
              </Tooltip>
            </dt>
            <dd>
              <Button variant="outline" size="sm" disabled>
                {copy.tallyEnter}
                <CactusLogo className="dao-panel__tally-logo" />
              </Button>
            </dd>
          </div>
        </dl>
      </section>

      <div className="dao-panel__cycles">
        <section className="cycle-card" data-current>
          <header className="cycle-card__head">
            <div className="cycle-card__head-meta">
              <h4 className="panel-subtitle">{copy.cycleTitle}</h4>
            </div>
            {governance.incentivizerAddress ? (
              <span className="cycle-card__head-incentivizer">
                <span className="cycle-card__head-label">{copy.incentivizer}:</span>{' '}
                <CopyAddress locale={locale} value={governance.incentivizerAddress} />
              </span>
            ) : null}
          </header>
          {/* Settlement window banner: the finalize button is not
              permanent — rendered only when the cycle end
              time has passed and settlement has not happened; finalizeNote tucked into the ⊙
              bubble after the button (the explanation does not go into the banner body), button
              placed right */}
          {governance.finalized === false &&
          governance.cycleEndsAt != null &&
          new Date(governance.cycleEndsAt).getTime() <= Date.now() ? (
            <div className="cycle-card__settle">
              <div className="cycle-card__settle-copy">
                <strong>{copy.settleOpen}</strong>
              </div>
              <Button
                variant="outline"
                size="sm"
                className="cycle-card__settle-trigger"
                aria-describedby={finalizeNoteId}
              >
                {copy.finalize}
                <Tooltip>
                  <TooltipTrigger render={<span className="create-info" aria-hidden="true" />}>
                    <Info aria-hidden="true" />
                  </TooltipTrigger>
                  <TooltipContent className="cycle-card__settle-tip">{copy.finalizeNote}</TooltipContent>
                </Tooltip>
              </Button>
              {/* sr-only placed outside the button: inside, it would be merged into the button's
                  accessible name; the explanation should be announced separately via describedby */}
              <span id={finalizeNoteId} className="sr-only">
                {copy.finalizeNote}
              </span>
            </div>
          ) : null}
          <dl className="cycle-card__stats" data-numeric>
            <div>
              <dt>{copy.cycleChip}</dt>
              <dd className="stat-meta">
                #{governance.cycleNumber}{' '}
                <span className="stat-sub">
                  {`(${
                    governance.finalized == null
                      ? '--'
                      : governance.finalized
                        ? copy.ended
                        : governance.cycleEndsAt != null
                          ? `${copy.endsIn} ${formatDay(governance.cycleEndsAt, locale)}`
                          : '--'
                  })`}
                </span>
              </dd>
            </div>
            {governance.treasuryUAsset != null && governance.treasuryAssets ? (
              <DaoFundDialog
                locale={locale}
                title={copy.treasuryDetailsTitle}
                totalUsd={governance.treasuryUAsset}
                assets={governance.treasuryAssets}
              >
                <>
                  <dt>
                    {copy.treasury}
                    <DaoDots />
                  </dt>
                  <dd>${formatAmount(governance.treasuryUAsset, locale)}</dd>
                </>
              </DaoFundDialog>
            ) : governance.treasuryUAsset != null ? (
              <div>
                <dt>{copy.treasury}</dt>
                <dd>{`$${formatAmount(governance.treasuryUAsset, locale)}`}</dd>
              </div>
            ) : null}
            {governance.rewardRatioBps != null ? (
              <div>
                <dt>{copy.rewardRatio}</dt>
                <dd>{`${governance.rewardRatioBps / 100}%`}</dd>
              </div>
            ) : null}
            {governance.cumulativeIncentivePool != null ? (
              <div>
                <dt>{copy.cumulativePool}</dt>
                <dd>{`$${formatAmount(governance.cumulativeIncentivePool, locale)}`}</dd>
              </div>
            ) : null}
            {governance.currentCycleVotes ? (
              <>
                <div>
                  <dt>{copy.cycleTotalVotes}</dt>
                  <dd>
                    {formatAmount(governance.currentCycleVotes.total, locale)}{' '}
                    <span className="stat-unit">{copy.votesUnit}</span>
                  </dd>
                </div>
                <div>
                  <dt>{copy.cycleYourVotes}</dt>
                  <dd>
                    {governance.currentCycleVotes.mine != null
                      ? formatAmount(governance.currentCycleVotes.mine, locale)
                      : '--'}{' '}
                    <span className="stat-unit">{copy.votesUnit}</span>
                  </dd>
                </div>
              </>
            ) : null}
          </dl>
          {governance.currentCycleVotes ? (
            <div className="cycle-card__banner" data-numeric>
              <span>{copy.estClaimable}</span>
              <strong>
                {governance.estimatedClaimable != null
                  ? `~$${formatAmount(governance.estimatedClaimable, locale)}`
                  : '--'}
              </strong>
            </div>
          ) : null}
        </section>

        {governance.lastCycle ? (
          <section className="cycle-card">
            <header className="cycle-card__head">
              <div className="cycle-card__head-meta">
                <h4 className="panel-subtitle">{copy.lastCycleTitle}</h4>
              </div>
            </header>
            <dl className="cycle-card__stats" data-numeric>
              <div>
                <dt>{copy.lastCycleChip}</dt>
                <dd className="stat-meta">#{governance.lastCycle.number}</dd>
              </div>
              {governance.lastCycle.treasuryUAsset != null && governance.lastCycle.treasuryAssets ? (
                <DaoFundDialog
                  locale={locale}
                  title={copy.lastTreasuryDetailsTitle}
                  totalUsd={governance.lastCycle.treasuryUAsset}
                  assets={governance.lastCycle.treasuryAssets}
                >
                  <>
                    <dt>
                      {copy.treasury}
                      <DaoDots />
                    </dt>
                    <dd>${formatAmount(governance.lastCycle.treasuryUAsset, locale)}</dd>
                  </>
                </DaoFundDialog>
              ) : governance.lastCycle.treasuryUAsset != null ? (
                <div>
                  <dt>{copy.treasury}</dt>
                  <dd>${formatAmount(governance.lastCycle.treasuryUAsset, locale)}</dd>
                </div>
              ) : null}
              {governance.lastCycle.remainingRewards != null && governance.lastCycle.unclaimedAssets ? (
                <DaoFundDialog
                  locale={locale}
                  title={copy.unclaimedDetailsTitle}
                  totalUsd={governance.lastCycle.remainingRewards}
                  assets={governance.lastCycle.unclaimedAssets}
                  showRegisteredNote={false}
                >
                  <>
                    <dt>
                      {copy.remainingRewards}
                      <DaoDots />
                    </dt>
                    <dd>${formatAmount(governance.lastCycle.remainingRewards, locale)}</dd>
                  </>
                </DaoFundDialog>
              ) : governance.lastCycle.remainingRewards != null ? (
                <div>
                  <dt>{copy.remainingRewards}</dt>
                  <dd>${formatAmount(governance.lastCycle.remainingRewards, locale)}</dd>
                </div>
              ) : null}
              <div>
                <dt>{copy.cycleTotalVotes}</dt>
                <dd>
                  {formatAmount(governance.lastCycle.totalVotes, locale)}{' '}
                  <span className="stat-unit">{copy.votesUnit}</span>
                </dd>
              </div>
              <div>
                <dt>{copy.cycleYourVotes}</dt>
                <dd>
                  {governance.lastCycle.myVotes != null
                    ? formatAmount(governance.lastCycle.myVotes, locale)
                    : '--'}{' '}
                  <span className="stat-unit">{copy.votesUnit}</span>
                </dd>
              </div>
              {/* Claimable row: the whole row is not a trigger —
                  the breakdown dialog is triggered only by
                  the claim button itself (triggerButton variant), the >>> glyph (DaoDots) lives
                  in the button copy;
                  without a sample composition it falls back to a disabled button */}
              <div>
                <dt className="cycle-card__claim-label">
                  {copy.yourClaimable}
                  <Tooltip>
                    <TooltipTrigger className="create-info" aria-label={copy.claimWindowNote}>
                      <Info aria-hidden="true" />
                    </TooltipTrigger>
                    <TooltipContent>{copy.claimWindowNote}</TooltipContent>
                  </Tooltip>
                </dt>
                <dd className="stat-action">
                  {governance.lastCycle.myClaimable != null
                    ? `$${formatAmount(governance.lastCycle.myClaimable, locale)}`
                    : '--'}
                  {governance.lastCycle.claimableAssets ? (
                    <DaoFundDialog
                      locale={locale}
                      title={copy.claimableDetailsTitle}
                      totalUsd={governance.lastCycle.myClaimable ?? 0}
                      assets={governance.lastCycle.claimableAssets}
                      actionLabel={copy.claimRewards}
                      triggerButton={copy.claimRewards}
                      showRegisteredNote={false}
                    />
                  ) : (
                    <Button variant="outline" size="sm" disabled>
                      {copy.claimRewards}
                    </Button>
                  )}
                </dd>
              </div>
            </dl>
          </section>
        ) : null}
      </div>
      <SourceRef value="docs/page-briefs/source-map.md#M10" />
    </div>
  )
}
