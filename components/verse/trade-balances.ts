'use client'

// Verse-scoped wallet balance probe (trade desk supply sides, POL/PT/YT holdings, four-pool LP
// and the yield vault's account state). Personal values never ride the SSR path — the server
// renders accountless slots and this probe fills them once a wallet address exists. Transport
// = the chain-scoped browser RPC: the view chain's data is wallet-independent (a wallet on
// any chain, or none, must see the same page data); the address rides as a parameter.
//
// Transport: every read rides Multicall3 batches (same discipline as the server data layer,
// bounded ≤50 calls per eth_call) — three dependency-ordered batches resolve PT/YT+reserve,
// then LP token addresses, then balances/vault/queue, ~4 round trips instead of 20+ parallel
// requests (parallel bursts are what trip public-RPC rate limits, the transient failures
// that would otherwise pin the card at '--').
//
// Shared runs: one page mounts far more probe consumers than distinct read shapes (the dialog
// group alone mounts several instances over the same verse), so concurrent probes of the same
// (chain, verse, account, uAsset) join ONE in-flight network run — a confirmed write (and each
// settle-window re-read it schedules) costs one batch set instead of one per mount. Reads are
// public chain state, so sharing cannot mix identities; the account is part of the key.
//
// Failure isolation: optional legs (PT/YT resolution, PSM reserve, vault state, LP tokens)
// map to their absent slots instead of blanking the whole probe — a verse without those
// deployments must not cost the swap panel its core Balance rows (allowFailure keeps a
// reverted call per-call). A failed core leg (memecoin/uAsset/pol) keeps the '--' slot rather
// than fabricating a zero balance, and a failed run retries a bounded number of times, then
// re-arms on a slow clock — a transient transport failure (public-RPC rate limit) recovers on
// its own within minutes, so the pin must turn into a delay instead of lasting the visit.
import { useEffect, useRef, useState } from 'react'
import { formatUnits, type Abi, type Hex } from 'viem'

import { erc20ReadAbi } from '@/lib/web3/abis/erc20-read'
import { psmAbi } from '@/lib/web3/abis/psm'
import { splitterAbi } from '@/lib/web3/abis/splitter'
import { swapRouterAbi } from '@/lib/web3/abis/swap-router'
import { yieldVaultAbi } from '@/lib/web3/abis/yield-vault'
import { getBrowserReadClient } from '@/lib/web3/browser-rpc'
import { getClientChainConfig } from '@/lib/web3/chains'

import {
  peekStaticCall,
  readVerseAddresses,
  rememberStaticCall,
  type ContractReader,
} from '@/lib/web3/execution-reads'
import { useAccountCenter } from '../global/use-account-center'
import { useVerseExecChain } from './view-exec-chain'
import { useVerseWriteNonce } from '../global/verse-write-signal'
import { canPollLive as canRetryNow } from './verse-safe-a-poll-availability'

// Probe retry policy (researched baseline): viem's transport-level 150ms·2^n is too fast for an
// attempt that is a whole ~4-request batch set; TanStack Query's 1s→2s→4s→…→30s cap is the
// closest analog, paced one notch gentler here — fast phase 2s→4s→8s, then a 60s floor forever.
// The floor bounds steady-state cost at one batch set per minute per scope (same-key consumers
// share one timer and one deduped probe)
// while keeping a sustained provider outage self-healing; ±25% jitter desynchronizes coincident
// retries across tabs and
// users on shared-no-quota public RPCs. All errors retry: misreading a deterministic revert as
// transient costs one batch set per minute, the reverse misread pins real balances — the
// asymmetry favors blind retry.
const PROBE_RETRIES = 3
const PROBE_RETRY_BASE_MS = 2_000
const PROBE_REARM_MS = 60_000
const PROBE_JITTER = 0.25

const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000'

/** Mirrors MemecoinYieldVault.MAX_REDEEM_REQUESTS: the queue enforces this cap on enqueue, so
 *  indices beyond 5 cannot hold entries (the public mapping-array getter reverts out of range). */
const VAULT_QUEUE_DEPTH = 5

/** Exact wallet read for one token leg: the raw smallest-unit integer plus the token's
 * decimals. Balance gates, Max fills and balance displays derive from these integers —
 * float64 can represent a real balance only approximately (Number(formatUnits()) rounds,
 * a Max prefill re-parsed from a rounded float can exceed the true balance), so when the
 * exact read landed it must win over every number field below. */
