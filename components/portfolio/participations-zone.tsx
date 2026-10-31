/**
 * (4) Participations zone: stage-grouped panels + row-style list —
 * rows follow the same ledger
 * rhythm as asset rows: tile visual anchor / identity + breakdown line (unit inline "15.25K POL",
 * zeros omitted) / right-edge main number + date subline / end-of-row action; the claimable
 * magenta number = the holdings row's main number (locked stage's voice), the locked row's
 * subline = projected unlock
 * date (genesis deadline + 365d fixed lockup, a contract
 * constant). The claimable filter = in-component client-state buttons
 * (URL navigation would cause a full page refresh, same precedent as the
 * positions-zone chain filter); actions deep-link to the verse detail:
 * claim actions deep-link to each row's own verse.
 */
'use client'
import Link from 'next/link'
import { useEffect, useState } from 'react'
import { formatUnits, type Hex } from 'viem'

import type { ParticipationRow, Locale, VerseStage } from '@/lib/data/fixture-repository'
import { erc20ReadAbi, launcherAbi, polendAbi, splitterAbi } from '@/lib/web3/abis'
import { resolveOutrunChain } from '@/lib/web3/chains'

import { getCopy } from '../global/copy'
import { publishLiveParticipations } from '../global/live-presence'
import { parseVerseIdParam, verseHref } from '../global/routes'
import { formatAmount, formatDay, SectionHeading, StageBadge } from '../global/signal-ui'
import { useAccountCenter } from '../global/use-account-center'
import { useWalletProviderReader } from '../global/wallet-provider-reader'

const GROUP_ORDER: VerseStage[] = ['genesis', 'locked', 'unlocked']

const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000'

/** viem decodes named struct outputs as objects keyed by field name (insertion-ordered) or
 *  plain arrays — normalize both to the positional tuple; anything else reads as empty */
function tupleArray(value: unknown): readonly unknown[] {
  if (Array.isArray(value)) return value
  if (value !== null && typeof value === 'object') return Object.values(value)
  return []
}

const CHAIN_STAGES: readonly VerseStage[] = ['genesis', 'refund', 'locked', 'unlocked']

/** On-chain Stage enum (IMemeverseLauncher.sol:11, getMemeverseByVerseId tuple index 5) →
 *  VerseStage; a failed or unknown read returns null and the caller falls back to the head's
 *  subgraph stage */
export function stageFromChain(raw: unknown): VerseStage | null {
  const value = typeof raw === 'bigint' ? Number(raw) : raw
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < CHAIN_STAGES.length
    ? CHAIN_STAGES[value]
    : null
}

/** Chain display name by wallet-execution chain id (same vocabulary as the positions-zone
 *  chain filter); unknown id degrades to no chip */
function chainLabelOf(chainId: number): string | null {
  const resolved = resolveOutrunChain(chainId)
  return resolved.status === 'ok' ? resolved.config.viemChain.name : null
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

/** Holdings row math for settled verses: the three voucher balances at 18 decimals (PT/YT/POL
 *  share OutrunERC20Init's fixed default), plus the one-shot initial-YT claim — pro rata
 *  totalNormalClaimableYT × userFund ÷ totalNormalFunds while the unclaimed flag reads false
 *  (claim-center 同式). A failed balance leg leaves the row unknown (null, never a partial
 *  row); an all-zero holding with nothing claimable holds nothing and is skipped. */
export function participationHoldings(input: {
  polBalance: bigint | null
  ptBalance: bigint | null
  ytBalance: bigint | null
  userFund: bigint | null
  totalNormalFunds: bigint | null
  totalNormalClaimableYT: bigint | null
  ytClaimed: boolean | null
}): { pol: number; pt: number; yt: number; claimableYt: number | null } | null {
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
    return null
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
  if (pol <= 0 && pt <= 0 && yt <= 0 && (claimableYt ?? 0) <= 0) return null
  return { pol, pt, yt, claimableYt }
}

/** viem multicall with allowFailure wraps every entry as {status, result}: a reverted leg
 *  unwraps to null so one bad verse skips its row instead of poisoning the whole scan */
export function multicallLeg(entry: { status: string; result?: unknown } | undefined): unknown {
  return entry?.status === 'success' && entry.result !== undefined ? entry.result : null
}

/** uAsset decimals by token address: token metadata is deployment-stable, so one on-chain read
 *  per token serves every later scan — steady-state scan pays a single ledger round */
const uAssetDecimalsCache = new Map<string, number>()

/** Breakdown line: unit inline, zeros omitted (LP = four-pool total not shown);
 *  returns null when all zero */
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
          {index > 0 ? ' · ' : ''}
          {formatAmount(leg.amount, locale, true)} <span className="ax-ticker">{leg.unit}</span>
        </span>
      ))}
    </span>
  )
}

