/**
 * (4) Participations zone: stage-grouped panels + row-style list — settled rows are
 * omnichain position cards: compact line (tile / identity + chain logos + mode chips /
 * ≈$ total / claimable voice / unlock date / manage + handle) over an expandable drawer
 * with one section per landed chain (chain head with logo + per-chain ≈$ subtotal, then
 * bounded ledger rows: per-mode entitlements, LP positions, the chain's four-token
 * holdings). POL/PT/YT on different chains are different tokens — quantities never sum
 * across chains, only the uAsset-denominated USD value does (partial sums). Genesis rows
 * keep the four-segment anatomy. Valuation math lives in participation-valuation.ts (pure);
 * claimable magenta = the locked stage's voice; the locked row's date =
 * projected unlock (genesis deadline + 365d fixed lockup, a contract constant). The
 * claimable filter = in-component client-state buttons (URL navigation would cause a full
 * page refresh, same precedent as the positions-zone chain filter); actions deep-link to
 * the verse detail.
 */
'use client'
import Link from 'next/link'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ChevronDown, Info } from 'lucide-react'
import { formatUnits, type Hex } from 'viem'

import type {
  ParticipationChainPosition,
  ParticipationMode,
  ParticipationRow,
  Locale,
  VerseStage,
} from '@/lib/data/site-data'
import { hasConfiguredUsdFeed, uAssetUsdFeedChain } from '@/lib/web3/asset-usd'
import { erc20ReadAbi } from '@/lib/web3/abis/erc20-read'
import { launcherAbi } from '@/lib/web3/abis/launcher'
import { polendAbi } from '@/lib/web3/abis/polend'
import { splitterAbi } from '@/lib/web3/abis/splitter'
import { swapRouterAbi } from '@/lib/web3/abis/swap-router'
import { browserReadChainIds } from '@/lib/web3/browser-rpc'
import { getClientChainConfig } from '@/lib/web3/chains'
import { readNativeUsdPrice } from '@/lib/web3/native-price'

import { ChainLogoMark } from '../global/chain-icons'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { fmtUsd } from '../global/amount-format'
import {
  ParticipationClaimDialog,
  type ParticipationClaimIntent,
  type ParticipationClaimKind,
} from './participation-claim-dialog'
import { chainDisplayName } from './row-chain'
import { browserReaderFor, type WalletProviderReader } from '../global/wallet-provider-reader'
import { getCopy } from '../global/copy'
import { useLivePresence, useLiveProbeAttempt } from '../global/live-presence'
import {
  claimedRefundKinds,
  useRetiredRefundClaims,
  type RefundClaimRetirements,
} from '../global/refund-claim-retirement'
import { parseVerseIdParam, verseHref } from '../global/routes'
import { formatAmount, formatDay, SectionHeading, StageBadge } from '../global/signal-ui'
import { useAccountCenter } from '../global/use-account-center'

import {
  auxLpShares,
  impliedYtPriceUAsset,
  leveragedLpShares,
  leveragedYtEntitlement,
  lpBurnValueUAsset,
  normalFeeEntitlement,
  participationTotalUsd,
  participationValueUAsset,
  settlementResidualEstimateUAsset,
  sumUsd,
  toUsd,
} from './participation-valuation'
import { publishParticipationUsdTotal } from './participation-total'
import { cachedJsonKey } from './cached-json-key'
import { chunkedMulticall, type MulticallContract } from './chunked-multicall'
import { rememberLeveragedYtClaimed, scanLeveragedYtClaims } from './leveraged-claim-scan'
import { tupleArray } from './tuple-array'

const GROUP_ORDER: VerseStage[] = ['genesis', 'locked', 'unlocked', 'refund']

const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000'

/** Reference base amount for pool-price quotes (linear in liquidity, small unit keeps
 *  rounding noise negligible — pool-live-ratio precedent). */
const REFERENCE_BASE = 10n ** 18n
/** Legs per multicall batch: the three-chain scan stays ceil(legs/100) RPC calls per chain,
 *  not one call whose gas would blow the provider's cap. */
const MULTICALL_BATCH_SIZE = 100

/** POLend settlement stage gate: leveraged YT claims open in Locked/Settled
 *  (POLendUpgradeable.sol:571; MarketState None=0 Genesis=1 Locked=2 Settled=3 Refund=4). */
const CLAIMABLE_LEND_STATES = new Set([2, 3])

/** Aux-pool LP token addresses are deployment-stable per (verse, pool) — resolved once via
 *  the router view, cached for every later scan */
const auxLpTokenCache = new Map<string, Hex>()

const CHAIN_STAGES: readonly VerseStage[] = ['genesis', 'refund', 'locked', 'unlocked']

/** Refocus rescans every held chain; keep rapid tab/window switches from paying it repeatedly. */
const FOCUS_SCAN_THROTTLE_MS = 30_000

/** On-chain Stage enum (IMemeverseLauncher.sol:11, getMemeverseByVerseId tuple index 5) →
 *  VerseStage; a failed or unknown read returns null and the caller falls back to the head's
 *  subgraph stage */
export function stageFromChain(raw: unknown): VerseStage | null {
  const value = typeof raw === 'bigint' ? Number(raw) : raw
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < CHAIN_STAGES.length
    ? CHAIN_STAGES[value]
    : null
}

/** Ledger row math: three currency legs at one token's decimals; a row summing to zero holds
 *  nothing and is skipped rather than rendered as an empty position. */
export function participationTotals(
  genesisAmount: bigint,
  preorderAmount: bigint,
  leveragedDebt: bigint,
  decimals: number,
): { normal: number; leverage: number; preorder: number; total: number } | null {
  const normal = Number(formatUnits(genesisAmount, decimals))
  const leverage = Number(formatUnits(leveragedDebt, decimals))
  const preorder = Number(formatUnits(preorderAmount, decimals))
  const total = normal + leverage + preorder
  return total > 0 ? { normal, leverage, preorder, total } : null
}

/** Holdings outcome for settled verses: the three voucher balances at 18 decimals (PT/YT/POL
 *  share OutrunERC20Init's fixed default), plus the one-shot initial-YT claim — pro rata
 *  totalNormalClaimableYT × userFund ÷ totalNormalFunds while the unclaimed flag reads false
 *  (claim-center 同式). A failed balance leg yields `unknown` (never folded as zero, never a
 *  partial row); an all-zero holding with nothing claimable is `empty` and skipped. */
export type ParticipationHoldingsResult =
  | { status: 'ok'; pol: number; pt: number; yt: number; claimableYt: number | null }
  | { status: 'empty' }
  | { status: 'unknown' }

export function participationHoldings(input: {
  polBalance: bigint | null
  ptBalance: bigint | null
  ytBalance: bigint | null
  userFund: bigint | null
  totalNormalFunds: bigint | null
  totalNormalClaimableYT: bigint | null
  ytClaimed: boolean | null
}): ParticipationHoldingsResult {
  const { polBalance, ptBalance, ytBalance, userFund, totalNormalFunds, totalNormalClaimableYT } =
    input
  if (
    polBalance == null ||
    ptBalance == null ||
    ytBalance == null ||
    userFund == null ||
    totalNormalFunds == null ||
    totalNormalClaimableYT == null
  ) {
    return { status: 'unknown' }
  }
  const claimableYt =
    input.ytClaimed === false &&
    userFund > 0n &&
    totalNormalFunds > 0n &&
    totalNormalClaimableYT > 0n
      ? Number(formatUnits((totalNormalClaimableYT * userFund) / totalNormalFunds, 18))
      : input.ytClaimed === true
        ? 0
        : null
  const pol = Number(formatUnits(polBalance, 18))
  const pt = Number(formatUnits(ptBalance, 18))
  const yt = Number(formatUnits(ytBalance, 18))
  if (pol <= 0 && pt <= 0 && yt <= 0 && (claimableYt ?? 0) <= 0)
    return input.ytClaimed === null ? { status: 'unknown' } : { status: 'empty' }
  return { status: 'ok', pol, pt, yt, claimableYt }
}

/** viem multicall with allowFailure wraps every entry as {status, result}: a reverted leg
 *  unwraps to null so one bad verse skips its row instead of poisoning the whole scan */
export function multicallLeg(entry: { status: string; result?: unknown } | undefined): unknown {
  return entry?.status === 'success' && entry.result !== undefined ? entry.result : null
}

/** uAsset decimals by token address: token metadata is deployment-stable, so one on-chain read
 *  per token serves every later scan — addresses are per-chain tokens, so the cache key
 *  spans chains safely */
const uAssetDecimalsCache = new Map<string, number>()

/** Chunked multicall bound to this zone's batch size. */
const multicallChunked = (
  client: Parameters<typeof chunkedMulticall>[0],
  contracts: MulticallContract[],
) => chunkedMulticall(client, contracts, MULTICALL_BATCH_SIZE)

/** uAsset → USD snapshot: UUSD rides the PSM face-value parity (1:1, onchain-source
 *  precedent); a native-fed uAsset (UETH) reads its mapped Chainlink feed chain through the
 *  browser reader for that chain regardless of which chain hosts the verse; symbols without
 *  a configured feed (UBNB/null/unknown) stay null (partial sums). */
async function readUAssetUsd(
  readers: ReadonlyArray<{ cid: number; reader: WalletProviderReader }>,
  raiseAsset: string | null,
): Promise<number | null> {
  if (raiseAsset === 'UUSD') return 1
  if (!hasConfiguredUsdFeed(raiseAsset)) return null
  const feedChain = uAssetUsdFeedChain(raiseAsset)
  if (feedChain == null) return null
  const feedReader = readers.find(({ cid }) => cid === feedChain)
  if (feedReader == null) return null
  const resolved = getClientChainConfig(feedChain)
  if (resolved.status !== 'ok') return null
  const feed = resolved.config.nativeUsdFeed
  if (!feed) return null
  try {
    return await readNativeUsdPrice(feedReader.reader.client, feed as Hex)
  } catch {
    return null
  }
}

/** Breakdown line for genesis/unlocked sample rows: unit inline, zeros omitted. */
function MakeupLine({
  locale,
  holdings,
}: {
  locale: Locale
  holdings: NonNullable<ParticipationRow['holdings']>
}) {
  const legs: Array<{ unit: string; amount: number }> = []
  if (holdings.pol != null && holdings.pol > 0) legs.push({ unit: 'POL', amount: holdings.pol })
  if (holdings.pt != null && holdings.pt > 0) legs.push({ unit: 'PT', amount: holdings.pt })
  if (holdings.yt != null && holdings.yt > 0) legs.push({ unit: 'YT', amount: holdings.yt })
  if (legs.length === 0) return null
  return (
    <span className="pf-participation-row__makeup">
      {legs.map((leg, index) => (
        <span key={leg.unit}>
          {index > 0 ? ' | ' : ''}
          {formatAmount(leg.amount, locale, true)} <span className="ax-ticker">{leg.unit}</span>
        </span>
      ))}
    </span>
  )
}

type DrawerRow = {
  key: string
  label: string
  /** Concise plain-language hint shown in an info tooltip (jargon debrief) */
  hint?: string
  value: string
  /** Structured value: amounts stay data-ink, token symbols wear the site ticker face
   *  (display face + cyan echo) — the same symbol voice the holdings row uses */
  valueParts?: Array<{ amount: string; symbol?: string }>
  tone?: 'claimable'
  /** Inline claim action for this tile — the button sends the claim on the current page */
  claim?: ParticipationClaimKind
}

/** One landed chain's drawer section: chain head (logo + name + ≈$ subtotal) over bounded
 *  ledger rows — mode-tagged entitlements, LP positions, and the chain's own holdings. */