export type ExactTokenBalance = { base: bigint; decimals: number }

/** Zero leg for an optional token that resolved as absent on-chain (no POLend → no PT/YT
 * deployment): gates fail-closed identically at any decimals, mirroring the float paths' 0. */
const EXACT_ABSENT: ExactTokenBalance = { base: 0n, decimals: 18 }

export type VerseBalancesExact = {
  memecoin: ExactTokenBalance | null
  uAsset: ExactTokenBalance | null
  pol: ExactTokenBalance | null
  pt: ExactTokenBalance | null
  yt: ExactTokenBalance | null
  /** PSM-paired reserve (USDC); absent when the family has no PSM pair on this chain */
  reserve?: ExactTokenBalance
  /** Four-pool LP token balances (UniswapLP clones, 18-dec); per-pool null=read failed/absent */
  lp: {
    main: ExactTokenBalance | null
    'pol-uasset': ExactTokenBalance | null
    'pt-uasset': ExactTokenBalance | null
    'pt-pol': ExactTokenBalance | null
  }
  /** Yield vault account state; null=the verse has no vault or the read failed */
  vault: {
    shares: ExactTokenBalance
    /** Vault-wide share rate raw (convertToAssets(1e18): assets per 1e18 raw shares, the
     *  same 18-dec formula as the server snapshot); null=read failed — bigint previews fall
     *  back to the float path */
    assetsPerShare: bigint | null
    /** Matured withdrawable assets (claimableRedeemRequest converted through the share rate) */
    claimableTotal: ExactTokenBalance
  } | null
}

export type VerseBalances = {
  memecoin: number
  uAsset: number
  pol: number
  pt: number
  yt: number
  /** PSM-paired reserve (USDC); absent when the family has no PSM pair on this chain */
  reserve?: number
  /** Four-pool LP token balances (UniswapLP clones, 18-dec); per-pool null=read failed */
  lp: {
    main: number | null
    'pol-uasset': number | null
    'pt-uasset': number | null
    'pt-pol': number | null
  }
  /** Four-pool LP total supplies (pool-share denominators); per-pool null=token
   * absent/read failed — the share readout degrades to its LP-amount-only face */
  lpSupply: {
    main: number | null
    'pol-uasset': number | null
    'pt-uasset': number | null
    'pt-pol': number | null
  }
  /** Yield vault account state; null=the verse has no vault or the read failed */
  vault: {
    shares: number
    /** Vault-wide share rate (convertToAssets(1e18), same formula as the server snapshot);
     *  null=read failed — the rate rows keep the SSR value */
    assetsPerShare: number | null
    /** Matured withdrawable assets (claimableRedeemRequest converted through the share rate) */
    claimableTotal: number
    pending: Array<{
      lockedAssets: number
      requestedAt: string
      maturesAt: string
      ready: boolean
      remainingMs: number
    }>
  } | null
  /** Exact wallet reads (raw base units + decimals). The number fields above are the
   * sample-sample fallback's shape: a gate/prefill must prefer the exact leg whenever its
   * consumer's probe landed and the leg resolved. */
  exact: VerseBalancesExact
}

/** One contract read inside a multicall batch; the index it lands at is the mapping key */
type ProbeCall = { address: Hex; abi: Abi; functionName: string; args?: unknown[] }

/** viem allowFailure slot: per-call revert stays per-call, never fails the whole batch */
type ProbeSlot = { status: 'success'; result: unknown } | { status: 'failure' }

/** Everything one network run needs; identical tuples share the in-flight run */
type ProbeDeps = {
  execChain: number
  account: Hex
  verseId: string
  uAssetSymbol?: string
}

/** One full probe network run: resolve PT/YT + reserve, resolve LP addresses, then read
 * balances/vault/queue. Rides the chain-scoped browser RPC — the view chain's data is
 * wallet-independent (a wallet on any chain, or none, must see the same page data).
 * Throws on any failed run (transport error or failed core leg) — per-consumer
 * nulling/retry is the hook's concern, not the shared run's. */
