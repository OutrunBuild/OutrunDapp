'use client'

/**
 * Claim Center (locked/unlocked conditional fifth tab): the verse page's per-user claim
 * surface. Three rows — preorder unlock (claimUnlockedPreorderMemecoin), initial YT
 * (claimNormalYT), and the merged fee card (2026-11-17 user adjudication: the genesis
 * aux-pool fee share via claimNormalFees + the four-pool LP maker fees via hook
 * claimFeesCore — main + POL/uAsset, PT/uAsset, PT/POL, one leg per pool key — summed
 * by token into one card, claimed in one batched submit). Entitlements are wallet-scoped and read through the
 * wallet provider on the wallet's current landed chain (same single-chain execution scope
 * as EndGenesisButton: claims run where the wallet sits; cross-chain aggregation is a later
 * layer, MyParticipationStat family). Tab visibility follows the read (user adjudication
 * 2026-11-03): the fifth tab renders only once a wallet read landed with at least one card —
 * unconnected, reading, first-read-failure and all-empty states hide the tab entirely
 * (nothing to claim → no slot, no copy); the panel's only non-rows face is the failed copy
 * of a re-read that failed after success (focus re-read recovers). Harness/sample faces keep
 * their rows with inert CTAs — no faked execution. Claim interaction = one confirm dialog:
 * the dialog IS the review (amounts in, no inputs), then a §29-style direct write with the
 * shared TxStatus (a multi-pool claim rides the batch paths instead: external wallets one
 * wallet_sendCalls bundle, embedded wallets the type-4 session).
 */

/** A usable ERC-20 lane token: address-shaped and not the zero address (v4 treats the zero
 *  address as the native currency — getHookPoolKey reverts on it, so the lane is skipped). */
function usableToken(value: unknown): value is Hex {
  return typeof value === 'string' && /^0x[0-9a-fA-F]{40}$/.test(value) && BigInt(value) !== 0n
}
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { formatUnits, toHex, type Hex } from 'viem'

import type { Locale } from '@/lib/data/site-data'
import { erc20ReadAbi, launcherAbi, splitterAbi, swapRouterAbi } from '@/lib/web3/abis'
import { encodeKernelExecute } from '@/lib/web3/kernel'
import {
  getClientChainConfig,
  executionChainId,
  verseExecutionChains,
} from '@/lib/web3/chains'
import { getActiveEip1193Provider, useActiveEip1193Provider } from '@/lib/web3/active-provider'
import {
  claimLpFeesCall,
  claimNormalFeesCall,
  claimNormalYTCall,
  claimPreorderCall,
  type BatchExecution,
} from '@/lib/web3/session-actions'

import { Button } from '@/components/ui/button'
import { FieldError } from '@/components/ui/field'
import { readStaticCall, readVerseAddresses } from '../global/execution-reads'
import { readVerseLockedAt } from '@/lib/data/verse-reads'
import { getCopy } from '../global/copy'
import { CtaBusyLabel, ctaBusyProps } from '../global/action-dialogs'
import { formatCompactAmount, formatAmount } from '../global/signal-ui'
import { SettingsTip } from '../global/swap-settings'
import { useAccountCenter } from '../global/use-account-center'
import { useEnsureExecutionChain } from '../global/use-execution-chain'
import { useBrowserReader } from '../global/wallet-provider-reader'
import { getTokenDecimals, getVerseSession } from '../global/write-session'
import { useVerseSessionPrefetchOnInteract } from '../global/use-verse-session-prefetch'
import { useTxCenter, type WriteSpec } from '../global/use-tx-center'
import { useTxConfirm, TxConfirmDialog, type ConfirmReview } from '../global/tx-confirm-dialog'
import { TxProgressDialog } from '../global/tx-progress-dialog'
import { TxSuccessDialog, type TxSuccessRow } from '../global/tx-success-dialog'
import { useTxSuccessGate } from '../global/use-tx-success'
import { useVerseWriteNonce } from '../global/verse-write-signal'

// Vesting storage layout lives in @/lib/web3/claim-slots — one source shared with the
// RUN_NET_REPRO regression test (see the vesting lane comment for the field map).

import {
  claimableBadgeCount,
  deriveClaimRows,
  type ClaimEntitlements,
  type ClaimRow,
  type ClaimRowKind,
  type ClaimRowLeg,
} from './claim-rows'
import { claimLegUnitUsd, type ClaimUnitUsd } from './claim-prices'
import { redeemFeesCall } from '@/lib/web3/session-actions'
import { feePreviewReaderAbi } from '@/lib/web3/abis'
import type { PendingProtocolFees } from '@/lib/data/site-data'
import { preorderSettlementTimestampSlot, preorderVestingDurationSlot } from '@/lib/web3/claim-slots'

type ClaimCenterState = {
  /** null while reads are in flight or after a failure ('--' slots); rows exist once known */
  live: ClaimEntitlements | null
  liveKnown: boolean
  /** the core read failed or timed out — the failed copy replaces the loading line */
  liveFailed: boolean
  refresh: () => void
  /** Fifth-tab visibility: harness/sample faces keep the tab; real mode shows it only once a
   *  wallet read landed with at least one card (user adjudication: nothing to claim → no tab
   *  at all, no empty/connect/reading copies — unconnected, reading and first-read-failure
   *  states therefore hide the tab instead of rendering a slot). */
  tabAvailable: boolean
  /** Dialog-open retention (panel mirrors tx.active/successOpen up): keeps the fifth tab
   *  mounted while a claim progress/receipt dialog is on screen even if a concurrent
   *  focus re-read lands the wallet empty (the last claimable card just went) — without it
   *  the visibility fallback would unmount the panel with the dialog still open. The
   *  retention is dialog-scoped: the tab still disappears once the dialog closes. */
  setTabRetention: (retain: boolean) => void
}

const ClaimCenterContext = createContext<ClaimCenterState | null>(null)

