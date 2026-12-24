'use client'

/**
 * Owner-scoped CDP position discovery through the subgraph ("indexer hint, RPC verify"): the
 * OutrunStakingPosition contract has no per-owner position index, so the wallet-provider probe
 * would otherwise walk the whole position table (≤160 reads). The index nominates (sp,
 * positionId) candidates per chain and the ledger's verify leg re-reads positions(id) on-chain
 * filtering by owner — a stale hint can only waste a verify call, rendering never trusts the
 * graph (same discipline as the verse-head stage hint). The index mirrors the OPEN side only:
 * the contract emits Redeem for partial redeems too while only a full redeem deletes the
 * position, so the query returns LIFETIME positions (desc — a page-cap truncation sacrifices
 * oldest/dead ids, never a new position) and the verify leg drops the deleted ones. Endpoint
 * resolution is server-side by design (client builds carry no endpoints, chains.ts): the page
 * passes the per-chain URL down through SSR props alongside the price table. A null return
 * (absent endpoint or failed query) means "index unavailable" — the caller falls back to the
 * full-table sweep (state.data.index-lag: aggregation may be stale or absent, actionable rows stay RPC-real).
 * Results cache per endpoint+account (+bust) with a short TTL so tab remounts and focus
 * re-runs don't re-query; CDP writes pass the write nonce as the bust so a just-opened
 * position is not hidden behind a stale cache.
 */

import { createHttpGraphPort, type GraphPort } from '@/lib/data/graph/graph-port'

export type CdpPositionHint = { sp: string; positionId: number }

const HINTS_TTL_MS = 30_000
/** Graph pages cap `first` at 1000; a wallet holding more lifetime CDP positions than that on
 *  one chain is outside the product's scale (the sweep fallback would find the rest) */
const HINTS_PAGE = 1000

const HINTS_DOCUMENT = `query CdpPositionHints($owner: Bytes!) {
  cdpPositions(where: { owner: $owner }, first: ${HINTS_PAGE}, orderBy: positionId, orderDirection: desc) {
    sp
    positionId
  }
}`

/** Shape-check the GraphQL payload into verify-leg candidates (pure; junk rows drop, row order
 *  preserved — the verify leg consumes positionally). sp is normalized to lowercase hex. */
export function parseCdpPositionHints(payload: unknown): CdpPositionHint[] {
  const rows = (payload as { cdpPositions?: unknown } | null)?.cdpPositions
  if (!Array.isArray(rows)) return []
  const hints: CdpPositionHint[] = []
  for (const row of rows) {
    const sp = (row as { sp?: unknown } | null)?.sp
    const positionId = (row as { positionId?: unknown } | null)?.positionId
    if (typeof sp !== 'string' || !sp.startsWith('0x') || positionId == null) continue
    const id = Number(positionId)
    if (!Number.isInteger(id) || id <= 0) continue
    hints.push({ sp: sp.toLowerCase(), positionId: id })
  }
  return hints
}

type HintEntry = { hints: CdpPositionHint[]; fetchedAt: number }
const cache = new Map<string, HintEntry>()
const inflight = new Map<string, Promise<CdpPositionHint[] | null>>()
const httpPort: GraphPort = createHttpGraphPort()

export function cdpHintsCacheKey(endpoint: string, account: string, bust: string): string {
  return `${endpoint}|${account.toLowerCase()}|${bust}`
}

/** Test seam: drop every cached/inflight entry (module state is process-wide by design) */
export function resetCdpHintsCache(): void {
  cache.clear()
  inflight.clear()
}

export async function fetchOpenCdpPositions(
  endpoint: string | null,
  account: string,
  options: { bust?: string; now?: () => number; port?: GraphPort } = {},
): Promise<CdpPositionHint[] | null> {
  if (endpoint == null) return null
  const port = options.port ?? httpPort
  const now = options.now ?? Date.now
  const key = cdpHintsCacheKey(endpoint, account, options.bust ?? '')
  const hit = cache.get(key)
  if (hit != null && now() - hit.fetchedAt < HINTS_TTL_MS) return hit.hints
  const running = inflight.get(key)
  if (running != null) return running
  const run = (async (): Promise<CdpPositionHint[] | null> => {
    try {
      const res = await port.query<{ cdpPositions: unknown }>(endpoint, HINTS_DOCUMENT, {
        owner: account,
      })
      const hints = parseCdpPositionHints(res.data)
      // Bounds the cache: entries keyed by the write nonce accumulate 3 per confirmed write,
      // so expired rows evict on insert instead of growing with the session
      for (const [k, entry] of cache) {
        if (now() - entry.fetchedAt >= HINTS_TTL_MS) cache.delete(k)
      }
      cache.set(key, { hints, fetchedAt: now() })
      return hints
    } catch {
      // Error → value: null is "index unavailable" (caller sweeps). Not cached — the next run
      // retries, so a transient Graph blip cannot pin stale emptiness for the TTL window
      return null
    } finally {
      inflight.delete(key)
    }
  })()
  inflight.set(key, run)
  return run
}
