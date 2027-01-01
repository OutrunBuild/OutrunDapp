'use client'

/**
 * DAO account-leg probe + cycle-reward write surface.
 *
 * The governance snapshot is account-independent (RPC + subgraph). The viewer's own vote
 * counts and claimable rewards are explicit-address views on the incentivizer:
 * `getUserVotesCount(user, cycleId)` and `getClaimableReward(user)` (asset-denominated votes,
 * previous cycle only — governance-yield-details §8/§8.1). They ride the browser read channel
 * per account/cycle scope, refresh on focus and on the verse write signal, and degrade each
 * slot to null ('--') instead of fabricating a zero.
 *
 * `claimReward()` has no arguments and pays msg.sender only (no receiver override), so it is a
 * §29 direct write through the shared confirmation/progress/success dialogs — same family as
 * FinalizeCycleButton. The contract reverts `NoRewardsToClaim` when the caller has no votes in
 * the immediately previous cycle; a failed read leaves the button enabled so the chain decides
 * (data unavailability never disables an action).
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { Info } from 'lucide-react'
import { isAddress, type Hex } from 'viem'

import type { GovernanceAsset, Locale } from '@/lib/data/site-data'
import { incentivizerAbi } from '@/lib/web3/abis'
import { getClientChainConfig, executionChainId } from '@/lib/web3/chains'
import { getActiveEip1193Provider, useActiveEip1193Provider } from '@/lib/web3/active-provider'
import { claimRewardCall } from '@/lib/web3/session-actions'

import { Button } from '@/components/ui/button'
import { FieldError } from '@/components/ui/field'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

import { CtaBusyLabel, ctaBusyProps } from '../global/action-dialogs'
import { getCopy } from '../global/copy'
import { useAccountCenter } from '../global/use-account-center'
import { useEnsureExecutionChain } from '../global/use-execution-chain'
import { useTxCenter, type WriteSpec } from '../global/use-tx-center'
import {
  TxConfirmDialog,
  useTxConfirm,
  type ConfirmReview,
} from '../global/tx-confirm-dialog'
import { TxProgressDialog } from '../global/tx-progress-dialog'
import { TxSuccessDialog } from '../global/tx-success-dialog'
import { useTxSuccessGate } from '../global/use-tx-success'
import { useBrowserReader } from '../global/wallet-provider-reader'
import { useVerseWriteNonce } from '../global/verse-write-signal'
import { formatAmount, formatDay } from '../global/signal-ui'
import { DaoDots, DaoFundDialog } from './dao-fund-dialog'
import { useFocusRefresh } from './verse-safe-b-focus-refresh'

/** Votes are `asset-denominated` shares — 18 decimals on the vault share token. */
const VOTE_DECIMALS = 1e18

type DaoAccountLive = {
  currentVotes: number | null
  lastVotes: number | null
  claimableAmounts: bigint[] | null
}

type DaoAccountValue = {
  locale: Locale
  verseId: string
  governanceChain: number
  incentivizerAddress: string | null
  /** null until the scoped browser read lands (or when no wallet is connected) */
  live: DaoAccountLive | null
  estimateUsd: number | null
  claimableUsd: number | null
  /** Per-token share of the previous cycle reward pool (claimable dialog breakdown) */
  claimableAssets: GovernanceAsset[] | null
  claimWindowNote: string
  hasClaimable: boolean
  claimableKnown: boolean
  refresh: () => void
}

const DaoAccountContext = createContext<DaoAccountValue | null>(null)

function useDaoAccount(): DaoAccountValue {
  const value = useContext(DaoAccountContext)
  if (value === null) throw new Error('outrun: DAO account slots require DaoAccountProvider')
  return value
}

function tupleArray(value: unknown): readonly unknown[] {
  if (Array.isArray(value)) return value
  if (value !== null && typeof value === 'object') return Object.values(value as Record<string, unknown>)
  return []
}

function bigOrNull(value: unknown): bigint | null {
  if (value == null) return null
  try {
    return BigInt(String(value))
  } catch {
    return null
  }
}