export function ClaimCenterProvider({
  verseIdParam,
  governanceChain,
  viewChain,
  deployedChainIds,
  memecoinSymbol,
  uAssetSymbol,
  children,
}: {
  /** Numeric on-chain verse id (URL segment) */
  verseIdParam: string
  governanceChain: number
  /** Chain the page rendered (verse.chainId): entitlements and claim writes describe THIS
   *  chain, the same one the page's other numbers come from. */
  viewChain: number
  deployedChainIds: number[] | null
  memecoinSymbol: string
  /** null = raise asset unresolved from the deployment tables; uAsset-denominated
   *  entitlement legs drop (null 不渲染) */
  uAssetSymbol: string | null
  children: ReactNode
}) {
  const center = useAccountCenter()
  const real = center.source === 'real'
  const execChains = useMemo(
    () => verseExecutionChains(governanceChain, deployedChainIds),
    [governanceChain, deployedChainIds],
  )
  const chainInVerse = execChains.includes(executionChainId(viewChain))
  const eligible = real && center.connected && center.address != null && chainInVerse
  // The rendered page chain is the only chain input; the wallet is aligned to it at submit.
  const providerReader = useBrowserReader(eligible ? executionChainId(viewChain) : null)
  const [live, setLive] = useState<ClaimEntitlements | null>(null)
  const [liveKnown, setLiveKnown] = useState(false)
  const [liveFailed, setLiveFailed] = useState(false)
  const [readNonce, setReadNonce] = useState(0)
  // Post-write re-read: the tx center bumps this signal once the browser RPC can serve the
  // write's receipt (verse-write-signal polls for it; a bounded 3s/8s fallback covers an
  // unreadable channel). That visibility condition — not a fixed delay — is what closes the
  // read-after-write race; without the subscription a stale round pinned the pre-claim
  // numbers until a focus re-read.
  const writeNonce = useVerseWriteNonce()
  const [tabRetention, setTabRetention] = useState(false)
  const refresh = useCallback(() => setReadNonce((nonce) => nonce + 1), [])

  // Focus re-read: a stalled or failed testnet RPC read recovers without a manual reload
  // (MyParticipationStat family — visibility/focus bumps the read nonce).
  useEffect(() => {
    const onFocus = () => {
      if (document.visibilityState === 'visible') setReadNonce((nonce) => nonce + 1)
    }
    document.addEventListener('visibilitychange', onFocus)
    window.addEventListener('focus', onFocus)
    return () => {
      document.removeEventListener('visibilitychange', onFocus)
      window.removeEventListener('focus', onFocus)
    }
  }, [])

  // Account/chain moves are the sanctioned reset point (MyParticipationStat family).
  useEffect(() => {
    setLive(null)
    setLiveKnown(false)
    setLiveFailed(false)
  }, [center.address, viewChain])

  const readDeps = `${center.address ?? ''}:${executionChainId(viewChain)}:${readNonce}:${writeNonce}`
  const lastRead = useRef('')

  useEffect(() => {
    if (!eligible || providerReader == null) return
    const key = `${readDeps}:${verseIdParam}`
    if (lastRead.current === key) return
    lastRead.current = key
    let cancelled = false
    const readPromise = (async (): Promise<ClaimEntitlements | null> => {
      try {
        // shared positional-tuple decode (viem returns named objects for struct outputs)
        const big = (value: unknown) => BigInt(String(value))
        const reader = providerReader.reader
        const account = center.address as Hex
        const launcher = providerReader.addresses.MemeverseLauncher as Hex | undefined
        const router = providerReader.addresses.MemeverseSwapRouter as Hex | undefined
        if (!launcher) throw new Error('outrun: missing contracts')
        const vid = BigInt(verseIdParam)
        // Base identity reads (verse tokens): the one prerequisite every card shares.
        // A failure here is a genuine environment failure → the failed state.
        const { uAsset, memecoin, pol } = await readVerseAddresses(reader, launcher, vid)
        // Auxiliary LP lanes need the verse PT (POLSplitter.getPT — plain view, read outside
        // the batch: the lane list below is built from it before the multicall fires). It is
        // a deployment constant, so the readStaticCall entry is shared with the claim click —
        // this read warms it and the click never pays a second round trip.
        const splitter = providerReader.addresses.POLSplitter as Hex | undefined
        const ptRaw = splitter
          ? await readStaticCall<Hex>(reader, executionChainId(viewChain), {
              address: splitter,
              abi: splitterAbi,
              functionName: 'getPT',
              args: [vid],
            }).catch(() => null)
          : null
        const pt = usableToken(ptRaw) ? ptRaw : null
        // ── One batched round for all card reads: viem multicall with
        // allowFailure keeps per-slot status, so a reverting lane still degrades alone —
        // batching never couples card failures. EXCEPTION learned on-chain: viem does NOT
        // split `account`-carrying calls out of the aggregate — inside aggregate3 the
        // msg.sender is the multicall contract, so the scoped preorder preview silently
        // read 0. It rides as its own readContract (from = the account) beside the batch.
        // Storage-slot vesting reads ride alongside too (getStorageAt cannot join a batch). ──
        type BatchEntry = {
          address: Hex
          abi: typeof launcherAbi | typeof erc20ReadAbi | typeof swapRouterAbi
          functionName: string
          args?: readonly unknown[]
        }
        const batch: BatchEntry[] = [
          { address: uAsset, abi: erc20ReadAbi, functionName: 'decimals' },
          { address: memecoin, abi: erc20ReadAbi, functionName: 'decimals' },
          { address: launcher, abi: launcherAbi, functionName: 'userPreorderData', args: [vid, account] },
          { address: launcher, abi: launcherAbi, functionName: 'userGenesisData', args: [vid, account] },
          { address: launcher, abi: launcherAbi, functionName: 'totalNormalFunds', args: [vid] },
          { address: launcher, abi: launcherAbi, functionName: 'totalNormalClaimableYT', args: [vid] },
          { address: launcher, abi: launcherAbi, functionName: 'normalYTClaimed', args: [vid, account] },
          { address: launcher, abi: launcherAbi, functionName: 'normalFeeStates', args: [vid] },
          { address: launcher, abi: launcherAbi, functionName: 'userNormalFeeClaims', args: [vid, account] },
        ]
        // LP fee lanes: all four pools (main + POL/uAsset, PT/uAsset, PT/POL) share the hook
        // — hookPoolKey is pure pair math and the hook keeps per-poolId fee accounting — so
        // each lane is the same preview+key pair over its own tokens. A not-yet-deployed
        // token (PT exists only after the first POL split) skips its lanes; a nonexistent
        // pool previews (0, 0) (the hook lens returns zeros for an uncreated poolId).
        const lpLanes: Array<{ preview: number; key: number; a: Hex; b: Hex }> = []
        const lpLanePair = (a: Hex | null | undefined, b: Hex | null | undefined) => {
          if (router != null && usableToken(a) && usableToken(b) && a.toLowerCase() !== b.toLowerCase()) {
            lpLanes.push({ preview: batch.length, key: batch.length + 1, a, b })
            batch.push(
              { address: router, abi: swapRouterAbi, functionName: 'previewClaimableFees', args: [a, b, account] },
              { address: router, abi: swapRouterAbi, functionName: 'getHookPoolKey', args: [a, b] },
            )
          }
        }
        lpLanePair(memecoin, uAsset)
        lpLanePair(pol, uAsset)
        lpLanePair(pt, uAsset)
        lpLanePair(pt, pol)
        // Lane tokens beyond the base pair carry their own decimals (same environment
        // discipline as slots 0/1: a failed decimals slot degrades that token's leg, never
        // mis-scales it).
        const lpLaneDecimals: Array<{ slot: number; token: Hex }> = []
        const lpLaneDecimalsSlot = (token: Hex | null | undefined) => {
          if (
            router != null &&
            usableToken(token) &&
            token.toLowerCase() !== uAsset.toLowerCase() &&
            token.toLowerCase() !== memecoin.toLowerCase()
          ) {
            lpLaneDecimals.push({ slot: batch.length, token })
            batch.push({ address: token, abi: erc20ReadAbi, functionName: 'decimals' })
          }
        }
        lpLaneDecimalsSlot(pol)
        lpLaneDecimalsSlot(pt)
        const [metaResults, preorderNowRaw, vestProgress] = await Promise.all([
          providerReader.client.multicall({ contracts: batch as never, allowFailure: true }) as Promise<
            Array<{ status: 'success' | 'failure'; result: unknown } | null>
          >,
          // msg.sender-scoped: standalone eth_call with the account as from
          reader.read({
            address: launcher,
            abi: launcherAbi,
            functionName: 'claimablePreorderMemecoin',
            args: [vid],
            account,
          }).catch(() => null),
          // Vesting-progress lane: the launcher keeps the schedule in namespaced storage with
          // NO public view (OZ SlotDerivation erc7201 — note the DOUBLE keccak: base =
          // keccak(bytes32(keccak(ns) − 1)) & ~0xff). Field offsets (append-only struct):
          // preorderVestingDuration @ +11, preorderStates mapping @ +18, PreorderState.
          // settlementTimestamp @ entry +2. Dual-source gate: the
          // slot clock only renders when it agrees with the subgraph's stage-change locked-at
          // (±1h) — a bad slot derivation (or bad read) degrades the progress slot instead of
          // showing a wrong percentage. Unconnected renders carry progress samples directly.
          (async (): Promise<number | undefined> => {
            try {
              const client = providerReader.client
              const [durRaw, settledRaw, lockedAt] = await Promise.all([
                client.getStorageAt({ address: launcher, slot: toHex(preorderVestingDurationSlot(), { size: 32 }) }),
                client.getStorageAt({
                  address: launcher,
                  slot: toHex(preorderSettlementTimestampSlot(vid), { size: 32 }),
                }),
                // authoritative second source (server action; rides this round in parallel)
                readVerseLockedAt({ chainId: executionChainId(viewChain), verseId: verseIdParam }),
              ])
              const duration = Number(BigInt(durRaw ?? '0x0'))
              if (!(duration > 0)) return undefined
              // PreorderState.settlementTimestamp is uint40 — packed low 5 bytes of the storage
              // word, upper bits unused; the mask also keeps the read under Number()'s 2^53 range.
              const settled = Number(BigInt(settledRaw ?? '0x0') & 0xffffffffffn)
              // Dual-source agreement: no subgraph timestamp, or >1h apart → no progress slot.
              if (lockedAt == null || Math.abs(settled - lockedAt) > 3_600) return undefined
              if (!(settled > 0)) return 0
              const elapsed = Math.floor(Date.now() / 1000) - settled
              if (elapsed <= 0) return 0
              return Math.min(1, elapsed / duration)
            } catch {
              return undefined
            }
          })(),
        ])
        // Per-slot decode: a failure slot yields null → that card degrades alone.
        const slot = (i: number): readonly unknown[] | null => {
          const r = metaResults[i]
          if (r == null || r.status !== 'success') return null
          const v = r.result
          return Array.isArray(v) ? v : v != null && typeof v === 'object' ? Object.values(v as Record<string, unknown>) : null
        }
        const scalar = (i: number): bigint | null => {
          const r = metaResults[i]
          if (r == null || r.status !== 'success') return null
          try {
            return BigInt(String(r.result))
          } catch {
            return null
          }
        }
                // Decimals are base identity (every card's amounts scale by them, same lane as
        // readVerseAddresses above): a failed decimals slot is an environment failure, not a
        // degradeable slot — assuming 18 would print mis-scaled amounts (uAsset calibration is
        // operational, not an on-chain 18 invariant). No data over wrong data → the failed state.
        const uAssetDecRaw = scalar(0)
        const memeDecRaw = scalar(1)
        if (uAssetDecRaw == null || memeDecRaw == null) return null
        const uAssetDec = Number(uAssetDecRaw)
        const memeDec = Number(memeDecRaw)
        const asAmount = (base: bigint, decimals: number) => Number(formatUnits(base, decimals))
        const e: ClaimEntitlements = { memecoinSymbol, uAssetSymbol }
        // Preorder unlock (batch slot 2 + the standalone scoped preview).
        const preorderTuple = slot(2)
        const preorderNow = preorderNowRaw != null ? big(preorderNowRaw) : null
        if (preorderTuple != null && preorderNow != null) {
          const funds = big(preorderTuple[0])
          const claimed = big(preorderTuple[1])
          if (funds > 0n || claimed > 0n || preorderNow > 0n) {
            const claimable = asAmount(preorderNow, memeDec)
            const claimedAmount = asAmount(claimed, memeDec)
            // Total preorder allocation (purchasedMemecoin = settledMemecoin×funds÷totalFunds)
            // has no on-chain view (PreorderState is internal storage): recover it from the
            // vesting clock — (claimable + claimed) ÷ progress, exact at display precision
            // except floor dust. No progress slot or nothing vested yet → the slot drops.
            let total: number | undefined
            if (vestProgress != null && vestProgress > 0) {
              const derived = (claimable + claimedAmount) / vestProgress
              if (Number.isFinite(derived) && derived > 0) total = derived
            }
            e.preorder = { claimable, claimed: claimedAmount, total, progress: vestProgress }
          }
        }
        // Pro-rata base (slots 3+4) — the formula base the YT and fee cards both derive from.
        const genesisTuple = slot(3)
        const normalFunds = scalar(4)
        const proRata =
          genesisTuple != null && normalFunds != null && big(genesisTuple[0]) > 0n && normalFunds > 0n
            ? { userFund: big(genesisTuple[0]), normalFunds }
            : null
        // One-shot initial YT (slots 5+6).
        const totalYt = scalar(5)
        const ytClaimedRaw = metaResults[6]
        if (proRata && totalYt != null && ytClaimedRaw?.status === 'success' && !Boolean(ytClaimedRaw.result)) {
          const pending = (totalYt * proRata.userFund) / proRata.normalFunds
          if (pending > 0n) e.yt = { claimable: asAmount(pending, uAssetDec) }
        }
        // Auxiliary-pool fee share (slots 7+8).
        const feeStateTuple = slot(7)
        const feeClaimsTuple = slot(8)
        if (proRata && feeStateTuple != null && feeClaimsTuple != null) {
          const pendingUAsset = (big(feeStateTuple[0]) * proRata.userFund) / proRata.normalFunds - big(feeClaimsTuple[0])
          const pendingPt = (big(feeStateTuple[1]) * proRata.userFund) / proRata.normalFunds - big(feeClaimsTuple[1])
          if (pendingUAsset > 0n || pendingPt > 0n) {
            e.fees = { uAsset: asAmount(pendingUAsset, uAssetDec), pt: asAmount(pendingPt, uAssetDec) }
          }
        }
        // LP fee lanes (main + auxiliary; present only when a router is configured): each
        // lane's fee tuple is currency-ordered (its pool key holds the address sort), mapped
        // back onto the lane tokens and summed per token across lanes. A failed lane
        // degrades alone — but leaves emptiness unprovable (the proof below reads it too).
        const lpTotals = new Map<string, bigint>()
        const lpDecimals = new Map<string, number>()
        for (const entry of lpLaneDecimals) {
          const raw = scalar(entry.slot)
          if (raw != null) lpDecimals.set(entry.token.toLowerCase(), Number(raw))
        }
        let lpProven = true
        let lpAnyPending = false
        for (const lane of lpLanes) {
          const laneFeeTuple = slot(lane.preview)
          const laneKeyTuple = slot(lane.key)
          if (laneFeeTuple == null || laneKeyTuple == null) {
            lpProven = false
            continue
          }
          const currency0 = String(laneKeyTuple[0]).toLowerCase()
          for (const token of [lane.a, lane.b]) {
            const amount = big(token.toLowerCase() === currency0 ? laneFeeTuple[0] : laneFeeTuple[1])
            const tokenKey = token.toLowerCase()
            lpTotals.set(tokenKey, (lpTotals.get(tokenKey) ?? 0n) + amount)
            if (amount > 0n) {
              lpAnyPending = true
              // A pending leg without its decimals cannot be scaled — no data over
              // mis-scaled data (same rule as the base-identity decimals slots).
              if (!lpDecimals.has(tokenKey)) lpProven = false
            }
          }
        }
        if (lpAnyPending) {
          const lpLeg = (token: Hex, decimals: number | undefined): number | undefined => {
            const raw = lpTotals.get(token.toLowerCase()) ?? 0n
            return raw > 0n && decimals != null ? asAmount(raw, decimals) : undefined
          }
          const polLeg = usableToken(pol) ? lpLeg(pol, lpDecimals.get(pol.toLowerCase())) : undefined
          const ptLeg = pt != null ? lpLeg(pt, lpDecimals.get(pt.toLowerCase())) : undefined
          e.lp = {
            meme: asAmount(lpTotals.get(memecoin.toLowerCase()) ?? 0n, memeDec),
            uAsset: asAmount(lpTotals.get(uAsset.toLowerCase()) ?? 0n, uAssetDec),
            ...(polLeg != null ? { pol: polLeg } : {}),
            ...(ptLeg != null ? { pt: ptLeg } : {}),
          }
        }
        // Every card came back empty — split a provably zero wallet from a broken read.
        // The gating reads (preorder funds+claimed, genesis fund, LP fee legs) each gate
        // every pending amount by contract math: zero participation reads zero everywhere
        // (userGenesisData/userPreorderData are the only eligibility sources; the hook lens
        // returns (0,0) for a not-yet-created pool, and a routerless deployment has no LP
        // lane at all). All gates succeeded at zero → real empty data, the business empty
        // state. Any gate that failed leaves emptiness unprovable → null keeps the failed
        // state with its focus-retry promise (no data over wrong data).
        if (e.preorder == null && e.yt == null && e.fees == null && e.lp == null) {
          const preorderEmpty =
            preorderTuple != null && big(preorderTuple[0]) === 0n && big(preorderTuple[1]) === 0n
          const genesisEmpty = genesisTuple != null && big(genesisTuple[0]) === 0n
          // Empty is proven only when every attempted lane's gates succeeded at zero; a
          // failed lane (or a pending leg whose decimals failed) leaves it unprovable.
          const lpEmpty = lpProven && !lpAnyPending
          if (preorderEmpty && genesisEmpty && lpEmpty) return e
          return null
        }
        return e
      } catch {
        // base-identity failure lands in the failed state; the focus listener retries
        return null
      }
    })()
    // A stalled testnet RPC read must not pin the loading state forever (20s deadline — the
    // race resolves into the failed state and the focus listener re-reads).
    let deadlineTimer: ReturnType<typeof setTimeout> | undefined
    const deadline = new Promise<null>((resolve) => {
      // The executor runs synchronously, so the handle is set before any cleanup can fire.
      deadlineTimer = setTimeout(() => resolve(null), 20_000)
    })
    void Promise.race([readPromise, deadline]).then((e) => {
      if (cancelled) return
      if (e == null) {
        setLiveFailed(true)
        return
      }
      setLive(e)
      setLiveKnown(true)
      // data arrived — the failure latch's premise is gone (the failed copy promised refocus recovery)
      setLiveFailed(false)
    })
    return () => {
      cancelled = true
      // Reclaim the timer: an abandoned round (deps moved on, prior round settled) must not
      // leave a 20s dangling handle per read behind.
      if (deadlineTimer != null) clearTimeout(deadlineTimer)
    }
  }, [eligible, providerReader, readDeps, verseIdParam, memecoinSymbol, uAssetSymbol, center.address])

  const liveRows = useMemo(() => (live == null ? [] : deriveClaimRows(live)), [live])
  const state = useMemo<ClaimCenterState>(
    () => ({
      live,
      liveKnown,
      liveFailed,
      refresh,
      // Standing tab (user adjudication 2026-11-17, superseding 2026-11-03's conditional
      // visibility): the fifth tab never hides on locked/unlocked pages. The fee-distribution
      // card inside it follows its data instead (user adjudication 2026-12-05: a landed
      // snapshot renders it, a null one drops it), so a claim tab with no cards is a real
      // face — the panel stays mounted for the life-long sweep trigger and the per-user
      // claim entries alike.
      tabAvailable: true,
      setTabRetention,
    }),
    [live, liveKnown, liveFailed, refresh, eligible, liveRows, tabRetention, center.source],
  )
  return <ClaimCenterContext.Provider value={state}>{children}</ClaimCenterContext.Provider>
}

