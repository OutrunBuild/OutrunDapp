'use client'

// Cross-chain balance prefilter for the portfolio assets section: the section is cross-chain by
// contract ("Balances by chain — bridging moves them between chains"), but the wallet provider
// serves exactly one chain. The other deployed testnet chains read through lib/web3/
// browser-rpc.ts's per-chain endpoint table (multi-endpoint failover transport, credential-free
// by construction; no execution ever targets these clients — writes stay wallet-provider-bound
// on their execution chain). One Promise.all round per chain (viem aggregates same-tick readContracts
// into one Multicall3 batch); a failing chain contributes no legs (per-chain error isolation,
// brief §8) and is not cached — the next run retries. Raw balances cache per chain+account with
// a short TTL; rows rebuild against the current price table at read time. CDP/savings/vault/
// participations read every chain through the all-chain ledger; their writes stay bound to the
// row chain (the portfolio is not scoped to the header page chain).

import { useEffect, useLayoutEffect, useMemo, useState } from 'react'
import { formatUnits, type Hex } from 'viem'

import type { WalletAsset } from '@/lib/data/site-data'
import { erc20ReadAbi } from '@/lib/web3/abis/erc20-read'
import { getBrowserReadClient } from '@/lib/web3/browser-rpc'
import { getClientChainConfig } from '@/lib/web3/chains'

import { executionChainId } from '@/lib/web3/chains'
import { useAccountCenter } from '../global/use-account-center'
import { usePageChain } from '../global/page-chain-provider'
import { useLivePresence, useLiveProbeAttempt } from '../global/live-presence'
import { useVerseWriteNonce } from '../global/verse-write-signal'
import {
  assetRowsFromLegs,
  CREDIT_PREFIX,
  UASSET_FAMILIES,
  UASSET_PREFIX,
  type AllChainLedger,
  type UsdPriceTable,
} from './live-balances'

const LEGS_TTL_MS = 30_000

/** Minimal read surface the fetcher needs (test seam): batch-read balanceOf + decimals for a
 *  token list; per-token nulls mean "leg unreadable" and drop that leg (never a zero row) */
export type CrossChainReader = {
  readErc20Balances(
    tokens: ReadonlyArray<{ address: Hex; account: string }>,
  ): Promise<Array<{ balance: bigint | null; decimals: number | null }>>
}

function defaultReader(chainId: number): CrossChainReader | null {
  const client = getBrowserReadClient(chainId)
  if (client == null) return null
  return {
    async readErc20Balances(tokens) {
      const results = (await Promise.all(
        tokens.flatMap((token) => [
          client.readContract({
            address: token.address,
            abi: erc20ReadAbi,
            functionName: 'balanceOf',
            args: [token.account],
          }),
          client.readContract({
            address: token.address,
            abi: erc20ReadAbi,
            functionName: 'decimals',
          }),
        ]),
      )) as unknown[]
      return tokens.map((_, index) => ({
        balance: typeof results[index * 2] === 'bigint' ? (results[index * 2] as bigint) : null,
        decimals: typeof results[index * 2 + 1] === 'number' ? (results[index * 2 + 1] as number) : null,
      }))
    },
  }
}

type RawLeg = { symbol: string; kind: 'uasset' | 'credit'; rawAmount: bigint; decimals: number }
type LegEntry = { legs: RawLeg[]; fetchedAt: number }

const legsCache = new Map<string, LegEntry>()
const inflightLegs = new Map<string, Promise<RawLeg[] | null>>()

function legsCacheKey(chainId: number, account: string, writeNonce: number): string {
  return `${chainId}|${account.toLowerCase()}:${writeNonce}`
}

/** One chain's uAsset/GenesisCredit balances: balanceOf + decimals per deployed token, issued
 *  same-tick so viem's multicall batching folds them into one eth_call. Returns null on any
 *  transport failure (caller treats it as "no legs this chain" and does not cache). */
export async function fetchCrossChainLegs(
  chainId: number,
  account: string,
  reader?: CrossChainReader,
): Promise<RawLeg[] | null> {
  const resolved = getClientChainConfig(chainId)
  if (resolved.status !== 'ok' || resolved.config.contracts.status !== 'deployed') return []
  const addresses = resolved.config.contracts.addresses as Record<string, string>
  const transport = reader ?? defaultReader(chainId)
  if (transport == null) return null
  try {
    const tokens: Array<{ symbol: string; kind: 'uasset' | 'credit'; address: Hex }> = []
    for (const symbol of UASSET_FAMILIES) {
      const uasset = addresses[`${UASSET_PREFIX}${symbol}`]
      if (uasset != null) tokens.push({ symbol, kind: 'uasset', address: uasset as Hex })
      const credit = addresses[`${CREDIT_PREFIX}${symbol}`]
      if (credit != null) tokens.push({ symbol, kind: 'credit', address: credit as Hex })
    }
    const results = await transport.readErc20Balances(
      tokens.map((token) => ({ address: token.address, account })),
    )
    const legs: RawLeg[] = []
    tokens.forEach(({ symbol, kind }, index) => {
      const leg = results[index]
      if (leg == null || leg.balance == null || leg.decimals == null) return
      legs.push({ symbol, kind, rawAmount: leg.balance, decimals: leg.decimals })
    })
    return legs
  } catch {
    return null
  }
}

