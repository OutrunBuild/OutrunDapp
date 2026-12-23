import { Fragment } from 'react'
import Link from 'next/link'

import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import type { Locale, ChainInfo, Verse } from '@/lib/data/site-data'
import { executionChainId } from '@/lib/web3/chains'

import { getCopy } from '../global/copy'
import { ChainLogoMark } from '../global/chain-icons'
import { verseHref } from '../global/routes'
import {
  formatAmount,
  formatCount,
  formatMarketCap,
  formatPercent,
  formatStamp,
  FastBadge,
  StageBadge,
} from '../global/signal-ui'

type EconomyCardProps = {
  locale: Locale
  verse: Verse
  chains: ChainInfo[]
  /** The chain view the card's links open (?chain=; the discovery filter's chain — rows
   *  come from that chain's subgraph, so the verse has landed there). undefined =
   *  param-less canonical (governance view) */
  viewChain?: string
  /** Clicking anywhere on the card opens the detail; router.push stays single-sourced in
   *  DiscoveryBrowser */
  onOpen: () => void
}

function boundedProgress(value: number) {
  return Math.min(Math.max(value, 0), 100)
}

/** Keep the visible truncation and full identity in one accessible name (WCAG 2.5.3). */
function cardIdentity(symbol: string, name: string) {
  const visibleSymbol = symbol.length > 5 ? `${symbol.slice(0, 4)}…` : symbol
  const visibleName = name.length > 12 ? `${name.slice(0, 11)}…` : name
  return {
    visibleSymbol,
    visibleName,
    accessibleName:
      visibleSymbol === symbol && visibleName === name
        ? undefined
        : `${visibleSymbol} ${visibleName} (${symbol} ${name})`,
  }
}

/** Chain icons show the landed set: only chains whose subgraph actually holds this verse.
 *  The registration request set (omnichainIds) is not evidence — a chain can accept the
 *  request and never receive the LayerZero delivery. The governance chain leads the row
 *  whenever it landed; the remaining landed chains follow in ascending id order. */
function deployedChains(verse: Verse, chains: ChainInfo[]) {
  if (verse.deployedChainIds == null) return []
  const landed = verse.deployedChainIds
    .map((id) => chains.find((chain) => chain.chainId === id))
    .filter((chain): chain is ChainInfo => chain != null)
  // sample rows carry a mainnet governance id; the landed ids are execution (testnet) ids
  const governanceChainId = executionChainId(verse.governanceChain)
  return [
    ...landed.filter((chain) => chain.chainId === governanceChainId),
    ...landed.filter((chain) => chain.chainId !== governanceChainId),
  ]
}