function ChainSection({
  locale,
  chain,
  verseSymbol,
  raiseAsset,
  headless = false,
  onClaimTile,
  claimResolving,
}: {
  locale: Locale
  chain: ParticipationChainPosition
  verseSymbol: string
  raiseAsset: string | null
  /** multi-chain drawers: the chain switcher already carries logo/name/subtotal */
  headless?: boolean
  onClaimTile?: (kind: ParticipationClaimKind) => void
  claimResolving?: boolean
}) {
  const copy = getCopy(locale).portfolio.participations
  const { entitlements, prices } = chain
  const usd = (valueUAsset: number | null): string | null => {
    const value = toUsd(valueUAsset, prices.uAssetUsd)
    return value == null ? null : `≈ $${fmtUsd(value, locale)}`
  }
  // Two categories only: display rows first (position facts, shown as-is),
  // claimable rows second (money you can take now, each with its Claim button)
  const groups: Array<{ key: string; label: string, rows: DrawerRow[] }> = [
    { key: 'display', label: copy.groupDisplay, rows: [] },
    { key: 'claimable', label: copy.groupClaimable, rows: [] },
  ]
  // Display order: primary-pool LP → aux-pool LP → own aux LP → residual
  const DISPLAY_ORDER: Record<string, number> = { 'main-lp': 0, lp: 1, 'own-lp': 2, residual: 3 }
  const byKey = (key: string): DrawerRow[] =>
    groups.find((group) => group.key === key)?.rows ?? []
  const pushRow = (groupKey: string, row: DrawerRow): void => {
    byKey(groupKey).push(row)
  }

  if (chain.modes.includes('standard')) {
    const pendingYt = chain.holdings?.claimableYt ?? null
    const levPending = chain.entitlements.leveragedPendingYt ?? null
    const ytTotal = (pendingYt ?? 0) + (levPending ?? 0)
    // One YT tile: initial and leveraged YT are the same token on this
    // chain — one marker, one amount, one Claim that batches both legs
    if ((pendingYt != null && pendingYt > 0) || (levPending != null && levPending > 0))
      pushRow('claimable', {
        key: 'yt',
        claim: 'yt' as const,
        label: copy.chipClaimYt,
        hint: copy.hintInitialYt,
        value: `${formatAmount(ytTotal, locale, true)} YT`,
        valueParts: [{ amount: formatAmount(ytTotal, locale, true), symbol: 'YT' }],
        tone: 'claimable',
      })
    const lpUsd = usd(entitlements.lpSharesValueUAsset)
    if (lpUsd != null)
      pushRow('display', {
        key: 'lp',
        label: copy.auxLpShare,
        hint: copy.hintAuxLpShare,
        value: lpUsd,
      })
  }
  // Preorder rides no mode (its own participation kind): the linear-unlock claimable shows
  // here whenever the compact voice is taken by a YT claimable
  const preorderClaimable = entitlements.preorder?.claimableMemecoin ?? null
  if (preorderClaimable != null && preorderClaimable > 0)
    pushRow('claimable', {
      key: 'preorder',
      claim: 'preorder' as const,
      label: copy.pendingPreorder,
      hint: copy.hintPreorder,
      value: `${formatAmount(preorderClaimable, locale, true)} ${verseSymbol}`,
      valueParts: [
        { amount: formatAmount(preorderClaimable, locale, true), symbol: verseSymbol },
      ],
      tone: 'claimable',
    })
  if (chain.modes.includes('leverage')) {
    const residual = usd(entitlements.settlementResidualUAsset)
    if (residual != null)
      pushRow('display', {
        key: 'residual',
        label: copy.estSettlementResidual,
        hint: copy.hintSettlementResidual,
        value: residual,
      })
  }
  // LP positions: the POL receipt IS the primary-pool liquidity position, and the maker
  // fees the wallet's own LP positions accrued across all four pools (claimable now)
  const polAmount = chain.holdings?.pol ?? 0
  const mainLpUsd = usd(polAmount > 0 && prices.polUAsset != null ? polAmount * prices.polUAsset : null)
  if (mainLpUsd != null)
    pushRow('display', {
      key: 'main-lp',
      label: copy.mainPoolLp,
      hint: copy.hintMainPoolLp,
      value: mainLpUsd,
    })
  const feeLegs = entitlements.lpFeesLegs ?? []
  const ownAuxLpUsd = usd(entitlements.ownAuxLpValueUAsset)
  if (ownAuxLpUsd != null)
    pushRow('display', {
      key: 'own-lp',
      label: copy.ownAuxLp,
      hint: copy.hintOwnAuxLp,
      value: ownAuxLpUsd,
    })
  // One fees tile: the genesis-share fee split and the own-LP maker fees are
  // both "fees owed to you" — one marker, one amount run, one Claim batching both kinds
  const feeValue: Array<{ amount: string; symbol?: string }> = []
  if (entitlements.feeUAsset != null && entitlements.feeUAsset > 0)
    feeValue.push({
      amount: formatAmount(entitlements.feeUAsset, locale, true),
      symbol: raiseAsset ?? undefined,
    })
  if (entitlements.feePt != null && entitlements.feePt > 0)
    feeValue.push({ amount: formatAmount(entitlements.feePt, locale, true), symbol: 'PT' })
  feeLegs.forEach((leg) =>
    feeValue.push({ amount: formatAmount(leg.amount, locale, true), symbol: leg.unit }),
  )
  if (feeValue.length > 0)
    pushRow('claimable', {
      key: 'fees',
      claim: 'fees-all' as const,
      label: copy.pendingFees,
      hint: copy.hintFees,
      value: feeValue
        .map((part) => `${part.amount}${part.symbol != null ? ` ${part.symbol}` : ''}`)
        .join(' | '),
      valueParts: feeValue,
      tone: 'claimable',
    })

  byKey('display').sort((a, b) => (DISPLAY_ORDER[a.key] ?? 9) - (DISPLAY_ORDER[b.key] ?? 9))

  const holdingsLegs: Array<{ amount: number; ticker: string }> = []
  if (chain.holdings?.pol != null) holdingsLegs.push({ amount: chain.holdings.pol, ticker: 'POL' })
  if (chain.holdings?.pt != null) holdingsLegs.push({ amount: chain.holdings.pt, ticker: 'PT' })
  if (chain.holdings?.yt != null) holdingsLegs.push({ amount: chain.holdings.yt, ticker: 'YT' })
  if (chain.memecoinBalance != null)
    holdingsLegs.push({ amount: chain.memecoinBalance, ticker: verseSymbol })

  const chainName = chainDisplayName(chain.chainId)
  const chainUsdValue = toUsd(chain.valueUAsset, prices.uAssetUsd)

  return (
    <section className="pf-participation-card__chain">
      {!headless && (
      <header className="pf-participation-card__chain-head">
        {chainName != null && (
          <Tooltip>
            <TooltipTrigger>
              <span className="pf-participation-card__chain-logo" aria-label={chainName}>
                <ChainLogoMark chainId={chain.chainId} size={16} />
              </span>
            </TooltipTrigger>
            <TooltipContent>{chainName}</TooltipContent>
          </Tooltip>
        )}
        <span className="pf-participation-card__chain-name">{chainName}</span>
        {chainUsdValue != null && (
          <span className="pf-participation-card__chain-total" data-numeric>
            {`${copy.chainTotal} ≈ $${fmtUsd(chainUsdValue, locale)}`}
          </span>
        )}
      </header>
      )}
      {groups
        .filter((group) => group.rows.length > 0)
        .map((group) => (
          <div key={group.key} className="pf-participation-card__group">
            {group.label != null && (
              <h4 className="pf-participation-card__group-label">{group.label}</h4>
            )}
            <div className="pf-participation-card__tiles">
              {group.rows.map((fact) => (
                <div
                  key={fact.key}
                  className={`pf-participation-card__tile${fact.key === 'fees' ? ' pf-participation-card__tile--flow' : ''}`}
                >
                  <span className="pf-participation-card__tile-head">
                    <span className="pf-participation-card__tile-label">{fact.label}</span>
                    {fact.hint != null && (
                      <Tooltip>
                        <TooltipTrigger
                          className="pf-participation-card__hint"
                          aria-label={fact.hint}
                        >
                          <Info aria-hidden="true" size={12} />
                        </TooltipTrigger>
                        <TooltipContent>{fact.hint}</TooltipContent>
                      </Tooltip>
                    )}
                  </span>
                  <span className="pf-participation-card__tile-row">
                    <span
                      className="pf-participation-card__tile-value"
                      data-numeric
                      data-tone={fact.tone === 'claimable' ? 'claimable' : undefined}
                    >
                      {fact.valueParts != null
                        ? fact.valueParts.map((part, index) => (
                            <span key={`${part.amount}-${index}`}>
                              {index > 0 ? (
                                <span
                                  className="pf-participation-card__fact-sep"
                                  aria-hidden="true"
                                >
                                  {' | '}
                                </span>
                              ) : null}
                              {part.amount}
                              {part.symbol != null ? (
                                <>
                                  {' '}
                                  <span className="ax-ticker">{part.symbol}</span>
                                </>
                              ) : null}
                            </span>
                          ))
                        : fact.value}
                    </span>
                    {fact.claim != null && onClaimTile != null && (
                      <button
                        type="button"
                        className="pf-participation-card__tile-claim"
                        disabled={claimResolving}
                        onClick={() => onClaimTile(fact.claim!)}
                      >
                        {copy.claimTile}
                      </button>
                    )}
                  </span>
                </div>
              ))}
            </div>
          </div>
        ))}
      {holdingsLegs.length > 0 && (
        <div className="pf-participation-card__row pf-participation-card__row--holdings">
          <span className="pf-participation-card__row-label">{copy.holdingsLabel}</span>
          <span className="pf-participation-card__row-value" data-numeric>
            {holdingsLegs.map((leg, index) => (
              <span key={leg.ticker} data-zero={leg.amount <= 0 || undefined}>
                {index > 0 ? ' | ' : ''}
                {formatAmount(leg.amount, locale, true)}{' '}
                <span className="ax-ticker">{leg.ticker}</span>
              </span>
            ))}
          </span>
        </div>
      )}
    </section>
  )
}

/** Build the inline-claim intent for one tile: the ledger shows exactly what this claim
 *  pays out on this chain (amounts preformatted at the tile's own decimals). */
function buildClaimIntent(
  locale: Locale,
  row: ParticipationRow,
  chain: ParticipationChainPosition,
  kind: ParticipationClaimKind,
): ParticipationClaimIntent {
  const copy = getCopy(locale).portfolio.participations
  const legs: Array<{ symbol: string; amount: string }> = []
  let label = ''
  const subkinds: Array<'initial-yt' | 'leveraged-yt'> = []
  if (kind === 'yt') {
    label = copy.chipClaimYt
    const normal = chain.holdings?.claimableYt
    const leveraged = chain.entitlements.leveragedPendingYt
    if (normal != null && normal > 0) {
      subkinds.push('initial-yt')
      legs.push({ symbol: 'YT', amount: formatAmount(normal, locale, true) })
    }
    if (leveraged != null && leveraged > 0) {
      subkinds.push('leveraged-yt')
      legs.push({ symbol: 'YT', amount: formatAmount(leveraged, locale, true) })
    }
  } else if (kind === 'preorder') {
    label = copy.pendingPreorder
    const amount = chain.entitlements.preorder?.claimableMemecoin
    if (amount != null && amount > 0)
      legs.push({ symbol: row.verse.symbol, amount: formatAmount(amount, locale, true) })
  } else if (kind === 'fees-all') {
    label = copy.pendingFees
    if ((chain.entitlements.feeUAsset ?? 0) > 0)
      legs.push({
        symbol: row.verse.raiseAsset ?? '',
        amount: formatAmount(chain.entitlements.feeUAsset ?? 0, locale, true),
      })
    if ((chain.entitlements.feePt ?? 0) > 0)
      legs.push({ symbol: 'PT', amount: formatAmount(chain.entitlements.feePt ?? 0, locale, true) })
    ;(chain.entitlements.lpFeesLegs ?? []).forEach((leg) => {
      legs.push({ symbol: leg.unit, amount: formatAmount(leg.amount, locale, true) })
    })
  }
  return {
    chainId: chain.chainId,
    verseId: row.verse.id,
    kind,
    label,
    legs,
    ...(kind === 'yt'
      ? { subkinds }
      : kind === 'fees-all'
        ? {
            subkinds: (
              (chain.entitlements.feeUAsset ?? 0) > 0 || (chain.entitlements.feePt ?? 0) > 0
                ? ['normal-fees']
                : []
            ) as Array<'normal-fees'>,
          }
        : {}),
  }
}