async function probeVerseBalances(deps: ProbeDeps): Promise<VerseBalances> {
  const { execChain, account, verseId, uAssetSymbol } = deps
  const chainResolved = getClientChainConfig(execChain)
  if (
    chainResolved.status !== 'ok' ||
    chainResolved.config.contracts.status !== 'deployed' ||
    !getBrowserReadClient(execChain)
  ) {
    throw new Error(`outrun: chain ${execChain} has no deployed contracts to probe`)
  }
  const client = getBrowserReadClient(execChain)!
  const reader: ContractReader = { read: (params) => client.readContract(params) as Promise<unknown> }
  const contracts = chainResolved.config.contracts.addresses as Record<string, string>
  const verse = await readVerseAddresses(
    reader,
    contracts.MemeverseLauncher as Hex,
    BigInt(verseId),
  )
  const psm =
    uAssetSymbol != null ? (contracts[`OutrunPSM.${uAssetSymbol}`] as Hex | undefined) : undefined
  const splitter = contracts.POLSplitter as Hex | undefined
  const router = contracts.MemeverseSwapRouter as Hex | undefined

  const batchOf = async (list: ProbeCall[]): Promise<ProbeSlot[]> =>
    list.length === 0
      ? []
      : ((await client.multicall({
          // Heterogeneous contracts: viem's inference wants a per-call tuple; the shapes
          // are structurally valid, results are consumed per-index with per-slot casts
          contracts: list as unknown as Parameters<typeof client.multicall>[0]['contracts'],
          allowFailure: true,
        })) as unknown as ProbeSlot[])
  const pushTo = (list: ProbeCall[]) => (call: ProbeCall) => {
    list.push(call)
    return list.length - 1
  }
  const hasZeroAddress = (value: unknown): boolean =>
    typeof value === 'string'
      ? value.toLowerCase() === ZERO_ADDRESS
      : Array.isArray(value) &&
        value.some((item) => typeof item === 'string' && item.toLowerCase() === ZERO_ADDRESS)
  // 部署期拓扑（PT/YT、PSM reserve、LP 代币）走部署期常量缓存：命中项直接复用，
  // 未命中项仍合并成一次 multicall，冷启动不增加往返，热探测跳过整个前置批次。
  const staticBatch = async (list: ProbeCall[]): Promise<ProbeSlot[]> => {
    const slots: ProbeSlot[] = Array.from({ length: list.length }, () => ({ status: 'failure' }))
    const misses: number[] = []
    const cached: Promise<void>[] = []
    list.forEach((call, index) => {
      const hit = peekStaticCall(execChain, call)
      if (hit) {
        cached.push(
          hit.then(
            (value) => {
              slots[index] = { status: 'success', result: value }
            },
            () => {
              slots[index] = { status: 'failure' }
            },
          ),
        )
      } else {
        misses.push(index)
      }
    })
    if (misses.length > 0) {
      const batch = await batchOf(misses.map((index) => list[index]!))
      misses.forEach((callIndex, slotIndex) => {
        const slot = batch[slotIndex] ?? { status: 'failure' }
        slots[callIndex] = slot
        if (slot.status === 'success' && !hasZeroAddress(slot.result)) {
          rememberStaticCall(execChain, list[callIndex]!, slot.result)
        }
      })
    }
    if (cached.length > 0) await Promise.all(cached)
    return slots
  }

  // Batch 1 — optional resolution legs. PT/YT addresses and the PSM reserve feed the
  // later batches' token lists, so they resolve first in their own single call.
  const resolveCalls: ProbeCall[] = []
  const resolvePush = pushTo(resolveCalls)
  const ptIdx = splitter
    ? resolvePush({ address: splitter, abi: splitterAbi, functionName: 'getPTAndYT', args: [BigInt(verseId)] })
    : -1
  const reserveIdx = psm ? resolvePush({ address: psm, abi: psmAbi, functionName: 'reserveToken' }) : -1
  const resolved = await staticBatch(resolveCalls)
  const slotOf =
    (slots: ProbeSlot[]) =>
    (index: number): { hit: boolean; value: unknown } => {
      if (index < 0) return { hit: false, value: undefined }
      const slot = slots[index]
      return slot != null && slot.status === 'success' ? { hit: true, value: slot.result } : { hit: false, value: undefined }
    }
  const resolveSlot = slotOf(resolved)
  const ptAndYt =
    ptIdx >= 0 && resolveSlot(ptIdx).hit ? (resolveSlot(ptIdx).value as [Hex, Hex]) : null
  const reserveToken =
    reserveIdx >= 0 && resolveSlot(reserveIdx).hit ? (resolveSlot(reserveIdx).value as Hex) : null
  // A verse without POLend leverage resolves PT/YT as zero addresses (the splitter does
  // not revert) — those legs read as "no such token", same as a missing contract
  const [ptRaw, ytRaw] = ptAndYt ?? [null, null]
  const pt = ptRaw != null && ptRaw !== ZERO_ADDRESS ? ptRaw : null
  const yt = ytRaw != null && ytRaw !== ZERO_ADDRESS ? ytRaw : null

  // Batch 2 — four-pool LP token addresses (pairs over the verse's five tokens, PT
  // resolved above). The addresses are inputs to batch 3's LP balance legs.
  const lpOf: Array<['main' | 'pol-uasset' | 'pt-uasset' | 'pt-pol', Hex, Hex]> = router
    ? ([
        ['main', verse.memecoin, verse.uAsset],
        ['pol-uasset', verse.pol, verse.uAsset],
        ...(pt != null
          ? ([
              ['pt-uasset', pt, verse.uAsset],
              ['pt-pol', pt, verse.pol],
            ] as ['pt-uasset' | 'pt-pol', Hex, Hex][])
          : []),
      ] as Array<['main' | 'pol-uasset' | 'pt-uasset' | 'pt-pol', Hex, Hex]>)
    : []
  const lpCalls: ProbeCall[] = []
  const lpPush = pushTo(lpCalls)
  const lpIndex = new Map<'main' | 'pol-uasset' | 'pt-uasset' | 'pt-pol', number>()
  if (router) {
    for (const [kind, a, b] of lpOf) {
      lpIndex.set(kind, lpPush({ address: router, abi: swapRouterAbi, functionName: 'lpToken', args: [a, b] }))
    }
  }
  const lpResolved = await staticBatch(lpCalls)
  const lpSlot = slotOf(lpResolved)
  // lpToken answers zero addresses for pools that never had liquidity added (it does not
  // revert) — a settled verse with only some of its four pools funded reads the unfunded
  // ones as "no such token", never as a balanceOf target
  const lpAddresses: Array<['main' | 'pol-uasset' | 'pt-uasset' | 'pt-pol', Hex | null]> = lpOf.map(
    ([kind]) => {
      const hit = lpSlot(lpIndex.get(kind) ?? -1)
      return [kind, hit.hit && hit.value !== ZERO_ADDRESS ? (hit.value as Hex) : null]
    },
  )

  const legTokens: Array<{ token: Hex; kind: keyof VerseBalances | 'lpMain' | 'lpPolUAsset' | 'lpPtUAsset' | 'lpPtPol' }> = [
    { token: verse.memecoin, kind: 'memecoin' },
    { token: verse.uAsset, kind: 'uAsset' },
    { token: verse.pol, kind: 'pol' },
  ]
  if (pt != null) legTokens.push({ token: pt, kind: 'pt' })
  if (yt != null) legTokens.push({ token: yt, kind: 'yt' })
  if (reserveToken != null) legTokens.push({ token: reserveToken, kind: 'reserve' })
  const lpKindMap = {
    main: 'lpMain',
    'pol-uasset': 'lpPolUAsset',
    'pt-uasset': 'lpPtUAsset',
    'pt-pol': 'lpPtPol',
  } as const
  for (const [kind, token] of lpAddresses) {
    if (token != null) legTokens.push({ token, kind: lpKindMap[kind] })
  }

  // Batch 3 — balances + decimals for every leg, the LP pools' total supplies, the vault's
  // account cluster and its queue sweep, all in one eth_call
  // (≤ 2×10 leg + 4 lp supply + 4+3 vault + 5 queue ≤ 42).
  // The queue sweep matches MemecoinYieldVault.MAX_REDEEM_REQUESTS=5: no length getter exists,
  // and the public mapping-to-struct-array getter reverts for out-of-range indices (Panic 0x32),
  // so the decode loop below treats the first per-call failure as end-of-queue.
  const calls: ProbeCall[] = []
  const push = pushTo(calls)
  const balIndex = new Map<keyof VerseBalances | 'lpMain' | 'lpPolUAsset' | 'lpPtUAsset' | 'lpPtPol', number>()
  const decIndex = new Map<keyof VerseBalances | 'lpMain' | 'lpPolUAsset' | 'lpPtUAsset' | 'lpPtPol', number>()
  for (const leg of legTokens) {
    balIndex.set(leg.kind, push({ address: leg.token, abi: erc20ReadAbi, functionName: 'balanceOf', args: [account] }))
    decIndex.set(leg.kind, push({ address: leg.token, abi: erc20ReadAbi, functionName: 'decimals' }))
  }
  // LP total supplies (pool-share denominators) — same tokens as the LP balance legs,
  // supply slot instead of the account slot; a pool share needs both, so a supply leg
  // whose decimals slot failed stays null rather than guessing the radix
  const supplyIndex = new Map<'main' | 'pol-uasset' | 'pt-uasset' | 'pt-pol', number>()
  for (const [kind, token] of lpAddresses) {
    if (token != null) {
      supplyIndex.set(kind, push({ address: token, abi: erc20ReadAbi, functionName: 'totalSupply' }))
    }
  }
  const vaultAddr = verse.yieldVault
  const hasVault = vaultAddr != null && vaultAddr !== ZERO_ADDRESS
  const vaultIdx = { shares: -1, claimable: -1, delay: -1, decimals: -1, rate: -1 }
  const queueIdx: number[] = []
  if (hasVault && vaultAddr != null) {
    vaultIdx.shares = push({ address: vaultAddr, abi: yieldVaultAbi, functionName: 'balanceOf', args: [account] })
    vaultIdx.claimable = push({ address: vaultAddr, abi: yieldVaultAbi, functionName: 'claimableRedeemRequest', args: [account] })
    vaultIdx.delay = push({ address: vaultAddr, abi: yieldVaultAbi, functionName: 'REDEEM_DELAY' })
    vaultIdx.decimals = push({ address: vaultAddr, abi: erc20ReadAbi, functionName: 'decimals' })
    // Vault-wide rate, independent of the account cluster: any connected visitor reads the
    // same number, so it rides the batch even when shares/claimable would all read zero
    vaultIdx.rate = push({ address: vaultAddr, abi: yieldVaultAbi, functionName: 'convertToAssets', args: [10n ** 18n] })
    for (let i = 0; i < VAULT_QUEUE_DEPTH; i += 1) {
      queueIdx.push(
        push({ address: vaultAddr, abi: yieldVaultAbi, functionName: 'redeemRequestQueues', args: [account, BigInt(i)] }),
      )
    }
  }
  const results = await batchOf(calls)
  const slot = slotOf(results)

  // Per-leg isolation: a failed optional leg reads as its absent slot (same as a missing
  // contract); a failed core leg must not fabricate 0 — that would read as "no funds" and
  // arm the insufficient-balance CTA, so it fails the run (slot '--' + retry).
  const baseByKind: Record<string, bigint> = {}
  const decimalsByKind: Record<string, number> = {}
  const rows = legTokens.map((leg): [string, number | null] => {
    const bal = slot(balIndex.get(leg.kind) ?? -1)
    const dec = slot(decIndex.get(leg.kind) ?? -1)
    if (bal.hit && dec.hit) {
      const base = BigInt(String(bal.value))
      const decimals = Number(dec.value)
      baseByKind[leg.kind] = base
      decimalsByKind[leg.kind] = decimals
      return [leg.kind, Number(formatUnits(base, decimals))]
    }
    return [leg.kind, null]
  })
  const coreFailed = rows.some(
    ([kind, value]) =>
      value == null && (kind === 'memecoin' || kind === 'uAsset' || kind === 'pol'),
  )
  if (coreFailed) throw new Error('core leg read failed')

  const byKind = Object.fromEntries(rows.filter((row) => row[1] != null)) as Record<string, number>

  // Pool-share denominators: float via the same leg decimals the balances used; a failed
  // supply slot keeps the pool at null (share readout degrades, balance readout unaffected)
  const lpSupply: VerseBalances['lpSupply'] = {
    main: null,
    'pol-uasset': null,
    'pt-uasset': null,
    'pt-pol': null,
  }
  for (const [kind, token] of lpAddresses) {
    if (token == null) continue
    const supplySlot = slot(supplyIndex.get(kind) ?? -1)
    const decimals = decimalsByKind[lpKindMap[kind]]
    if (supplySlot.hit && decimals != null) {
      lpSupply[kind] = Number(formatUnits(BigInt(String(supplySlot.value)), decimals))
    }
  }

  // Vault account state: shares/claimable + the redeem queue with maturity
  // split. The vault is an optional leg — any failed slot in its cluster degrades to the
  // null vault slot instead of blanking the balance rows.
  let vault: VerseBalances['vault'] = null
  let vaultExact: VerseBalancesExact['vault'] = null
  if (hasVault && vaultAddr != null) {
    const shares = slot(vaultIdx.shares)
    const claimable = slot(vaultIdx.claimable)
    const delay = slot(vaultIdx.delay)
    const vDec = slot(vaultIdx.decimals)
    const rateSlot = slot(vaultIdx.rate)
    if (shares.hit && claimable.hit && delay.hit && vDec.hit) {
      const shareDecimals = Number(vDec.value)
      const claimableShares = BigInt(String(claimable.value))
      // convertToAssets depends on claimableShares, so it rides its own conditional
      // read; failure degrades the vault leg only
      let claimableAssetsRaw = 0n
      let convertOk = true
      if (claimableShares > 0n) {
        try {
          claimableAssetsRaw = BigInt(
            String(
              await reader.read({
                address: vaultAddr,
                abi: yieldVaultAbi,
                functionName: 'convertToAssets',
                args: [claimableShares],
              }),
            ),
          )
        } catch {
          convertOk = false
        }
      }
      if (convertOk) {
        const delayMs = Number(BigInt(String(delay.value))) * 1000
        const pending: Array<{
          lockedAssets: number
          requestedAt: string
          maturesAt: string
          ready: boolean
          remainingMs: number
        }> = []
        for (let i = 0; i < VAULT_QUEUE_DEPTH; i += 1) {
          const entry = slot(queueIdx[i] ?? -1)
          if (!entry.hit) break
          const [lockedAssets, requestTime] = entry.value as [bigint, bigint, bigint]
          if (lockedAssets <= 0n) break
          const maturesMs = Number(requestTime) * 1000 + delayMs
          const nowMs = Date.now()
          pending.push({
            // lockedAssets is the vault ASSET amount frozen by requestRedeem
            // (_convertToAssets(shares)); it carries memecoin decimals, not share decimals
            lockedAssets: Number(formatUnits(lockedAssets, decimalsByKind.memecoin)),
            requestedAt: new Date(Number(requestTime) * 1000).toISOString(),
            maturesAt: new Date(maturesMs).toISOString(),
            ready: maturesMs <= nowMs,
            remainingMs: Math.max(0, maturesMs - nowMs),
          })
        }
        vault = {
          shares: Number(formatUnits(BigInt(String(shares.value)), shareDecimals)),
          assetsPerShare: rateSlot.hit ? Number(formatUnits(BigInt(String(rateSlot.value)), 18)) : null,
          claimableTotal: Number(formatUnits(claimableAssetsRaw, decimalsByKind.memecoin)),
          pending,
        }
        vaultExact = {
          shares: { base: BigInt(String(shares.value)), decimals: shareDecimals },
          assetsPerShare: rateSlot.hit ? BigInt(String(rateSlot.value)) : null,
          // claimableAssetsRaw is asset-denominated (convertToAssets output): it carries
          // the vault ASSET's decimals, not the share decimals — only .base is consumed
          // today, but a future formatBaseUnits/gate here must divide by the asset radix
          claimableTotal: { base: claimableAssetsRaw, decimals: decimalsByKind.memecoin },
        }
      }
    }
  }

  const exactLeg = (kind: string): ExactTokenBalance | null =>
    baseByKind[kind] != null ? { base: baseByKind[kind], decimals: decimalsByKind[kind] } : null
  return {
    memecoin: byKind.memecoin,
    uAsset: byKind.uAsset,
    pol: byKind.pol,
    pt: byKind.pt ?? 0,
    yt: byKind.yt ?? 0,
    ...(byKind.reserve != null ? { reserve: byKind.reserve } : {}),
    lp: {
      main: byKind.lpMain ?? null,
      'pol-uasset': byKind.lpPolUAsset ?? null,
      'pt-uasset': byKind.lpPtUAsset ?? null,
      'pt-pol': byKind.lpPtPol ?? null,
    },
    lpSupply,
    vault,
    exact: {
      // Core legs are guaranteed present (the coreFailed early-return above); optional
      // legs mirror their float counterparts: absent PT/YT read as the zero leg, absent
      // LP/reserve stay null so the sample fallback keeps deciding.
      memecoin: exactLeg('memecoin'),
      uAsset: exactLeg('uAsset'),
      pol: exactLeg('pol'),
      pt: exactLeg('pt') ?? EXACT_ABSENT,
      yt: exactLeg('yt') ?? EXACT_ABSENT,
      ...(exactLeg('reserve') != null ? { reserve: exactLeg('reserve') as ExactTokenBalance } : {}),
      lp: {
        main: exactLeg('lpMain'),
        'pol-uasset': exactLeg('lpPolUAsset'),
        'pt-uasset': exactLeg('lpPtUAsset'),
        'pt-pol': exactLeg('lpPtPol'),
      },
      vault: vaultExact,
    },
  }
}

