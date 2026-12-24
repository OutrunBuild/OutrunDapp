import { notFound } from 'next/navigation'
import { ChevronsRight, Globe, Info, Lock, ShieldCheck, Undo2 } from 'lucide-react'

import { DiscordIcon, TelegramIcon, XIcon } from '../global/brand-icons'

import { Button } from '@/components/ui/button'
import {
  getChains,
  getGovernanceState,
  getParticipations,
  getParticipationOptions,
  getPolPosition,
  getDisplayAccount,
  getStaking,
  getSwapReserves,
  getVerseForPage,
  getVerseReadState,
  getVerseTrade,
  getWalletBalances,
  getAssetUsdPrice,
  getPendingProtocolFees,
  type Locale,
  type Verse,
} from '@/lib/data/site-data'
import { executionChainId, verseSwitchChainId, TESTNET_CHAIN_IDS } from '@/lib/web3/chains'
import { readRegistrationSpread } from '@/lib/data/registration-spread'
import type { ChainRegistrationState } from '@/lib/data/types'

import { OutrunShell } from '../global/app-shell'
import { getCopy } from '../global/copy'
import { VERSE_TAB_KEYS } from '../global/routes'
import { EndGenesisButton } from './end-genesis-button'
import { GenesisActionLead, GenesisFastNote } from './genesis-verdict'
import { MyParticipationStat } from './my-participation-stat'
import { GenesisLiveMeters, VerseLiveProvider } from './genesis-live'
import { ParticipationPanel } from './participation-panel'
import { RefundSettlement } from './refund-settlement'
import { ClaimCenterProvider, ClaimTabBadge } from './claim-center'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
  formatAmount,
  formatCount,
  formatMarketCap,
  FastBadge,
  SectionHeading,
  SourceRef,
} from '../global/signal-ui'
import { VersePageChainMirror } from './verse-page-chain-mirror'
import { VerseSessionStageSync } from './verse-session-stage-sync'
import { VerseChainsRow } from './verse-chains-row'
import { VerseTabs } from './verse-tabs'
import { VerseShare } from './verse-share'
import { VerseTradeDesk } from './verse-trade-desk'
import { VerseUnlandedNotice } from './verse-unlanded-notice'
import { buildVerseTabPanel, type VerseTabPrefetched } from './verse-tab-content'

/** Social links are third-party, user-supplied strings stored on-chain (registration metadata),
 *  so only http(s) URLs ever become anchors: React 19 already hard-blocks `javascript:` in JSX
 *  href, this gate is the second layer (data:/blob:/custom schemes and unparseable input render
 *  no link at all). */
function socialHref(url: string): string | null {
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? url : null
  } catch {
    return null
  }
}