/** The expanded drawer: per-chain sections over an omnichain allocation mini-bar (chain
 *  composition of the row's priced total — pf-hero bar grammar, ChainLogoMark legend). */
function PositionDrawer({
  locale,
  row,
  onClaimTile,
  claimResolving,
}: {
  locale: Locale
  row: ParticipationRow
  onClaimTile: (intent: ParticipationClaimIntent) => void
  claimResolving: boolean
}) {
  const copy = getCopy(locale).portfolio.participations
  const chains = row.chains ?? []
  const [activeChain, setActiveChain] = useState(0)
  const safeActive = Math.min(activeChain, Math.max(chains.length - 1, 0))
  const activeChainUsd = toUsd(
    chains[safeActive].valueUAsset,
    chains[safeActive].prices.uAssetUsd,
  )
  // Chain panes differ in height by design (chains hold different data). The active pane
  // alone drives the card height (no reserved space for hidden chains); switching then
  // animates from the previous height to the new one instead of snapping.
  const swapRef = useRef<HTMLDivElement | null>(null)
  const lastSwapHeight = useRef<number | null>(null)
  useLayoutEffect(() => {
    const el = swapRef.current
    if (el == null) return
    const next = el.scrollHeight
    const prev = lastSwapHeight.current
    lastSwapHeight.current = next
    if (prev == null || Math.abs(prev - next) < 2) return
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    el.style.height = `${prev}px`
    el.style.overflow = 'hidden'
    const raf = requestAnimationFrame(() => {
      el.style.transition = 'height var(--motion-base) var(--ease-out)'
      el.style.height = `${next}px`
    })
    const done = () => {
      el.style.transition = ''
      el.style.height = ''
      el.style.overflow = ''
    }
    const timer = window.setTimeout(done, 280)
    return () => {
      cancelAnimationFrame(raf)
      window.clearTimeout(timer)
      done()
    }
  }, [safeActive])
  return (
    <div className="pf-participation-card" id={`pf-participation-card-${row.verse.id}`}>
      {chains.length > 1 && (
        <div className="pf-participation-card__chain-tabs">
          {chains.map((chain, index) => {
            const name = chainDisplayName(chain.chainId)
            return (
              <button
                key={chain.chainId}
                type="button"
                className="pf-participation-card__chain-tab"
                aria-pressed={index === safeActive}
                data-on={index === safeActive || undefined}
                onClick={() => setActiveChain(index)}
              >
                <ChainLogoMark chainId={chain.chainId} size={14} />
                {name}
              </button>
            )
          })}
          {activeChainUsd != null && (
            <span className="pf-participation-card__chain-total" data-numeric>
              {`${copy.chainTotal} ≈ $${fmtUsd(activeChainUsd, locale)}`}
            </span>
          )}
        </div>
      )}
      <div ref={swapRef} className="pf-participation-card__swap">
        {chains.map((chain, index) => (
          <div
            key={chain.chainId}
            id={`pf-participation-card-${row.verse.id}-chain-${chain.chainId}`}
            className="pf-participation-card__swap-pane"
            data-active={index === safeActive || undefined}
            aria-hidden={index !== safeActive || undefined}
          >
            <ChainSection
              locale={locale}
              chain={chain}
              verseSymbol={row.verse.symbol}
              raiseAsset={row.verse.raiseAsset}
              headless={chains.length > 1}
              claimResolving={claimResolving}
              onClaimTile={(kind) =>
                onClaimTile(buildClaimIntent(locale, row, chain, kind))
              }
            />
          </div>
        ))}
      </div>
    </div>
  )
}

export function ParticipationRowItem({
  locale,
  row,
  defaultExpanded = false,
  onClaimTile,
  claimResolving = false,
}: {
  locale: Locale
  row: ParticipationRow
  /** Initial expansion state (deep-link/harness affordance; user toggles override) */
  defaultExpanded?: boolean
  /** Inline claim: opens the claim dialog for one tile's intent */
  onClaimTile?: (intent: ParticipationClaimIntent) => void
  claimResolving?: boolean
}) {
  const copy = getCopy(locale).portfolio.participations
  const chains = row.chains ?? []
  const isPositionRow = chains.length > 0
  const claimable = chains.reduce((sum, chain) => sum + (chain.holdings?.claimableYt ?? 0), 0)
  const chainIds = [...new Set(chains.map((chain) => chain.chainId))]
  const [expanded, setExpanded] = useState(defaultExpanded)

  // Genesis/unlocked sample anatomy: genesis = participation amount; unlocked holdings =
  // claimable YT (magenta) or the lead leg; nothing readable = the "--" null slot
  const leadLeg =
    row.holdings != null && claimable <= 0
      ? ((): { unit: 'POL' | 'PT' | 'YT'; amount: number } | null => {
          if (row.holdings?.pol != null && row.holdings.pol > 0)
            return { unit: 'POL', amount: row.holdings.pol }
          if (row.holdings?.pt != null && row.holdings.pt > 0)
            return { unit: 'PT', amount: row.holdings.pt }
          if (row.holdings?.yt != null && row.holdings.yt > 0)
            return { unit: 'YT', amount: row.holdings.yt }
          return null
        })()
      : null
  const legacyState =
    row.genesis != null ? (
      <span className="pf-participation-row__amount">
        {formatAmount(row.genesis.total, locale, true)}
        <span className="pf-participation-row__unit ax-ticker">{row.verse.raiseAsset}</span>
      </span>
    ) : claimable > 0 ? (
      <span className="pf-claimable">
        <span className="pf-participation-row__amount">
          {formatAmount(claimable, locale, true)}
          <span className="pf-participation-row__unit ax-ticker">YT</span>
        </span>
      </span>
    ) : leadLeg != null ? (
      <span className="pf-participation-row__amount">
        {formatAmount(leadLeg.amount, locale, true)}
        <span className="pf-participation-row__unit ax-ticker">{leadLeg.unit}</span>
      </span>
    ) : (
      <span className="pf-participation-row__none" aria-hidden="true">
        --
      </span>
    )

  // Date subline: locked = projected unlock date (deadline + 365d); none for genesis and
  // unlocked rows, and none when the source timestamp is unrepresentable (null slot)
  const dateLine =
    row.verse.stage === 'locked' && row.verse.unlockAt != null ? (
      <span className="pf-participation-row__date">
        {copy.unlocksOn.replace('{d}', formatDay(row.verse.unlockAt, locale))}
      </span>
    ) : null

  // Breakdown line (genesis/unlocked rows only — chain rows carry the strips in the drawer)
  const makeup =
    !isPositionRow && row.holdings != null ? (
      <MakeupLine locale={locale} holdings={row.holdings} />
    ) : !isPositionRow && row.holdings == null && row.verse.endsAt != null ? (
      <span className="pf-participation-row__note">
        {copy.endsOn.replace('{d}', formatDay(row.verse.endsAt, locale))}
      </span>
    ) : null

  // Cross-chain claimable sums (quantities never merge across chains — only these claim
  // aggregates and the USD total do)
  const levPending = chains.reduce((sum, chain) => sum + (chain.entitlements.leveragedPendingYt ?? 0), 0)
  const feesPending = chains.some(
    (chain) =>
      (chain.entitlements.feeUAsset ?? 0) > 0 || (chain.entitlements.feePt ?? 0) > 0,
  )
  const lpFeesPending = chains.some((chain) =>
    (chain.entitlements.lpFeesLegs ?? []).some((leg) => leg.amount > 0),
  )
  const modes: ParticipationChainPosition['modes'] = []
  if (chains.some((chain) => chain.modes.includes('standard'))) modes.push('standard')
  if (chains.some((chain) => chain.modes.includes('leverage'))) modes.push('leverage')
  // Preorder entitlement on settled chains: the claims sub-line marks the position, the
  // voice carries the linear-unlock claimable memecoin (same voice slot pending YT rides)
  const preorderClaimable = chains.reduce(
    (sum, chain) => sum + (chain.entitlements.preorder?.claimableMemecoin ?? 0),
    0,
  )
  // A failed claimable read keeps the preorder badge with no voice slot; an exhausted (0)
  // preorder draws no chip.
  const preorderUnknown = chains.some(
    (chain) =>
      chain.entitlements.preorder != null &&
      chain.entitlements.preorder.claimableMemecoin == null,
  )
  // Claim markers sit on their own sub-line, apart from the capital-composition flags:
  // magenta = something to claim now, neutral outline = what the position is made of
  const claimMarkers: string[] = []
  if (claimable > 0 || levPending > 0) claimMarkers.push(copy.chipClaimYt)
  if (feesPending || lpFeesPending) claimMarkers.push(copy.pendingFees)
  if (preorderClaimable > 0 || preorderUnknown) claimMarkers.push(copy.pendingPreorder)
  // Claims execute inline on the drawer tiles — the row link stays the plain verse
  // detail (no claim-tab deep link: that jump was the confusing part)
  const href = verseHref(locale, row.verse.id)
  const cta = copy.manage
  const rowUsd = sumUsd(chains.map((chain) => toUsd(chain.valueUAsset, chain.prices.uAssetUsd)))

  return (
    <li
      className="pf-participation-row"
      data-kind={isPositionRow ? 'position' : 'legacy'}
      // The whole row toggles the drawer — except anything with its own
      // click behaviour (links, the claim-marker/chevron buttons, the drawer's tiles).
      onClick={
        isPositionRow
          ? (event) => {
              const target = event.target as HTMLElement
              if (target.closest('a, button, [role="button"], .pf-participation-card')) return
              setExpanded((value) => !value)
            }
          : undefined
      }
    >
      <div className="pf-participation-row__line">
        <span className="pf-participation-row__tile" aria-hidden="true">
          <span className="pf-participation-row__glyph">{row.verse.symbol[0]}</span>
        </span>
        <div className="pf-participation-row__id">
          <Link href={href} className="pf-participation-row__verse">
            <strong className="ax-ticker">{row.verse.symbol}</strong>
            {chainIds.length > 0 || row.genesis != null || modes.length > 0 ? (
              <span className="pf-participations__flags">
                {chainIds.length > 0 && (
                  <span className="pf-participations__chain-logos">
                    {chainIds.map((cid) => {
                      const name = chainDisplayName(cid)
                      return (
                        <Tooltip key={cid}>
                          <TooltipTrigger>
                            <span className="pf-participations__chain-logo" aria-label={name ?? ''}>
                              <ChainLogoMark chainId={cid} size={14} />
                            </span>
                          </TooltipTrigger>
                          <TooltipContent>{name}</TooltipContent>
                        </Tooltip>
                      )
                    })}
                  </span>
                )}
                {modes.includes('standard') ? (
                  <span className="pf-participations__flag">{copy.modeStandard}</span>
                ) : null}
                {modes.includes('leverage') ? (
                  <span className="pf-participations__flag">{copy.modeLeverage}</span>
                ) : null}
                {row.genesis?.stakeRoute ? (
                  <span className="pf-participations__flag">{copy.routeStake}</span>
                ) : null}
                {(row.genesis?.leverage ?? 0) > 0 ? (
                  <span className="pf-participations__flag">{copy.kindLeverage}</span>
                ) : null}
                {(row.genesis?.preorder ?? 0) > 0 ? (
                  <span className="pf-participations__flag">{copy.kindPreorder}</span>
                ) : null}
              </span>
            ) : null}
          </Link>
          {claimMarkers.length > 0 ? (
            <span className="pf-participations__claims">
              {claimMarkers.map((label) => (
                <span key={label} className="pf-participations__claim">
                  {label}
                </span>
              ))}
            </span>
          ) : null}
        {makeup}
        </div>
        {isPositionRow ? (
          <>
            <div className="pf-participation-row__total">
              {rowUsd == null ? (
                <span
                  className="pf-participation-row__none"
                  title={copy.totalUnavailable}
                  aria-label={copy.totalUnavailable}
                >
                  --
                </span>
              ) : (
                <span
                  className="pf-participation-row__amount"
                  data-numeric
                  title={copy.totalValueLabel}
                >
                  ≈ ${fmtUsd(rowUsd, locale)}
                </span>
              )}
            </div>
            <div className="pf-participation-row__unlock">{dateLine}</div>
            <div className="pf-participation-row__action">
              <button
                type="button"
                className="pf-participation-row__toggle"
                aria-expanded={expanded}
                aria-controls={`pf-participation-card-${row.verse.id}`}
                aria-label={expanded ? copy.collapseEntitlements : copy.expandEntitlements}
                onClick={() => setExpanded((value) => !value)}
              >
                <ChevronDown aria-hidden="true" />
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="pf-participation-row__state">
              {legacyState}
              {dateLine}
            </div>
            <div className="pf-participation-row__action">
              <Link href={href} className="pf-table__link">
                {cta}
              </Link>
            </div>
          </>
        )}
      </div>
      {isPositionRow && expanded ? (
        <PositionDrawer
          locale={locale}
          row={row}
          claimResolving={claimResolving}
          onClaimTile={(intent) => onClaimTile?.(intent)}
        />
      ) : null}
    </li>
  )
}