/** Claim read-state probe (VerseTabs visibility rides on it; tests assert terminal rounds
 *  through it). Outside the provider → null. */
export function useClaimCenter(): ClaimCenterState | null {
  return useContext(ClaimCenterContext)
}

/** Fifth-tab visibility for VerseTabs (see ClaimCenterState.tabAvailable). Outside the
 *  provider → false (fail-safe hide: the tab without its read context would render gates). */
export function useClaimTabAvailable(): boolean {
  return useContext(ClaimCenterContext)?.tabAvailable ?? false
}

/** Tab badge: cyan functional signal with the claimable count; absent when nothing is
 *  actionable (unconnected, reads pending, or zero claimable rows). Unconnected renders show
 *  no badge — their rows are samples, not the viewer's own claims. */
export function ClaimTabBadge({ locale }: { locale: Locale }) {
  const center = useAccountCenter()
  const ctx = useClaimCenter()
  if (center.source !== 'real' || ctx == null || !ctx.liveKnown || ctx.live == null) return null
  const count = claimableBadgeCount(deriveClaimRows(ctx.live))
  if (count === 0) return null
  const copy = getCopy(locale).verseDesk
  return (
    <span
      className="claim-tab-badge"
      aria-label={copy.claimBadgeLabel.replace('{n}', String(count))}
    >
      {count}
    </span>
  )
}