// First caller per key owns the network run; concurrent consumers join the same promise and
// the map self-cleans on settle. A superseded consumer just ignores the awaited result —
// dropping its reference costs nothing, the shared run serves whoever is still current.
const inflightProbes = new Map<string, Promise<VerseBalances>>()

type RetryHub = {
  subscribers: Set<() => void>
  timer: ReturnType<typeof setTimeout> | null
  attempts: number
  /** Latest probe generation for this scope: a run only owns retry state while its token
   *  still matches (a newer run start or a newer failure advances it). */
  generation: number
  /** A failed probe arrived while hidden/offline: retry immediately when visibility/online resumes. */
  waitingForResume: boolean
  onResume: (() => void) | null
}
type ProbeRunToken = { hub: RetryHub; token: number }
const retryHubs = new Map<string, RetryHub>()
const probeRunTokens = new WeakMap<Promise<VerseBalances>, ProbeRunToken>()

function getRetryHub(scope: string): RetryHub {
  let hub = retryHubs.get(scope)
  if (!hub) {
    hub = {
      subscribers: new Set(),
      timer: null,
      attempts: 0,
      generation: 0,
      waitingForResume: false,
      onResume: null,
    }
    retryHubs.set(scope, hub)
  }
  return hub
}

function notifyHub(hub: RetryHub): void {
  hub.waitingForResume = false
  for (const fn of [...hub.subscribers]) fn()
}