/** Genesis-stage verse head for the client-side participation scan (one head per
 *  (verse, landed chain) — each head scans on its own chain) */
export type ParticipationCandidate = ParticipationRow['verse'] & { execChain: number }

type ChainScanPiece = {
  chainId: number
  stage: VerseStage
  /** per-chain genesis totals (genesis rows; null on settled chains) */
  genesis: ParticipationRow['genesis'] | null
  /** Refund-claim flags from the same ledger tuples (null = the ledger read failed; the
   *  contract never zeroes refunded funds, so the flags are the only unrefunded truth) */
  refundFlags: { normal: boolean; preorder: boolean } | null
  holdings: ParticipationRow['holdings'] | null
  position: ParticipationChainPosition | null
  /** settled-chain preorder entitlement (null = no preorder position on this chain) */
  preorder: ParticipationChainPosition['entitlements']['preorder']
}

/** Unrefunded principal of one refund-stage verse across its chain pieces: a chain whose
 *  flags are unreadable contributes nothing (never asserts unrefunded), and a locally retired
 *  (confirmed) leg contributes zero. A claimed kind is known zero even when this scan could
 *  not read the flags; an *unclaimed* kind remains unknown until the scan reads them. Pure —
 *  pinned by the suite. */
export function unrefundedPrincipal(
  pieces: ReadonlyArray<Pick<ChainScanPiece, 'chainId' | 'genesis' | 'refundFlags'>>,
  account: string | null,
  verseId: string,
  retiredClaims: RefundClaimRetirements,
): number | null {
  return sumUsd(
    pieces.map((piece) => {
      if (piece.genesis == null) return null
      const claimed = claimedRefundKinds(account, piece.chainId, verseId, retiredClaims)
      const normalClaimed = claimed?.has('normal') ?? false
      const preorderClaimed = claimed?.has('preorder') ?? false
      const flags = piece.refundFlags
      // Both components known: the claimed ones are final zero; the others keep the flag read.
      if (normalClaimed && preorderClaimed) return 0
      if (flags == null) return null
      const normal = normalClaimed ? 0 : flags.normal ? 0 : piece.genesis.normal
      const preorder = preorderClaimed ? 0 : flags.preorder ? 0 : piece.genesis.preorder
      return normal + preorder
    }),
  )
}

/** Re-fold only the refund rows against the current retirement set. The scan stays the data
 *  source; a retirement never re-reads a chain. Pure — pinned by the suite. */
export function foldRetiredRefundRows(
  rows: readonly ParticipationRow[],
  byVerse: ReadonlyMap<
    string,
    { pieces: ReadonlyArray<Pick<ChainScanPiece, 'chainId' | 'genesis' | 'refundFlags'>> }
  >,
  account: string,
  retiredClaims: RefundClaimRetirements,
): ParticipationRow[] {
  return rows.map((row) => {
    if (row.verse.stage !== 'refund') return row;
    const pieces = byVerse.get(row.verse.id)?.pieces;
    if (pieces == null) return row;
    return {
      ...row,
      unrefundedTotal: unrefundedPrincipal(pieces, account, row.verse.id, retiredClaims),
    };
  });
}

type ParticipationFoldInputs = {
  account: string
  byVerse: Map<string, { head: ParticipationCandidate; pieces: ChainScanPiece[] }>
  rates: Record<string, number | null>
}

/** Scan one landed chain's ledgers for the given (verse, chain) heads. All rounds ride the
 *  chain's own browser client + deployment addresses; failures null their own leg only. */