function ParticipationRow({ locale, row }: { locale: Locale; row: ParticipationRow }) {
  const copy = getCopy(locale).portfolio.participations
  const href = verseHref(locale, row.verse.id)
  const claimable = row.holdings?.claimableYt ?? 0
  const chainLabel = row.verse.execChain != null ? chainLabelOf(row.verse.execChain) : null

  // Right-edge main number: genesis = participation amount; holdings = claimable YT (magenta —
  // the locked stage's voice); nothing claimable = -- (same language as a zero holdings value)
  const state =
    row.genesis != null ? (
      <span className="pf-participation-row__amount">
        {formatAmount(row.genesis.total, locale, true)}
        <span className="pf-participation-row__unit ax-ticker">{row.verse.raiseAsset}</span>
      </span>
    ) : claimable > 0 ? (
      <span className="pf-claimable">
        <span className="pf-participation-row__amount">
          +{formatAmount(claimable, locale, true)}
          <span className="pf-participation-row__unit ax-ticker">YT</span>
        </span>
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

  // Breakdown line: genesis = deadline date; holdings = POL/PT/YT breakdown
  const makeup =
    row.holdings != null ? (
      <MakeupLine locale={locale} holdings={row.holdings} />
    ) : row.verse.endsAt != null ? (
      <span className="pf-participation-row__note">
        {copy.endsOn.replace('{d}', formatDay(row.verse.endsAt, locale))}
      </span>
    ) : null

  const cta = claimable > 0 ? copy.claim : copy.manage

  return (
    <li className="pf-participation-row">
      <span className="pf-participation-row__tile" aria-hidden="true">
        <span className="pf-participation-row__glyph">{row.verse.symbol[0]}</span>
      </span>
      <div className="pf-participation-row__id">
        <Link href={href} className="pf-participation-row__verse">
          <strong className="ax-ticker">{row.verse.symbol}</strong>
          {chainLabel != null || row.genesis != null ? (
            <span className="pf-participations__flags">
              {chainLabel != null ? (
                <span className="pf-participations__flag" title={chainLabel}>
                  {chainLabel}
                </span>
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
        {makeup}
      </div>
      <div className="pf-participation-row__state">
        {state}
        {dateLine}
      </div>
      <div className="pf-participation-row__action">
        <Link href={href} className="pf-table__link">
          {cta}
        </Link>
      </div>
    </li>
  )
}

/** Genesis-stage verse head for the client-side participation scan (onchain builds: the
 *  connected wallet's legs read through the wallet provider on the wallet's current chain) */
export type ParticipationCandidate = ParticipationRow['verse'] & { execChain: number }

export function ParticipationsZone({
  locale,
  rows,
  candidates,
}: {
  locale: Locale
  /** SSR sample rows (participations fixture; empty on onchain builds) */
  rows: ParticipationRow[]
  /** Genesis-stage verse heads eligible for the live scan (empty legs never render rows) */
  candidates: ParticipationCandidate[]
}) {
  const copy = getCopy(locale).portfolio.participations
  const [claimableOnly, setClaimableOnly] = useState(false)
  const center = useAccountCenter()
  const real = center.source === 'real'
  const walletReady = real && center.connected && center.address != null && center.chainId != null
  const providerReader = useWalletProviderReader(walletReady ? (center.chainId as number) : null)
  const [liveRows, setLiveRows] = useState<ParticipationRow[] | null>(null)
  // Focus re-read: participations confirmed elsewhere (verse page in this tab included) bump
  // the on-chain ledgers without remounting this zone.
  const [readNonce, setReadNonce] = useState(0)

  useEffect(() => {
    if (!walletReady || providerReader == null) return
    const onFocus = () => {
      if (document.visibilityState === 'visible') setReadNonce((nonce) => nonce + 1)
    }
    document.addEventListener('visibilitychange', onFocus)
    window.addEventListener('focus', onFocus)
    return () => {
      document.removeEventListener('visibilitychange', onFocus)
      window.removeEventListener('focus', onFocus)
    }
  }, [walletReady, providerReader])

  // Live scan (onchain builds): the wallet's genesis legs for every genesis-stage verse on the
  // wallet's current chain — one ledger multicall round (4 reads per verse); the decimals round
  // only runs for uAssets missing from the session cache (steady state = one round trip), never
  // one RPC per verse per read.
  useEffect(() => {
    if (!walletReady || providerReader == null) return
    const account = center.address as Hex
    const chainId = center.chainId as number
    const launcher = providerReader.addresses.MemeverseLauncher as Hex | undefined
    const polend = providerReader.addresses.POLend as Hex | undefined
    const splitter = providerReader.addresses.POLSplitter as Hex | undefined
    if (!launcher || !polend) return
    const scoped = candidates
      .map((head) => ({ head, id: parseVerseIdParam(head.id) }))
      .filter((entry) => entry.id != null && entry.head.execChain === chainId)
    if (scoped.length === 0) {
      setLiveRows([])
      publishLiveParticipations(false)
      return
    }
    let cancelled = false
    void (async () => {
      try {
        const ledgerCalls = scoped.flatMap(({ id }) => {
          const verseId = BigInt(id as string)
          return [
            { address: launcher, abi: launcherAbi, functionName: 'userGenesisData', args: [verseId, account] },
            { address: launcher, abi: launcherAbi, functionName: 'userPreorderData', args: [verseId, account] },
            // Leverage leg = the on-chain participation basis (interest → debt principal at
            // the verse rate); totalInterestPaid is the refund-cost ledger
            { address: polend, abi: polendAbi, functionName: 'getUserLeveragedDebt', args: [verseId, account] },
            { address: launcher, abi: launcherAbi, functionName: 'getUAssetByVerseId', args: [verseId] },
          ]
        })
        const ledgerResults = (await providerReader.client.multicall({
          contracts: ledgerCalls,
          allowFailure: true,
        })) as Array<{ status: string; result?: unknown }>
        const uAssetByVerse = scoped.map((_, index) => multicallLeg(ledgerResults[index * 4 + 3]))
        const uniqueUAssets = [
          ...new Set(
            uAssetByVerse.filter(
              (value): value is string => typeof value === 'string' && value.startsWith('0x'),
            ),
          ),
        ]
        const uncachedAssets = uniqueUAssets.filter((address) => !uAssetDecimalsCache.has(address))
        // Round 2 mixes every leg that depends only on the ledger round: uncached uAsset
        // decimals plus the on-chain stage re-read — the head's stage is a subgraph hint
        // (portfolio-page comment) and the indexer can lag or regress (2026-10-31: OSMK
        // on-chain Stage=2 while the subgraph entity read genesis), so the voucher scope
        // is decided on the launcher struct, not the head. Index 5 = currentStage
        // (execution-reads readVerseAddresses tuple-order precedent).
        const stageCalls = scoped.map(({ id }) => ({
          address: launcher,
          abi: launcherAbi,
          functionName: 'getMemeverseByVerseId',
          args: [BigInt(id as string)],
        }))
        const stageResults =
          uncachedAssets.length > 0 || stageCalls.length > 0
            ? ((await providerReader.client.multicall({
                contracts: [
                  ...uncachedAssets.map((address) => ({
                    address: address as Hex,
                    abi: erc20ReadAbi,
                    functionName: 'decimals',
                  })),
                  ...stageCalls,
                ],
                allowFailure: true,
              })) as Array<{ status: string; result?: unknown }>)
            : []
        uncachedAssets.forEach((address, index) => {
          const value = multicallLeg(stageResults[index])
          if (typeof value === 'number') uAssetDecimalsCache.set(address, value)
        })
        const stageByVerse = new Map<string, VerseStage>()
        scoped.forEach(({ head }, i) => {
          const leg = multicallLeg(stageResults[uncachedAssets.length + i])
          const tuple = leg == null ? [] : tupleArray(leg)
          stageByVerse.set(head.id, stageFromChain(tuple[5]) ?? head.stage)
        })
        // Settled-verse voucher rows (locked/unlocked): holdings come from the splitter token
        // trio + balances, not the genesis ledger — scoped with their ledger index for the
        // pro-rata leg
        const voucherScopes = splitter
          ? scoped
              .map((entry, index) => ({ ...entry, index }))
              .filter(({ head }) => {
                const stage = stageByVerse.get(head.id) ?? head.stage
                return stage === 'locked' || stage === 'unlocked'
              })
          : []
        // Round 3, only resolved settled verses: splitter token trio + the YT pro-rata legs
        // (explicit-arg reads, claim-center's batch shape)
        const voucherInfoCalls = voucherScopes.flatMap(({ id }) => {
          const verseId = BigInt(id as string)
          return [
            { address: splitter as Hex, abi: splitterAbi, functionName: 'getPTAndYTAndPOL', args: [verseId] },
            { address: launcher, abi: launcherAbi, functionName: 'totalNormalFunds', args: [verseId] },
            { address: launcher, abi: launcherAbi, functionName: 'totalNormalClaimableYT', args: [verseId] },
            { address: launcher, abi: launcherAbi, functionName: 'normalYTClaimed', args: [verseId, account] },
          ]
        })
        const infoResults =
          voucherInfoCalls.length > 0
            ? ((await providerReader.client.multicall({
                contracts: voucherInfoCalls,
                allowFailure: true,
              })) as Array<{ status: string; result?: unknown }>)
            : []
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
        // Round 4, only verses whose trio resolved to deployed tokens: three balanceOf legs.
        // POL/PT/YT share the OutrunERC20 fixed 18 decimals, so no per-token decimals round.
        const wired = voucherWiring.filter(
          ({ trio }) => trio != null && trio.every((token) => token && token !== ZERO_ADDRESS),
        )
        const balanceResults =
          wired.length > 0
            ? ((await providerReader.client.multicall({
                contracts: wired.flatMap(({ trio }) => {
                  // getPTAndYTAndPOL returns (pt, yt, pol) — keep the balance legs named in
                  // the same order, never positional into pol/pt/yt
                  const [ptToken, ytToken, polToken] = trio as [string, string, string]
                  return [
                    { address: ptToken as Hex, abi: erc20ReadAbi, functionName: 'balanceOf', args: [account] },
                    { address: ytToken as Hex, abi: erc20ReadAbi, functionName: 'balanceOf', args: [account] },
                    { address: polToken as Hex, abi: erc20ReadAbi, functionName: 'balanceOf', args: [account] },
                  ]
                }),
                allowFailure: true,
              })) as Array<{ status: string; result?: unknown }>)
            : []
        const holdingsByVerse = new Map<string, NonNullable<ParticipationRow['holdings']>>()
        wired.forEach(({ id, index, totalNormalFunds, totalNormalClaimableYT, ytClaimed }, i) => {
          // The pro-rata base is the round-1 genesis leg (claim-center's userFund slot); a
          // failed ledger leg nulls it and skips the row
          const genesis = multicallLeg(ledgerResults[index * 4]) as [bigint, boolean, boolean] | null
          const holdings = participationHoldings({
            ptBalance: multicallLeg(balanceResults[i * 3]) as bigint | null,
            ytBalance: multicallLeg(balanceResults[i * 3 + 1]) as bigint | null,
            polBalance: multicallLeg(balanceResults[i * 3 + 2]) as bigint | null,
            userFund: genesis ? genesis[0] : null,
            totalNormalFunds,
            totalNormalClaimableYT,
            ytClaimed,
          })
          if (holdings) holdingsByVerse.set(id, holdings)
        })
        const next: ParticipationRow[] = []
        scoped.forEach(({ head }, index) => {
          // Grouping rides the on-chain stage (fallback: the head's subgraph stage when the
          // struct leg failed) — a verse the indexer shows as genesis can already be locked
          const stage = stageByVerse.get(head.id) ?? head.stage
          const verse: ParticipationRow['verse'] = { ...head, stage }
          // Settled rows show voucher holdings; a verse whose wiring or balances failed has
          // no row (null 不渲染) — never a genesis-style fallback row
          if (stage === 'locked' || stage === 'unlocked') {
            const holdings = holdingsByVerse.get(head.id)
            if (holdings) next.push({ verse, genesis: null, holdings })
            return
          }
          const genesis = multicallLeg(ledgerResults[index * 4]) as [bigint, boolean, boolean] | null
          const preorder = multicallLeg(ledgerResults[index * 4 + 1]) as [bigint, bigint, boolean] | null
          const leveragedDebt = multicallLeg(ledgerResults[index * 4 + 2]) as bigint | null
          const uAsset = uAssetByVerse[index]
          if (!genesis || !preorder || leveragedDebt == null || typeof uAsset !== 'string') return
          const decimals = uAssetDecimalsCache.get(uAsset)
          if (decimals == null) return
          const totals = participationTotals(genesis[0], preorder[0], leveragedDebt, decimals)
          if (!totals) return
          next.push({
            verse,
            // stakeRoute is not derivable on-chain (the ledger records uAsset regardless of the
            // pay route) — the stake badge stays a fixture-sample marker
            genesis: {
              total: totals.total,
              normal: totals.normal,
              leverage: totals.leverage,
              preorder: totals.preorder,
              stakeRoute: false,
            },
            holdings: null,
          })
        })
        next.sort((a, b) => a.verse.id.localeCompare(b.verse.id))
        if (!cancelled) {
          setLiveRows(next)
          publishLiveParticipations(next.length > 0)
        }
      } catch {
        // wholesale read failure → keep the list hidden (no fabricated rows)
        if (!cancelled) {
          setLiveRows(null)
          publishLiveParticipations(false)
        }
      }
    })()
    return () => {
      cancelled = true
    }
  }, [walletReady, center.address, center.chainId, providerReader, candidates, readNonce])

  const displayRows = !real ? rows : (liveRows ?? [])
  const rowsToRender = displayRows
  const claimableCount = rowsToRender.filter((row) => (row.holdings?.claimableYt ?? 0) > 0).length
  const visible = claimableOnly
    ? rowsToRender.filter((row) => (row.holdings?.claimableYt ?? 0) > 0)
    : rowsToRender

  const filterToggle = claimableCount > 0 && (
    <nav className="pf-participations__filter" aria-label={copy.filterClaimable}>
      <button
        type="button"
        aria-pressed={!claimableOnly}
        data-selected={!claimableOnly || undefined}
        onClick={() => setClaimableOnly(false)}
      >
        {copy.filterAll}
      </button>
      <button
        type="button"
        aria-pressed={claimableOnly}
        data-selected={claimableOnly || undefined}
        onClick={() => setClaimableOnly(true)}
      >
        {`${copy.filterClaimable} (${claimableCount})`}
      </button>
    </nav>
  )

  // An empty participation list renders nothing — no empty-state card
  if (rowsToRender.length === 0) return null

  return (
    <section className="pf-participations" id="pf-participations">
      <SectionHeading title={copy.title} description={copy.sub} aside={filterToggle} />
      <div className="pf-participations__groups">
        {GROUP_ORDER.map((stage) => {
          const group = visible.filter((row) => row.verse.stage === stage)
          if (group.length === 0) return null
          return (
            <div key={stage} className="pf-participations__group" data-stage={stage}>
              {/* Panelization: material/shadow follow the .pf-panel primitive; the stage line =
                  the panel's first child element */}
              <div className="pf-panel">
                <i className="pf-participations__stage-line" aria-hidden="true" />
                <header className="pf-participations__group-head">
                  <StageBadge stage={stage} locale={locale} />
                  <span data-numeric>{group.length}</span>
                </header>
                <ul className="pf-participations__list">
                  {group.map((row) => (
                    <ParticipationRow key={row.verse.id} locale={locale} row={row} />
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
