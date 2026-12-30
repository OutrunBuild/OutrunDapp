'use client'

/**
 * /faucet faucet panel: three testnet-token ledger rows (icon/badge + daily limit + cooldown
 * status + Claim) + a hairline-separated batch claim row (all tokens + one-transaction
 * semantics) + footer UUSD swap entry (brand mark + Swap from USDC + the Get UUSD yellow dialog
 * trigger — the only yellow on the page). Cooldown = the lastClaimed-derived readyAt snapshot
 * counted down every second by wall clock (same semantics as the vault RedeemCountdown: a
 * display-only tick, not an on-chain write), flips to Ready at 0; mechanism = once per 24h per token.
 * In-row Claim and the connected Batch Claim are real writes on onchain
 * builds: a connected tap stages the claim; external wallets skip the site dialog and
 * run the direct EOA call (`executeDirect` — Faucet.claim / batchClaim), while embedded
 * wallets confirm through `TxConfirmDialog`; per-row claimability comes from lastClaimed
 * storage-slot reads
 * (pure eth_getStorageAt, no wallet simulation); a claim re-reads only the rows it
 * touched, so untouched countdowns never flash or re-fetch.
 * Signed-out gate: the page keeps its normal anatomy — no
 * Connect/Login entry — and every action button instead opens the login
 * selector on click (live account source only; the `source: 'harness'` seam unit tests
 * inject keeps the inert-disabled look those tests render).
 */
import { useEffect, useRef, useState } from 'react'

import type { Faucet, Locale } from '@/lib/data/site-data'

import { getCopy } from '../global/copy'
import { CtaBusyLabel, ctaBusyProps } from '../global/action-dialogs'
import { useAccountCenter } from '../global/use-account-center'
import { usePageChain } from '../global/page-chain-provider'
import { useEnsureExecutionChain } from '../global/use-execution-chain'
import { formatAmount } from '../global/signal-ui'
import { txErrorText } from '../global/tx-copy'
import { useTxCenter, type WriteSpec } from '../global/use-tx-center'
import { getClientChainConfig } from '@/lib/web3/chains'
import { executionChainId } from '@/lib/web3/chains'
import { getActiveEip1193Provider, useActiveEip1193Provider } from '@/lib/web3/active-provider'
import { getBrowserReadClient } from '@/lib/web3/browser-rpc'
import { faucetBatchClaimCall, faucetClaimCall } from '@/lib/web3/session-actions'
import { erc20ReadAbi } from '@/lib/web3/abis/erc20-read'
import { keccak256, pad, toHex, type Hex } from 'viem'
import { FieldError } from '@/components/ui/field'
import { TokenGlyph, TokenIconMark } from '../global/token-icons'
import { Button } from '@/components/ui/button'

import { FaucetSwapDialog } from './faucet-swap-dialog'
import { TxProgressDialog } from '../global/tx-progress-dialog'
import { TxSuccessDialog, type TxSuccessRow } from '../global/tx-success-dialog'
import { useTxConfirm, TxConfirmDialog, type ConfirmReview } from '../global/tx-confirm-dialog'
import { useTxSuccessGate } from '../global/use-tx-success'

/** Cooldown remaining (domain ≤24h): en compact hour/minute form, zh CJK unit words with
 *  spaces (staticDuration's day granularity does not fit the cooldown range) */
function cooldownText(remainingMs: number, locale: Locale) {
  const totalMinutes = Math.ceil(remainingMs / 60_000)
  const hours = Math.floor(totalMinutes / 60)
  const minutes = totalMinutes % 60
  return getCopy(locale)
    .common.countdownHm.replace('{hours}', String(hours))
    .replace('{minutes}', String(minutes))
}

/** Faucet.tokenInfos mapping base slot (forge inspect storage-layout: _owner=0, tokenInfos=1) */
const FAUCET_TOKEN_INFOS_SLOT = 1n
/** claim() cooldown: block.timestamp < lastClaimed + 1 days reverts ClaimTooSoon */
const FAUCET_COOLDOWN_S = 24 * 60 * 60