async function scanVerseChain(
  chainId: number,
  scopes: Array<{ head: ParticipationCandidate; id: string }>,
  reader: WalletProviderReader,
  account: Hex,
  resolveUAssetUsd: (symbol: string | null) => Promise<number | null>,
): Promise<{ pieces: Map<string, ChainScanPiece>; incomplete: boolean }> {
  const pieces = new Map<string, ChainScanPiece>()
  if (scopes.length === 0) return { pieces, incomplete: false }
  const makePiece = (): ChainScanPiece => ({
    chainId,
    stage: 'locked',
    genesis: null,
    refundFlags: null,
    holdings: null,
    position: null,
    preorder: null,
  })
  const { client, addresses } = reader
  const launcher = addresses.MemeverseLauncher as Hex | undefined
  const polend = addresses.POLend as Hex | undefined
  const splitter = addresses.POLSplitter as Hex | undefined
  const router = addresses.MemeverseSwapRouter as Hex | undefined
  if (!launcher || !polend) return { pieces, incomplete: true }

  // Round 1 — genesis ledger + the launcher struct's stage/token legs: the participation
  // basis and the stage/token truth on this chain ride one multicall.
  const ledgerCalls = scopes.flatMap(({ id }) => {
    const verseId = BigInt(id as string)
    return [
      { address: launcher, abi: launcherAbi, functionName: 'userGenesisData', args: [verseId, account] },
      { address: launcher, abi: launcherAbi, functionName: 'userPreorderData', args: [verseId, account] },
      { address: polend, abi: polendAbi, functionName: 'getUserLeveragedDebt', args: [verseId, account] },
      { address: launcher, abi: launcherAbi, functionName: 'getMemeverseByVerseId', args: [verseId] },
    ]
  })
  const ledgerResults = (await multicallChunked(client, ledgerCalls)) as Array<{
    status: string
    result?: unknown
  }>
  const scopeTuples = scopes.map((_, index) =>
    tupleArray(multicallLeg(ledgerResults[index * 4 + 3])),
  )
  const uAssetByVerse: Array<string | null> = scopeTuples.map((tuple) =>
    typeof tuple[4] === 'string' ? tuple[4] : null,
  )
  const missingUAssetScopes = uAssetByVerse.flatMap((value, index) =>
    value == null ? [index] : [],
  )
  if (missingUAssetScopes.length > 0) {
    const fallback = (await multicallChunked(
      client,
      missingUAssetScopes.map((index) => ({
        address: launcher,
        abi: launcherAbi,
        functionName: 'getUAssetByVerseId',
        args: [BigInt(scopes[index]!.id as string)],
      })),
    )) as Array<{ status: string; result?: unknown }>
    missingUAssetScopes.forEach((scopeIndex, fallbackIndex) => {
      const value = multicallLeg(fallback[fallbackIndex])
      if (typeof value === 'string') uAssetByVerse[scopeIndex] = value
    })
  }
  const uniqueUAssets = [
    ...new Set(
      uAssetByVerse.filter(
        (value): value is string => typeof value === 'string' && value.startsWith('0x'),
      ),
    ),
  ]
  const uncachedAssets = uniqueUAssets.filter((address) => !uAssetDecimalsCache.has(address))
  // Round 2 — only uncached uAsset decimals; every address cached means no second round.
  if (uncachedAssets.length > 0) {
    const decimalResults = (await multicallChunked(
      client,
      uncachedAssets.map((address) => ({
        address: address as Hex,
        abi: erc20ReadAbi,
        functionName: 'decimals',
      })),
    )) as Array<{ status: string; result?: unknown }>
    uncachedAssets.forEach((address, index) => {
      const value = multicallLeg(decimalResults[index])
      if (typeof value === 'number') uAssetDecimalsCache.set(address, value)
    })
  }
  const stageByVerse = new Map<string, VerseStage>()
  const tokensByVerse = new Map<string, { uAsset: string; memecoin: string; pol: string }>()
  scopes.forEach(({ head }, i) => {
    const tuple = scopeTuples[i] ?? []
    stageByVerse.set(head.id, stageFromChain(tuple[5]) ?? head.stage)
    tokensByVerse.set(head.id, {
      uAsset: typeof tuple[4] === 'string' ? tuple[4] : ZERO_ADDRESS,
      memecoin: typeof tuple[7] === 'string' ? tuple[7] : ZERO_ADDRESS,
      pol: typeof tuple[8] === 'string' ? tuple[8] : ZERO_ADDRESS,
    })
  })
  // Settled-chain preorder entitlements: the claimable preview is msg.sender-scoped (inside a
  // multicall aggregate the msg.sender is the multicall contract — claim-center precedent), so
  // each settled verse with a Round-1 preorder position rides its own eth_call with the
  // account as from; no preorder funds → no call. Memecoin is 18 decimals (OutrunERC20Init
  // default, same as the voucher legs).
  const preorderByVerse = new Map<string, { claimable: number | null }>()
  await Promise.all(
    scopes.map(async ({ head, id }, index) => {
      const stage = stageByVerse.get(head.id) ?? head.stage
      if (stage !== 'locked' && stage !== 'unlocked') return
      const preorder = multicallLeg(ledgerResults[index * 4 + 1]) as [bigint, bigint, boolean] | null
      if (preorder == null || (preorder[0] <= 0n && preorder[1] <= 0n)) return
      const claimable = (await client
        .readContract({
          address: launcher,
          abi: launcherAbi,
          functionName: 'claimablePreorderMemecoin',
          args: [BigInt(id as string)],
          account,
        })
        .catch(() => null)) as bigint | null
      preorderByVerse.set(head.id, {
        claimable: claimable == null ? null : Number(formatUnits(claimable, 18)),
      })
    }),
  )
  // Rounds 3-4 — settled-verse voucher wiring + balances (splitter trio, pro-rata legs)
  const voucherScopes = splitter
    ? scopes
        .map((entry, index) => ({ ...entry, index }))
        .filter(({ head }) => {
          const stage = stageByVerse.get(head.id) ?? head.stage
          return stage === 'locked' || stage === 'unlocked'
        })
    : []
  const voucherInfoCalls = voucherScopes.flatMap(({ id }) => {
    const verseId = BigInt(id as string)
    return [
      { address: splitter as Hex, abi: splitterAbi, functionName: 'getPTAndYTAndPOL', args: [verseId] },
      { address: launcher, abi: launcherAbi, functionName: 'totalNormalFunds', args: [verseId] },
      { address: launcher, abi: launcherAbi, functionName: 'totalNormalClaimableYT', args: [verseId] },
      { address: launcher, abi: launcherAbi, functionName: 'normalYTClaimed', args: [verseId, account] },
    ]
  })
  const infoResults = (await multicallChunked(
    client,
    voucherInfoCalls,
  )) as Array<{ status: string; result?: unknown }>
  const voucherWiring = voucherScopes.map(({ id, index }, i) => {
    const base = i * 4
    return {
      id: id as string,
      index,
      trio: multicallLeg(infoResults[base]) as [string, string, string] | null,
      totalNormalFunds: multicallLeg(infoResults[base + 1]) as bigint | null,
      totalNormalClaimableYT: multicallLeg(infoResults[base + 2]) as bigint | null,
      ytClaimed: multicallLeg(infoResults[base + 3]) as boolean | null,
    }
  })
  const voucherWiringById = new Map(voucherWiring.map((entry) => [entry.id, entry]))
  const scopesById = new Map(scopes.map((entry) => [entry.id, entry]))
  const wired = voucherWiring.filter(
    ({ trio }) => trio != null && trio.every((token) => token && token !== ZERO_ADDRESS),
  )
  const balanceResults = (await multicallChunked(
    client,
    wired.flatMap(({ trio }) => {
      // getPTAndYTAndPOL returns (pt, yt, pol) — keep the balance legs named in the same
      // order, never positional into pol/pt/yt
      const [ptToken, ytToken, polToken] = trio as [string, string, string]
      return [
        { address: ptToken as Hex, abi: erc20ReadAbi, functionName: 'balanceOf', args: [account] },
        { address: ytToken as Hex, abi: erc20ReadAbi, functionName: 'balanceOf', args: [account] },
        { address: polToken as Hex, abi: erc20ReadAbi, functionName: 'balanceOf', args: [account] },
      ]
    }),
  )) as Array<{ status: string; result?: unknown }>
  const holdingsByVerse = new Map<string, ParticipationHoldingsResult>()
  wired.forEach(({ id, index, totalNormalFunds, totalNormalClaimableYT, ytClaimed }, i) => {
    const genesis = multicallLeg(ledgerResults[index * 4]) as [bigint, boolean, boolean] | null
    holdingsByVerse.set(
      id,
      participationHoldings({
        ptBalance: multicallLeg(balanceResults[i * 3]) as bigint | null,
        ytBalance: multicallLeg(balanceResults[i * 3 + 1]) as bigint | null,
        polBalance: multicallLeg(balanceResults[i * 3 + 2]) as bigint | null,
        userFund: genesis ? genesis[0] : null,
        totalNormalFunds,
        totalNormalClaimableYT,
        ytClaimed,
      }),
    )
  })

  // Rounds 5-6 — locked-position entitlements + pricing/balances (chunked)
  const positionsByVerse = new Map<string, ParticipationChainPosition>()
  const lockedScopes = wired.filter(({ id }) => (stageByVerse.get(id) ?? 'locked') === 'locked')
  if (lockedScopes.length > 0 && router && splitter) {
    const entitlementResults = (await multicallChunked(
      client,
      lockedScopes.flatMap(({ id }) => {
        const verseId = BigInt(id as string)
        return [
          { address: launcher, abi: launcherAbi, functionName: 'normalFeeStates', args: [verseId] },
          { address: launcher, abi: launcherAbi, functionName: 'userNormalFeeClaims', args: [verseId, account] },
          { address: polend, abi: polendAbi, functionName: 'getLendMarket', args: [verseId] },
          { address: polend, abi: polendAbi, functionName: 'totalInterestPaid', args: [verseId, account] },
          { address: polend, abi: polendAbi, functionName: 'getTotalLeveragedInterest', args: [verseId] },
          { address: polend, abi: polendAbi, functionName: 'getTotalLeveragedDebt', args: [verseId] },
          { address: launcher, abi: launcherAbi, functionName: 'auxiliaryLiquidities', args: [verseId] },
        ]
      }),
    )) as Array<{ status: string; result?: unknown }>
    type EntitlementLegs = {
      userFund: bigint
      totalNormalFunds: bigint
      accUAssetFee: bigint | null
      accPTFee: bigint | null
      claimedUAssetFee: bigint | null
      claimedPTFee: bigint | null
      totalLeveragedYT: bigint | null
      totalLeveragedInterest: bigint | null
      interestPaid: bigint | null
      totalLeveragedDebt: bigint | null
      claimableState: boolean
      auxLp: [bigint, bigint, bigint] | null
    }
    const legsByVerse = new Map<string, EntitlementLegs>()
    lockedScopes.forEach(({ id, index }, i) => {
      const base = i * 7
      const feeState = tupleArray(multicallLeg(entitlementResults[base]))
      const feeClaims = tupleArray(multicallLeg(entitlementResults[base + 1]))
      const market = tupleArray(multicallLeg(entitlementResults[base + 2]))
      // getLendMarket field order (IPOLend.sol:19-34): 3=totalLeveragedInterest,
      // 5=totalLeveragedYT, 6=state
      const auxLpRaw = tupleArray(multicallLeg(entitlementResults[base + 6]))
      const genesis = multicallLeg(ledgerResults[index * 4]) as [bigint, boolean, boolean] | null
      const normalFunds = voucherWiringById.get(id)?.totalNormalFunds ?? null
      const isBigint = (value: unknown): value is bigint => typeof value === 'bigint'
      legsByVerse.set(id, {
        userFund: genesis ? genesis[0] : 0n,
        totalNormalFunds: normalFunds ?? 0n,
        accUAssetFee: isBigint(feeState[0]) ? feeState[0] : null,
        accPTFee: isBigint(feeState[1]) ? feeState[1] : null,
        claimedUAssetFee: isBigint(feeClaims[0]) ? feeClaims[0] : null,
        claimedPTFee: isBigint(feeClaims[1]) ? feeClaims[1] : null,
        totalLeveragedYT: isBigint(market[5]) ? market[5] : null,
        totalLeveragedInterest: isBigint(market[3]) ? market[3] : null,
        interestPaid: (multicallLeg(entitlementResults[base + 3]) as bigint | null) ?? null,
        totalLeveragedDebt: (multicallLeg(entitlementResults[base + 5]) as bigint | null) ?? null,
        claimableState: isBigint(market[6]) && CLAIMABLE_LEND_STATES.has(Number(market[6])),
        auxLp:
          auxLpRaw.length >= 3 &&
          typeof auxLpRaw[0] === 'bigint' &&
          typeof auxLpRaw[1] === 'bigint' &&
          typeof auxLpRaw[2] === 'bigint'
            ? [auxLpRaw[0], auxLpRaw[1], auxLpRaw[2]]
            : null,
      })
    })

    // Leverage-claimed flag: no public getter (claimFlags is private) — only locked scopes with
    // interestPaid > 0n need a ClaimLeveragedYT check; confirmed claims are one-shot and memoized,
    // and live scans walk bounded block chunks newest-first with early stop. A provider failure
    // leaves unresolved verses unknown (scanOk=false → slots null, never a fabricated pending figure).
    const leverageCandidateIds = lockedScopes
      .filter(({ id }) => {
        const interestPaid = legsByVerse.get(id)?.interestPaid
        return interestPaid != null && interestPaid > 0n
      })
      .map(({ id }) => id)
    const resolvedChain = getClientChainConfig(chainId)
    const deploymentBlock =
      resolvedChain.status === 'ok' && resolvedChain.config.contracts.status === 'deployed'
        ? BigInt(resolvedChain.config.contracts.deploymentBlock)
        : 0n
    const { claimed: leverageClaimedByVerse, scanOk: leverageClaimScanOk } =
      await scanLeveragedYtClaims({
        chainId,
        account,
        polend,
        deploymentBlock,
        candidateVerseIds: leverageCandidateIds,
        client,
      })

    // Round 6 — pricing + memecoin balance, slot-keyed. PT rides the PT/uAsset pool market
    // price (YT = POL market − PT market, floor 0). Each verse is priced from its own
    // raiseAsset's USD rate (a chain can host mixed raise assets); resolve each distinct
    // symbol once per scan.
    const scopedHeads = new Map(lockedScopes.map(({ id }) => [id, scopesById.get(id)?.head]))
    const uniqueRaiseAssets = [
      ...new Set(lockedScopes.map(({ id }) => scopedHeads.get(id)?.raiseAsset ?? null)),
    ]
    const uAssetUsdBySymbol = new Map<string | null, number | null>(
      await Promise.all(
        uniqueRaiseAssets.map(
          async (symbol) => [symbol, await resolveUAssetUsd(symbol)] as const,
        ),
      ),
    )
    const pricingContracts: MulticallContract[] = []
    const pricingSlots: Array<{ id: string; kind: string }> = []
    const pushPricing = (id: string, kind: string, contract: MulticallContract) => {
      pricingContracts.push(contract)
      pricingSlots.push({ id, kind })
    }
    const lpSharesByVerse = new Map<string, { std: [bigint, bigint, bigint] | null; lev: [bigint, bigint, bigint] | null }>()
    const poolFeeTokensByVerse = new Map<string, Array<[string, string]>>()
    const ownLpPairsByVerse = new Map<string, Array<[string, Hex, Hex]>>()
    lockedScopes.forEach(({ id }) => {
      const tokens = tokensByVerse.get(id)
      const legs = legsByVerse.get(id)
      if (tokens == null || legs == null) return
      const { uAsset, memecoin, pol } = tokens
      const pt = voucherWiringById.get(id)?.trio?.[0] ?? ZERO_ADDRESS
      poolFeeTokensByVerse.set(id, [
        [memecoin, uAsset],
        [pol, uAsset],
        [pt, uAsset],
        [pt, pol],
      ])
      if (memecoin !== ZERO_ADDRESS)
        pushPricing(id, 'memecoinBalance', {
          address: memecoin as Hex,
          abi: erc20ReadAbi,
          functionName: 'balanceOf',
          args: [account],
        })
      if (memecoin !== ZERO_ADDRESS && uAsset !== ZERO_ADDRESS)
        pushPricing(id, 'priceMain', {
          address: router,
          abi: swapRouterAbi,
          functionName: 'quoteExactAmountsForLiquidity',
          args: [memecoin as Hex, uAsset as Hex, REFERENCE_BASE],
        })
      if (pol !== ZERO_ADDRESS && uAsset !== ZERO_ADDRESS)
        pushPricing(id, 'pricePol', {
          address: router,
          abi: swapRouterAbi,
          functionName: 'quoteExactAmountsForLiquidity',
          args: [pol as Hex, uAsset as Hex, REFERENCE_BASE],
        })
      if (pt !== ZERO_ADDRESS && uAsset !== ZERO_ADDRESS)
        pushPricing(id, 'pricePt', {
          address: router,
          abi: swapRouterAbi,
          functionName: 'quoteExactAmountsForLiquidity',
          args: [pt as Hex, uAsset as Hex, REFERENCE_BASE],
        })
      // LP maker fees across all four pools, owner-keyed (router previewClaimableFees →
      // hookLens.claimableFees; claimable from Locked, lifecycle.md:15)
      const feePoolPairs: Array<[Hex, Hex]> = [
        [memecoin as Hex, uAsset as Hex],
        [pol as Hex, uAsset as Hex],
        [pt as Hex, uAsset as Hex],
        [pt as Hex, pol as Hex],
      ]
      feePoolPairs.forEach(([tokenA, tokenB], pool) => {
        if (tokenA === ZERO_ADDRESS || tokenB === ZERO_ADDRESS) return
        pushPricing(id, `lpFee${pool}`, {
          address: router,
          abi: swapRouterAbi,
          functionName: 'previewClaimableFees',
          args: [tokenA, tokenB, account],
        })
      })
      // Own-added aux-pool LP: per-pool LP token views (deployment-stable addresses, cached
      // across scans) + the wallet's balanceOf legs in the same batch
      const ownLpPairs: Array<[string, Hex, Hex]> = [
        ['0', pol as Hex, uAsset as Hex],
        ['1', pt as Hex, uAsset as Hex],
        ['2', pt as Hex, pol as Hex],
      ]
      ownLpPairsByVerse.set(id, ownLpPairs)
      ownLpPairs.forEach(([pool, tokenA, tokenB]) => {
        if (tokenA === ZERO_ADDRESS || tokenB === ZERO_ADDRESS) return
        const cacheKey = `${chainId}:${id}:${pool}`
        if (!auxLpTokenCache.has(cacheKey))
          pushPricing(id, `ownLpToken${pool}`, {
            address: router,
            abi: swapRouterAbi,
            functionName: 'lpToken',
            args: [tokenA, tokenB],
          })
      })
      const stdLp = auxLpShares(legs.auxLp, legs.userFund, legs.totalNormalFunds)
      const levLp = leveragedLpShares(legs.auxLp, legs.totalLeveragedDebt, legs.totalNormalFunds)
      lpSharesByVerse.set(id, { std: stdLp, lev: levLp })
      const poolPairs: Array<[Hex, Hex]> = [
        [pol as Hex, uAsset as Hex],
        [pt as Hex, uAsset as Hex],
        [pt as Hex, pol as Hex],
      ]
      const poolTokensReady = pol !== ZERO_ADDRESS && uAsset !== ZERO_ADDRESS && pt !== ZERO_ADDRESS
      stdLp?.forEach((units, pool) => {
        if (!poolTokensReady || units <= 0n) return
        const [tokenA, tokenB] = poolPairs[pool]
        pushPricing(id, `stdLp${pool}`, {
          address: router,
          abi: swapRouterAbi,
          functionName: 'quoteExactAmountsForLiquidity',
          args: [tokenA, tokenB, units],
        })
      })
      levLp?.forEach((units, pool) => {
        if (!poolTokensReady || units <= 0n) return
        const [tokenA, tokenB] = poolPairs[pool]
        pushPricing(id, `levLp${pool}`, {
          address: router,
          abi: swapRouterAbi,
          functionName: 'quoteExactAmountsForLiquidity',
          args: [tokenA, tokenB, units],
        })
      })
    })
    const pricingResults = (await multicallChunked(
      client,
      pricingContracts,
    )) as Array<{ status: string; result?: unknown }>
    const priceByVerse = new Map<string, Map<string, unknown>>()
    pricingSlots.forEach(({ id, kind }, i) => {
      const leg = multicallLeg(pricingResults[i])
      // lpToken views return the per-pool LP token address — deployment-stable, cached for
      // the balanceOf batch below and every later scan (chain-scoped: per-chain LP tokens
      // are different contracts)
      if (kind.startsWith('ownLpToken') && typeof leg === 'string' && leg !== ZERO_ADDRESS) {
        auxLpTokenCache.set(`${chainId}:${id}:${kind.slice('ownLpToken'.length)}`, leg as Hex)
      }
      let byKind = priceByVerse.get(id)
      if (!byKind) {
        byKind = new Map()
        priceByVerse.set(id, byKind)
      }
      byKind.set(kind, leg)
    })

    // Batch B — own-added aux LP: balances (via the LP token addresses cached above) and
    // their burn quotes, folded per pool in the valuation pass below
    const ownBalContracts: MulticallContract[] = []
    const ownBalSlots: Array<{ id: string; pool: string }> = []
    lockedScopes.forEach(({ id }) => {
      const pairs = ownLpPairsByVerse.get(id) ?? []
      pairs.forEach(([pool, , ]) => {
        const lpAddr = auxLpTokenCache.get(`${chainId}:${id}:${pool}`)
        if (lpAddr == null) return
        ownBalContracts.push({
          address: lpAddr,
          abi: erc20ReadAbi,
          functionName: 'balanceOf',
          args: [account],
        })
        ownBalSlots.push({ id, pool })
      })
    })
    if (ownBalContracts.length > 0) {
      const ownBalResults = (await multicallChunked(
        client,
        ownBalContracts,
      )) as Array<{ status: string; result?: unknown }>
      const ownUnitsByVerse = new Map<string, Array<bigint | null>>()
      ownBalSlots.forEach(({ id, pool }, i) => {
        const bal = multicallLeg(ownBalResults[i])
        let units = ownUnitsByVerse.get(id)
        if (!units) {
          units = [null, null, null]
          ownUnitsByVerse.set(id, units)
        }
        units[Number(pool)] = typeof bal === 'bigint' ? bal : null
      })
      const burnContracts: MulticallContract[] = []
      const burnSlots: Array<{ id: string; pool: number }> = []
      ownUnitsByVerse.forEach((units, id) => {
        const pairs = ownLpPairsByVerse.get(id) ?? []
        units.forEach((unit, pool) => {
          if (unit == null || unit <= 0n) return
          const pair = pairs[pool]
          if (pair == null) return
          burnContracts.push({
            address: router,
            abi: swapRouterAbi,
            functionName: 'quoteExactAmountsForLiquidity',
            args: [pair[1], pair[2], unit],
          })
          burnSlots.push({ id, pool })
        })
      })
      if (burnContracts.length > 0) {
        const burnResults = (await multicallChunked(
          client,
          burnContracts,
        )) as Array<{ status: string; result?: unknown }>
        burnSlots.forEach(({ id, pool }, i) => {
          let byKind = priceByVerse.get(id)
          if (!byKind) {
            byKind = new Map()
            priceByVerse.set(id, byKind)
          }
          byKind.set(`ownBurn${pool}`, multicallLeg(burnResults[i]))
        })
      }
      ownUnitsByVerse.forEach((units, id) => {
        let byKind = priceByVerse.get(id)
        if (!byKind) {
          byKind = new Map()
          priceByVerse.set(id, byKind)
        }
        units.forEach((unit, pool) => {
          if (unit != null) byKind.set(`ownLpBal${pool}`, unit)
        })
      })
    }

    lockedScopes.forEach(({ id }) => {
      const legs = legsByVerse.get(id)
      const tokens = tokensByVerse.get(id)
      const prices = priceByVerse.get(id)
      if (legs == null || tokens == null || prices == null) return
      const n18 = (raw: unknown): number | null =>
        typeof raw === 'bigint' ? Number(formatUnits(raw, 18)) : null
      const pairBigints = (raw: unknown): [bigint, bigint] | null => {
        const tuple = tupleArray(raw)
        return tuple.length >= 2 && typeof tuple[0] === 'bigint' && typeof tuple[1] === 'bigint'
          ? [tuple[0], tuple[1]]
          : null
      }
      const ratioOf = (raw: unknown): number | null => {
        const pair = pairBigints(raw)
        if (pair == null || pair[0] <= 0n) return null
        return Number(pair[1]) / Number(pair[0])
      }
      const polUAsset = ratioOf(prices.get('pricePol'))
      const memecoinUAsset = ratioOf(prices.get('priceMain'))
      const ptUAsset = ratioOf(prices.get('pricePt'))
      const ytUAsset = impliedYtPriceUAsset(polUAsset, ptUAsset)
      const uAssetAddrLower = tokens.uAsset.toLowerCase()
      const memecoinAddrLower = tokens.memecoin.toLowerCase()
      const ptLower = (voucherWiringById.get(id)?.trio?.[0] ?? ZERO_ADDRESS).toLowerCase()
      const rowSymbol = scopedHeads.get(id)?.symbol ?? ''
      const verseRaiseAsset = scopedHeads.get(id)?.raiseAsset ?? null
      const uAssetUsd = uAssetUsdBySymbol.get(verseRaiseAsset) ?? null
      const fees = normalFeeEntitlement(legs)
      const leveragedPendingYt = leveragedYtEntitlement({
        totalLeveragedYT: legs.totalLeveragedYT,
        totalLeveragedInterest: legs.totalLeveragedInterest,
        interestPaid: legs.interestPaid,
        claimed: leverageClaimedByVerse.has(id) ? true : leverageClaimScanOk ? false : null,
        claimableState: legs.claimableState,
      })
      const shares = lpSharesByVerse.get(id) ?? { std: null, lev: null }
      const pairPrices: Array<[number | null, number | null]> = [
        [polUAsset, 1],
        [ptUAsset, 1],
        [ptUAsset, polUAsset],
      ]
      const poolValue = (pool: number, kindPrefix: string): number | null => {
        const pair = pairBigints(prices.get(`${kindPrefix}${pool}`))
        if (pair == null) return null
        const [basePrice, quotePrice] = pairPrices[pool]
        return lpBurnValueUAsset(
          {
            baseOut: Number(formatUnits(pair[0], 18)),
            quoteOut: Number(formatUnits(pair[1], 18)),
          },
          basePrice,
          quotePrice,
        )
      }
      // A zero-size pool is a known zero share, not an unreadable leg: contribute 0 for it
      // and require quotes only for pools with share units > 0. No units at all → null (no
      // $0 tile); a missing quote on a held pool keeps the whole slot null.
      const sumPricedPoolShares = (
        units: readonly (bigint | null)[] | null,
        kindPrefix: string,
      ): number | null => {
        if (units == null || !units.some((unit) => unit != null && unit > 0n)) return null
        if (units.some((unit) => unit == null)) return null
        let total = 0
        for (let pool = 0; pool < 3; pool += 1) {
          if (units[pool] === 0n) continue
          const value = poolValue(pool, kindPrefix)
          if (value == null) return null
          total += value
        }
        return total
      }
      const lpSharesValueUAsset = sumPricedPoolShares(shares.std, 'stdLp')
      const leveragedLpValueUAsset = sumPricedPoolShares(shares.lev, 'levLp')
      // Own-added aux LP (wallet-held LP tokens): priced like the std/lev burns. The stored
      // balance is the raw bigint (null = balanceOf failed, 0n = readable zero balance).
      const ownUnits = [0, 1, 2].map((pool) => {
        const raw = prices.get(`ownLpBal${pool}`)
        return typeof raw === 'bigint' ? raw : null
      })
      const ownAuxLpValueUAsset = sumPricedPoolShares(ownUnits, 'ownBurn')
      const settlementResidualUAsset = settlementResidualEstimateUAsset({
        leveragedLpValueUAsset,
        totalLeveragedDebt: n18(legs.totalLeveragedDebt),
        interestPaid: n18(legs.interestPaid),
        totalLeveragedInterest: n18(legs.totalLeveragedInterest),
      })

      const modes: ParticipationChainPosition['modes'] = []
      if (legs.userFund > 0n) modes.push('standard')
      if ((n18(legs.interestPaid) ?? 0) > 0) modes.push('leverage')
      if (modes.length === 0) return

      // LP maker fees fold into token-denominated legs (an unpriced leg keeps its token row
      // but stays out of the folded value — partial sums)
      const feeTokenPrices: Record<string, number | null> = {
        [uAssetAddrLower]: 1,
        [tokens.pol.toLowerCase()]: polUAsset,
        [ptLower]: ptUAsset,
        [memecoinAddrLower]: memecoinUAsset,
      }
      const unitByAddr: Record<string, string> = {
        [uAssetAddrLower]: verseRaiseAsset ?? '',
        [tokens.pol.toLowerCase()]: 'POL',
        [ptLower]: 'PT',
        [memecoinAddrLower]: rowSymbol,
      }
      const lpFeeLegs: Array<{ unit: string; amount: number }> = []
      let lpFeesValueUAsset: number | null = null
      const feePairs = [0, 1, 2, 3].map((pool) => pairBigints(prices.get(`lpFee${pool}`)))
      const poolFeeTokens = poolFeeTokensByVerse.get(id) ?? []
      feePairs.forEach((pair, pool) => {
        const tokenPair = poolFeeTokens[pool]
        if (pair == null || tokenPair == null) return
        ;[tokenPair[0], tokenPair[1]].forEach((tokenAddr, side) => {
          const amount = Number(formatUnits(pair[side], 18))
          if (amount <= 0) return
          const lower = tokenAddr.toLowerCase()
          const unit = unitByAddr[lower] ?? ''
          const price = feeTokenPrices[lower] ?? null
          const existing = lpFeeLegs.find((leg) => leg.unit === unit)
          if (existing) existing.amount += amount
          else lpFeeLegs.push({ unit, amount })
          if (price != null && price > 0)
            lpFeesValueUAsset = (lpFeesValueUAsset ?? 0) + amount * price
        })
      })
      const memecoinBalance = n18(prices.get('memecoinBalance'))
      const holdingsResult: ParticipationHoldingsResult =
        holdingsByVerse.get(id) ?? { status: 'unknown' }
      const holdings = holdingsResult.status === 'ok' ? holdingsResult : null
      const knownBalances =
        holdingsResult.status === 'ok'
          ? holdingsResult
          : holdingsResult.status === 'empty'
            ? { pol: 0, pt: 0, yt: 0 }
            : null
      // A failed POL/PT/YT balance leg leaves the row unknown: never fold it as zero. Keep
      // the row only when an independent claimable (fee/preorder/leveraged YT) still exists.
      if (holdingsResult.status === 'unknown') {
        const hasIndependentClaimable =
          (fees != null && (fees.uAsset > 0n || fees.pt > 0n)) ||
          lpFeeLegs.some((leg) => leg.amount > 0) ||
          (leveragedPendingYt != null && leveragedPendingYt > 0n) ||
          preorderByVerse.has(id)
        if (!hasIndependentClaimable) return
      }
      const valueUAsset = participationValueUAsset({
        balances: {
          pol: knownBalances?.pol ?? null,
          pt: knownBalances?.pt ?? null,
          yt: knownBalances?.yt ?? null,
          memecoin: memecoinBalance,
        },
        prices: { memecoinUAsset, polUAsset, ptUAsset, ytUAsset },
        pendingYt: holdings?.claimableYt ?? null,
        leveragedPendingYt:
          leveragedPendingYt == null ? null : Number(formatUnits(leveragedPendingYt, 18)),
        feeUAsset: fees ? Number(formatUnits(fees.uAsset, 18)) : null,
        feePt: fees ? Number(formatUnits(fees.pt, 18)) : null,
        lpSharesValueUAsset,
        settlementResidualUAsset,
        lpFeesValueUAsset,
        ownAuxLpValueUAsset,
      })
      positionsByVerse.set(id, {
        chainId,
        stage: 'locked',
        modes,
        memecoinBalance,
        valueUAsset,
        holdings: holdings
          ? {
              pol: holdings.pol,
              pt: holdings.pt,
              yt: holdings.yt,
              claimableYt: holdings.claimableYt,
            }
          : null,
        entitlements: {
          feeUAsset: fees ? Number(formatUnits(fees.uAsset, 18)) : null,
          feePt: fees ? Number(formatUnits(fees.pt, 18)) : null,
          lpSharesValueUAsset,
          lpFeesLegs: lpFeeLegs.length > 0 ? lpFeeLegs : null,
          lpFeesValueUAsset,
          ownAuxLpValueUAsset,
          leveragedPendingYt:
            leveragedPendingYt == null ? null : Number(formatUnits(leveragedPendingYt, 18)),
          settlementResidualUAsset,
          preorder: (() => {
            const entry = preorderByVerse.get(id)
            return entry != null ? { claimableMemecoin: entry.claimable } : null
          })(),
        },
        prices: { uAssetUsd, memecoinUAsset, polUAsset, ptUAsset, ytUAsset },
      })
    })
  }

  // Piece assembly: every scanned (verse, chain) head lands one piece
  scopes.forEach(({ head }, index) => {
    const stage = stageByVerse.get(head.id) ?? head.stage
    let piece = pieces.get(head.id)
    if (piece == null) {
      piece = makePiece()
      pieces.set(head.id, piece)
    }
    piece.stage = stage
    if (stage === 'locked' || stage === 'unlocked') {
      const holdingsResult = holdingsByVerse.get(head.id)
      if (holdingsResult && holdingsResult.status === 'ok')
        piece.holdings = {
          pol: holdingsResult.pol,
          pt: holdingsResult.pt,
          yt: holdingsResult.yt,
          claimableYt: holdingsResult.claimableYt,
        }
      const position = positionsByVerse.get(head.id)
      if (position) {
        piece.position = { ...position, chainId, stage }
      }
      const preorderEntry = preorderByVerse.get(head.id)
      piece.preorder =
        preorderEntry != null ? { claimableMemecoin: preorderEntry.claimable } : null
      return
    }
    const genesis = multicallLeg(ledgerResults[index * 4]) as [bigint, boolean, boolean] | null
    const preorder = multicallLeg(ledgerResults[index * 4 + 1]) as [bigint, bigint, boolean] | null
    const leveragedDebt = multicallLeg(ledgerResults[index * 4 + 2]) as bigint | null
    const uAsset = uAssetByVerse[index]
    if (!genesis || !preorder || leveragedDebt == null || typeof uAsset !== 'string') return
    const decimals = uAssetDecimalsCache.get(uAsset)
    if (decimals == null) return
    // stakeRoute is not derivable on-chain (the ledger records uAsset regardless of the pay
    // route) — the stake badge stays a sample-only marker
    const totals = participationTotals(genesis[0], preorder[0], leveragedDebt, decimals)
    piece.genesis = totals ? { ...totals, stakeRoute: false } : null
    piece.refundFlags = { normal: Boolean(genesis[1]), preorder: Boolean(preorder[2]) }
  })
  const incomplete = ledgerResults.some((slot) => slot.status !== 'success') ||
    voucherWiring.some(({ trio }) => trio == null) ||
    balanceResults.some((slot) => slot.status !== 'success')
  return { pieces, incomplete }
}

