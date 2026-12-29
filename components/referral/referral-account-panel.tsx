'use client'

import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { formatUnits, zeroAddress, type Hex } from 'viem'

import type { ReferralHistoryPayload } from '@/lib/data/graph/referral-history'
import type { Locale } from '@/lib/data/site-data'
import { referralRegistryAbi } from '@/lib/web3/abis'
import { getActiveEip1193Provider, useActiveEip1193Provider } from '@/lib/web3/active-provider'
import { getBrowserReadClient } from '@/lib/web3/browser-rpc'
import { executionChainId, getClientChainConfig } from '@/lib/web3/chains'
import {
  formatBpsPercent,
  normalizeReferralTier,
  referralEpochOf,
  referralSplitBps,
  referralTierTerms,
  type ReferralTier,
} from '@/lib/web3/referral-math'
import { buildReferralUrl } from '@/lib/web3/referral-storage'
import {
  referralClaimRebateCall,
  referralSetDiscountBpsCall,
} from '@/lib/web3/session-actions'
import { Button } from '@/components/ui/button'
import { FieldError } from '@/components/ui/field'

import { CtaBusyLabel, ctaBusyProps } from '../global/action-dialogs'
import { getCopy } from '../global/copy'
import { usePageChain } from '../global/page-chain-provider'
import { formatAmount, formatHex } from '../global/signal-ui'
import { TokenIconMark, hasTokenIcon } from '../global/token-icons'
import { TxConfirmDialog, useTxConfirm, type ConfirmReview } from '../global/tx-confirm-dialog'
import { txErrorText } from '../global/tx-copy'
import { TxProgressDialog } from '../global/tx-progress-dialog'
import { TxSuccessDialog, type TxSuccessRow } from '../global/tx-success-dialog'
import { useAccountCenter } from '../global/use-account-center'
import { useEnsureExecutionChain } from '../global/use-execution-chain'
import { useTxCenter, type WriteSpec } from '../global/use-tx-center'
import { useTxSuccessGate } from '../global/use-tx-success'
import { FriendsPanel, TransactionsPanel } from './referral-history-panels'
import { ReferralHistory } from './referral-history-tabs'
import { ReferralLinkPanel } from './referral-link-panel'

type PendingCurrencyRow = {
  symbol: string
  currency: Hex
  amount: bigint
}

type RefereeBinding = {
  referrer: Hex
  firstTradeAt: number
  discountExpiresAt: number
}

type LiveReferralState = {
  chainId: number
  chainName: string
  registry: Hex
  abiVersion: string
  tier: ReferralTier
  storedDiscountBps: number
  effectiveActive: number
  pending: PendingCurrencyRow[]
  referee: RefereeBinding | null
  fetchedAt: number
}

type ActiveAction =
  | { kind: 'split'; discountBps: number; rebateBps: number }
  | { kind: 'claim'; symbol: string; amount: string }

const STEP_BPS = 50

/** `epochStart` is a deployment constant per chain — cache once non-zero to eliminate a round-trip. */
const epochStartCache = new Map<number, number>()

function tierPresets(tier: ReferralTier): number[] {
  const { discountFloorBps, maxDiscountBps } = referralTierTerms(tier)
  const mid = Math.round((discountFloorBps + maxDiscountBps) / 2 / STEP_BPS) * STEP_BPS
  const quarter = Math.round((discountFloorBps + mid) / 2 / STEP_BPS) * STEP_BPS
  const threeQuarter = Math.round((mid + maxDiscountBps) / 2 / STEP_BPS) * STEP_BPS
  return Array.from(new Set([discountFloorBps, quarter, mid, threeQuarter, maxDiscountBps])).sort(
    (a, b) => a - b,
  )
}

export function ReferralAccountPanel({ locale }: { locale: Locale }) {
  const center = useAccountCenter()
  if (center.source !== 'real' || !center.connected || !center.address) return null
  return <ReferralAccountLive locale={locale} address={center.address as Hex} />
}