/** Solidity mapping slot: keccak256(abi.encode(key, slot)) */
export function mappingSlot(key: Hex, slot: bigint): Hex {
  const keyPadded = pad(key.toLowerCase() as Hex, { size: 32 })
  const slotPadded = pad(toHex(slot), { size: 32 })
  return keccak256(`0x${keyPadded.slice(2)}${slotPadded.slice(2)}` as Hex)
}

/**
 * tokenInfos[token].lastClaimed[user] storage slot. TokenInfo = { dailyLimit @base+0,
 * lastClaimed mapping @base+1 } where base = keccak256(token . 1).
 */
export function faucetLastClaimedSlot(tokenAddr: Hex, user: Hex): Hex {
  const tokenBase = BigInt(mappingSlot(tokenAddr, FAUCET_TOKEN_INFOS_SLOT))
  return mappingSlot(user, tokenBase + 1n)
}

export function FaucetClaims({ locale, faucet }: { locale: Locale; faucet: Faucet }) {
  const copy = getCopy(locale).faucet
  const common = getCopy(locale).common
  const center = useAccountCenter()
  const { pageChainId } = usePageChain()
  const ensureExecutionChain = useEnsureExecutionChain()
  const { connected, connectAction: toggle } = center
  const tx = useTxCenter()
  const confirm = useTxConfirm(locale, tx)
  const [elapsedMs, setElapsedMs] = useState(0)
  const [resolving, setResolving] = useState(false)
  const [resolveFailed, setResolveFailed] = useState(false)
  // The click's chain reads up to the review card: the claim buttons say they are preparing.
  const claimBusy = resolving || confirm.preparing
  // Success-dialog echo: the claimed symbols captured at click time (the receipt cannot
  // re-derive them from flow state).
  const [lastClaim, setLastClaim] = useState<string[] | null>(null)
  // Receipt-echo metadata per claimed symbol (contract + decimals): the success dialog's
  // rows swap the configured dailyLimit for the receipt's real mint amount when it resolves.
  const [claimEcho, setClaimEcho] = useState<Map<string, { token: Hex; decimals: number }>>(
    () => new Map(),
  )
  const { successOpen: claimSuccessOpen, setSuccessOpen: setClaimSuccessOpen, receipt: claimReceipt } =
    useTxSuccessGate(tx)
  // Per-token cooldown end (epoch ms) from lastClaimed storage reads: undefined =
  // unprobed, null = never claimed (ready now), number = ready at that time. Absolute
  // deadlines let a post-claim refresh re-read only the touched rows without rebasing
  // every other row's countdown.
  const [readyAt, setReadyAt] = useState<Record<string, number | null>>({})
  // Rows whose post-claim re-read is still in flight: keep them non-clickable without
  // blanking their last value.
  const [refreshing, setRefreshing] = useState<ReadonlySet<string>>(() => new Set())
  // Symbols whose latest probe attempt failed (timeout/RPC error/missing address): the
  // cooldown slot renders a degraded status + retry instead of the blank unprobed look.
  // Rows stay unclaimable either way — no ready value means no claim (gate unchanged).
  const [probeFailed, setProbeFailed] = useState<ReadonlySet<string>>(() => new Set())
  // Installed by the probe effect below: re-reads the given symbols through the provider
  // captured for the current account/chain.
  const probeRef = useRef<((symbols: readonly string[]) => Promise<void>) | null>(null)
  // Account+chain the probe effect currently serves; a pending claim's late outcome must
  // not write an optimistic cooldown into a different account's rows.
  const scopeRef = useRef<string | null>(null)

  // Faucet symbols → test-token deployment keys.
  const tokenKey = (symbol: string): string | null => {
    if (symbol === 'USDC') return 'MockUSDC'
    if (symbol === 'sUSDS') return 'MockSUSDS'
    if (symbol === 'aUSDC') return 'MockAUSDC'
    return null
  }

  // Read lastClaimed for every mapped token once connected (pure eth_getStorageAt reads:
  // no wallet simulation, so a claimed row returns data instead of a -32603 RPC error).
  // Account/chain/provider changes reset every row and re-read all of them; a completed
  // claim instead calls probeRef with just the claimed symbols, so untouched rows keep
  // their countdown and never flash. Subscribed to the provider revision: a late
  // connector.getProvider() registration re-reads instead of leaving rows unprobed.
  const activeProvider = useActiveEip1193Provider()
  useEffect(() => {
    const resetProbe = () => {
      setReadyAt({})
      setProbeFailed(new Set())
      probeRef.current = null
      scopeRef.current = null
    }
    if (center.source !== 'real' || !connected || pageChainId == null || center.address == null) {
      resetProbe()
      return
    }
    const chainId = executionChainId(pageChainId)
    const eoa = center.address as Hex
    const resolved = getClientChainConfig(chainId)
    if (resolved.status !== 'ok' || resolved.config.contracts.status !== 'deployed') {
      resetProbe()
      return
    }
    const browserClient = getBrowserReadClient(chainId)
    if (!browserClient) {
      resetProbe()
      return
    }
    const contracts = resolved.config.contracts.addresses
    const faucetAddr = contracts.Faucet as Hex | undefined
    if (!faucetAddr) {
      resetProbe()
      return
    }
    let cancelled = false
    const client = browserClient
    const tokenAddresses = new Map<string, Hex | undefined>(
      faucet.tokens.map((token) => {
        const key = tokenKey(token.symbol)
        return [token.symbol, key != null ? (contracts[key] as Hex | undefined) : undefined]
      }),
    )
    const withTimeout = async <T,>(run: Promise<T>): Promise<T | null> => {
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        return (await Promise.race([
          run,
          new Promise<null>((resolve) => {
            timer = setTimeout(() => resolve(null), 8000)
          }),
        ])) as T | null
      } finally {
        if (timer !== undefined) clearTimeout(timer)
      }
    }
    const read = async (symbols: readonly string[]): Promise<void> => {
      if (cancelled || symbols.length === 0) return
      // lastClaimed is a block timestamp (seconds), so the deadline is directly
      // comparable to Date.now(): no extra latest-block round trip per probe.
      const probed = await Promise.all(
        symbols.map(async (symbol) => {
          const tokenAddr = tokenAddresses.get(symbol)
          if (!tokenAddr) return { symbol, ready: null, failed: true }
          try {
            const raw = await withTimeout(
              client.getStorageAt({
                address: faucetAddr,
                slot: faucetLastClaimedSlot(tokenAddr, eoa),
              }),
            )
            if (raw == null) return { symbol, ready: null, failed: true }
            const lastClaimedSec = Number(BigInt(raw))
            const ready =
              lastClaimedSec === 0 ? null : (lastClaimedSec + FAUCET_COOLDOWN_S) * 1000
            return { symbol, ready, failed: false }
          } catch {
            // Unreadable row keeps its previous value (never blanked into "unprobed"); the
            // failure itself lands in probeFailed so a never-probed row gets a retry.
            return { symbol, ready: null, failed: true }
          }
        }),
      )
      if (cancelled) return
      setProbeFailed((prev) => {
        const next = new Set(prev)
        for (const { symbol, failed } of probed) {
          if (failed) next.add(symbol)
          else next.delete(symbol)
        }
        return next
      })
      setReadyAt((prev) => {
        const next = { ...prev }
        for (const { symbol, ready, failed } of probed) {
          if (failed) continue
          const known = next[symbol]
          // pages.md:62: lastClaimed only moves forward on-chain and the confirmed-claim
          // optimistic deadline is its lower bound, so a lagging block returning 0/an old
          // stamp merges monotonically and never regresses a known deadline back to Ready.
          next[symbol] = typeof known === 'number' ? Math.max(known, ready ?? known) : ready
        }
        return next
      })
    }
    probeRef.current = read
    const scope = `${eoa.toLowerCase()}:${chainId}`
    scopeRef.current = scope
    // Full reset + full read: no stale clickable row survives an account/chain/provider change.
    setReadyAt({})
    setProbeFailed(new Set())
    void read(faucet.tokens.map((token) => token.symbol))
    return () => {
      cancelled = true
      probeRef.current = null
      if (scopeRef.current === scope) scopeRef.current = null
    }
  }, [center.source, connected, pageChainId, center.address, faucet.tokens, activeProvider])
  const hasCooldown = faucet.tokens.some(
    (token) => token.cooldownRemainingMs != null && token.cooldownRemainingMs > 0,
  )
  const hasOnchainCooldown = Object.values(readyAt).some((v) => v != null && v > Date.now())

  useEffect(() => {
    if (!hasCooldown && !hasOnchainCooldown) return
    const start = Date.now()
    const deadlines = [
      ...faucet.tokens
        .map((token) => token.cooldownRemainingMs)
        .filter((remaining): remaining is number => remaining != null && remaining > 0)
        .map((remaining) => start + remaining),
      ...Object.values(readyAt).filter((value): value is number => value != null && value > start),
    ]
    const earliest = deadlines.length > 0 ? Math.min(...deadlines) : null
    const deadlineTimer =
      earliest == null
        ? null
        : setTimeout(
            () => setElapsedMs(Date.now() - start),
            Math.max(0, earliest - Date.now()),
          )
    const id = setInterval(() => setElapsedMs(Date.now() - start), 30_000)
    return () => {
      if (deadlineTimer != null) clearTimeout(deadlineTimer)
      clearInterval(id)
    }
  }, [hasCooldown, hasOnchainCooldown, faucet.tokens, readyAt])

  // Splitting swapFrom's {a} placeholder; parts are trimmed because every gap around the
  // inline USDC unit comes from .fc-claims__from's flex gap — the copy's own typographic
  // spaces render at different widths across platforms and sat unevenly next to the icon
  const [swapFromBefore, swapFromAfter] = copy.swapFrom.split('{a}').map((part) => part.trim())

  // Row claimability derived from the absolute deadline: the one-second tick re-renders and
  // flips a row to Ready at 0 without another network read.
  const canClaim = (symbol: string): boolean => {
    const ready = readyAt[symbol]
    return ready === null || (ready != null && ready <= Date.now())
  }

  async function startClaim(symbols: string[]): Promise<void> {
    if (center.source !== 'real' || !connected || pageChainId == null || resolving) {
      setResolveFailed(true)
      return;
    }
    const provider = activeProvider ?? getActiveEip1193Provider()
    const eoa = center.address as Hex | null
    const chainId = executionChainId(pageChainId)
    if (!provider || !eoa) {
      setResolveFailed(true)
      return
    }
    // Locked and visibly busy from here: the alignment below is a chain round trip too, and a
    // second click must not start a second preparation. Every exit past this point releases it.
    setResolving(true)
    setResolveFailed(false)
    try {
      // Submission-time alignment: the wallet silently moves to the page chain before
      // anything is signed (direct writes execute on the wallet's active chain).
      if (!(await ensureExecutionChain(chainId))) {
        setResolveFailed(true)
        return;
      }
      const resolved = getClientChainConfig(chainId)
      if (resolved.status !== 'ok' || resolved.config.contracts.status !== 'deployed') {
        setResolveFailed(true)
        return;
      }
      const contracts = resolved.config.contracts.addresses
      const faucetAddr = contracts.Faucet as Hex | undefined
      const tokens = symbols
        .map((symbol) => {
          const key = tokenKey(symbol)
          const addr = key != null ? (contracts[key] as Hex | undefined) : undefined
          return addr != null ? { symbol, addr } : null
        })
        .filter((entry): entry is { symbol: string; addr: Hex } => entry !== null)
      if (!faucetAddr || tokens.length === 0) {
        setResolveFailed(true)
        return
      }
      setLastClaim(symbols)
      // Echo metadata races the wallet prompt (it only needs to land before the receipt does);
      // a failed decimals read just keeps that row's configured limit (quote degrade).
      const browserClient = getBrowserReadClient(chainId)
      void (async () => {
        const entries = await Promise.all(
          tokens.map(async (entry) => {
            if (!browserClient) return [entry.symbol, null] as const
            try {
              const decimals = (await browserClient.readContract({
                address: entry.addr,
                abi: erc20ReadAbi,
                functionName: 'decimals',
              })) as bigint
              return [entry.symbol, { token: entry.addr, decimals: Number(decimals) }] as const
            } catch {
              return [entry.symbol, null] as const
            }
          }),
        )
        setClaimEcho(
          new Map(
            entries.filter((entry): entry is [string, { token: Hex; decimals: number }] => entry[1] != null),
          ),
        )
      })()
      // External wallets skip the site dialog and execute directly; embedded wallets confirm
      // through TxConfirmDialog, which renders the review card below.
      const { target, callData } =
        tokens.length === 1
          ? faucetClaimCall(faucetAddr, tokens[0]!.addr)
          : faucetBatchClaimCall(faucetAddr, tokens.map(({ addr }) => addr))
      const spec: WriteSpec = {
        review: {
          chainId,
          account: eoa,
          targetContract: faucetAddr,
          functionName: tokens.length === 1 ? 'claim' : 'batchClaim',
          inputs: tokens.map((entry) => entry.symbol).join(', '),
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
        quoteId: `faucet:${symbols.join(',')}:${Date.now()}`,
        minOutput: '—',
        slippageBps: 0,
        deadline: Math.floor(Date.now() / 1000) + 3600,
        manifestVersion: resolved.config.contracts.abiVersion,
        crossChain: false,
      }
      // The touched-row re-read must wait for the receipt: for embedded wallets request()
      // resolves at staging (before the signature — tx-confirm-dialog's embedded route),
      // so a finally-side probe would read pre-claim storage and the row would stay Ready
      // forever. onOutcome fires after the run settles on both wallet routes; only a
      // confirmed claim changed lastClaimed.
      const claimScope = `${eoa.toLowerCase()}:${chainId}`
      await confirm.request(spec, {
        onOutcome: (outcome) => {
          if (outcome !== 'confirmed') return
          // A late outcome after an account/chain switch belongs to the previous scope:
          // touching the new rows would lock or re-read the wrong account.
          if (scopeRef.current !== claimScope) return
          // Re-read ONLY the rows this attempt touched: untouched rows keep their countdown,
          // and the touched rows stay locked while their read is in flight (no double-tap).
          setRefreshing((prev) => {
            const next = new Set(prev)
            for (const symbol of symbols) next.add(symbol)
            return next
          })
          const releaseRefresh = () =>
            setRefreshing((prev) => {
              const next = new Set(prev)
              for (const symbol of symbols) next.delete(symbol)
              return next
            })
          const probe = probeRef.current
          if (probe) {
            // pages.md:62: the confirmed receipt writes an optimistic cooldown now+24h for
            // the touched rows immediately, locking Claim before the lastClaimed re-read.
            const optimisticReadyAt = Date.now() + FAUCET_COOLDOWN_S * 1000
            setReadyAt((prev) => {
              const next = { ...prev }
              for (const symbol of symbols) {
                const known = next[symbol]
                next[symbol] = Math.max(typeof known === 'number' ? known : 0, optimisticReadyAt)
              }
              return next
            })
            void probe(symbols).catch(() => undefined).finally(releaseRefresh)
          } else releaseRefresh()
        },
      })
    } catch {
      setResolveFailed(true)
    } finally {
      setResolving(false)
    }
  }

  const confirmReview: ConfirmReview = {
    kind: 'ledger',
    legs: (lastClaim ?? []).map((symbol) => {
      const token = faucet.tokens.find((entry) => entry.symbol === symbol)
      return {
        symbol,
        amount: token != null ? formatAmount(token.dailyLimit, locale) : '—',
      }
    }),
  }

  return (
    <section className="pf-panel fc-claims" aria-labelledby="fc-claims-title">
      <header className="pf-panel__bar">
        <h2 className="ref-nameplate" id="fc-claims-title">
          {copy.tokensTitle}
        </h2>
        <span>{copy.claimsNote}</span>
      </header>
      <div className="pf-panel__body">
        {faucet.tokens.map((token) => {
          // Absolute deadline minus wall clock (the interval above re-renders every second while
          // any window is open). undefined = unprobed → render nothing.
          const ready = token.cooldownRemainingMs == null ? readyAt[token.symbol] : undefined
          const liveMs = ready != null ? Math.max(0, ready - Date.now()) : undefined
          return (
            <div className="pf-claim-row" key={token.symbol}>
              <TokenGlyph symbol={token.symbol} size={28} />
              <div className="pf-claim-row__id">
                <strong>{token.symbol}</strong>
                <span>{token.name}</span>
              </div>
              <div className="pf-claim-row__amount">
                <strong data-numeric>
                  {formatAmount(token.dailyLimit, locale)} {token.symbol}
                </strong>
                {connected
                  ? token.cooldownRemainingMs == null
                    ? ready === undefined
                      ? probeFailed.has(token.symbol)
                        ? (
                            <>
                              <FieldError>{copy.probeFailed}</FieldError>
                              <Button
                                variant="ghost"
                                size="xs"
                                onClick={() => void probeRef.current?.([token.symbol])}
                              >
                                {copy.probeRetry}
                              </Button>
                            </>
                          )
                        : null
                      : liveMs != null && liveMs > 0
                        ? (
                            <span className="fc-claims__cooling" data-numeric>
                              {copy.readyIn.replace('{t}', cooldownText(liveMs, locale))}
                            </span>
                          )
                        : <span className="fc-claims__ready">{copy.ready}</span>
                    : Math.max(0, token.cooldownRemainingMs - elapsedMs) <= 0
                      ? <span className="fc-claims__ready">{copy.ready}</span>
                      : (
                          <span className="fc-claims__cooling" data-numeric>
                            {copy.readyIn.replace(
                              '{t}',
                              cooldownText(Math.max(0, token.cooldownRemainingMs - elapsedMs), locale),
                            )}
                          </span>
                        )
                  : null}
              </div>
              <div className="pf-claim-row__actions">
                {connected && center.source === 'real' ? (
                  <Button
                    variant="outline"
                    size="sm"
                    {...ctaBusyProps(claimBusy)}
                    disabled={
                      !claimBusy &&
                      (!canClaim(token.symbol) || tx.running || confirm.open || refreshing.has(token.symbol))
                    }
                    // Busy keeps the button clickable (it stays lit); startClaim would read the
                    // click as a re-entry and raise the failure line.
                    onClick={() => {
                      if (!claimBusy) void startClaim([token.symbol])
                    }}
                  >
                    {claimBusy ? (
                      <CtaBusyLabel locale={locale} action={copy.claim} />
                    ) : (
                      copy.claim
                    )}
                  </Button>
                ) : (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={center.source !== 'real'}
                    onClick={center.source === 'real' ? toggle : undefined}
                  >
                    {copy.claim}
                  </Button>
                )}
              </div>
            </div>
          )
        })}

        {/* Batch claim row (hairline separates it from the claim group): all tokens + one-transaction
            semantics */}
        <div className="fc-claims__batch">
          <div className="pf-claim-row__id">
            <strong>{copy.allTokens}</strong>
            <span>{copy.batchNote}</span>
          </div>
          {connected && center.source === 'real' ? (
            <Button
              variant="outline"
              size="sm"
              {...ctaBusyProps(claimBusy)}
              disabled={
                !claimBusy &&
                (!faucet.tokens.some((token) => canClaim(token.symbol)) || tx.running || confirm.open)
              }
              onClick={() => {
                if (claimBusy) return
                void startClaim(
                  faucet.tokens.filter((token) => canClaim(token.symbol)).map((token) => token.symbol),
                )
              }}
            >
              {claimBusy ? (
                <CtaBusyLabel locale={locale} action={copy.batchClaim} />
              ) : (
                copy.batchClaim
              )}
            </Button>
          ) : (
            <Button
              variant="outline"
              size="sm"
              disabled={center.source !== 'real'}
              onClick={center.source === 'real' ? toggle : undefined}
            >
              {copy.batchClaim}
            </Button>
          )}
        </div>
      </div>
      {tx.context.errorKind ? (
        <div className="fc-claims__status">
          <p role="alert">
            <strong>{txErrorText(locale, tx.context.errorKind)}</strong>
          </p>
        </div>
      ) : null}
      {resolveFailed ? <FieldError>{common.degrade.errorBody}</FieldError> : null}
      <TxConfirmDialog
        locale={locale}
        confirm={confirm}
        title={copy.claim}
        confirmLabel={copy.claim}
        review={confirmReview}
      />
      {/* Feedback pair: progress = its own button-less dialog (always
          second-to-last); confirmed yields to the claim-success dialog, the last one.
          Cancelled/reverted outcomes stay in the progress dialog until dismissed via the
          shell ✕; error rows meanwhile render in the page status block above. */}
      <TxProgressDialog
        locale={locale}
        title={copy.claim}
        state={tx.display}
        txHash={tx.context.txHash}
        txChainId={tx.context.chainId}
        errorKind={tx.context.errorKind}
        submitted={tx.context.submitted}
        open={tx.active && !claimSuccessOpen}
        onDismiss={tx.reset}
      />
      <TxSuccessDialog
        locale={locale}
        title={copy.claimDone}
        lead={copy.claimDoneLead}
        accent={copy.claimDoneAccent}
        rows={(lastClaim ?? [])
          .map((symbol): TxSuccessRow | null => {
            const token = faucet.tokens.find((entry) => entry.symbol === symbol)
            const stream = claimEcho.get(symbol)
            return token == null
              ? null
              : {
                  label: common.txReceived,
                  value: formatAmount(token.dailyLimit, locale),
                  symbol,
                  ...(stream
                    ? {
                        echo: {
                          eoa: center.address as Hex,
                          token: stream.token,
                          side: 'in' as const,
                          decimals: stream.decimals,
                        },
                      }
                    : {}),
                }
          })
          .filter((row): row is TxSuccessRow => row != null)}
        txHash={claimReceipt?.hash}
        txChainId={claimReceipt?.chainId}
        receiptLogs={claimReceipt?.logs ?? null}
        open={claimSuccessOpen}
        onOpenChange={(next) => {
          setClaimSuccessOpen(next)
          if (!next) confirm.reset()
        }}
      />
      <footer className="fc-claims__foot">
        {/* UUSD swap entry (footer primary action): identity + the Get UUSD yellow dialog trigger,
            details live in the dialog. swapFrom's {a} placeholder = an inline "USDC icon + symbol"
            node. The literal spaces keep words off the icon when only the stylesheet is stale
            (flex collapses them: end-of-item/start-of-item white space is dropped, so the live
            spacing stays the 4px --space-1 gap on both sides of the icon) */}
        <span className="fc-claims__uusd">
          <TokenIconMark symbol={faucet.swap.uAssetSymbol ?? ''} size={18} aria-hidden="true" />
          <strong>{faucet.swap.uAssetSymbol}</strong>
          <span className="fc-claims__from">
            {swapFromBefore}
            {' '}
            <span className="fc-claims__asset">
              <TokenIconMark symbol={faucet.swap.reserveSymbol} size={18} aria-hidden="true" />
              {faucet.swap.reserveSymbol}
            </span>
            {swapFromAfter ? ` ${swapFromAfter}` : ''}
          </span>
        </span>
        <FaucetSwapDialog locale={locale} swap={faucet.swap} />
      </footer>
    </section>
  )
}