export function DaoAccountProvider({
  locale,
  verseId,
  governanceChain,
  incentivizerAddress,
  currentCycleId,
  cycleEndsAt,
  currentTotalVotes,
  lastTotalVotes,
  remainingRewardsUsd,
  lastCycleRewardAssets,
  currentCycleRewardPoolUsd,
  children,
}: {
  locale: Locale
  verseId: string
  governanceChain: number
  incentivizerAddress: string | null
  currentCycleId: string
  cycleEndsAt: string | null
  currentTotalVotes: number | null
  lastTotalVotes: number | null
  remainingRewardsUsd: number | null
  lastCycleRewardAssets: GovernanceAsset[] | null
  currentCycleRewardPoolUsd: number | null
  children: ReactNode
}) {
  const center = useAccountCenter()
  const real = center.source === 'real'
  const incentivizer =
    incentivizerAddress != null && isAddress(incentivizerAddress)
      ? (incentivizerAddress as Hex)
      : null
  const readerChain = executionChainId(governanceChain)
  const eligible = real && center.connected && center.address != null && incentivizer != null
  const providerReader = useBrowserReader(eligible ? readerChain : null)
  const scope =
    eligible && providerReader != null
      ? JSON.stringify([center.address, readerChain, verseId, incentivizer, currentCycleId])
      : null
  const [result, setResult] = useState<{ scope: string; live: DaoAccountLive } | null>(null)
  const current = result?.scope === scope ? result : null
  const live = current?.live ?? null
  const [readNonce, setReadNonce] = useState(0)
  const writeNonce = useVerseWriteNonce()
  const refresh = useCallback(() => setReadNonce((nonce) => nonce + 1), [])
  useFocusRefresh(refresh)

  useEffect(() => {
    setResult(null)
  }, [scope])

  useEffect(() => {
    if (scope == null || providerReader == null) return
    let cancelled = false
    const readPromise = (async (): Promise<DaoAccountLive> => {
      try {
        const account = center.address as Hex
        const inc = incentivizer as Hex
        const cycleId = BigInt(currentCycleId)
        const hasPrevious = cycleId > 0n
        // Explicit account args → safe inside multicall (no msg.sender-scoped leg).
        const contracts = [
          {
            address: inc,
            abi: incentivizerAbi,
            functionName: 'getUserVotesCount',
            args: [account, cycleId],
          },
          ...(hasPrevious
            ? [
                {
                  address: inc,
                  abi: incentivizerAbi,
                  functionName: 'getUserVotesCount',
                  args: [account, cycleId - 1n],
                },
              ]
            : []),
          {
            address: inc,
            abi: incentivizerAbi,
            functionName: 'getClaimableReward',
            args: [account],
          },
        ]
        const results = (await providerReader.client.multicall({
          contracts: contracts as never,
          allowFailure: true,
        })) as Array<{ status: 'success' | 'failure'; result: unknown } | null>
        const valueAt = (index: number) =>
          results[index]?.status === 'success' ? results[index]!.result : null
        const currentRaw = bigOrNull(valueAt(0))
        const previousRaw = hasPrevious ? bigOrNull(valueAt(1)) : 0n
        const claimableTuple = tupleArray(valueAt(hasPrevious ? 2 : 1))
        const amountsRaw = Array.isArray(claimableTuple[1])
          ? (claimableTuple[1] as unknown[]).map(bigOrNull)
          : null
        const amounts =
          amountsRaw != null && amountsRaw.every((amount): amount is bigint => amount != null)
            ? amountsRaw
            : null
        return {
          currentVotes: currentRaw != null ? Number(currentRaw) / VOTE_DECIMALS : null,
          lastVotes: previousRaw != null ? Number(previousRaw) / VOTE_DECIMALS : null,
          claimableAmounts: amounts,
        }
      } catch {
        return {
          currentVotes: null,
          lastVotes: null,
          claimableAmounts: null,
        }
      }
    })()
    let deadlineTimer: ReturnType<typeof setTimeout> | undefined
    const deadline = new Promise<DaoAccountLive>((resolve) => {
      deadlineTimer = setTimeout(
        () =>
          resolve({
            currentVotes: null,
            lastVotes: null,
            claimableAmounts: null,
          }),
        20_000,
      )
    })
    void Promise.race([readPromise, deadline]).then((value) => {
      clearTimeout(deadlineTimer)
      if (!cancelled) setResult({ scope, live: value })
    })
    return () => {
      cancelled = true
      if (deadlineTimer != null) clearTimeout(deadlineTimer)
    }
  }, [scope, providerReader, readNonce, writeNonce, center.address, incentivizer, currentCycleId])

  const claimWindowNote = useMemo(() => {
    const desk = getCopy(locale).verseDesk
    const deadlineMs = cycleEndsAt != null ? Date.parse(cycleEndsAt) : NaN
    return Number.isFinite(deadlineMs) && cycleEndsAt != null
      ? desk.claimWindowNoteDated.replace('{date}', formatDay(cycleEndsAt, locale))
      : desk.claimWindowNote
  }, [locale, cycleEndsAt])

  const value = useMemo<DaoAccountValue>(() => {
    const currentVotes = live?.currentVotes ?? null
    const lastVotes = live?.lastVotes ?? null
    const share =
      lastVotes != null && lastTotalVotes != null && lastTotalVotes > 0
        ? lastVotes / lastTotalVotes
        : null
    const estimateUsd =
      currentVotes != null && currentCycleRewardPoolUsd != null
        ? currentTotalVotes != null && currentTotalVotes > 0
          ? currentCycleRewardPoolUsd * (currentVotes / currentTotalVotes)
          : currentVotes === 0
            ? 0
            : null
        : null
    const claimableAssets =
      share != null &&
      share > 0 &&
      lastCycleRewardAssets != null &&
      lastCycleRewardAssets.length > 0
        ? lastCycleRewardAssets.map((asset) => ({
            ...asset,
            amount: asset.amount * share,
            usdValue: asset.usdValue * share,
          }))
        : null
    const claimableUsd =
      claimableAssets != null
        ? claimableAssets.reduce((sum, asset) => sum + asset.usdValue, 0)
        : share != null && remainingRewardsUsd != null
          ? remainingRewardsUsd * share
          : null
    const claimableAmounts = live?.claimableAmounts ?? null
    const claimableKnown = claimableAmounts != null
    const hasClaimable = claimableAmounts != null && claimableAmounts.some((amount) => amount > 0n)
    return {
      locale,
      verseId,
      governanceChain,
      incentivizerAddress,
      live,
      estimateUsd,
      claimableUsd,
      claimableAssets,
      claimWindowNote,
      hasClaimable,
      claimableKnown,
      refresh,
    }
  }, [
    locale,
    verseId,
    governanceChain,
    incentivizerAddress,
    live,
    currentCycleRewardPoolUsd,
    currentTotalVotes,
    remainingRewardsUsd,
    lastCycleRewardAssets,
    lastTotalVotes,
    claimWindowNote,
    refresh,
  ])

  return <DaoAccountContext.Provider value={value}>{children}</DaoAccountContext.Provider>
}

