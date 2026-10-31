'use client'

// Cross-chain balance prefilter for the portfolio assets section: the section is cross-chain by
// contract ("Balances by chain — bridging moves them between chains"), but the wallet provider
// serves exactly one chain. The other deployed testnet chains read through their viem default
// public endpoint — credential-free and read-only by construction (no keys in viem chain defs,
// and no execution ever targets these clients: writes stay wallet-provider-bound on their
// execution chain). One Promise.all round per chain (viem aggregates same-tick readContracts
// into one Multicall3 batch); a failing chain contributes no legs (per-chain error isolation,
// brief §8) and is not cached — the next run retries. Raw balances cache per chain+account with
// a short TTL; rows rebuild against the current price table at read time. CDP/savings/vault/
// participations stay current-chain (their actions are execution-chain-bound).

import { useEffect, useRef, useState } from 'react'
import { createPublicClient, http, type PublicClient } from 'viem'
import { formatUnits, type Chain, type Hex } from 'viem'

import type { WalletAsset } from '@/lib/data/fixture-repository'
import { ONCHAIN_BUILD } from '@/lib/data/source-flag'
import { erc20ReadAbi } from '@/lib/web3/abis'
import { getClientChainConfig } from '@/lib/web3/chains'

import { useAccountCenter } from '../global/use-account-center'
import { publishLiveCrossChainAssets } from '../global/live-presence'
import { useVerseWriteNonce } from '../global/verse-write-signal'
import {
  assetRowsFromLegs,
  CREDIT_PREFIX,
  UASSET_FAMILIES,
  UASSET_PREFIX,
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

function defaultReader(chainId: number, viemChain: Chain): CrossChainReader | null {
  const client = publicClientFor(chainId, viemChain)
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
const clients = new Map<number, PublicClient>()

function publicClientFor(chainId: number, viemChain: Chain): PublicClient | null {
  const existing = clients.get(chainId)
  if (existing) return existing
  // viem chain defs carry credential-free public endpoints; a chain without one cannot serve
  // the prefilter (returns null → no legs, same face as an unreachable chain)
  const rpc = viemChain.rpcUrls.default.http[0]
  if (rpc == null) return null
  const client = createPublicClient({
    chain: viemChain,
    transport: http(rpc),
    batch: { multicall: true },
  })
  clients.set(chainId, client)
  return client
}

function legsCacheKey(chainId: number, account: string): string {
  return `${chainId}|${account.toLowerCase()}`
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
  const transport = reader ?? defaultReader(chainId, resolved.config.viemChain)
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

/** Cross-chain asset legs for the connected wallet (chain list minus the current one, onchain
 *  real-wallet builds only — fixture/e2e builds stay inert like the ledger probe). TTL-cached
 *  raw balances; rows rebuild against the live price table. Publishes the cross-chain presence
 *  channel (live-presence.ts third source) for the all-zones-empty gate. */
export function useCrossChainAssetLegs(
  chains: ReadonlyArray<{ chainId: number }>,
  usdPrices: UsdPriceTable,
): WalletAsset[] {
  const center = useAccountCenter()
  const writeNonce = useVerseWriteNonce()
  const active =
    ONCHAIN_BUILD &&
    center.source === 'real' &&
    center.connected &&
    center.address != null &&
    center.chainId != null
  const account = center.address
  const currentChainId = center.chainId
  const [rows, setRows] = useState<WalletAsset[]>([])
  const chainsKey = JSON.stringify(chains.map((chain) => chain.chainId).sort((a, b) => a - b))
  const pricesRef = useRef(usdPrices)
  useEffect(() => {
    pricesRef.current = usdPrices
  }, [usdPrices])

  // Sanctioned reset on scope move (same discipline as the ledger's setLedger(null)): the
  // landed rows describe the previous account/chain — a fast-landing refetch must not pair the
  // new scope with the old one's legs
  useEffect(() => {
    setRows([])
    publishLiveCrossChainAssets(false)
  }, [account, currentChainId])

  useEffect(() => {
    if (!active || account == null) {
      setRows([])
      publishLiveCrossChainAssets(false)
      return
    }
    let cancelled = false
    void (async () => {
      const targets = (JSON.parse(chainsKey) as number[]).filter((chainId) => chainId !== currentChainId)
      const merged: WalletAsset[] = []
      for (const chainId of targets) {
        const key = `${legsCacheKey(chainId, account)}:${writeNonce}`
        const hit = legsCache.get(key)
        let legs = hit != null && Date.now() - hit.fetchedAt < LEGS_TTL_MS ? hit.legs : null
        if (legs == null) {
          const running = inflightLegs.get(key)
          if (running != null) {
            legs = await running
          } else {
            const run = fetchCrossChainLegs(chainId, account).then((fetched) => {
              if (fetched != null) {
                // Bounds the cache: nonce-keyed entries accumulate per confirmed write, so
                // expired rows evict on insert instead of growing with the session
                for (const [k, entry] of legsCache) {
                  if (Date.now() - entry.fetchedAt >= LEGS_TTL_MS) legsCache.delete(k)
                }
                legsCache.set(key, { legs: fetched, fetchedAt: Date.now() })
              }
              inflightLegs.delete(key)
              return fetched
            })
            inflightLegs.set(key, run)
            legs = await run
          }
        }
        if (cancelled) return
        if (legs == null || legs.length === 0) continue
        const resolved = getClientChainConfig(chainId)
        const chainMeta = {
          chainId,
          chainName: resolved.status === 'ok' ? resolved.config.viemChain.name : String(chainId),
        }
        for (const leg of legs) {
          const amount = Number(formatUnits(leg.rawAmount, leg.decimals))
          const built = assetRowsFromLegs(
            [{ symbol: leg.symbol, kind: leg.kind, amount }],
            pricesRef.current,
            chainMeta,
          )
          if (built.length > 0) merged.push(built[0])
        }
      }
      if (cancelled) return
      setRows(merged)
      publishLiveCrossChainAssets(merged.length > 0)
    })()
    return () => {
      cancelled = true
    }
  }, [active, account, currentChainId, chainsKey, writeNonce])

  return rows
}