function rowTitleKey(kind: ClaimRowKind) {
  switch (kind) {
    case 'preorder':
      return 'claimRowPreorder'
    case 'yt':
      return 'claimRowYt'
    default:
      return 'claimRowLp'
  }
}

function rowNoteKey(kind: ClaimRowKind) {
  switch (kind) {
    case 'preorder':
      return 'claimPreorderNote'
    case 'yt':
      return 'claimYtNote'
    default:
      return 'claimLpNote'
  }
}

/** Fee-settlement confirm body: ONE ROW PER FLOW (user adjudication 2026-11-20 十轮) —
 *  reading order is amount → token symbol → destination, and a token that feeds several
 *  destinations gets one row each (never two destinations crammed into one row). Columns
 *  are a fixed grid so amounts, symbols and destinations all line up across rows. The
 *  animated wire per row carries the direction. Amounts come from the contract-routed
 *  split (PendingProtocolFees.destinations). Exported for the confirm-content unit test. */
export function FeeSettleConfirmBody({
  locale,
  executorRewardUAsset,
  memecoinSymbol,
  uAssetSymbol,
  destinations,
}: {
  locale: Locale
  executorRewardUAsset: number | null
  memecoinSymbol: string
  uAssetSymbol: string | null
  /** Per-destination amounts (contract-routed split — see PendingProtocolFees.destinations) */
  destinations: PendingProtocolFees['destinations'] | null
}) {
  const copy = getCopy(locale).verseDesk
  const ptSymbol = `PT-${memecoinSymbol}`
  const polSymbol = `POL-${memecoinSymbol}`
  type Flow = { key: string; amount: number; symbol: string; dest: string; tip?: string }
  const flow = (
    key: string,
    amount: number | null,
    symbol: string | null,
    dest: string,
    tip?: string,
  ): Flow | null =>
    // Zero-amount flows drop their row (user adjudication 2026-11-20: a destination with no
    // fee pending is not a flow — the table shows where money actually goes, not a grid of
    // zeros). Only an unreadable slot degrades to the name-only fallback.
    amount != null && amount > 0 && symbol != null ? { key, amount, symbol, dest, tip } : null
  const flows = destinations
    ? [
        flow('meme-vault', destinations.vaultMeme, memecoinSymbol, copy.feeSettleDestVault),
        flow('uasset-treasury', destinations.treasuryUAsset, uAssetSymbol, copy.feeSettleDestTreasury),
        flow(
          'uasset-participants',
          destinations.participantsUAsset,
          uAssetSymbol,
          copy.feeSettleDestParticipants,
          copy.feeSettleDestParticipantsTip,
        ),
        flow('pt-treasury', destinations.treasuryPt, ptSymbol, copy.feeSettleDestTreasury),
        flow(
          'pt-participants',
          destinations.participantsPt,
          ptSymbol,
          copy.feeSettleDestParticipants,
          copy.feeSettleDestParticipantsTip,
        ),
        flow('pol-burn', destinations.burnPol, polSymbol, copy.feeSettleDestBurn),
      ].filter((entry) => entry != null)
    : []
  return (
    <div className="fee-settle-confirm">
      <p className="fee-settle-confirm__lead">{copy.feeSettleFlowLead}</p>
      {flows.length > 0 ? (
        <ul className="fee-settle-confirm__flows">
          {flows.map((entry) => (
            <li key={entry.key} className="fee-settle-confirm__flow">
              {/* Two rails: the token (amount + symbol) left, the destination right; the
                  middle hairline carries a light sweep toward the destination. */}
              <span className="fee-settle-confirm__token">
                <span className="fee-settle-confirm__amount" data-numeric>
                  {formatCompactAmount(entry.amount, locale)}
                </span>
                <span className="fee-settle-confirm__symbol ax-ticker">{entry.symbol}</span>
              </span>
              <span className="fee-settle-confirm__wire" aria-hidden="true" />
              <span className="fee-settle-confirm__dest">
                {entry.dest}
                {entry.tip ? <SettingsTip text={entry.tip} /> : null}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        /* Destinations are contract-fixed even when no amount is readable — names stay,
           the amount slots drop (null 不渲染 on the value only). */
        <ul className="fee-settle-confirm__flows">
          {[
            copy.feeSettleDestVault,
            copy.feeSettleDestTreasuryParticipants,
            copy.feeSettleDestBurn,
          ].map((label) => (
            <li key={label} className="fee-settle-confirm__plain-row">
              {label}
            </li>
          ))}
        </ul>
      )}
      {executorRewardUAsset != null ? (
        <p className="fee-settle-confirm__reward" data-numeric>
          <span className="fee-settle-confirm__reward-label">{copy.feeSettleYouGet}</span>
          <span className="fee-settle-confirm__reward-value">
            ≈ {formatAmount(executorRewardUAsset, locale)}{' '}
            <span className="ax-ticker">{uAssetSymbol ?? ''}</span>
          </span>
        </p>
      ) : null}
    </div>
  )
}

/** Native wei → short display (≤6 decimals, trailing zeros trimmed): LZ quotes land in the
 *  1e-4..1e-3 ETH band — full 18 decimals read as noise. */
function trimNative(ether: string): string {
  const [int, frac = ''] = ether.split('.');
  const cut = frac.slice(0, 6).replace(/0+$/, '');
  return cut ? `${int}.${cut}` : int;
}

/** Current chain set's native currency is ETH on every chain (Arbitrum/Base/Ethereum
 *  Sepolia). A future non-ETH chain set must source the symbol from the chain config. */
const nativeSymbol = 'ETH';

/** Split a formatted amount into figure / fraction / magnitude tier so the ledger can
 *  treat the parts typographically without breaking the number up: digits and decimals
 *  keep one size (it must read as a single figure), the dot gets its own span to close the
 *  monospace cell around it, and the K/M/B only gains unit tracking. Formatting itself
 *  stays with formatCompactAmount; this only slices its output (both locales' separators
 *  are "." / ","). */
function amountParts(value: number, locale: Locale): { int: string; frac: string | null; tier: string | null } {
  const text = formatCompactAmount(value, locale)
  const match = /^([\d,]+)(?:\.(\d+))?([KMB])?$/.exec(text)
  if (!match) return { int: text, frac: null, tier: null }
  return { int: match[1] ?? text, frac: match[2] ?? null, tier: match[3] ?? null }
}

export function ClaimCenterPanel({
  locale,
  verseIdParam,
  governanceChain,
  viewChain,
  deployedChainIds,
  harness,
  prices,
  pendingFees,
  memecoinSymbol,
  uAssetSymbol,
}: {
  locale: Locale
  verseIdParam: string
  governanceChain: number
  /** Chain the page rendered (verse.chainId): the claim writes execute here. */
  viewChain: number
  deployedChainIds: number[] | null
  /** SSR claim rows */
  harness: ClaimEntitlements | null
  /** Page-render unit USD prices (claim-prices.ts; null slot = that leg's USD row drops —
   *  null 不渲染, never a fabricated $0). YT prices at the NOMINAL settlement-residual
   *  derivation (user adjudication 2026-11-16) and carries the ⊙ tip; every other leg
   *  prices at the market it trades on. */
  prices: ClaimUnitUsd | null
  /** Launcher-held pool fees pending the fee-distribution card (page-render snapshot,
   *  account-independent); null = read failure / genesis-refund */
  pendingFees: PendingProtocolFees | null
  /** Verse memecoin symbol (fee-distribution legs render without a wallet entitlements read) */
  memecoinSymbol: string
  /** null = raise asset unresolved; uAsset fee-distribution leg drops */
  uAssetSymbol: string | null
}) {
  const copy = getCopy(locale).verseDesk
  const common = getCopy(locale).common
  const center = useAccountCenter()
  const ctx = useClaimCenter()
  const activeProvider = useActiveEip1193Provider()
  const tx = useTxCenter()
  const confirm = useTxConfirm(locale, tx)
  const { successOpen, setSuccessOpen, receipt } = useTxSuccessGate(tx)
  // While a claim progress/receipt dialog is on screen the tab must not vanish under it:
  // a concurrent focus re-read that lands the wallet empty (the last claimable card just
  // went) would otherwise run the visibility fallback and unmount the panel — dialog
  // included. Retention is dialog-scoped: the tab disappears once the dialog closes.
  const retainTab = tx.active || successOpen
  useEffect(() => {
    ctx?.setTabRetention(retainTab)
    return () => ctx?.setTabRetention(false)
  }, [retainTab, ctx?.setTabRetention])
  // Receipt legs snapshotted at the click (pendingRow closes with the receipt).
  const [claimRows, setClaimRows] = useState<TxSuccessRow[]>([])
  const [pendingRow, setPendingRow] = useState<ClaimRow | null>(null)
  // Fee-distribution review anchor (its own ledger legs, distinct from a claim row)
  const [pendingSettle, setPendingSettle] = useState(false)
  const [resolving, setResolving] = useState(false)
  const [resolveFailed, setResolveFailed] = useState(false)
  // The click's chain reads up to the review card: every claim button (rows and settle alike)
  // says it is preparing.
  const claimBusy = center.connected && (resolving || confirm.preparing)
  const harnessMode = center.source !== 'real'

  const ensureExecutionChain = useEnsureExecutionChain()
  const execChains = useMemo(
    () => verseExecutionChains(governanceChain, deployedChainIds),
    [governanceChain, deployedChainIds],
  )
  // The first pointer/focus interaction inside the tab is the use that warms the claim
  // session's static half: a `?tab=claim` deep link mounts the panel on page load, so mount
  // is a read. It warms against the click's own chain set, so a click that lands while the
  // warm-up is in flight joins it.
  const warmInteraction = useVerseSessionPrefetchOnInteract({
    chainId: executionChainId(viewChain),
    chainIds: execChains,
    verseId: BigInt(verseIdParam),
  })

  const entitlements = harnessMode ? harness : (ctx?.live ?? null)
  const failed = !harnessMode && center.connected && ctx != null && ctx.liveFailed
  const rows = entitlements != null ? deriveClaimRows(entitlements) : []

  async function startClaim(row: ClaimRow): Promise<void> {
    if (harnessMode || resolving) return
    setClaimRows(
      [row.main, ...row.extra].map((leg) => ({
        label: common.txReceived,
        value: formatCompactAmount(leg.amount, locale),
        symbol: leg.symbol,
      })),
    )
    const provider = activeProvider ?? getActiveEip1193Provider()
    const eoa = center.address as Hex | null
    if (!provider || eoa == null) {
      setResolveFailed(true)
      return
    }
    setResolving(true)
    setResolveFailed(false)
    try {
      // Submission-time alignment: claims execute on the rendered page chain; the wallet
      // silently moves there first (direct legs sign on the wallet's active chain).
      const chainId = executionChainId(viewChain)
      if (!(await ensureExecutionChain(chainId))) {
        setResolveFailed(true)
        return
      }
      const resolved = getClientChainConfig(chainId)
      if (resolved.status !== 'ok' || resolved.config.contracts.status !== 'deployed') {
        setResolveFailed(true)
        return
      }
      const launcher = resolved.config.contracts.addresses.MemeverseLauncher as Hex | undefined
      if (launcher == null) {
        setResolveFailed(true)
        return
      }
      const vid = BigInt(verseIdParam)
      // One session resolve serves every kind: the launcher-direct claims only need it for
      // the echo token map (warmed by the tab interaction), the lp branch also routes through it.
      const session = await getVerseSession({ provider, chains: execChains, eoa, verseId: vid })
      // Echo token map: claim legs are receive-only — the receipt's Transfers TO the eoa
      // price each leg. PT resolves for the merged fee row: its pool pairs need it (a
      // PT/uAsset or PT/POL pool can accrue one-sided uAsset/POL fees that leave the row
      // without any PT- leg) and a routerless fee row still wants its receipt echo. Other
      // rows never carry a PT- leg, so they pay no PT read. YT stays row-gated. Both are
      // deployment constants behind readStaticCall; the tab's live read warms PT. A failed
      // PT read leaves the claim on the resolvable lanes — the receipt echo degrades the
      // same way and the next click retries.
      const wantedSymbols = new Set([row.main.symbol, ...row.extra.map((leg) => leg.symbol)])
      const splitter = session.contracts.POLSplitter as Hex | undefined
      const needPT = splitter != null && row.kind === 'lp'
      const needYT = splitter != null && [...wantedSymbols].some((s) => s.startsWith('YT-'))
      // PT/YT deploy once per verse: deployment constants, read once per chain.
      const tokenOf = (name: 'getPT' | 'getYT'): Promise<Hex | null> =>
        readStaticCall<Hex>(session.reader, session.chainId, {
          address: splitter!,
          abi: splitterAbi,
          functionName: name,
          args: [vid],
        })
          .catch(() => null)
          .then((value) => (usableToken(value) ? (value as Hex) : null))
      const [ptRaw, ytRaw] = splitter
        ? await Promise.all([
            needPT ? tokenOf('getPT') : Promise.resolve(null),
            needYT ? tokenOf('getYT') : Promise.resolve(null),
          ])
        : [null, null]
      const symbolEntries: Array<[string, Hex | null]> = [
        [entitlements?.memecoinSymbol ?? '', session.verse.memecoin],
        [entitlements?.uAssetSymbol ?? '', session.verse.uAsset],
        [`POL-${entitlements?.memecoinSymbol ?? ''}`, session.verse.pol],
        [`PT-${entitlements?.memecoinSymbol ?? ''}`, ptRaw],
        [`YT-${entitlements?.memecoinSymbol ?? ''}`, ytRaw],
      ]
      const liveTokens = symbolEntries.filter(
        (entry): entry is [string, Hex] =>
          usableToken(entry[1]) && wantedSymbols.has(entry[0]),
      )
      // Receipt decimals ride the chain+token cache (read once per chain); a failed read only
      // drops that leg's echo stream, never the claim.
      const decimalsResults = await Promise.all(
        liveTokens.map(([, token]) =>
          getTokenDecimals(session.reader, session.chainId, token).catch(() => null),
        ),
      )
      const echoTokens = new Map<string, { token: Hex; decimals: number }>()
      liveTokens.forEach(([symbolKey, token], index) => {
        const decimals = decimalsResults[index]
        if (decimals != null) echoTokens.set(symbolKey, { token, decimals })
      })
      // Echo streams are now resolvable: the same click-time displays re-set with addresses
      // so the receipt's real Transfers replace the quotes on the success dialog.
      setClaimRows(
        [row.main, ...row.extra].map((leg) => {
          const stream = echoTokens.get(leg.symbol)
          return {
            label: common.txReceived,
            value: formatCompactAmount(leg.amount, locale),
            symbol: leg.symbol,
            ...(stream
              ? {
                  echo: {
                    eoa,
                    token: stream.token,
                    side: 'in' as const,
                    decimals: stream.decimals,
                  },
                }
              : {}),
          }
        }),
      )
      let target: Hex
      let callData: Hex
      let functionName: string
      if (row.kind === 'preorder') {
        ;({ target, callData } = claimPreorderCall(launcher, vid))
        functionName = 'claimUnlockedPreorderMemecoin'
      } else if (row.kind === 'yt') {
        ;({ target, callData } = claimNormalYTCall(launcher, vid))
        functionName = 'claimNormalYT'
      } else {
        // Merged fee card (2026-11-17 user adjudication): the genesis aux-pool fee share
        // (claimNormalFees — fees generated by the genesis-deployed liquidity, distributed
        // by genesis share) rides the same submit as the per-pool LP fee legs (hook
        // claimFeesCore, one leg per pool key with pending fees). All legs batch as one:
        // external wallets a single wallet_sendCalls bundle, embedded wallets the type-4
        // session kernel. A routerless deployment still claims the aux share alone.
        const legs: BatchExecution[] = []
        if (entitlements?.fees != null) legs.push(claimNormalFeesCall(launcher, vid))
        const router = session.contracts.MemeverseSwapRouter as Hex | undefined
        const { uAsset, memecoin, pol } = session.verse
        const pairs: Array<[Hex, Hex]> = []
        const lanePair = (a: unknown, b: unknown) => {
          if (usableToken(a) && usableToken(b) && a.toLowerCase() !== b.toLowerCase()) {
            pairs.push([a, b])
          }
        }
        lanePair(memecoin, uAsset)
        lanePair(pol, uAsset)
        lanePair(ptRaw, uAsset)
        lanePair(ptRaw, pol)
        // Keys + previews in one batch (preview takes owner as an arg, so aggregate3
        // cannot skew it — only msg.sender-scoped reads must stay outside multicall).
        const decoded =
          router != null && pairs.length > 0
            ? ((await session.client.multicall({
                contracts: pairs.flatMap(([a, b]) => [
                  { address: router, abi: swapRouterAbi, functionName: 'getHookPoolKey', args: [a, b] },
                  { address: router, abi: swapRouterAbi, functionName: 'previewClaimableFees', args: [a, b, eoa] },
                ]),
                allowFailure: true,
              })) as Array<{ status: 'success' | 'failure'; result: unknown } | null>)
            : []
        for (let i = 0; i < pairs.length; i++) {
          const keyRaw = decoded[i * 2]
          const previewRaw = decoded[i * 2 + 1]
          if (keyRaw?.status !== 'success' || previewRaw?.status !== 'success') continue
          const keyTuple = Array.isArray(keyRaw.result)
            ? keyRaw.result
            : Object.values(keyRaw.result as Record<string, unknown>)
          const feeTuple = Array.isArray(previewRaw.result)
            ? previewRaw.result
            : Object.values(previewRaw.result as Record<string, unknown>)
          const key = {
            currency0: keyTuple[0] as Hex,
            currency1: keyTuple[1] as Hex,
            fee: Number(keyTuple[2]),
            tickSpacing: Number(keyTuple[3]),
            hooks: keyTuple[4] as Hex,
          }
          if (BigInt(String(feeTuple[0])) > 0n || BigInt(String(feeTuple[1])) > 0n) {
            legs.push(claimLpFeesCall(key.hooks, key, eoa))
          }
        }
        if (legs.length === 0) {
          // The card's read said claimable; the click-time preview disagrees — an honest
          // degrade beats a no-op transaction.
          setResolveFailed(true)
          return
        }
        const chainId = session.chainId
        const quoteId = `claim:lp:${chainId}:${verseIdParam}:${Date.now()}`
        // The review object is a state-machine anchor only (never rendered — §29).
        const review = {
          chainId,
          account: eoa,
          targetContract: session.hook,
          functionName: 'claimFeesCore',
          inputs: `verse ${verseIdParam}`,
          minOutput: '—',
          fee: '—',
          gasPayer: eoa,
          authorizationChange: '—',
          estimatedGas: '—',
          nativeBalance: '—',
        }
        if (legs.length === 1) {
          // Same §29 direct write as the other claim kinds (no session guards — the legs
          // are hook calls, not Router actions).
          await confirm.request({
            review,
            expectedChainId: chainId,
            batchCallData: legs[0].callData,
            direct: { to: legs[0].target, data: legs[0].callData },
            quoteId,
            minOutput: '—',
            slippageBps: 0,
            deadline: Math.floor(Date.now() / 1000) + 3600,
            manifestVersion: session.manifestVersion,
            crossChain: false,
            writeScope: { kind: 'verse', chainId, verseId: verseIdParam },
          })
          return
        }
        // Multi-pool: route through the batch paths — external wallets run `calls` as one
        // wallet_sendCalls bundle, embedded wallets walk the type-4 session (kernel =
        // delegation target; no Router session guards around hook-only legs).
        await confirm.request({
          account: eoa,
          kernel: session.kernel,
          expectedChainId: chainId,
          batchCallData: encodeKernelExecute(legs),
          calls: legs,
          quoteId,
          minOutput: '—',
          slippageBps: 0,
          deadline: Math.floor(Date.now() / 1000) + 3600,
          manifestVersion: session.manifestVersion,
          crossChain: false,
          writeScope: { kind: 'verse', chainId, verseId: verseIdParam },
        })
        return
      }
      // The review object is a state-machine anchor only (never rendered — §29).
      const spec: WriteSpec = {
        review: {
          chainId,
          account: eoa,
          targetContract: target,
          functionName,
          inputs: `verse ${verseIdParam}`,
          minOutput: '—',
          fee: '—',
          gasPayer: eoa,
          authorizationChange: '—',
          estimatedGas: '—',
          nativeBalance: '—',
        },
        expectedChainId: chainId,
        batchCallData: callData,
        direct: { to: target, data: callData },
        quoteId: `claim:${row.kind}:${chainId}:${verseIdParam}:${Date.now()}`,
        minOutput: '—',
        slippageBps: 0,
        deadline: Math.floor(Date.now() / 1000) + 3600,
        manifestVersion: resolved.config.contracts.abiVersion,
        crossChain: false,
        writeScope: { kind: 'verse', chainId, verseId: verseIdParam },
      }
      await confirm.request(spec)
    } catch {
      setResolveFailed(true)
    } finally {
      setResolving(false)
    }
  }

  function closeDialog(): void {
    confirm.reset()
    setPendingRow(null)
    setPendingSettle(false)
    ctx?.refresh()
  }

  // Per-leg USD reference row (≈$ under each token amount, the swap field's USD voice at
  // card scale): every leg prices at the market it trades on; the YT card's row prices at
  // the NOMINAL settlement-residual derivation instead and carries the ⊙ tip (user
  // adjudication 2026-11-16). Unpriced leg → no row (null 不渲染, never a fabricated $0).
  const legUsdRow = (leg: ClaimRowLeg, nominalTip: boolean) => {
    if (prices == null) return null
    const unit = claimLegUnitUsd(leg.symbol, memecoinSymbol, uAssetSymbol, prices)
    if (unit == null) return null
    return (
      <p className="claim-card__usd" data-numeric>
        ≈ ${formatAmount(leg.amount * unit, locale)}
        {nominalTip ? <SettingsTip text={copy.ytNominalTip} /> : null}
      </p>
    )
  }

  // Fee-distribution legs (page-render snapshot, account-independent): the launcher-held
  // pool fees the sweep distributes. The card exists only while the snapshot read exists
  // (user adjudication 2026-12-05, superseding the standing-card reading): a landed read
  // with zero fees keeps the card with a '--' readout and a disabled CTA — no fees to
  // sweep is a state; a null read (environment failure, or a genesis/refund verse where
  // the pools do not exist) is no data, so the card is absent.
  const settleLegs: ClaimRowLeg[] =
    pendingFees == null
      ? []
      : (
          [
            [pendingFees.meme, memecoinSymbol],
            [pendingFees.uAsset, uAssetSymbol],
            [pendingFees.pol, `POL-${memecoinSymbol}`],
            [pendingFees.pt, `PT-${memecoinSymbol}`],
          ] as Array<[number | null, string | null]>
        )
          .filter((leg): leg is [number, string] => leg[0] != null && leg[0] > 0 && leg[1] != null)
          .map(([amount, symbol]) => ({ amount, symbol }))

  // Fee-distribution sweep (redeemAndDistributeFees): anyone may trigger; the caller is the
  // rewardReceiver. Same §29 direct-write family as the claims, plus the distribution fee
  // quote riding the session probe (click-lane RPC budget).
  async function startSettle(): Promise<void> {
    if (harnessMode || !center.connected || resolving) {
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
      const chainId = executionChainId(viewChain)
      if (!(await ensureExecutionChain(chainId))) {
        setResolveFailed(true)
        return
      }
      const resolved = getClientChainConfig(chainId)
      if (resolved.status !== 'ok' || resolved.config.contracts.status !== 'deployed') {
        setResolveFailed(true)
        return
      }
      const launcher = resolved.config.contracts.addresses.MemeverseLauncher as Hex | undefined
      const reader = resolved.config.contracts.addresses.MemeverseFeePreviewReader as Hex | undefined
      if (!launcher || !reader) {
        setResolveFailed(true)
        return
      }
      const vid = BigInt(verseIdParam)
      const session = await getVerseSession({ provider, chains: [chainId], eoa, verseId: vid })
      // Cross-chain treasury dispatch quote (zero on the local-treasury path); a failed
      // quote never guesses — the write would revert InvalidLzFee on an underfunded value.
      const lzFee = await session.reader
        .read({ address: reader, abi: feePreviewReaderAbi, functionName: 'quoteDistributionLzFee', args: [vid] })
        .then((value) => BigInt(String(value)))
      const { target, value, callData } = redeemFeesCall(launcher, vid, eoa, lzFee)
      // The receipt pays contracts, not the wallet — the sweep's success dialog carries
      // only the ✓ and the hash.
      setClaimRows([])
      const spec: WriteSpec = {
        review: {
          chainId,
          account: eoa,
          targetContract: launcher,
          functionName: 'redeemAndDistributeFees',
          inputs: `verse ${verseIdParam}`,
          minOutput: '—',
          fee: '—',
          gasPayer: eoa,
          authorizationChange: '—',
          estimatedGas: '—',
          nativeBalance: '—',
        },
        expectedChainId: chainId,
        batchCallData: callData,
        direct: { to: target, data: callData, value },
        quoteId: `redeemFees:${chainId}:${verseIdParam}:${Date.now()}`,
        minOutput: '—',
        slippageBps: 0,
        deadline: Math.floor(Date.now() / 1000) + 3600,
        manifestVersion: resolved.config.contracts.abiVersion,
        crossChain: false,
        writeScope: { kind: 'verse', chainId, verseId: verseIdParam },
      }
      await confirm.request(spec)
    } catch {
      setResolveFailed(true)
    } finally {
      setResolving(false)
    }
  }

  // The settle dialog must NOT read as a wallet payout (user adjudication 2026-11-17): the
  // ledger form's token rows did. Custom body = destinations first (vault / treasury &
  // participants / burn), then the one value the caller actually receives — the executor
  // reward. Per-leg precision (gov vs participant split) is leverage-snapshot-dependent and
  // deliberately not shown; the destinations are the contract-fixed facts.
  const confirmReview: ConfirmReview = pendingSettle
    ? {
        kind: 'custom',
        flush: true,
        content: (
          <FeeSettleConfirmBody
            locale={locale}
            executorRewardUAsset={pendingFees?.executorRewardUAsset ?? null}
            memecoinSymbol={memecoinSymbol}
            uAssetSymbol={uAssetSymbol}
            destinations={pendingFees?.destinations ?? null}
          />
        ),
      }
    : pendingRow
    ? {
        kind: 'ledger',
        nameplate: {
          title: copy[rowTitleKey(pendingRow.kind)],
        },
        legs: [pendingRow.main, ...pendingRow.extra].map((leg) => {
          const parts = amountParts(leg.amount, locale)
          return {
            symbol: leg.symbol,
            amount: (
              <>
                <span>{parts.int}</span>
                {/* the dot gets its own span so CSS can pull the mono cell in on both sides */}
                {parts.frac ? (
                  <>
                    <span className="claim-confirm__amount-dot">.</span>
                    <span>{parts.frac}</span>
                  </>
                ) : null}
                {parts.tier ? (
                  <span className="claim-confirm__amount-tier">{parts.tier}</span>
                ) : null}
              </>
            ),
          }
        }),
      }
    : { kind: 'custom', content: null }

  return (
    <div className="claim-center" {...warmInteraction}>
      {/* Two reachable faces: the card list (personal rows from the wallet read and/or the
          fee-distribution card from the page-render snapshot) and the failed copy of a
          re-read that failed after success. Connect/wrong-chain/reading/empty slots are
          gone: those states hide the tab entirely instead of rendering a copy. A null fee
          snapshot is no data, so its card is absent (user adjudication 2026-12-05). */}
      {failed ? (
        <p className="claim-center__empty">{copy.claimFailed}</p>
      ) : rows.length > 0 || pendingFees != null ? (
        <ul className="claim-cards">
          {rows.map((row) => (
            <li
              key={row.kind}
              className="claim-card"
              data-kind={row.kind}
              data-ready={row.claimable ? 'true' : 'false'}
            >
              <header className="claim-card__head">
                <strong className="claim-card__title">{copy[rowTitleKey(row.kind)]}</strong>
                {row.progress != null ? (
                  <span className="claim-card__status">
                    <span className="ax-signal-dot" aria-hidden="true" />
                    {copy.claimStatusUnlocking}
                  </span>
                ) : null}
              </header>
              {/* Readout = the ledger anatomy: micro label, then the leg grid (two readouts
                  per row, no hero/extra split on the face); the preorder card's total rides
                  as the right-anchored co-primary readout (the twin-well head's
                  market-column grammar) */}
              <div className="claim-card__readout">
                <div className="claim-card__primary">
                  <span className="pol-label">{copy.claimableLabel}</span>
                  {/* Legs flow two per row (2026-11-16 user adjudication — the single stacked
                      column wasted card width, and the "+" ledger prefix read as noise): one
                      cell per leg, the ≈$ row locked inside its cell so it can never drift to
                      a neighbour. No hero/extra split on the face — equal-basis legs keep the
                      same-size grammar (2026-10-30), now as grid cells. */}
                  <div className="claim-card__legs">
                    <div className="claim-card__leg">
                      <p className="claim-card__amount" data-numeric>
                        {formatCompactAmount(row.main.amount, locale)}{' '}
                        <span className="claim-card__unit ax-ticker">{row.main.symbol}</span>
                      </p>
                      {legUsdRow(row.main, row.kind === 'yt')}
                    </div>
                    {row.extra.map((leg) => (
                      <div key={leg.symbol} className="claim-card__leg">
                        <p className="claim-card__amount" data-numeric>
                          {formatCompactAmount(leg.amount, locale)}{' '}
                          <span className="claim-card__unit ax-ticker">{leg.symbol}</span>
                        </p>
                        {legUsdRow(leg, false)}
                      </div>
                    ))}
                  </div>
                </div>
                {row.kind === 'preorder' && row.total != null ? (
                  <div className="claim-card__total">
                    <span className="pol-label">{copy.claimPreorderTotalLabel}</span>
                    <p className="claim-card__amount" data-numeric>
                      {formatCompactAmount(row.total, locale)}{' '}
                      <span className="claim-card__unit ax-ticker">
                        {entitlements?.memecoinSymbol ?? ''}
                      </span>
                    </p>
                    {entitlements ? (
                      legUsdRow(
                        { amount: row.total, symbol: entitlements.memecoinSymbol },
                        false,
                      )
                    ) : null}
                  </div>
                ) : null}
              </div>
              {row.kind === 'preorder' ? (
                <div className="claim-card__vest">
                  {row.progress != null ? (
                    <div className="claim-card__meter">
                      <div className="claim-card__meter-row">
                        <span className="pol-label">{copy.claimUnlockedLabel}</span>
                        <span className="claim-card__meter-pct" data-numeric>
                          {Math.round(row.progress * 100)}%
                        </span>
                      </div>
                      <span
                        className="claim-card__meter-track"
                        role="progressbar"
                        aria-label={copy.claimPreorderNote}
                        aria-valuenow={Math.round(row.progress * 100)}
                        aria-valuemin={0}
                        aria-valuemax={100}
                      >
                        <span
                          className="claim-card__meter-fill"
                          style={{ inlineSize: `${Math.min(100, Math.round(row.progress * 100))}%` }}
                        />
                      </span>
                    </div>
                  ) : null}
                </div>
              ) : null}
              <div className="claim-card__actions">
                <p className="claim-card__note">{copy[rowNoteKey(row.kind)]}</p>
                <Button
                  variant="outline"
                  className="claim-card__cta"
                  {...ctaBusyProps(claimBusy)}
                  disabled={!claimBusy && (harnessMode || !row.claimable || tx.running)}
                  onClick={() => {
                    // Busy keeps the button clickable (it stays lit). While a claim or the
                    // settle is being prepared, a click here must neither start a second
                    // preparation nor retarget the review body at this row — the card would
                    // show this row's legs over the other row's signed spec.
                    if (claimBusy) return
                    // Embedded wallets review here (the shared dialog opens with the row and
                    // enables Confirm once the prepared spec lands); external wallets go
                    // straight to their own confirmation.
                    if (tx.walletKind !== 'external') setPendingRow(row)
                    void startClaim(row)
                  }}
                >
                  {claimBusy ? (
                    <CtaBusyLabel locale={locale} action={copy.claimCta} />
                  ) : (
                    copy.claimCta
                  )}
                </Button>
              </div>
            </li>
          ))}
          {/* Fee-distribution card (user adjudication 2026-11-17, revised 2026-12-05): the
              sweep trigger exists for the verse's whole locked/unlocked life, but the card
              follows its data — a landed snapshot renders it with or without wallet
              entitlements (protocol-level legs, every other card stays conditional), zero
              fees keep it with a '--' readout and a disabled CTA, and a null snapshot means
              no data, so the card is absent. Card anatomy mirrors the claim cards; the note
              carries the distribution destinations + executor reward. */}
          {pendingFees != null ? (
            <li className="claim-card" data-kind="fee-settle" data-ready="false">
              <header className="claim-card__head">
                <strong className="claim-card__title">{copy.feeSettleTitle}</strong>
              </header>
              <div className="claim-card__readout">
                <div className="claim-card__primary">
                  <span className="pol-label">{copy.feeSettleLabel}</span>
                  {settleLegs.length > 0 ? (
                    <div className="claim-card__legs">
                      {settleLegs.map((leg) => (
                        <div key={leg.symbol} className="claim-card__leg">
                          <p className="claim-card__amount" data-numeric>
                            {formatCompactAmount(leg.amount, locale)}{' '}
                            <span className="claim-card__unit ax-ticker">{leg.symbol}</span>
                          </p>
                          {legUsdRow(leg, false)}
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="claim-card__amount" data-numeric>
                      --
                    </p>
                  )}
                </div>
              </div>
              <div className="claim-card__actions">
                {/* Sweep decision inputs (user ask 2026-11-17): the distribution may route
                    cross-chain — the caller must see the native cost and the incentive BEFORE
                    clicking. Both degrade alone (a null read drops its row; a zero reward is a
                    real value and stays — sweeping at a net cost is a decision, not a surprise). */}
                {pendingFees?.lzFeeNative != null && BigInt(pendingFees.lzFeeNative) > 0n ? (
                  <p className="claim-card__meta" data-numeric>
                    <span className="pol-label dao-fee-label">
                      {copy.feeSettleLzFee}
                      <SettingsTip text={copy.feeSettleLzFeeTip} />
                    </span>
                    <span>
                      ≈ {trimNative(formatUnits(BigInt(pendingFees.lzFeeNative), 18))}{' '}
                      {nativeSymbol}
                    </span>
                  </p>
                ) : null}
                {pendingFees?.executorRewardUAsset != null ? (
                  <p className="claim-card__meta" data-numeric>
                    <span className="pol-label">{copy.feeSettleReward}</span>
                    <span>
                      ≈ {formatAmount(pendingFees.executorRewardUAsset, locale)} {uAssetSymbol ?? ''}
                    </span>
                  </p>
                ) : null}
                <p className="claim-card__note">{copy.daoFeeNote}</p>
                <Button
                  variant="outline"
                  className="claim-card__cta"
                  {...ctaBusyProps(claimBusy)}
                  disabled={
                    !claimBusy &&
                    (harnessMode ||
                      (center.connected && (settleLegs.length === 0 || tx.running || confirm.open)))
                  }
                  onClick={() => {
                    // Busy keeps the button clickable (it stays lit); startSettle would read the
                    // click as a re-entry and raise the failure line.
                    if (claimBusy) return
                    if (!center.connected) {
                      center.connectAction()
                      return
                    }
                    // Arm the settle copy for the whole dialog family (progress/receipt titles
                    // and the custom review body). External wallets skip the in-site review but
                    // still open the progress/receipt pair, which must not say "Confirm Claim".
                    setPendingSettle(true)
                    void startSettle()
                  }}
                >
                  {claimBusy ? (
                    <CtaBusyLabel locale={locale} action={copy.daoFeeSettle} />
                  ) : center.source === 'real' && !center.connected ? (
                    copy.swapCta
                  ) : (
                    copy.daoFeeSettle
                  )}
                </Button>
              </div>
            </li>
          ) : null}
        </ul>
      ) : null}
      {resolveFailed ? <FieldError>{common.degrade.errorBody}</FieldError> : null}
      <TxConfirmDialog
        locale={locale}
        confirm={confirm}
        title={pendingSettle ? copy.feeSettleTitle : copy.claimDialogTitle}
        confirmLabel={copy.claimCta}
        reviseLabel={common.back}
        review={confirmReview}
        onClose={closeDialog}
        footer={resolveFailed ? <FieldError>{common.degrade.errorBody}</FieldError> : null}
      />
      {/* Feedback pair (dialog stacking discipline): progress = its own button-less dialog
          stacked on the confirm dialog (always second-to-last); confirmed yields to the
          generic receipt dialog, the last one. */}
      <TxProgressDialog
        locale={locale}
        title={pendingSettle ? copy.feeSettleTitle : copy.claimDialogTitle}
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
        title={pendingSettle ? copy.feeSettleDoneTitle : copy.claimDoneTitle}
        lead={pendingSettle ? copy.feeSettleDoneLead : copy.claimDoneLead}
        accent={pendingSettle ? copy.feeSettleDoneAccent : copy.claimDoneAccent}
        rows={claimRows}
        txHash={receipt?.hash}
        txChainId={receipt?.chainId}
        receiptLogs={receipt?.logs ?? null}
        open={successOpen}
        onOpenChange={(next) => {
          setSuccessOpen(next)
          if (!next) closeDialog()
        }}
      />
    </div>
  )
}