function CurrentAction({
  verse,
  locale,
  verseIdParam,
}: {
  verse: Verse
  locale: Locale
  /** Numeric URL segment (route 307s verse-NNN shapes before the page renders) */
  verseIdParam: string
}) {
  const copy = getCopy(locale)
  // Genesis copy selection: threshold met × Fast × deadline passed (server render clock).
  // Met is triggerable now both before the deadline (Fast) and after it — one wording;
  // non-Fast before the deadline carries no met split (either way the deadline unlock
  // advances the verse); missed deadline = the advance goes to Refund (lifecycle.md:51-55).
  // The met verdict itself is chain-scoped (per-chain settlement), so the genesis lead
  // re-derives it client-side from the wallet-chain sources (genesis-verdict.tsx); this
  // server value is the canonical fallback. Unknown progress contributes no verdict.
  const thresholdMet =
    (verse.normalProgress != null && verse.normalProgress >= 100) ||
    (verse.leverageProgress != null && verse.leverageProgress >= 100)
  // One clock read per render: the copy below and the advance CTA's hydration-safe start value
  // must come from the same instant, or the card can disagree with its own button.
  const now = Date.now()
  const deadlinePassed = verse.endsAt != null && now >= Date.parse(verse.endsAt)
  const body =
    verse.stage === 'locked'
      ? copy.verse.lockedAction
      : verse.stage === 'unlocked'
        ? copy.verse.unlockedAction
        : copy.verse.refundAction

  return (
    <section className="action-panel ax-glow-card" aria-labelledby="current-action-title">
      <div className="action-panel__head">
        <div className="action-panel__icon" data-stage={verse.stage} aria-hidden="true">
          {verse.stage === 'genesis' ? <ChevronsRight /> : verse.stage === 'locked' ? <Lock /> : verse.stage === 'unlocked' ? <ShieldCheck /> : <Undo2 />}
        </div>
        <h2 id="current-action-title">{copy.verse.currentAction}</h2>
      </div>
      {verse.stage === 'genesis' ? (
        <GenesisActionLead
          locale={locale}
          fastGenesis={verse.fastGenesis}
          deadlinePassed={deadlinePassed}
          threshold={verse.minSuccessThreshold}
          fallbackMet={thresholdMet}
        />
      ) : (
        <p>{body}</p>
      )}
      {verse.stage === 'genesis' ? (
        <EndGenesisButton
          locale={locale}
          verseIdParam={verseIdParam}
          fastGenesis={verse.fastGenesis}
          thresholdMet={thresholdMet}
          threshold={verse.minSuccessThreshold}
          endsAt={verse.endsAt}
          initialNow={now}
          viewChain={verse.chainId}
        />
      ) : (
        <Button variant="outline" disabled title={copy.verse.noParticipation}>
          {copy.verse.actionCta}
        </Button>
      )}
      {verse.stage === 'locked' ? (
        <div className="distribution-action">
          <strong>{copy.verse.distribution}</strong>
          <p>{copy.verse.distributionNote}</p>
        </div>
      ) : null}
      <SourceRef value={verse.sourceRef} id={verse.id} />
    </section>
  )
}