function armSharedRetry(scope: string): void {
  const hub = getRetryHub(scope)
  if (hub.subscribers.size === 0 || hub.timer != null) return
  if (!canRetryNow()) {
    hub.waitingForResume = true
    return
  }
  hub.attempts += 1
  const base =
    hub.attempts <= PROBE_RETRIES
      ? PROBE_RETRY_BASE_MS * 2 ** (hub.attempts - 1)
      : PROBE_REARM_MS
  const delay = Math.round(base * (1 - PROBE_JITTER + Math.random() * PROBE_JITTER * 2))
  hub.timer = setTimeout(() => {
    hub.timer = null
    if (!canRetryNow()) {
      hub.waitingForResume = true
      return
    }
    notifyHub(hub)
  }, delay)
}

function beginProbeGeneration(scope: string): ProbeRunToken {
  const hub = getRetryHub(scope)
  hub.generation += 1
  return { hub, token: hub.generation }
}

function armSharedRetryForRun(scope: string, entry: ProbeRunToken | undefined): void {
  const hub = retryHubs.get(scope)
  if (hub == null || entry == null || entry.hub !== hub || entry.token !== hub.generation) return
  // This failure owns the hub until a newer run starts: advancing the generation makes any
  // older in-flight success stale so it cannot cancel the backoff armed here.
  hub.generation += 1
  armSharedRetry(scope)
}