export function EconomyCard({ locale, verse, chains, viewChain, onOpen }: EconomyCardProps) {
  const copy = getCopy(locale)
  const identity = cardIdentity(verse.symbol, verse.name)
  // Every entry into the detail page carries the filter's chain, so the verse opens on
  // the chain the list was filtered by (the detail mirror seeds it into the page chain)
  const openHref = verseHref(locale, verse.id, undefined, undefined, viewChain)

  function primarySignal(verse: Verse) {
    if (verse.stage === 'genesis') {
      const thresholdSignals = [
        { label: copy.discovery.normal, value: verse.normalProgress },
        { label: copy.discovery.leverage, value: verse.leverageProgress },
      ]

      return (
        <>
          <div className="economy-card__signal">
            <span className="economy-card__signal-label">{copy.discovery.progress}</span>
            <div className="economy-progress__thresholds">
              {thresholdSignals.map((signal, index) => (
                <Fragment key={signal.label}>
                  {index > 0 ? (
                    <span className="economy-progress__or">{copy.discovery.thresholdOr}</span>
                  ) : null}
                  <div className="economy-progress__item">
                    <div>
                      <span>{signal.label}</span>
                      {signal.value == null ? (
                        <b>{copy.discovery.unavailable}</b>
                      ) : (
                        <b data-numeric>{formatPercent(signal.value, locale)}%</b>
                      )}
                    </div>
                    {signal.value == null ? null : (
                      /* aria-valuenow is clamped to [0,100] per spec; the overflowing true value is
                         announced via aria-valuetext (same semantics as the visual number) */
                      <span
                        className="economy-progress__track"
                        role="progressbar"
                        aria-label={signal.label}
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={Math.round(boundedProgress(signal.value))}
                        aria-valuetext={`${formatPercent(signal.value, locale)}%`}
                      >
                        <span
                          data-reached={signal.value >= 100 ? 'true' : undefined}
                          style={{ inlineSize: `${boundedProgress(signal.value)}%` }}
                        />
                      </span>
                    )}
                  </div>
                </Fragment>
              ))}
            </div>
          </div>
          <div className="economy-meter">
            <div className="economy-progress__item">
              <div>
                <span>{copy.discovery.preorderCapacity}</span>
                {verse.preorderProgress == null ? (
                  <b>{copy.discovery.unavailable}</b>
                ) : (
                  <b data-numeric>{formatPercent(verse.preorderProgress, locale)}%</b>
                )}
              </div>
              {verse.preorderProgress == null ? null : (
                <span
                  className="economy-progress__track"
                  role="progressbar"
                  aria-label={copy.discovery.preorderCapacity}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.round(boundedProgress(verse.preorderProgress))}
                  aria-valuetext={`${formatPercent(verse.preorderProgress, locale)}%`}
                >
                  <span style={{ inlineSize: `${boundedProgress(verse.preorderProgress)}%` }} />
                </span>
              )}
            </div>
          </div>
        </>
      )
    }

    // Locked/unlocked share the same signal block (identical card content
    // for both stages)
    if (verse.stage === 'locked' || verse.stage === 'unlocked') {
      return (
        <div className="economy-card__signal">
          <div className="economy-progress__thresholds">
            <div className="economy-progress__item">
              <div>
                <span>{copy.discovery.stakingApr}</span>
                {verse.stakingApr === null ? (
                  <b>{copy.discovery.unavailable}</b>
                ) : (
                  <b data-numeric>{formatPercent(verse.stakingApr, locale)}%</b>
                )}
              </div>
            </div>
            <div className="economy-progress__item">
              <div>
                <span>{copy.discovery.volume24h}</span>
                {verse.volume24h === null ? (
                  <b>{copy.discovery.unavailable}</b>
                ) : (
                  <b data-numeric>${formatMarketCap(verse.volume24h)}</b>
                )}
              </div>
            </div>
            <div className="economy-progress__item">
              <div>
                <span>{copy.discovery.participants}</span>
                {verse.omniParticipantCount === null ? (
                  <b>{copy.discovery.unavailable}</b>
                ) : (
                  <b data-numeric>{formatCount(verse.omniParticipantCount)}</b>
                )}
              </div>
            </div>
          </div>
        </div>
      )
    }

    return (
      <div className="economy-card__signal">
        <span className="economy-card__signal-label">{copy.discovery.returningCapital}</span>
        <strong data-numeric>
          {formatAmount(verse.normalRaised + verse.leverageInterest, locale, true)}{' '}
          <small>{verse.raiseAsset}</small>
        </strong>
        <span className="economy-card__signal-note">{copy.discovery.refundSignal}</span>
      </div>
    )
  }

  return (
    <article
      className="economy-card"
      data-stage={verse.stage}
      onClick={(event) => {
        const target = event.target as HTMLElement
        if (target.closest('a, button, [role="button"], input, select, textarea')) return
        if (window.getSelection()?.toString()) return
        onOpen()
      }}
    >
      <header className="economy-card__header">
        <div className="economy-card__identity">
          <h3>
            <Link href={openHref} aria-label={identity.accessibleName}>
              {/* Symbol ≤5 glyphs, Name ≤12 glyphs, ellipsis counted against the budget;
                  truncated names carry visible text + full identity in aria-label */}
              <strong className="ax-glitch-text">{identity.visibleSymbol}</strong>{' '}
              <span className="economy-card__name">{identity.visibleName}</span>
            </Link>
          </h3>
        </div>
        {verse.marketCapUsd != null ? (
          <div className="economy-card__cap">
            <span>{copy.discovery.marketCapShort}</span>
            {/* Derived per chain (genesis = (normal + leveraged principal) × 7 / 10 +
                preorder, deployed = local supply × local pool price, refund = 0), summed
                over the readable chains and priced once with the uAsset USD reference — same
                source as the detail-page metrics row */}
            <b data-numeric>${formatMarketCap(verse.marketCapUsd)}</b>
          </div>
        ) : null}
        <div className="economy-card__badges">
          {verse.stage === 'genesis' && verse.fastGenesis ? (
            <FastBadge label={copy.discovery.fastGenesis} note={copy.verse.fastGenesisNote} />
          ) : null}
          <StageBadge stage={verse.stage} locale={locale} />
        </div>
      </header>

      <Link className="economy-card__media" href={openHref} aria-label={verse.name}>
        {/* Media slot's null form: no Verse media source exists yet (the registration uri is
            a placeholder), so the framed slot renders empty instead of requesting a URL that
            can only 404 */}
        <span className="economy-card__media-frame" />
      </Link>
      <div className="economy-card__body">
        <p className="economy-card__chains">
          <span>{copy.discovery.omnichain}</span>
          <span className="economy-card__chain-icons">
            {deployedChains(verse, chains).map((chain) => (
              <Tooltip key={chain.chainId}>
                <TooltipTrigger className="economy-card__chain" aria-label={chain.name}>
                  <ChainLogoMark chainId={chain.chainId} size={16} />
                </TooltipTrigger>
                <TooltipContent>{chain.name}</TooltipContent>
              </Tooltip>
            ))}
          </span>
        </p>

        {primarySignal(verse)}
      </div>

      {verse.stage === 'locked' || verse.stage === 'unlocked' ? (
        <dl className="economy-card__facts">
          <div>
            <dt>{copy.discovery.treasuryFund}</dt>
            <dd data-numeric>
              {verse.treasuryFundUsd === null
                ? copy.discovery.unavailable
                : `$${formatMarketCap(verse.treasuryFundUsd)}`}
            </dd>
          </div>
          <div>
            <dt>{copy.discovery.unlockTime}</dt>
            <dd data-numeric={verse.unlockTimeAt != null ? true : undefined}>
              {verse.unlockTimeAt != null
                ? `${formatStamp(verse.unlockTimeAt)} ${copy.discovery.stampZone}`
                : copy.discovery.unavailable}
            </dd>
          </div>
        </dl>
      ) : (
        <dl className="economy-card__facts">
          <div>
            <dt>{copy.discovery.omniRaised}</dt>
            {verse.omniRaised == null ? (
              <dd>{copy.discovery.unavailable}</dd>
            ) : (
              <dd data-numeric>
                {formatAmount(verse.omniRaised, locale, true)} {verse.raiseAsset}
              </dd>
            )}
          </div>
          <div>
            <dt>{copy.discovery.genesisEndtime}</dt>
            <dd data-numeric={verse.endsAt != null ? true : undefined}>
              {verse.endsAt != null ? `${formatStamp(verse.endsAt)} ${copy.discovery.stampZone}` : copy.discovery.unavailable}
            </dd>
          </div>
        </dl>
      )}
    </article>
  )
}