/** Current-cycle or previous-cycle personal votes chip value. */
export function DaoYourVotesSlot({ cycle }: { cycle: 'current' | 'last' }) {
  const ctx = useDaoAccount()
  const copy = getCopy(ctx.locale).verseDesk
  const value = cycle === 'current' ? (ctx.live?.currentVotes ?? null) : (ctx.live?.lastVotes ?? null)
  return (
    <div>
      <dt>{copy.cycleYourVotes}</dt>
      <dd>
        {value != null ? formatAmount(value, ctx.locale) : '--'}{' '}
        <span className="stat-unit">{copy.votesUnit}</span>
      </dd>
    </div>
  )
}

/** Current-cycle personal claimable estimate banner: pool × personal votes / total votes. */
export function DaoEstClaimableBanner() {
  const ctx = useDaoAccount()
  const copy = getCopy(ctx.locale).verseDesk
  return (
    <div className="cycle-card__banner" data-numeric>
      <span>{copy.estClaimable}</span>
      <strong>{ctx.estimateUsd != null ? `~$${formatAmount(ctx.estimateUsd, ctx.locale)}` : '--'}</strong>
    </div>
  )
}

/** Previous-cycle claimable chip + Claim Rewards direct write (§29 family, mirrors
 *  FinalizeCycleButton: chain alignment, shared confirm/progress/success dialogs). */