/** One chain's raw legs through the shared TTL+inflight cache (nonce-keyed, expired rows evict
 *  on insert): the assets-section prefilter and the Bridge dialog's balance hook share one
 *  cache domain. Null on transport failure (uncached — the next run retries). */
async function legsFor(
  chainId: number,
  account: string,
  writeNonce: number,
): Promise<RawLeg[] | null> {
  const key = legsCacheKey(chainId, account, writeNonce)
  const hit = legsCache.get(key)
  if (hit != null && Date.now() - hit.fetchedAt < LEGS_TTL_MS) return hit.legs
  const running = inflightLegs.get(key)
  if (running != null) return running
  const run = fetchCrossChainLegs(chainId, account).then((fetched) => {
    if (fetched != null) {
      // Bounds the cache: nonce-keyed entries accumulate per confirmed write, so expired rows
      // evict on insert instead of growing with the session
      for (const [k, entry] of legsCache) {
        if (Date.now() - entry.fetchedAt >= LEGS_TTL_MS) legsCache.delete(k)
      }
      legsCache.set(key, { legs: fetched, fetchedAt: Date.now() })
    }
    inflightLegs.delete(key)
    return fetched
  })
  inflightLegs.set(key, run)
  return run
}

/** Test seam: the module-level legs cache would leak across test cases otherwise */
export function resetLegsCacheForTests(): void {
  legsCache.clear()
  inflightLegs.clear()
}

/** Family-level row merge: cross-chain legs join the same (kind, symbol) row (chains legs
 *  sorted by chainId for a stable badge order, total re-summed); cross-only rows append after
 *  the base order. Zero rows never exist on either side (row builders filter them). Row shape
 *  stays the base's (AssetRowView carries the psm slot WalletAsset lacks). */
export function mergeAssetRows<T extends WalletAsset>(base: T[], cross: T[]): T[] {
  const familyKey = (kind: string, symbol: string) => `${kind}:${symbol}`
  const byFamily = new Map<string, T>()
  for (const row of base) byFamily.set(familyKey(row.kind, row.symbol), row)
  for (const row of cross) {
    const key = familyKey(row.kind, row.symbol)
    const existing = byFamily.get(key)
    if (existing == null) {
      byFamily.set(key, row)
      continue
    }
    const chains = [...existing.chains, ...row.chains].sort((a, b) => a.chainId - b.chainId)
    byFamily.set(key, {
      ...existing,
      chains,
      total: chains.reduce((sum, leg) => sum + leg.amount, 0),
      assetId: `live:${key}`,
    })
  }
  const out: T[] = []
  const seen = new Set<string>()
  for (const row of base) {
    const key = familyKey(row.kind, row.symbol)
    out.push(byFamily.get(key) as T)
    seen.add(key)
  }
  for (const [key, row] of byFamily) {
    if (!seen.has(key)) out.push(row)
  }
  return out
}

type ChainLegs = { chainId: number; legs: RawLeg[] | null }

/** Keep only raw legs in state. The query identity gates the render itself, not just a later
 *  effect: a wallet or target-set switch must never commit the previous balances. */
function useChainLegs(
  chainIds: readonly number[], enabled: boolean, tokenKey = '', attempt = 0,
  ledgers?: AllChainLedger['byChain'],
) {
  const center = useAccountCenter()
  const writeNonce = useVerseWriteNonce()
  const account = enabled && center.source === 'real' && center.connected ? center.address : null
  const chainsKey = JSON.stringify([...new Set(chainIds)].sort((a, b) => a - b))
  const key = account == null ? null : `${account.toLowerCase()}|${chainsKey}|${tokenKey}`
  const [result, setResult] = useState<{
    key: string; chains: ChainLegs[]; writeNonce: number; attempt: number; pending: boolean
  } | null>(null)

  // A successful zero can contradict a nonempty ledger. On explicit retry retire only
  // that exact cached result, before the shared read starts. A late subscriber must not
  // evict a newer result, and changes to the ledger alone must never schedule a read.
  useLayoutEffect(() => {
    if (account == null || !ledgers || result?.key !== key ||
        result.writeNonce !== writeNonce || result.attempt === attempt) return
    for (const { chainId, legs } of result.chains) {
      if (!ledgers[chainId]?.assets.length || !legs || legs.some((leg) => leg.rawAmount > 0n)) continue
      const cacheKey = legsCacheKey(chainId, account, writeNonce)
      if (legsCache.get(cacheKey)?.legs === legs) legsCache.delete(cacheKey)
    }
  }, [account, key, writeNonce, attempt, result, ledgers])

  useEffect(() => {
    if (account == null || key == null) {
      setResult(null)
      return
    }
    let cancelled = false
    const targets = JSON.parse(chainsKey) as number[]
    // Settle each chain independently. Keep other same-wallet legs visible during a
    // write refresh, but retire the failed chain as soon as its replacement lands.
    let remaining = targets.length
    if (remaining === 0) setResult({ key, chains: [], writeNonce, attempt, pending: false })
    for (const chainId of targets) {
      void legsFor(chainId, account, writeNonce).then((legs) => {
        if (cancelled) return
        const pending = --remaining > 0
        setResult((previous) => {
          const chains = previous?.key === key ? previous.chains.filter((c) => c.chainId !== chainId) : []
          chains.push({ chainId, legs })
          chains.sort((a, b) => a.chainId - b.chainId)
          return { key, chains, writeNonce, attempt, pending }
        })
      })
    }
    return () => {
      cancelled = true
    }
  }, [account, key, chainsKey, writeNonce, attempt])

  const current = result?.key === key ? result : null
  return {
    chains: current?.chains ?? [],
    pending: current?.writeNonce !== writeNonce || current.attempt !== attempt || current.pending,
  }
}