function clearRetryBackoffForRun(scope: string, entry: ProbeRunToken | undefined): void {
  const hub = retryHubs.get(scope)
  if (hub == null || entry == null || entry.hub !== hub || entry.token !== hub.generation) return
  hub.attempts = 0
  hub.waitingForResume = false
  if (hub.timer != null) {
    clearTimeout(hub.timer)
    hub.timer = null
  }
}

function subscribeRetry(scope: string, fn: () => void): () => void {
  const hub = getRetryHub(scope)
  hub.subscribers.add(fn)
  if (hub.onResume === null) {
    hub.onResume = () => {
      if (!canRetryNow() || hub.timer != null || !hub.waitingForResume) return
      notifyHub(hub)
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', hub.onResume)
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('online', hub.onResume)
    }
  }
  return () => {
    hub.subscribers.delete(fn)
    if (hub.subscribers.size > 0) return
    if (hub.timer != null) clearTimeout(hub.timer)
    if (hub.onResume !== null) {
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', hub.onResume)
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('online', hub.onResume)
      }
    }
    retryHubs.delete(scope)
  }
}

/** Local refresh counters belong to individual dialogs. Supersede an older run on the
 *  transition only; including those counters in the key would fragment every later write. */
export function sharedVerseProbe(deps: ProbeDeps, writeNonce = 0, replace = false): Promise<VerseBalances> {
  const scope = `${deps.execChain}:${deps.verseId}:${deps.account}:${deps.uAssetSymbol ?? ''}`
  const key = `${scope}:${writeNonce}`
  const existing = inflightProbes.get(key)
  if (existing && !replace) return existing
  const entry = beginProbeGeneration(scope)
  const run = probeVerseBalances(deps)
    .catch((error: unknown) => {
      console.error('[verse-balances] shared probe run failed', error)
      throw error
    })
    .finally(() => {
      if (inflightProbes.get(key) === run) inflightProbes.delete(key)
    })
  probeRunTokens.set(run, entry)
  inflightProbes.set(key, run)
  return run
}