export function DaoClaimRewardSlot() {
  const ctx = useDaoAccount()
  const copy = getCopy(ctx.locale)
  const desk = copy.verseDesk
  const common = copy.common
  const center = useAccountCenter()
  const { connected, connectAction: toggle } = center
  const tx = useTxCenter()
  const confirm = useTxConfirm(ctx.locale, tx)
  const { successOpen, setSuccessOpen, receipt } = useTxSuccessGate(tx)
  const activeProvider = useActiveEip1193Provider()
  const ensureExecutionChain = useEnsureExecutionChain()
  const [resolving, setResolving] = useState(false)
  const [resolveFailed, setResolveFailed] = useState(false)
  const incentivizer =
    ctx.incentivizerAddress != null && isAddress(ctx.incentivizerAddress)
      ? (ctx.incentivizerAddress as Hex)
      : null
  const targetChain = executionChainId(ctx.governanceChain)
  const claimBusy = resolving || confirm.preparing
  const waitingForClaimable = connected && ctx.claimableKnown && !ctx.hasClaimable

  async function startClaim(): Promise<void> {
    if (center.source !== 'real' || !connected) {
      setResolveFailed(true)
      return
    }
    if (incentivizer == null) {
      setResolveFailed(true)
      return
    }
    const provider = activeProvider ?? getActiveEip1193Provider()
    const eoa = center.address as Hex | null
    if (!provider || eoa == null) {
      setResolveFailed(true)
      return
    }
    setResolving(true)
    setResolveFailed(false)
    try {
      // Submission-time alignment: the incentivizer lives on the governance chain, so the
      // wallet silently moves there before the direct call is staged.
      if (!(await ensureExecutionChain(targetChain))) {
        setResolveFailed(true)
        return
      }
      const resolved = getClientChainConfig(targetChain)
      if (resolved.status !== 'ok' || resolved.config.contracts.status !== 'deployed') {
        setResolveFailed(true)
        return
      }
      const { target, callData } = claimRewardCall(incentivizer)
      // The review object is a state-machine anchor only (never rendered — §29).
      const spec: WriteSpec = {
        review: {
          chainId: targetChain,
          account: eoa,
          targetContract: target,
          functionName: 'claimReward',
          inputs: `verse ${ctx.verseId}`,
          minOutput: '—',
          fee: '—',
          gasPayer: eoa,
          authorizationChange: '—',
          estimatedGas: '—',
          nativeBalance: '—',
        },
        expectedChainId: targetChain,
        batchCallData: callData,
        direct: { to: target, data: callData },
        quoteId: `claimReward:${targetChain}:${ctx.verseId}:${Date.now()}`,
        minOutput: '—',
        slippageBps: 0,
        deadline: Math.floor(Date.now() / 1000) + 3600,
        manifestVersion: resolved.config.contracts.abiVersion,
        crossChain: false,
        writeScope: { kind: 'verse', chainId: targetChain, verseId: ctx.verseId },
      }
      await confirm.request(spec)
    } catch {
      setResolveFailed(true)
    } finally {
      setResolving(false)
    }
  }

  const confirmReview: ConfirmReview = { kind: 'custom', content: null }

  function handleClaim(): void {
    if (claimBusy) return
    if (center.source === 'real' && !connected) {
      toggle()
      return
    }
    void startClaim()
  }

  const claimContent = (
    <>
      <dt className="cycle-card__claim-label">
        {desk.yourClaimable}
        {ctx.claimableAssets != null ? <DaoDots /> : null}
        <Tooltip>
          <TooltipTrigger className="create-info" aria-label={ctx.claimWindowNote}>
            <Info aria-hidden="true" />
          </TooltipTrigger>
          <TooltipContent>{ctx.claimWindowNote}</TooltipContent>
        </Tooltip>
      </dt>
      <dd className="stat-action">
        {ctx.claimableUsd != null ? `$${formatAmount(ctx.claimableUsd, ctx.locale)}` : '--'}
        <Button
          variant="outline"
          size="sm"
          {...ctaBusyProps(claimBusy)}
          disabled={
            !claimBusy &&
            (center.source !== 'real' ||
              tx.running ||
              confirm.open ||
              incentivizer == null ||
              waitingForClaimable)
          }
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation()
            handleClaim()
          }}
        >
          {claimBusy ? (
            <CtaBusyLabel locale={ctx.locale} action={desk.claimRewards} />
          ) : center.source === 'real' && !connected ? (
            desk.swapCta
          ) : (
            desk.claimRewards
          )}
        </Button>
        <TxConfirmDialog
          locale={ctx.locale}
          confirm={confirm}
          title={desk.claimRewards}
          confirmLabel={desk.claimRewards}
          actions={(lock) => (
            <Button
              className="ax-ghost-cta w-full"
              disabled={lock.disabled}
              onClick={() => void confirm.execute()}
            >
              {desk.claimRewards}
            </Button>
          )}
          review={confirmReview}
        />
        <TxProgressDialog
          locale={ctx.locale}
          title={desk.claimRewards}
          state={tx.display}
          txHash={tx.context.txHash}
          txChainId={tx.context.chainId}
          errorKind={tx.context.errorKind}
          submitted={tx.context.submitted}
          open={tx.active && !successOpen}
          onDismiss={tx.reset}
        />
        <TxSuccessDialog
          locale={ctx.locale}
          title={desk.claimRewards}
          lead={desk.claimRewards}
          accent=""
          rows={[]}
          txHash={receipt?.hash}
          txChainId={receipt?.chainId}
          receiptLogs={receipt?.logs ?? null}
          open={successOpen}
          onOpenChange={setSuccessOpen}
        />
        {resolveFailed ? <FieldError>{common.degrade.errorBody}</FieldError> : null}
      </dd>
    </>
  )

  if (ctx.claimableAssets != null && ctx.claimableAssets.length > 0) {
    return (
      <DaoFundDialog
        locale={ctx.locale}
        title={desk.claimableDetailsTitle}
        totalUsd={ctx.claimableUsd ?? 0}
        assets={ctx.claimableAssets}
        actionLabel={desk.claimRewards}
        onAction={handleClaim}
        showRegisteredNote={false}
      >
        {claimContent}
      </DaoFundDialog>
    )
  }

  return <div>{claimContent}</div>
}