export async function VersePage({
  locale,
  verseId,
  tab,
  action,
  chain,
}: {
  locale: Locale
  verseId: string
  /** Raw URL ?tab= value; falls back to Liquidity when not in the whitelist */
  tab?: string
  /** Raw URL ?action= value; only the vault tab accepts withdraw (vault action card initial value) */
  action?: string
  /** Raw URL ?chain= value; the view chain — narrowed against the landed set below */
  chain?: string
}) {
  // Only the three testnets are selectable page chains: an out-of-set number is a garbage
  // URL, read as the parameter-less canonical (no empty-state flash before the mirror
  // corrects it).
  const requestedChain =
    chain != null &&
    /^\d+$/.test(chain) &&
    (TESTNET_CHAIN_IDS as readonly number[]).includes(Number(chain))
      ? Number(chain)
      : null
  // One cache key per render: every getter below receives this same chain (loadVerse falls
  // back to the governance chain when it is absent/unlanded), so the three-chain fan-out runs
  // once even when the governance-scoped getters read contracts on a different chain.
  const verseKeyChain = requestedChain ?? undefined
  // The registration spread needs only the selected view's chain set, which exists before the
  // slowest sibling Graph read returns — start it from that report instead of after the verse.
  let spreadPromise: ReturnType<typeof readRegistrationSpread> | null = null
  const [displayAccount, verse] = await Promise.all([
    getDisplayAccount(),
    getVerseForPage(verseId, verseKeyChain, (selected) => {
      if (selected.omnichainIds.length > 0) {
        spreadPromise = readRegistrationSpread(
          selected.verseId.toString(),
          selected.omnichainIds.map(Number),
        )
      }
    }),
  ])
  if (!verse) {
    // Only a positive "no record" from every indexed chain is a not-found answer. A failed
    // read leaves the verse's existence unknown, and that belongs to the route error surface
    // (danger card + retry) — the neutral not-found card would claim it does not exist.
    if ((await getVerseReadState(verseId)) === 'unavailable') {
      throw new Error('outrun: verse detail unavailable (a chain read failed, none landed a copy)')
    }
    notFound()
  }
  // View chain: the ?chain= selection when it names a landed chain. A chain the community
  // has NOT landed on renders the empty face below (notice + switch back) instead of
  // silently substituting the governance copy. Each landed chain settles its own genesis
  // independently, so the stage, meters and pools below all describe this chain; vault/dao
  // stay governance-scoped (their contracts only exist there).
  const landedIds = verse.deployedChainIds ?? []
  const requestedUnlanded = requestedChain != null && !landedIds.includes(requestedChain)
  const pageChainId = requestedUnlanded
    ? requestedChain
    : (requestedChain ?? verse.governanceChain)
  // undefined = the URL named no chain (param-less IS the governance view, ratified by
  // the mirror); a present param is echoed verbatim even when it names the governance
  // chain — the mirror reads the param's presence as an explicit view intent to adopt.
  const urlChain = requestedChain == null ? undefined : String(pageChainId)
  const initialTab = VERSE_TAB_KEYS.find((key) => key === tab)
  const initialTabKey = initialTab ?? 'liquidity'
  const hasTabs = verse.stage === 'locked' || verse.stage === 'unlocked'
  const vaultInitialView: 'withdraw' | undefined =
    initialTab === 'vault' && action === 'withdraw' ? 'withdraw' : undefined
  const copy = getCopy(locale)
  // Registry-derived (no RPC): the hero's chain row and the empty face need it on both paths.
  const chains = await getChains()
  const spokeChains =
    verse.omnichainIds == null
      ? chains.filter((chain) => chain.env === 'mainnet' && chain.chainId !== verse.governanceChain)
      : verse.omnichainIds
          .filter((id) => id !== verse.governanceChain)
          .map((id) => ({
            chainId: id,
            name: chains.find((chain) => chain.chainId === id)?.name ?? String(id),
          }))
  // Hero builder shared by both faces: the identity header is chain-agnostic (its row
  // carries the per-chain landing state), so the empty face renders the same hero.
  const renderHero = (spread: ChainRegistrationState[] | null) => (
    <header className="verse-hero" data-stage={verse.stage}>
      <div className="verse-identity">
        <span className="verse-identity__symbol" aria-hidden="true">
          {verse.symbol.slice(0, 2)}
        </span>
        {/* symbol first (users care more), name after; right edge=share group (no hero stage
            badge — the data area already carries stage signals,
            the top-right yields to the share group) */}
        <div className="verse-identity__titlerow">
          <strong className="ax-glitch-text verse-identity__ticker" data-numeric>
            {verse.symbol}
          </strong>
          <h1>{verse.name}</h1>
          <div className="verse-identity__badges">
            {verse.stage === 'genesis' && verse.fastGenesis ? (
              <FastBadge label={copy.verse.fastGenesis} note={copy.verse.fastGenesisNote} />
            ) : null}
            <VerseShare locale={locale} verse={verse} />
          </div>
        </div>
        {verse.description ? <p className="verse-identity__desc">{verse.description}</p> : null}
        <div className="verse-identity__footrow">
          <div className="verse-identity__chains">
            <VerseChainsRow
              locale={locale}
              verseId={verse.id}
              governanceChainId={verse.governanceChain}
              governanceChainName={verse.governanceChainName}
              chains={chains}
              spokeChains={spokeChains}
              initialSpread={spread}
              currentChainId={pageChainId}
            />
          </div>
          {verse.socials.length > 0 ? (
            <div className="verse-identity__socials" aria-label={copy.verse.socialLinks}>
              {verse.socials.map((social) => {
                const Icon =
                  social.kind === 'website'
                    ? Globe
                    : social.kind === 'x'
                      ? XIcon
                      : social.kind === 'discord'
                        ? DiscordIcon
                        : TelegramIcon;
                const href = socialHref(social.url)
                if (href === null) return null
                return (
                  <a key={social.kind} href={href} target="_blank" rel="noopener noreferrer" aria-label={social.kind}>
                    <Icon aria-hidden="true" />
                  </a>
                );
              })}
            </div>
          ) : null}
        </div>
      </div>
      <SourceRef value={verse.sourceRef} id={verse.id} />
    </header>
  )

  if (requestedUnlanded) {
    // The URL names a chain with no registration: no data exists for it. The notice's
    // switch button lands back on a landed chain (governance first, else the first one).
    const spread =
      verse.omnichainIds != null && verse.omnichainIds.length > 0
        ? await (spreadPromise ?? readRegistrationSpread(verse.id, verse.omnichainIds))
        : null
    return (
      <OutrunShell locale={locale} accountAddress={displayAccount.address}>
        {renderHero(spread)}
        <VersePageChainMirror
          locale={locale}
          verseId={verseId}
          tab={initialTab}
          action={vaultInitialView}
          urlChain={urlChain}
          governanceChain={verse.governanceChain}
        />
        <VerseUnlandedNotice
          locale={locale}
          targetChain={verseSwitchChainId(verse.governanceChain, verse.deployedChainIds)}
        />
      </OutrunShell>
    )
  }

  // Execution chain scopes the stake-source registry (SP instances differ per chain); the
  // participations read is accountless-empty and ignores the id.
  // Independent reads start together: awaited one by one they serialize their cold-cache
  // network legs into the first screen (this RSC path blocks the route HTML until it returns).
  // Only the visible initial panel's data is read here; hidden trading-desk panels load on
  // demand through the bound server action below (see verse-tabs.tsx).
  const [
    participationOptions,
    swapReserves,
    allParticipations,
    trade,
    stakingPrefetch,
    polPosition,
    governancePrefetch,
    registrationSpread,
    pendingFeesPrefetch,
    uAssetUsdPrefetch,
  ] = await Promise.all([
    // The genesis participation panel is the only consumer of the full options payload (assets
    // plus the per-execution-chain stake registry); refund has no consumer either.
    verse.stage === 'genesis'
      ? getParticipationOptions(verse.raiseAsset, executionChainId(verse.chainId))
      : null,
    // locked/unlocked need only the PSM reserve pair behind the trade desk's swap panel. That
    // half is chain-agnostic, so this is the cheap read — never the whole options payload.
    hasTabs ? getSwapReserves(verse.raiseAsset) : null,
    verse.stage === 'genesis' || verse.stage === 'refund'
      ? getParticipations()
      : Promise.resolve([]),
    getVerseTrade(verse.id, verseKeyChain, verse),
    hasTabs && initialTabKey === 'vault'
      ? getStaking(verse.id, verseKeyChain, verse)
      : Promise.resolve(undefined),
    hasTabs ? getPolPosition(verse.id, verseKeyChain, verse) : Promise.resolve(null),
    hasTabs && initialTabKey === 'dao'
      ? getGovernanceState(verse.id, verseKeyChain, verse)
      : Promise.resolve(undefined),
    // Deployment-face read for the identity row: one entry per requested chain, governance
    // included — its badge carries the same landing state as the spokes. Reading here (not in
    // the client) keeps the notice from flashing on an already-complete Verse.
    verse.omnichainIds != null && verse.omnichainIds.length > 0
      ? (spreadPromise ?? readRegistrationSpread(verse.id, verse.omnichainIds))
      : null,
    // Fee-distribution card input / claim prices only when the claim panel is the visible
    // panel; other panels load these on demand.
    hasTabs && initialTabKey === 'claim'
      ? getPendingProtocolFees(verse.id, verseKeyChain, verse)
      : Promise.resolve(undefined),
    hasTabs && initialTabKey === 'claim'
      ? getAssetUsdPrice(verse.raiseAsset)
      : Promise.resolve(undefined),
  ])
  // locked/unlocked trade desk and four-tab data (missing → panel slot state)
  if (!trade) notFound()
  // Fast Genesis threshold check: either of the two scopes met (preorder and debt principal do not count toward the threshold).
  // Unknown progress (unread threshold) contributes no verdict instead of comparing against 0.
  const thresholdMet =
    (verse.normalProgress != null && verse.normalProgress >= 100) ||
    (verse.leverageProgress != null && verse.leverageProgress >= 100)
  // Refund is the settlement state: no participation workbench/pools/generic timeline rendered;
  // collapses to a single refund settlement panel
  const isRefund = verse.stage === 'refund'
  const myRefundParticipations = isRefund
    ? allParticipations.filter((participation) => participation.verseId === verse.id)
    : []
  // Genesis-funds basis in this Verse derived from the SSR participations rows: normal
  // funds plus leveraged interest converted at the verse's snapshot rate (a rate-null snapshot
  // counts the interest as itself), preorder excluded — same basis as the on-chain stat
  // (readGenesisParticipation: normal + getUserLeveragedDebt). The accountless SSR path
  // carries no participations (the read returns []), so the stats slot's client wallet read
  // (my-participation-stat) is the real source.
  const myParticipation = allParticipations
    .filter(
      (participation) =>
        participation.verseId === verse.id && participation.owner === displayAccount.address,
    )
    .reduce((sum, participation) => {
      if (participation.kind === 'preorder') return sum
      if (participation.kind === 'leverage') {
        return verse.leverageInterestRate
          ? sum + participation.amount / verse.leverageInterestRate
          : sum + participation.amount
      }
      return sum + participation.amount
    }, 0)
  // Initial trading-desk panel only: hidden-panel data is loaded on demand by VerseTabs
  // through the tab-data route, not built or serialized here.
  const prefetched: VerseTabPrefetched = {
    ...(hasTabs && initialTabKey === 'vault' && stakingPrefetch !== undefined
      ? { staking: stakingPrefetch }
      : {}),
    ...(hasTabs && initialTabKey === 'dao' && governancePrefetch !== undefined
      ? { governance: governancePrefetch }
      : {}),
    ...(hasTabs && initialTabKey === 'claim' && pendingFeesPrefetch !== undefined
      ? { pendingProtocolFees: pendingFeesPrefetch }
      : {}),
    ...(hasTabs && initialTabKey === 'claim' && uAssetUsdPrefetch !== undefined
      ? { uAssetUsd: uAssetUsdPrefetch }
      : {}),
  }
  const initialTabPanel = hasTabs
    ? await buildVerseTabPanel(
        initialTabKey,
        {
          locale,
          verseIdParam: verseId,
          verse,
          trade,
          polPosition,
          initialView: vaultInitialView,
        },
        prefetched,
      )
    : null
  const tabActionInput = {
    verseId: verse.id,
    locale,
    chainId: verse.chainId,
    ssrAccount: displayAccount.address !== '' ? displayAccount.address : null,
    stage:
      verse.stage === 'locked' || verse.stage === 'unlocked' ? verse.stage : undefined,
    ...(vaultInitialView !== undefined ? { initialView: vaultInitialView } : {}),
  }

  return (
    <OutrunShell
      locale={locale}
      accountAddress={displayAccount.address}
    >
      {/* Renders nothing: drops the Genesis-era write session as soon as this page knows the
          verse is post-launch (see the component's contract). */}
      <VerseSessionStageSync verseId={verse.id} stage={verse.stage} />
      {renderHero(registrationSpread)}

      {/* Page-chain ⇄ URL mirror: the selector and the hero icons write the global pick,
          this page's ?chain= follows it; a deep link seeds the pick back. */}
      <VersePageChainMirror
        locale={locale}
        verseId={verseId}
        tab={initialTab}
        action={vaultInitialView}
        urlChain={urlChain}
        governanceChain={verse.governanceChain}
      />
      {/* The genesis stage keeps the dual-threshold card (rendered inside the live provider
          below: its meters read the post-write probe); locked/unlocked switch to trade desk +
          four tabs (the success check/what you can do now/metrics card blocks are covered by the
          stats bar and the four tabs) */}
      {isRefund ? (
        <section className="refund-settle ax-glow-card" aria-labelledby="refund-settle-title">
          <h2 id="refund-settle-title">{copy.verse.refundSettleTitle}</h2>
          {/* Refund legs: fed by the connected wallet's client-side ledger read on onchain
              builds — the accountless SSR path carries no participations (isRefunded flags
              drop claimed legs). Scoped to the view chain — the chain whose Refund stage
              rendered this card */}
          <RefundSettlement
            locale={locale}
            raiseAsset={verse.raiseAsset}
            viewChain={verse.chainId}
            harness={myRefundParticipations.map(({ kind, amount }) => ({ kind, amount }))}
          />
          <SourceRef value={verse.sourceRef} id={verse.id} />
        </section>
      ) : verse.stage === 'genesis' ? (
        <VerseLiveProvider
          verseIdParam={verse.id}
          dataChainId={verse.chainId}
          deployedChainIds={verse.deployedChainIds}
          chainAggregates={verse.chainAggregates ?? null}
        >
        <section className="threshold-panel ax-glow-card" aria-labelledby="threshold-title">
        <div className="threshold-panel__intro">
          <h2 id="threshold-title">{copy.verse.successTitle}</h2>
          <p>{copy.verse.successBody}</p>
          {verse.fastGenesis ? (
            <GenesisFastNote
              locale={locale}
              threshold={verse.minSuccessThreshold}
              fallbackMet={thresholdMet}
            />
          ) : null}
          <dl>
            <div>
              <dt>{copy.verse.minimum}</dt>
              {verse.minSuccessThreshold == null ? (
                <dd>{copy.verse.unavailable}</dd>
              ) : (
                <dd data-numeric>{formatAmount(verse.minSuccessThreshold, locale)} {verse.raiseAsset}</dd>
              )}
            </div>
          </dl>
        </div>
        <div className="threshold-panel__meters">
          <GenesisLiveMeters
            locale={locale}
            labels={{
              standard: copy.verse.standardFunds,
              leverage: copy.verse.leverageInterest,
            }}
            unit={verse.raiseAsset}
            threshold={verse.minSuccessThreshold}
            normalRaised={verse.normalRaised}
            normalProgress={verse.normalProgress}
            leverageInterest={verse.leverageInterest}
            leverageProgress={verse.leverageProgress}
          />
        </div>
        <SourceRef value="docs/page-briefs/source-map.md#source.memeverse.lifecycle" />
      </section>
        <div className="verse-workbench" id="participate">
        <section className="workbench-primary ax-glow-card" aria-labelledby="participation-title">
          {/* No visible genesis-state title/description (would fully duplicate
              the right side's "what you can do now"); sr-only h2 keeps the section outline */}
          <h2 id="participation-title" className="sr-only">
            {copy.verse.participateTitle}
          </h2>
          {/* Non-null by construction: fetched under the same `verse.stage === 'genesis'`
              condition as this branch (see the Promise.all above). */}
          <ParticipationPanel
            locale={locale}
            viewChain={verse.chainId}
            raiseAsset={participationOptions!.raiseAsset}
            reserves={participationOptions!.reserves}
            yieldSourceRegistry={participationOptions!.yieldSourceRegistry}
            creditAsset={participationOptions!.creditAsset}
            normalRaised={verse.normalRaised}
            preorderRaised={verse.preorderRaised}
            preorderCapacityRatio={verse.preorderCapacityRatio}
            leverageInterestRate={verse.leverageInterestRate}
            leverageDebtCap={verse.leverageDebtCap}
            leverageInterestRateWad={verse.leverageInterestRateWad}
            preorderCapRatioBps={verse.preorderCapRatioBps}
            preorderRemainingBase={verse.preorderRemainingBase}
            leverageInterestRaised={verse.leverageInterest}
            walletBalances={await getWalletBalances()}
            sourceRef={verse.sourceRef}
          />
        </section>

        <div className="workbench-secondary">
          <CurrentAction verse={verse} locale={locale} verseIdParam={verseId} />
          <section className="stats-panel" aria-labelledby="verse-stats-title">
            <SectionHeading id="verse-stats-title" title={copy.verse.metricsTitle} />
            <dl className="verse-stats">
              <div>
                <dt>{copy.verse.omniRaised}</dt>
                {/* Cross-chain total in the same uAsset denomination on every chain (the
                    discovery cards read the same field); per-chain genesis settles
                    independently, so this total never feeds the threshold meters */}
                <dd data-numeric={verse.omniRaised == null ? undefined : true}>
                  {verse.omniRaised == null
                    ? copy.verse.unavailable
                    : `${formatAmount(verse.omniRaised, locale, true)} ${verse.raiseAsset}`}
                </dd>
              </div>
              <div>
                <dt>{copy.verse.participantsLabel}</dt>
                {/* Participant count is a cross-chain total: per-chain distinct counts summed
                    over the landed set (cross-chain dedup needs an identity the contracts do
                    not carry) */}
                <dd data-numeric={verse.omniParticipantCount == null ? undefined : true}>
                  {verse.omniParticipantCount == null
                    ? copy.verse.unavailable
                    : formatCount(verse.omniParticipantCount)}
                </dd>
              </div>
              {verse.marketCapUsd != null ? (
                <div>
                  <dt>{copy.verse.estMarketCap}</dt>
                  {/* Per-chain cap summed in the data layer (same derivation as the discovery
                      card): genesis chain = (normal + leveraged principal) × 7 / 10 + preorder,
                      deployed chain = local supply × local pool price, refund = 0 */}
                  <dd data-numeric>${formatMarketCap(verse.marketCapUsd)}</dd>
                </div>
              ) : null}
              <div>
                <dt>
                  {copy.verse.yourParticipation}
                  <Tooltip>
                    <TooltipTrigger
                      className="create-info"
                      aria-label={copy.verse.yourParticipationNote}
                    >
                      <Info aria-hidden="true" />
                    </TooltipTrigger>
                    <TooltipContent>{copy.verse.yourParticipationNote}</TooltipContent>
                  </Tooltip>
                </dt>
                <MyParticipationStat
                  locale={locale}
                  raiseAsset={verse.raiseAsset}
                  governanceChain={verse.governanceChain}
                  viewChain={verse.chainId}
                  landedChains={verse.deployedChainIds}
                  harness={myParticipation}
                />
              </div>
            </dl>
            <SourceRef value={verse.sourceRef} id={verse.id} />
          </section>
        </div>
      </div>
        </VerseLiveProvider>
      ) : (
        /* locked / unlocked: persistent trade desk area + five tabs */
        <>
          <VerseTradeDesk
            locale={locale}
            verse={verse}
            trade={trade}
            pol={polPosition}
            reserves={swapReserves ?? null}
          />
          {/* The claim-center provider wraps the tabs so the fifth tab's count badge and the
              panel share one wallet-scoped entitlements read */}
          <ClaimCenterProvider
            verseIdParam={verseId}
            governanceChain={verse.governanceChain}
            viewChain={verse.chainId}
            deployedChainIds={verse.deployedChainIds}
            memecoinSymbol={verse.symbol}
            uAssetSymbol={verse.raiseAsset}
          >
            <VerseTabs
              locale={locale}
              initialTab={initialTab}
              cacheKey={`${locale}:${verse.id}:${verse.chainId}:${verse.stage}`}
              tabRequest={tabActionInput}
              claimBadge={<ClaimTabBadge locale={locale} />}
            >
              {{ [initialTabKey]: initialTabPanel }}
            </VerseTabs>
          </ClaimCenterProvider>
        </>
      )}

    </OutrunShell>
  )
}