export function useVerseBalances(input: {
  verseId: string | null
  /** Raise uAsset symbol (PSM reserve lookup); optional — probes without a reserve leg skip it */
  uAssetSymbol?: string
  /** Execution chain to probe: the detail page's view chain for trade desks, the
   *  governance chain for vault surfaces (the vault only exists there) */
  chainId: number
  /** Bumped by the caller on a confirmed write so the post-write balances re-read */
  refreshKey?: number
}): VerseBalances | null {
  const center = useAccountCenter()
  const { execChain } = useVerseExecChain(input.chainId)
  // Match the full read identity before commit: an effect-only reset is too late for Max
  // and balance gates on the first frame after a wallet, chain, verse or asset change.
  const account = center.address
  const scope = `${execChain}:${input.verseId}:${account}:${input.uAssetSymbol ?? ''}`
  const [balances, setBalances] = useState<{ scope: string; value: VerseBalances } | null>(null)
  // The probe rides the chain-scoped browser RPC: the view chain's balances are a wallet-
  // independent read (the connected wallet only lends its address). Without an address the
  // personal slots keep the SSR sample face.
  const active = account != null && input.verseId != null

  // Any identity/scope move (account, exec chain, verse) is the sanctioned reset point —
  // the values describe the previous scope, and the retry budget belongs to that scope too
  // (a same-page verse switch must not inherit the old verse's budget).
  const retries = useRef(0)
  useEffect(() => {
    setBalances(null)
    retries.current = 0
  }, [scope])

  // Only a local refresh without a simultaneous page-wide bump needs to replace the run.
  const previous = useRef<{ scope: string; writeNonce: number; refreshKey?: number } | null>(null)
  const [retryTick, setRetryTick] = useState(0)
  // Any confirmed verse write on this page (another dialog's included) re-reads the batch —
  // balances are shared state across surfaces, the writing component alone must not be the
  // only one that converges
  const writeNonce = useVerseWriteNonce()
  // Keep one subscription per mounted hook across probe/refresh effect reruns so the shared
  // hub's retry budget survives re-renders instead of resetting when subscribers briefly drop.
  useEffect(() => {
    if (!active) return
    return subscribeRetry(scope, () => setRetryTick((tick) => tick + 1))
  }, [scope, active])
  useEffect(() => {
    const verseId = input.verseId
    if (!active || account == null || verseId == null) return
    const last = previous.current
    const replace = last?.scope === scope && last.writeNonce === writeNonce && last.refreshKey !== input.refreshKey
    previous.current = { scope, writeNonce, refreshKey: input.refreshKey }
    let cancelled = false
    const fail = (entry: ProbeRunToken | undefined) => {
      setBalances(null)
      retries.current += 1
      // Shared per-scope backoff prevents 10+ mounted consumers from firing independent
      // jittered retry storms that defeat in-flight dedup during RPC outages. Only a failure
      // that still owns the scope's generation arms the timer.
      armSharedRetryForRun(scope, entry)
    }
    void (async () => {
      const run = sharedVerseProbe(
        { execChain, account: account as Hex, verseId, uAssetSymbol: input.uAssetSymbol },
        writeNonce,
        replace,
      )
      const entry = probeRunTokens.get(run)
      try {
        const next = await run
        if (cancelled) return
        retries.current = 0
        clearRetryBackoffForRun(scope, entry)
        setBalances({ scope, value: next })
      } catch {
        if (cancelled) return
        fail(entry)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [scope, active, account, execChain, input.verseId, input.uAssetSymbol, input.refreshKey, retryTick, writeNonce])

  return active && balances?.scope === scope ? balances.value : null
}
