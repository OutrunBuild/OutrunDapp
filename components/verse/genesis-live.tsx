'use client'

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
import { type Hex } from 'viem'

import type { Locale, VerseChainAggregates } from '@/lib/data/site-data'
import { getClientChainConfig } from '@/lib/web3/chains'
import { getBrowserReadClient } from '@/lib/web3/browser-rpc'

import { readVerseAggregates, type VerseAggregatesLedger } from '@/lib/web3/execution-reads'
import { parseVerseIdParam } from '../global/routes'
import { ProgressMeter } from '../global/signal-ui'

/**
 * Page-chain live layer for the genesis workbench.
 *
 * Genesis settles per chain, so the aggregate displays follow the PAGE's chain (within the
 * verse's landed set): the SSR per-chain rows are the baseline, and a browser-RPC probe
 * overrides them the moment it lands — the view chain's aggregates are wallet-independent
 * reads, so connected wallets and visitors see the same numbers. A router.refresh() alone
 * cannot serve this: the server caches are stale-while-revalidate (30s/60s), so the
 * post-write render replays pre-tx numbers, and the canonical SSR props describe one fixed
 * chain while the page may be on another.
 */
export type VerseLiveValue = {
  /** Display chain: the page's chain when it sits in the landed set, else the canonical
   *  data chain (the chain the SSR props describe). */
  viewChainId: number
  /** Canonical chain id — the chain the SSR props (incl. `preorderRemainingBase`) describe. */
  dataChainId: number
  /** The verse's landed set (fallback: the canonical chain alone). */
  landedChains: readonly number[]
  /** SSR baseline row for the view chain; null = the source carries no row for it, so the
   *  canonical props stand. */
  chainRow: VerseChainAggregates | null
  /** Latest probe read with its chain (chain-scoped truth); null until a probe lands. */
  aggregates: (VerseAggregatesLedger & { chainId: number }) | null
  /** Bumps ONLY when a participation confirms in this tab — account-scoped client readers
   *  (「你的参与」) use it as their post-write refresh signal. Baseline probes (connect/chain
   *  moves) never bump it: they change no personal ledger. */
  writeNonce: number
  /** Baseline probe (page-chain moves): fire-and-forget read of the view chain's
   *  aggregates; a failed read keeps the baselines. */
  probe: () => void
  /** Post-write probe: bumps writeNonce then reads — the same RPC that confirmed the
   *  receipt, so the numbers move immediately on confirmation. */
  afterWrite: () => void
}

const FALLBACK: VerseLiveValue = {
  viewChainId: 0,
  dataChainId: 0,
  landedChains: [],
  chainRow: null,
  aggregates: null,
  writeNonce: 0,
  probe: () => {},
  afterWrite: () => {},
}

const VerseLiveContext = createContext<VerseLiveValue>(FALLBACK)

export function useVerseLive(): VerseLiveValue {
  return useContext(VerseLiveContext)
}

export function VerseLiveProvider({
  verseIdParam,
  dataChainId,
  deployedChainIds,
  chainAggregates,
  children,
}: {
  /** Numeric verse id (URL-segment shape; uint256 range keeps it a string) */
  verseIdParam: string
  /** Chain whose state the canonical SSR props describe — the rendered page chain
   *  (`verse.chainId`), the only chain this provider's numbers may describe. */
  dataChainId: number
  /** Landed set; null = the source carries no per-chain presence data. */
  deployedChainIds: number[] | null
  /** Per-chain SSR baseline rows (onchain detail build; null on single-row sources). */
  chainAggregates: Record<string, VerseChainAggregates> | null
  children: ReactNode
}) {
  const landedChains = useMemo(
    () => (deployedChainIds?.length ? deployedChainIds : [dataChainId]),
    [deployedChainIds, dataChainId],
  )
  // The view chain IS the chain the server rendered this page for (verse.chainId): a header
  // pick only reaches this provider through the route data, so the meters, the live verdict
  // and the advance target always describe the chain whose numbers are on screen.
  const viewChainId = dataChainId
  const chainRow = chainAggregates?.[String(viewChainId)] ?? null
  const [aggregates, setAggregates] = useState<VerseLiveValue['aggregates']>(null)
  const [writeNonce, setWriteNonce] = useState(0)
  // Latest probe wins: a rapid second trigger's read must not be overwritten by the first's.
  const probeSeq = useRef(0)
  const verseId = parseVerseIdParam(verseIdParam)

  // Probe values describe one chain's state — a move drops them. The baseline effect below
  // immediately re-probes the new view chain.
  useEffect(() => {
    setAggregates(null)
  }, [viewChainId])

  const probe = useCallback(() => {
    const seq = ++probeSeq.current
    if (verseId == null) return
    void (async () => {
      try {
        // Only a landed chain's deployment carries this verse (another chain's launcher
        // reverts InvalidVerseId); the fallback view chain is the canonical SSR chain.
        if (!landedChains.includes(viewChainId) || seq !== probeSeq.current) return
        const resolved = getClientChainConfig(viewChainId)
        if (resolved.status !== 'ok' || resolved.config.contracts.status !== 'deployed') return
        const launcher = resolved.config.contracts.addresses.MemeverseLauncher as Hex | undefined
        const polend = resolved.config.contracts.addresses.POLend as Hex | undefined
        if (!launcher || !polend) return
        const client = getBrowserReadClient(viewChainId)
        if (!client) return
        const next = await readVerseAggregates(
          { read: (params) => client.readContract(params) as Promise<unknown> },
          launcher,
          polend,
          BigInt(verseId),
        )
        if (seq !== probeSeq.current) return
        setAggregates({ ...next, chainId: viewChainId })
      } catch {
        // Degrade keeps the SSR baselines; no user-facing error for a refresh read.
      }
    })()
  }, [landedChains, verseId, viewChainId])

  const afterWrite = useCallback(() => {
    setWriteNonce((nonce) => nonce + 1)
    probe()
  }, [probe])

  // Baseline probe: read the view chain's own aggregates once per chain move. This is what
  // makes the meters and the panel follow a chain switch, and it is the only source of
  // `previewPreorderCapacity` for non-canonical chains (the SSR overlay reads the canonical
  // chain alone).
  useEffect(() => {
    probe()
  }, [probe])

  const value = useMemo(
    () => ({
      viewChainId,
      dataChainId,
      landedChains,
      chainRow,
      aggregates,
      writeNonce,
      probe,
      afterWrite,
    }),
    [viewChainId, dataChainId, landedChains, chainRow, aggregates, writeNonce, probe, afterWrite],
  )
  return <VerseLiveContext.Provider value={value}>{children}</VerseLiveContext.Provider>
}