function ReferralAccountLive({ locale, address }: { locale: Locale; address: Hex }) {
  const copy = getCopy(locale).referral
  const common = getCopy(locale).common
  const { pageChainId } = usePageChain()
  const ensureExecutionChain = useEnsureExecutionChain()
  const activeProvider = useActiveEip1193Provider()
  const tx = useTxCenter()
  const confirm = useTxConfirm(locale, tx)
  const { successOpen, setSuccessOpen, receipt } = useTxSuccessGate(tx)

  const [live, setLive] = useState<LiveReferralState | null>(null)
  const [probeFailed, setProbeFailed] = useState(false)
  const [draftDiscountBps, setDraftDiscountBps] = useState<number | null>(null)
  const [resolving, setResolving] = useState(false)
  const [resolveFailed, setResolveFailed] = useState(false)
  const [lastAction, setLastAction] = useState<ActiveAction | null>(null)
  const [history, setHistory] = useState<ReferralHistoryPayload | null>(null)
  const probeRef = useRef<(() => Promise<void>) | null>(null)

  const busy = resolving || confirm.preparing

  useEffect(() => {
    if (pageChainId == null) {
      setLive(null)
      setProbeFailed(false)
      setDraftDiscountBps(null)
      probeRef.current = null
      return
    }
    const chainId = executionChainId(pageChainId)
    const eoa = address
    const resolved = getClientChainConfig(chainId)
    if (resolved.status !== 'ok' || resolved.config.contracts.status !== 'deployed') {
      setLive(null)
      setProbeFailed(false)
      setDraftDiscountBps(null)
      probeRef.current = null
      return
    }
    const contracts = resolved.config.contracts.addresses
    const registry = contracts.MemeverseReferralRegistry as Hex | undefined
    const client = getBrowserReadClient(chainId)
    if (!registry || !client) {
      setLive(null)
      setProbeFailed(false)
      setDraftDiscountBps(null)
      probeRef.current = null
      return
    }
    const currencies = Object.entries(contracts)
      .filter(([name]) => name.startsWith('UAsset.'))
      .map(([name, address]) => ({
        symbol: name.slice('UAsset.'.length),
        currency: address as Hex,
      }))
    let cancelled = false

    const read = async () => {
      try {
        const readNowMs = Date.now()
        const readNowSec = Math.floor(readNowMs / 1000)
        const cachedEpochStart = epochStartCache.get(chainId)
        const warmEpoch =
          cachedEpochStart != null ? referralEpochOf(cachedEpochStart, readNowSec) : null

        // Round 1: core account state + referee binding + pending rebates (+ activeCount when
        // epochStart is already cached, collapsing warm/post-tx refreshes to a single Multicall3).
        const [tierRaw, settingRaw, epochStartRaw, bindingRaw, discountExpRaw, ...tailRaw] =
          await Promise.all([
            client.readContract({
              address: registry,
              abi: referralRegistryAbi,
              functionName: 'referrerTier',
              args: [eoa],
            }),
            client.readContract({
              address: registry,
              abi: referralRegistryAbi,
              functionName: 'referralSettings',
              args: [eoa],
            }),
            cachedEpochStart != null
              ? Promise.resolve(BigInt(cachedEpochStart))
              : client.readContract({
                  address: registry,
                  abi: referralRegistryAbi,
                  functionName: 'epochStart',
                }),
            client
              .readContract({
                address: registry,
                abi: referralRegistryAbi,
                functionName: 'bindingOf',
                args: [eoa],
              })
              .catch(() => null),
            client
              .readContract({
                address: registry,
                abi: referralRegistryAbi,
                functionName: 'discountExpiresAt',
                args: [eoa],
              })
              .catch(() => null),
            ...currencies.map(({ currency }) =>
              client.readContract({
                address: registry,
                abi: referralRegistryAbi,
                functionName: 'pendingRebate',
                args: [eoa, currency],
              }),
            ),
            ...(warmEpoch != null
              ? [
                  client.readContract({
                    address: registry,
                    abi: referralRegistryAbi,
                    functionName: 'activeCount',
                    args: [eoa, BigInt(warmEpoch)],
                  }),
                  ...(warmEpoch > 0
                    ? [
                        client.readContract({
                          address: registry,
                          abi: referralRegistryAbi,
                          functionName: 'activeCount',
                          args: [eoa, BigInt(warmEpoch - 1)],
                        }),
                      ]
                    : []),
                ]
              : []),
          ])

        const pendingRaw = tailRaw.slice(0, currencies.length)
        const warmCounts = tailRaw.slice(currencies.length)
        const tier = normalizeReferralTier(tierRaw as number | bigint)
        const storedDiscountBps = Number(settingRaw as number | bigint)
        const epochStartSec = Number(epochStartRaw as bigint)
        if (epochStartSec > 0) epochStartCache.set(chainId, epochStartSec)

        let effectiveActive = 0
        if (warmEpoch != null) {
          const curCount = Number(warmCounts[0] as number | bigint)
          const prevCount = warmEpoch > 0 ? Number(warmCounts[1] as number | bigint) : 0
          effectiveActive = Math.max(curCount, prevCount)
        } else if (epochStartSec > 0) {
          const curEpoch = referralEpochOf(epochStartSec, readNowSec)
          const epochReads = [
            client.readContract({
              address: registry,
              abi: referralRegistryAbi,
              functionName: 'activeCount',
              args: [eoa, BigInt(curEpoch)],
            }),
          ]
          if (curEpoch > 0) {
            epochReads.push(
              client.readContract({
                address: registry,
                abi: referralRegistryAbi,
                functionName: 'activeCount',
                args: [eoa, BigInt(curEpoch - 1)],
              }),
            )
          }
          const counts = await Promise.all(epochReads)
          const curCount = Number(counts[0] as number | bigint)
          const prevCount = curEpoch > 0 ? Number(counts[1] as number | bigint) : 0
          effectiveActive = Math.max(curCount, prevCount)
        }

        let referee: RefereeBinding | null = null
        if (bindingRaw != null) {
          const raw = bindingRaw as
            | readonly [Hex, bigint | number, bigint | number]
            | { referrer: Hex; firstTradeAt: bigint | number }
          const boundReferrer = Array.isArray(raw) ? raw[0] : (raw as { referrer: Hex }).referrer
          const firstTradeAt = Number(
            Array.isArray(raw) ? raw[2] : (raw as { firstTradeAt: bigint | number }).firstTradeAt,
          )
          if (boundReferrer && boundReferrer.toLowerCase() !== zeroAddress) {
            referee = {
              referrer: boundReferrer,
              firstTradeAt,
              discountExpiresAt: discountExpRaw != null ? Number(discountExpRaw as bigint) : 0,
            }
          }
        }
        if (cancelled) return
        const split = referralSplitBps(tier, storedDiscountBps)
        setLive({
          chainId,
          chainName: resolved.config.viemChain.name,
          registry,
          abiVersion:
            resolved.config.contracts.status === 'deployed'
              ? resolved.config.contracts.abiVersion
              : 'v1-rc8',
          tier,
          storedDiscountBps,
          effectiveActive,
          pending: currencies.map(({ symbol, currency }, i) => ({
            symbol,
            currency,
            amount: pendingRaw[i] as bigint,
          })),
          referee,
          fetchedAt: readNowMs,
        })
        setDraftDiscountBps(split.discountBps)
        setProbeFailed(false)
      } catch {
        if (!cancelled) setProbeFailed(true)
      }
    }

    probeRef.current = read
    setLive(null)
    setProbeFailed(false)
    setDraftDiscountBps(null)
    void read()
    return () => {
      cancelled = true
      probeRef.current = null
    }
  }, [address, pageChainId, activeProvider])

  const liveChainId = live?.chainId ?? null
  useEffect(() => {
    if (liveChainId == null || typeof fetch !== 'function') {
      setHistory(null)
      return
    }
    const controller = new AbortController()
    let cancelled = false
    void (async () => {
      try {
        const res = await fetch(
          `/api/referral-history?address=${encodeURIComponent(address)}&chain=${liveChainId}`,
          { signal: controller.signal },
        )
        if (!res.ok) {
          if (!cancelled) setHistory(null)
          return
        }
        const data = (await res.json()) as ReferralHistoryPayload
        if (!cancelled) setHistory(data)
      } catch {
        if (!cancelled) setHistory(null)
      }
    })()
    return () => {
      cancelled = true
      controller.abort()
    }
  }, [address, liveChainId])

  const currentSplit = useMemo(
    () => (live ? referralSplitBps(live.tier, live.storedDiscountBps) : null),
    [live],
  )
  const draftSplit = useMemo(
    () =>
      live
        ? referralSplitBps(live.tier, draftDiscountBps ?? currentSplit?.discountBps ?? 0)
        : null,
    [live, draftDiscountBps, currentSplit],
  )

  if (!live) {
    if (!probeFailed) return null
    return (
      <section className="pf-panel ref-stats ref-account-degrade" aria-label={copy.statsLabel}>
        <div className="pf-panel__body ref-account-degrade__body">
          <FieldError>{copy.probeFailed}</FieldError>
          <Button variant="ghost" size="xs" onClick={() => void probeRef.current?.()}>
            {copy.probeRetry}
          </Button>
        </div>
      </section>
    )
  }

  const terms = referralTierTerms(live.tier)
  const presets = tierPresets(live.tier)
  const claimableRows = live.pending.filter((row) => row.amount > 0n)
  const splitChanged =
    draftSplit != null && currentSplit != null && draftSplit.discountBps !== currentSplit.discountBps
  const remainingToNext =
    terms.nextTierMinActive != null
      ? Math.max(0, terms.nextTierMinActive - live.effectiveActive)
      : null

  async function submitDirect(
    fnName: 'setReferrerDiscountBps' | 'claimRebate',
    call: { target: Hex; callData: Hex },
    inputsLabel: string,
    action: ActiveAction,
  ) {
    if (!live || resolving) return
    const provider = activeProvider ?? getActiveEip1193Provider()
    if (!provider) {
      setResolveFailed(true)
      return
    }
    setResolving(true)
    setResolveFailed(false)
    try {
      if (!(await ensureExecutionChain(live.chainId))) {
        setResolveFailed(true)
        return
      }
      setLastAction(action)
      const eoa = address
      const spec: WriteSpec = {
        review: {
          chainId: live.chainId,
          account: eoa,
          targetContract: live.registry,
          functionName: fnName,
          inputs: inputsLabel,
          minOutput: '—',
          fee: '—',
          gasPayer: eoa,
          authorizationChange: '—',
          estimatedGas: '—',
          nativeBalance: '—',
        },
        expectedChainId: live.chainId,
        batchCallData: call.callData,
        direct: { to: call.target, data: call.callData },
        quoteId: `referral:${fnName}:${Date.now()}`,
        minOutput: '—',
        slippageBps: 0,
        deadline: Math.floor(Date.now() / 1000) + 3600,
        manifestVersion: live.abiVersion,
        crossChain: false,
      }
      await confirm.request(spec, {
        onOutcome: (outcome) => {
          if (outcome === 'confirmed') {
            void probeRef.current?.()
          }
        },
      })
    } catch {
      setResolveFailed(true)
    } finally {
      setResolving(false)
    }
  }

  function handleSaveSplit() {
    if (!live || !draftSplit || !splitChanged || busy) return
    const call = referralSetDiscountBpsCall(live.registry, draftSplit.discountBps)
    void submitDirect(
      'setReferrerDiscountBps',
      call,
      `${formatBpsPercent(draftSplit.discountBps)}`,
      {
        kind: 'split',
        discountBps: draftSplit.discountBps,
        rebateBps: draftSplit.rebateBps,
      },
    )
  }

  function handleClaim(row: PendingCurrencyRow) {
    if (!live || busy) return
    const eoa = address
    const call = referralClaimRebateCall(live.registry, row.currency, eoa)
    const displayAmt = formatAmount(Number(formatUnits(row.amount, 18)), locale)
    void submitDirect('claimRebate', call, `${displayAmt} ${row.symbol}`, {
      kind: 'claim',
      symbol: row.symbol,
      amount: displayAmt,
    })
  }

  const confirmReview: ConfirmReview =
    lastAction?.kind === 'claim'
      ? {
          kind: 'ledger',
          legs: [{ symbol: lastAction.symbol, amount: lastAction.amount }],
        }
      : {
          kind: 'ledger',
          legs:
            lastAction?.kind === 'split'
              ? [
                  {
                    symbol: copy.splitConfigFriend,
                    amount: formatBpsPercent(lastAction.discountBps),
                  },
                  {
                    symbol: copy.splitConfigYou,
                    amount: formatBpsPercent(lastAction.rebateBps),
                  },
                ]
              : [],
        }

  const successRows: TxSuccessRow[] =
    lastAction?.kind === 'claim'
      ? [{ label: common.txReceived, value: lastAction.amount, symbol: lastAction.symbol }]
      : lastAction?.kind === 'split'
        ? [
            { label: copy.splitConfigYou, value: formatBpsPercent(lastAction.rebateBps) },
            { label: copy.splitConfigFriend, value: formatBpsPercent(lastAction.discountBps) },
          ]
        : []

  const draftLp = draftSplit ? draftSplit.lpBps / 100 : 65
  const draftTreasury = draftSplit ? draftSplit.treasuryBps / 100 : 30
  const draftYou = draftSplit ? draftSplit.rebateBps / 100 : 5
  const draftFriend = draftSplit ? draftSplit.discountBps / 100 : 0
  const draftSplitAria = `${copy.split.lp} ${draftLp}% · ${copy.split.protocol} ${draftTreasury}% · ${copy.split.you} ${formatBpsPercent(draftSplit?.rebateBps ?? 500)} · ${copy.split.friend} ${formatBpsPercent(draftSplit?.discountBps ?? 0)}`
  const sliderSpan = Math.max(1, terms.maxDiscountBps - terms.discountFloorBps)
  const sliderValue = draftSplit?.discountBps ?? terms.discountFloorBps
  const sliderPct = Math.min(
    100,
    Math.max(0, ((sliderValue - terms.discountFloorBps) / sliderSpan) * 100),
  )
  const inviteUrl =
    typeof window !== 'undefined' && window.location.origin
      ? buildReferralUrl(`${window.location.origin}/`, address)
      : ''
  const nowSec = Math.floor(live.fetchedAt / 1000)
  const refereeStatusText = live.referee
    ? live.referee.firstTradeAt === 0
      ? copy.refereePendingFirstSwap
      : live.referee.discountExpiresAt > nowSec
        ? copy.refereeDiscountActive.replace(
            '{d}',
            String(Math.max(1, Math.ceil((live.referee.discountExpiresAt - nowSec) / 86_400))),
          )
        : copy.refereeDiscountExpired
    : null
  const hasLiveHistory =
    history != null && (history.transactions.length > 0 || history.friends.length > 0)
  const savedFees = history?.savedFees ?? null
  const savedFeesText =
    savedFees == null
      ? null
      : savedFees.length > 0
        ? savedFees.map((item) => `${formatAmount(item.amount, locale)} ${item.symbol}`).join(' · ')
        : '0'
  const showRefereeStrip = live.referee != null || (savedFees != null && savedFees.length > 0)

  return (
    <>
      {inviteUrl ? <ReferralLinkPanel locale={locale} url={inviteUrl} /> : null}

      <section className="pf-panel ref-stats" aria-labelledby="ref-account-title">
        <header className="pf-panel__bar">
          <h2 className="ref-nameplate" id="ref-account-title">
            {copy.accountTitle}
          </h2>
          <span>{live.chainName}</span>
        </header>
        <div className="pf-panel__body ref-stats__grid" data-numeric>
          <div>
            <span className="ref-stats__label">{copy.stats.tier}</span>
            <strong className="ref-stats__value">
              {copy.tierLabel.replace('{n}', String(live.tier))}
            </strong>
          </div>
          <div>
            <span className="ref-stats__label">{copy.stats.active}</span>
            <strong className="ref-stats__value">{live.effectiveActive}</strong>
            <span className="ref-stats__sub">
              {remainingToNext != null && terms.nextTierMinActive != null
                ? copy.activeGoal
                    .replace('{n}', String(remainingToNext))
                    .replace('{tier}', String(live.tier + 1))
                : copy.maxTierReached}
            </span>
          </div>
          <div>
            <span className="ref-stats__label">{copy.stats.yourRebate}</span>
            <strong className="ref-stats__value">
              {formatBpsPercent(currentSplit?.rebateBps ?? 0)}
            </strong>
          </div>
          <div>
            <span className="ref-stats__label">{copy.stats.friendDiscount}</span>
            <strong className="ref-stats__value">
              {formatBpsPercent(currentSplit?.discountBps ?? 0)}
            </strong>
          </div>
        </div>
        {showRefereeStrip ? (
          <div className="ref-referee-strip">
            {live.referee ? (
              <>
                <span className="ref-referee-strip__label">{copy.refereeBoundLabel}</span>
                <strong className="ref-tx__mono" data-numeric>
                  {formatHex(live.referee.referrer)}
                </strong>
              </>
            ) : null}
            {refereeStatusText ? (
              <span className="ref-referee-strip__status">{refereeStatusText}</span>
            ) : null}
            {savedFeesText != null ? (
              <span className="ref-referee-strip__saved">
                <span className="ref-referee-strip__label">{copy.refereeSavedLabel}</span>{' '}
                <strong data-numeric>{savedFeesText}</strong>
              </span>
            ) : null}
          </div>
        ) : null}
      </section>

      <section className="pf-panel ref-split-config" aria-labelledby="ref-split-config-title">
        <header className="pf-panel__bar">
          <h2 className="ref-nameplate" id="ref-split-config-title">
            {copy.splitConfigTitle}
          </h2>
          <span>
            {copy.splitConfigRange
              .replace('{tier}', String(live.tier))
              .replace('{total}', formatBpsPercent(terms.carveBps))}
          </span>
        </header>
        <div className="pf-panel__body ref-split-config__body">
          <div className="ref-split-slider">
            <div className="ref-split-slider__head">
              <span className="ref-split-slider__friend">
                {copy.splitConfigFriend}{' '}
                <strong data-numeric>{formatBpsPercent(draftSplit?.discountBps ?? 0)}</strong>
              </span>
              <span className="ref-split-slider__you">
                {copy.splitConfigYou}{' '}
                <strong data-numeric>{formatBpsPercent(draftSplit?.rebateBps ?? 0)}</strong>
              </span>
            </div>
            <input
              type="range"
              className="ref-split-slider__input"
              min={terms.discountFloorBps}
              max={terms.maxDiscountBps}
              step={10}
              value={sliderValue}
              disabled={busy}
              aria-label={copy.splitSliderLabel}
              aria-valuetext={`${copy.splitConfigFriend} ${formatBpsPercent(sliderValue)}, ${copy.splitConfigYou} ${formatBpsPercent(draftSplit?.rebateBps ?? 0)}`}
              style={{ '--split-pct': `${sliderPct}%` } as CSSProperties}
              onChange={(event) => setDraftDiscountBps(Number(event.target.value))}
            />
            <div className="ref-split-slider__bounds" data-numeric>
              <span>{formatBpsPercent(terms.discountFloorBps)}</span>
              <span>{formatBpsPercent(terms.maxDiscountBps)}</span>
            </div>
          </div>

          <div className="ref-split-config__row">
            <div className="ref-split-config__presets" role="group" aria-label={copy.splitConfigFriend}>
              <Button
                variant="outline"
                size="xs"
                aria-label={copy.splitConfigStepDown}
                disabled={busy || (draftSplit?.discountBps ?? 0) <= terms.discountFloorBps}
                onClick={() => {
                  if (!draftSplit) return
                  setDraftDiscountBps(Math.max(terms.discountFloorBps, draftSplit.discountBps - STEP_BPS))
                }}
              >
                −
              </Button>
              {presets.map((bps) => {
                const selected = draftSplit?.discountBps === bps
                return (
                  <Button
                    key={bps}
                    variant={selected ? 'secondary' : 'outline'}
                    size="xs"
                    aria-pressed={selected}
                    disabled={busy}
                    onClick={() => setDraftDiscountBps(bps)}
                  >
                    {formatBpsPercent(bps)}
                  </Button>
                )
              })}
              <Button
                variant="outline"
                size="xs"
                aria-label={copy.splitConfigStepUp}
                disabled={busy || (draftSplit?.discountBps ?? 0) >= terms.maxDiscountBps}
                onClick={() => {
                  if (!draftSplit) return
                  setDraftDiscountBps(Math.min(terms.maxDiscountBps, draftSplit.discountBps + STEP_BPS))
                }}
              >
                +
              </Button>
            </div>
            <Button
              variant="outline"
              size="sm"
              {...ctaBusyProps(busy && lastAction?.kind === 'split')}
              disabled={!splitChanged || busy || tx.running || confirm.open}
              onClick={handleSaveSplit}
            >
              {busy && lastAction?.kind === 'split' ? (
                <CtaBusyLabel locale={locale} action={copy.splitConfigSave} />
              ) : (
                copy.splitConfigSave
              )}
            </Button>
          </div>

          <div className="ref-split">
            <div className="ref-split__bar" role="img" aria-label={draftSplitAria}>
              <span className="ref-split__seg ref-split__seg--lp" style={{ flexGrow: draftLp }} />
              <span
                className="ref-split__seg ref-split__seg--protocol"
                style={{ flexGrow: draftTreasury }}
              />
              {draftYou > 0 ? (
                <span className="ref-split__seg ref-split__seg--you" style={{ flexGrow: draftYou }} />
              ) : null}
              {draftFriend > 0 ? (
                <span
                  className="ref-split__seg ref-split__seg--friend"
                  style={{ flexGrow: draftFriend }}
                />
              ) : null}
            </div>
            <p className="ref-split__legend">
              <span>
                <i className="ref-split__dot ref-split__dot--lp" aria-hidden="true" />
                {copy.split.lp} <span data-numeric>{draftLp}%</span>
              </span>
              <span>
                <i className="ref-split__dot ref-split__dot--protocol" aria-hidden="true" />
                {copy.split.protocol} <span data-numeric>{draftTreasury}%</span>
              </span>
              <span>
                <i className="ref-split__dot ref-split__dot--you" aria-hidden="true" />
                {copy.split.you}{' '}
                <span data-numeric>{formatBpsPercent(draftSplit?.rebateBps ?? 0)}</span>
              </span>
              <span>
                <i className="ref-split__dot ref-split__dot--friend" aria-hidden="true" />
                {copy.split.friend}{' '}
                <span data-numeric>{formatBpsPercent(draftSplit?.discountBps ?? 0)}</span>
              </span>
            </p>
          </div>

          <p className="ref-split-config__note">{copy.splitConfigNote}</p>
          {tx.context.errorKind ? (
            <p role="alert" className="ref-split-config__error">
              <strong>{txErrorText(locale, tx.context.errorKind)}</strong>
            </p>
          ) : null}
          {resolveFailed ? <FieldError>{common.degrade.errorBody}</FieldError> : null}
        </div>
      </section>

      {claimableRows.length > 0 ? (
        <section className="pf-panel ref-pending" aria-labelledby="ref-live-pending-title">
          <header className="pf-panel__bar">
            <h2 className="ref-nameplate" id="ref-live-pending-title">
              {copy.pendingTitle}
            </h2>
            <span>{live.chainName}</span>
          </header>
          <div className="pf-panel__body">
            {claimableRows.map((row) => {
              const displayAmt = formatAmount(Number(formatUnits(row.amount, 18)), locale)
              const claimingThis =
                busy && lastAction?.kind === 'claim' && lastAction.symbol === row.symbol
              return (
                <div className="pf-claim-row" key={`${live.chainId}-${row.currency}`}>
                  {hasTokenIcon(row.symbol) ? (
                    <TokenIconMark symbol={row.symbol} size={28} aria-hidden="true" />
                  ) : (
                    <span className="token-select__badge" aria-hidden="true">
                      {row.symbol.slice(0, 2)}
                    </span>
                  )}
                  <div className="pf-claim-row__id">
                    <strong>{row.symbol}</strong>
                    <span>{live.chainName}</span>
                  </div>
                  <div className="pf-claim-row__amount">
                    <strong data-numeric>
                      {displayAmt} {row.symbol}
                    </strong>
                  </div>
                  <div className="pf-claim-row__actions">
                    <Button
                      variant="outline"
                      size="sm"
                      {...ctaBusyProps(claimingThis)}
                      disabled={busy || tx.running || confirm.open}
                      onClick={() => handleClaim(row)}
                    >
                      {claimingThis ? (
                        <CtaBusyLabel locale={locale} action={copy.claim} />
                      ) : (
                        copy.claim
                      )}
                    </Button>
                  </div>
                </div>
              )
            })}
          </div>
        </section>
      ) : null}

      {hasLiveHistory && history ? (
        <ReferralHistory locale={locale} friendsCount={history.friendsCount}>
          {{
            transactions: (
              <TransactionsPanel locale={locale} referral={history} now={live.fetchedAt} />
            ),
            friends: <FriendsPanel locale={locale} referral={history} />,
          }}
        </ReferralHistory>
      ) : null}

      <TxConfirmDialog
        locale={locale}
        confirm={confirm}
        title={lastAction?.kind === 'claim' ? copy.claim : copy.splitConfigSave}
        confirmLabel={lastAction?.kind === 'claim' ? copy.claim : copy.splitConfigSave}
        review={confirmReview}
      />
      <TxProgressDialog
        locale={locale}
        title={lastAction?.kind === 'claim' ? copy.claim : copy.splitConfigSave}
        state={tx.display}
        txHash={tx.context.txHash}
        txChainId={tx.context.chainId}
        errorKind={tx.context.errorKind}
        submitted={tx.context.submitted}
        open={tx.active && !successOpen}
        onDismiss={tx.reset}
      />
      <TxSuccessDialog
        locale={locale}
        title={lastAction?.kind === 'claim' ? copy.claimDone : copy.splitConfigSaved}
        lead={lastAction?.kind === 'claim' ? copy.claimDoneLead : copy.splitConfigSavedLead}
        accent={lastAction?.kind === 'claim' ? copy.claimDoneAccent : copy.splitConfigSavedAccent}
        rows={successRows}
        txHash={receipt?.hash}
        txChainId={receipt?.chainId}
        receiptLogs={receipt?.logs ?? null}
        open={successOpen}
        onOpenChange={(next) => {
          setSuccessOpen(next)
          if (!next) confirm.reset()
        }}
      />
    </>
  )
}