/** Cross-chain asset legs for the connected wallet (chain list minus the current one; a
 *  non-live account source stays inert, like the ledger probe). TTL-cached
 *  raw balances; rows rebuild against the live price table. Publishes the cross-chain presence
 *  channel (live-presence.ts third source) for the all-zones-empty gate. */
export function useCrossChainAssetLegs(
  chains: ReadonlyArray<{ chainId: number }>,
  usdPrices: UsdPriceTable,
  ledgers?: AllChainLedger['byChain'],
): WalletAsset[] {
  const { pageChainId } = usePageChain()
  const presence = useLivePresence()
  const attempt = useLiveProbeAttempt()
  const currentChainId = executionChainId(pageChainId)
  const targets = useMemo(() => [...new Set(chains.map(({ chainId }) => chainId))]
    .filter((id) => id !== currentChainId).sort((a, b) => a - b), [chains, currentChainId])
  const { chains: legsByChain, pending } = useChainLegs(targets, true, '', attempt, ledgers)
  const rows = useMemo(
    () => targets.flatMap((chainId) => {
      // Pending or failed is not zero. Use the same account's ledger once when available;
      // a successful prefilter (including zero) always owns its chain.
      const legs = legsByChain.find((chain) => chain.chainId === chainId)?.legs
      if (legs == null) return ledgers?.[chainId]?.assets ?? []
      if (legs.length === 0) return []
      const resolved = getClientChainConfig(chainId)
      return assetRowsFromLegs(
        legs.map(({ symbol, kind, rawAmount, decimals }) => ({
          symbol,
          kind,
          amount: Number(formatUnits(rawAmount, decimals)),
        })),
        usdPrices,
        { chainId, chainName: resolved.status === 'ok' ? resolved.config.viemChain.name : String(chainId) },
      )
    }),
    [targets, legsByChain, usdPrices, ledgers],
  )
  // Publish the same wallet face as the rows and hero. If the two reads disagree
  // about emptiness, neither an empty card nor an empty tab bar is justified.
  const hasAssets = rows.length > 0 || Boolean(ledgers?.[currentChainId]?.assets.length)
  const failed = legsByChain.some(({ legs, chainId }) =>
    legs == null || Boolean(ledgers?.[chainId]?.assets.length),
  )
  const state = hasAssets ? 'present' : pending ? 'pending' : failed ? 'error' : 'empty'
  useLayoutEffect(() => {
    presence.publishLiveCrossChainAssets(state)
  }, [presence, state, attempt])
  return rows
}

/** Bridge dialog's per-chain balance face: one asset family's amount on every selectable
 *  chain. The bridge owns its From chain (the portfolio is all-chain), so nothing is skipped;
 *  BridgeDialog's base table still wins when both sources carry the same chain. null =
 *  unreadable (the dialog renders its existing '--' slot); 0 is a real onchain read and
 *  renders. Shares the legs cache with the assets-section prefilter. */
export function useCrossChainBalancesFor(input: {
  symbol: string
  kind: 'uasset' | 'credit'
  chainIds: ReadonlyArray<number>
  enabled: boolean
}): Record<number, number | null> {
  const { symbol, kind, chainIds, enabled } = input
  const { chains: legsByChain } = useChainLegs(chainIds, enabled, `${kind}:${symbol}`)
  return useMemo(() => {
    const balances: Record<number, number | null> = {}
    for (const { chainId, legs } of legsByChain) {
      const leg = legs?.find((candidate) => candidate.kind === kind && candidate.symbol === symbol)
      balances[chainId] = leg != null ? Number(formatUnits(leg.rawAmount, leg.decimals)) : null
    }
    return balances
  }, [legsByChain, kind, symbol])
}