/** Funds for the view chain under the probe > SSR-row > canonical-props precedence. Every
 *  aggregate display on the page (meters, verdict) goes through this one selector so they
 *  all describe the same chain. `chainScoped` false = no chain-specific source, the
 *  canonical fallback amounts stand. */
function useViewChainFunds(fallback: { normal: number; leverage: number }) {
  const { chainRow, aggregates } = useVerseLive()
  const asFloat = (base: bigint) => Number(base) / 1e18
  if (aggregates != null) {
    return {
      normal: asFloat(aggregates.normalBase),
      leverage: asFloat(aggregates.interestBase),
      chainScoped: true,
    }
  }
  if (chainRow != null) {
    return { normal: chainRow.normalRaised, leverage: chainRow.leverageInterest, chainScoped: true }
  }
  return { normal: fallback.normal, leverage: fallback.leverage, chainScoped: false }
}

/** Threshold verdict over the view-chain funds — the same sources the meters display. Genesis
 *  settles per chain (omnichain.md: one chain may lock while another refunds), so "met" is a
 *  per-chain question: the What's-Next verdict and the advance button must describe the chain
 *  an advance tx would target, never another chain's row (a governance-chain 0-raise row used
 *  to flip a met spoke into an "Enter Refund" label). No chain-specific source = the server
 *  verdict over the canonical row stands. */
export function useVerseThresholdMet(threshold: number | null, fallbackMet: boolean): boolean {
  const { normal, leverage, chainScoped } = useViewChainFunds({ normal: 0, leverage: 0 })
  if (!chainScoped) return fallbackMet
  // An unread threshold supports no verdict: the chain-scoped answer is false, exactly as the
  // pre-nullable threshold = 0 behaved. `fallbackMet` stays the answer only for the branch
  // above (no chain-scoped source at all).
  return threshold != null && threshold > 0 && (normal >= threshold || leverage >= threshold)
}

/** Threshold-panel meters over the rendered chain's aggregates: the SSR row for the view chain is
 *  the baseline, the probe overrides it once it lands, and the canonical SSR props stand when
 *  the source carries no per-chain rows. Percent mirrors the server formula
 *  (raised / threshold × 100, unclamped). */
export function GenesisLiveMeters({
  locale,
  labels,
  unit,
  threshold,
  normalRaised,
  normalProgress,
  leverageInterest,
  leverageProgress,
}: {
  locale: Locale
  labels: { standard: string; leverage: string }
  /** null = raise asset unresolved from the deployment tables; meters render unit-less */
  unit: string | null
  threshold: number | null
  normalRaised: number
  normalProgress: number | null
  leverageInterest: number
  leverageProgress: number | null
}) {
  const { normal: normalAmount, leverage: leverageAmount, chainScoped } = useViewChainFunds({
    normal: normalRaised,
    leverage: leverageInterest,
  })
  // A chain-specific baseline (or probe) recomputes the percent from the threshold; without a
  // threshold there is no percent to derive, so both slots stay null (unavailable).
  const percentOf = (amount: number, fallback: number | null) =>
    threshold != null && threshold > 0 ? (amount / threshold) * 100 : fallback
  return (
    <>
      <ProgressMeter
        label={labels.standard}
        value={chainScoped ? percentOf(normalAmount, normalProgress) : normalProgress}
        amount={normalAmount}
        threshold={threshold}
        unit={unit}
        locale={locale}
      />
      <ProgressMeter
        label={labels.leverage}
        value={chainScoped ? percentOf(leverageAmount, leverageProgress) : leverageProgress}
        amount={leverageAmount}
        threshold={threshold}
        unit={unit}
        locale={locale}
      />
    </>
  )
}