type ParticipationsZoneProps = {
  locale: Locale
  /** SSR rows — always empty (personal data never rides the server path) */
  rows: ParticipationRow[]
  /** One head per (verse, landed chain) — each head scans on its own chain */
  candidates: ParticipationCandidate[]
}

export function ParticipationsZone(props: ParticipationsZoneProps) {
  const center = useAccountCenter()
  // Rows, fold inputs, expanded drawers and claim intents belong to a single wallet.
  const real = center.source === 'real'
  const account = real && center.connected ? center.address : null
  return (
    <AccountParticipations
      key={account?.toLowerCase() ?? center.source}
      {...props}
      real={real}
      address={account}
    />
  )
}

function AccountParticipations({
  locale,
  rows,
  candidates,
  real,
  address,
}: ParticipationsZoneProps & { real: boolean; address: string | null }) {
  const copy = getCopy(locale).portfolio.participations
  const [claimableOnly, setClaimableOnly] = useState(false)
  // Inline claim: the tile's intent opens the claim dialog; the write happens on this page
  const [claimIntent, setClaimIntent] = useState<ParticipationClaimIntent | null>(null)
  const walletReady = address != null
  const [liveRows, setLiveRows] = useState<ParticipationRow[] | null>(null)
  // Focus re-read: participations confirmed elsewhere (verse page in this tab included) bump
  // the on-chain ledgers without remounting this zone.
  const [readNonce, setReadNonce] = useState(0)
  const lastFocusScanRef = useRef(0)
  // A confirmed refund claim retires its claimed legs locally. The scan fold reads the latest
  // retirement when it lands; the effect below re-derives only the refund rows from the last
  // scan's pieces, so a retirement never becomes a full re-scan (or a transient blank list).
  const retiredClaims = useRetiredRefundClaims()
  const retiredClaimsRef = useRef(retiredClaims)
  useEffect(() => {
    retiredClaimsRef.current = retiredClaims
  }, [retiredClaims])
  const scanInputsRef = useRef<ParticipationFoldInputs | null>(null)
  const liveRowsRef = useRef<ParticipationRow[] | null>(liveRows)
  useEffect(() => {
    liveRowsRef.current = liveRows
  }, [liveRows])

  const presence = useLivePresence()
  const attempt = useLiveProbeAttempt()
  useLayoutEffect(() => {
    if (!walletReady) return
    return () => {
      presence.publishLiveParticipations('pending')
      if (address) publishParticipationUsdTotal(address, null)
    }
  }, [walletReady, address, presence])

  useEffect(() => {
    if (!walletReady) return
    const onFocus = () => {
      if (document.visibilityState !== 'visible') return
      const now = Date.now()
      if (now - lastFocusScanRef.current < FOCUS_SCAN_THROTTLE_MS) return
      lastFocusScanRef.current = now
      setReadNonce((nonce) => nonce + 1)
    }
    document.addEventListener('visibilitychange', onFocus)
    window.addEventListener('focus', onFocus)
    return () => {
      document.removeEventListener('visibilitychange', onFocus)
      window.removeEventListener('focus', onFocus)
    }
  }, [walletReady])

  // A refreshed public RSC can replace the candidates array during a wallet scan.
  // Share only the pending work on this mount, never a settled result or a new read intent.
  const flight = useRef<{
    key: string
    run: Promise<[Awaited<ReturnType<typeof scanVerseChain>>[], Record<string, number | null>]>
  } | null>(null)

  // Live scan: every landed chain scans in parallel on its own browser
  // client (three chains ≈ 3× the single-chain RPC budget, all chunked at 100 legs); the
  // per-chain pieces then fold back into one row per verse.
  useEffect(() => {
    if (!walletReady) return
    const account = address as Hex
    const chainIds = browserReadChainIds()
    const readers = chainIds
      .map((cid) => ({ cid, reader: browserReaderFor(cid) }))
      .filter((entry): entry is { cid: number; reader: WalletProviderReader } => entry.reader != null)
    const scopesByChain = new Map<number, Array<{ head: ParticipationCandidate; id: string }>>()
    const candidatesByParsedId = new Map<string, ParticipationCandidate>()
    candidates.forEach((head) => {
      const id = parseVerseIdParam(head.id)
      if (id == null) return
      if (!candidatesByParsedId.has(id)) candidatesByParsedId.set(id, head)
      if (!readers.some((entry) => entry.cid === head.execChain)) return
      let list = scopesByChain.get(head.execChain)
      if (!list) {
        list = []
        scopesByChain.set(head.execChain, list)
      }
      list.push({ head, id })
    })
    const scopedCount = [...scopesByChain.values()].reduce((sum, list) => sum + list.length, 0)
    if (scopedCount === 0) {
      flight.current = null
      setLiveRows([])
      presence.publishLiveParticipations(candidates.length ? 'error' : 'empty')
      publishParticipationUsdTotal(account, null)
      return
    }
    if (!liveRowsRef.current?.length) presence.publishLiveParticipations('pending')
    let cancelled = false
    void (async () => {
      try {
        // Raise-uAsset USD rates price the genesis-stage principal (UUSD rides PSM par;
        // native-fed symbols read one landed chain's feed — one rate per symbol, resolved
        // alongside the scans)
        const uAssetSymbols = [
          ...new Set(
            candidates
              .map((head) => head.raiseAsset)
              .filter((symbol): symbol is string => symbol != null),
          ),
        ]
        const rateCache = new Map<string, Promise<number | null>>()
        const resolveUAssetUsd = (symbol: string | null): Promise<number | null> => {
          if (symbol == null) return Promise.resolve(null)
          let pending = rateCache.get(symbol)
          if (!pending) {
            pending = readUAssetUsd(readers, symbol)
            rateCache.set(symbol, pending)
          }
          return pending
        }
        const key = `${account}|${readNonce}|${attempt}|${readers.map(({ cid }) => cid).join(',')}|${cachedJsonKey(candidates)}`
        const run = flight.current?.key === key ? flight.current.run : Promise.all([
          Promise.all(
            readers
              .filter(({ cid }) => scopesByChain.has(cid))
              .map(({ cid, reader }) =>
                scanVerseChain(
                  cid,
                  scopesByChain.get(cid) ?? [],
                  reader,
                  account,
                  resolveUAssetUsd,
                ).catch(() => ({
                  pieces: new Map<string, ChainScanPiece>(), incomplete: true,
                })),
              ),
          ),
          (async () => {
            const entries = await Promise.all(
              uAssetSymbols.map(
                async (symbol) => [symbol, await resolveUAssetUsd(symbol)] as const,
              ),
            )
            return Object.fromEntries(entries) as Record<string, number | null>
          })(),
        ]).finally(() => {
          if (flight.current?.run === run) flight.current = null
        })
        flight.current = { key, run }
        const [chainResults, uAssetUsdBySymbol] = await run
        if (cancelled) return

        // Fold the per-chain pieces back into one row per verse
        const byVerse = new Map<
          string,
          { head: ParticipationCandidate; pieces: ChainScanPiece[] }
        >()
        chainResults.forEach(({ pieces }) => {
          pieces.forEach((piece, vid) => {
            let entry = byVerse.get(vid)
            if (!entry) {
              // The verse-level head fields (symbol/raiseAsset/dates) are chain-invariant
              const head = candidatesByParsedId.get(vid)
              if (head == null) return
              entry = { head, pieces: [] }
              byVerse.set(vid, entry)
            }
            entry.pieces.push(piece)
          })
        })

        scanInputsRef.current = { account, byVerse, rates: uAssetUsdBySymbol }

        const next: ParticipationRow[] = []
        byVerse.forEach(({ head, pieces }) => {
          // Group assignment: any locked chain pins the row to Locked (the funds are still
          // locked there); refund outranks genesis (the one-shot refund claim is the
          // time-sensitive leg); all-genesis stays Genesis; otherwise Unlocked
          const stage: VerseStage = pieces.some((piece) => piece.stage === 'locked')
            ? 'locked'
            : pieces.some((piece) => piece.stage === 'refund')
              ? 'refund'
              : pieces.some((piece) => piece.stage === 'genesis')
                ? 'genesis'
                : 'unlocked'
          const verse: ParticipationRow['verse'] = { ...head, stage }
          if (stage === 'genesis' || stage === 'refund') {
            // Genesis anatomy: the per-chain participation totals fold in uAsset
            // units (same raiseAsset across chains)
            const totals = pieces
              .map((piece) => piece.genesis)
              .filter((t): t is NonNullable<ParticipationRow['genesis']> => t != null)
            if (totals.length === 0) return
            const sum = (pick: (t: NonNullable<ParticipationRow['genesis']>) => number): number =>
              totals.reduce((sum, t) => sum + pick(t), 0)
            // Refund rows fold the unrefunded portion per chain: the contract never zeroes
            // refunded funds, so the ledger's isRefunded flags are the only truth — a chain
            // whose flag read failed contributes nothing (never asserts unrefunded). A locally
            // retired (confirmed) claim is the one exception: the receipt proves zero.
            const unrefunded =
              stage === 'refund'
                ? unrefundedPrincipal(
                    pieces,
                    account,
                    verse.id,
                    retiredClaimsRef.current,
                  )
                : null
            next.push({
              verse,
              genesis: {
                total: sum((t) => t.total),
                normal: sum((t) => t.normal),
                leverage: sum((t) => t.leverage),
                preorder: sum((t) => t.preorder),
                stakeRoute: false,
              },
              holdings: null,
              chains: null,
              totalUAsset: null,
              unrefundedTotal: stage === 'refund' ? unrefunded : undefined,
            })
            return
          }
          const chainPositions: ParticipationChainPosition[] = pieces
            .filter(
              (piece) =>
                piece.holdings != null || piece.position != null || piece.preorder != null,
            )
            .map((piece) =>
              piece.position != null
                ? piece.position
                : {
                    chainId: piece.chainId,
                    stage: piece.stage,
                    modes: [] as ParticipationMode[],
                    holdings: piece.holdings
                      ? {
                          pol: piece.holdings.pol ?? 0,
                          pt: piece.holdings.pt ?? 0,
                          yt: piece.holdings.yt ?? 0,
                          claimableYt: piece.holdings.claimableYt,
                        }
                      : null,
                    memecoinBalance: null,
                    valueUAsset: null,
                    entitlements: {
                      feeUAsset: null,
                      feePt: null,
                      lpSharesValueUAsset: null,
                      lpFeesLegs: null,
                      lpFeesValueUAsset: null,
                      ownAuxLpValueUAsset: null,
                      leveragedPendingYt: null,
                      settlementResidualUAsset: null,
                      preorder: piece.preorder ?? null,
                    },
                    prices: {
                      uAssetUsd: null,
                      memecoinUAsset: null,
                      polUAsset: null,
                      ptUAsset: null,
                      ytUAsset: null,
                    },
                  },
            )
          if (chainPositions.length === 0) return
          const totalUAsset = sumUsd(chainPositions.map((chain) => chain.valueUAsset))
          next.push({
            verse,
            genesis: null,
            holdings: null,
            chains: chainPositions,
            totalUAsset,
          })
        })
        next.sort((a, b) => a.verse.id.localeCompare(b.verse.id))
        if (!cancelled) {
          setLiveRows(next)
          const incomplete = scopedCount !== candidates.length || chainResults.some((scan) => scan.incomplete)
          presence.publishLiveParticipations(next.length ? 'present' : incomplete ? 'error' : 'empty')
          publishParticipationUsdTotal(account, participationTotalUsd(next, uAssetUsdBySymbol))
        }
      } catch {
        // wholesale read failure → keep the list hidden (no fabricated rows, no fabricated totals)
        if (!cancelled) {
          setLiveRows(null)
          presence.publishLiveParticipations('error')
          publishParticipationUsdTotal(account, null)
        }
      }
    })()
    return () => {
      cancelled = true
    }
  }, [walletReady, address, candidates, readNonce, presence, attempt])

  // A confirmed refund claim only changes refund rows' unrefunded fold: re-derive from the last
  // scan's pieces instead of re-reading every chain. The scan itself reads the latest retirement
  // through retiredClaimsRef for a scan that lands after the claim.
  useEffect(() => {
    const inputs = scanInputsRef.current
    const current = liveRowsRef.current
    const account = address
    if (
      !walletReady ||
      inputs == null ||
      account == null ||
      inputs.account !== account ||
      current == null
    ) {
      return
    }
    const next = foldRetiredRefundRows(current, inputs.byVerse, account, retiredClaims)
    setLiveRows(next)
    publishParticipationUsdTotal(account, participationTotalUsd(next, inputs.rates))
  }, [retiredClaims, walletReady, address])

  const displayRows = !real ? rows : (liveRows ?? [])
  const rowsToRender = displayRows
  const hasClaimable = (row: ParticipationRow): boolean =>
    (row.holdings?.claimableYt ?? 0) > 0 ||
    (row.chains ?? []).some(
      (chain) =>
        (chain.holdings?.claimableYt ?? 0) > 0 ||
        (chain.entitlements.leveragedPendingYt ?? 0) > 0 ||
        (chain.entitlements.preorder?.claimableMemecoin ?? 0) > 0 ||
        (chain.entitlements.feeUAsset ?? 0) > 0 ||
        (chain.entitlements.feePt ?? 0) > 0 ||
        (chain.entitlements.lpFeesLegs ?? []).some((leg) => leg.amount > 0),
    )
  const claimableCount = rowsToRender.filter(hasClaimable).length
  // Derived active state: when the last claimable row is claimed the filter falls back to
  // All instead of stranding the section empty with its only toggle gone.
  const effectiveClaimableOnly = claimableOnly && claimableCount > 0
  const visible = effectiveClaimableOnly ? rowsToRender.filter(hasClaimable) : rowsToRender

  const filterToggle = claimableCount > 0 && (
    <nav className="pf-participations__filter" aria-label={copy.filterClaimable}>
      <button
        type="button"
        aria-pressed={!effectiveClaimableOnly}
        data-selected={!effectiveClaimableOnly || undefined}
        onClick={() => setClaimableOnly(false)}
      >
        {copy.filterAll}
      </button>
      <button
        type="button"
        aria-pressed={effectiveClaimableOnly}
        data-selected={effectiveClaimableOnly || undefined}
        onClick={() => setClaimableOnly(true)}
      >
        {`${copy.filterClaimable} (${claimableCount})`}
      </button>
    </nav>
  )

  // An empty participation list renders nothing — no empty-state card
  if (rowsToRender.length === 0) return null

  return (
    <section
      className="pf-participations"
      id="pf-participations"
      aria-labelledby="pf-participations-title"
    >
      <SectionHeading
        id="pf-participations-title"
        title={copy.title}
        description={copy.sub}
        aside={filterToggle}
      />
      {claimIntent != null && (
        <ParticipationClaimDialog
          locale={locale}
          open
          intent={claimIntent}
          onSuccess={() => {
            if (
              address != null &&
              (claimIntent.kind === 'leveraged-yt' ||
                claimIntent.subkinds?.includes('leveraged-yt') === true)
            ) {
              const claimedVerseId = parseVerseIdParam(claimIntent.verseId)
              if (claimedVerseId != null) {
                rememberLeveragedYtClaimed(claimIntent.chainId, address, claimedVerseId)
              }
            }
            setReadNonce((nonce) => nonce + 1)
          }}
          onDismiss={() => setClaimIntent(null)}
          onStale={() => {
            setClaimIntent(null)
            setReadNonce((nonce) => nonce + 1)
          }}
        />
      )}
      <div className="pf-participations__groups">
        {GROUP_ORDER.map((stage) => {
          const group = visible.filter((row) => row.verse.stage === stage)
          if (group.length === 0) return null
          // Stage summary (the scale anchor): the omnichain priced total across the group's
          // rows, sub-hero tier (components.md:88 — the page total-assets hero stays the only
          // hero readout)
          const groupUsd = sumUsd(
            group.map((row) =>
              sumUsd(
                (row.chains ?? []).map((chain) =>
                  toUsd(chain.valueUAsset, chain.prices.uAssetUsd),
                ),
              ),
            ),
          )
          return (
            <div key={stage} className="pf-participations__group" data-stage={stage}>
              {/* Panelization: material/shadow follow the .pf-panel primitive; the stage line =
                  the panel's first child element */}
              <div className="pf-panel">
                <i className="pf-participations__stage-line" aria-hidden="true" />
                <header className="pf-participations__group-head">
                  <StageBadge stage={stage} locale={locale} />
                  {groupUsd != null ? (
                    <span className="pf-participations__group-total" data-numeric>
                      {`${copy.groupTotal} ≈ $${fmtUsd(groupUsd, locale)}`}
                    </span>
                  ) : null}
                  <span data-numeric>{group.length}</span>
                </header>
                <ul className="pf-participations__list">
                  {group.map((row) => (
                    <ParticipationRowItem
                      key={row.verse.id}
                      locale={locale}
                      row={row}
                      claimResolving={claimIntent != null}
                      onClaimTile={setClaimIntent}
                    />
                  ))}
                </ul>
              </div>
            </div>
          )
        })}
      </div>
    </section>
  )
}
