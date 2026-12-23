'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { Info, Zap } from 'lucide-react'

import type { Locale } from '@/lib/data/site-data'

import { getCopy } from '../global/copy'
import { CtaBusyLabel, ctaBusyProps } from '../global/action-dialogs'
import { useAccountCenter } from '../global/use-account-center'
import { useEnsureExecutionChain } from '../global/use-execution-chain'
import { useTxCenter, useClearOnConfirmed, type WriteSpec } from '../global/use-tx-center'
import { useTxConfirm, TxConfirmDialog, type ConfirmReview } from '../global/tx-confirm-dialog'
import { TxProgressDialog } from '../global/tx-progress-dialog'
import { TxSuccessDialog, type TxSuccessRow } from '../global/tx-success-dialog'
import { useTxSuccessGate } from '../global/use-tx-success'
import { RedeemCountdown } from './redeem-countdown'
import { useVerseBalances } from './trade-balances'
import { watchVaultPlacement } from './vault-placement'
import {
  readAllowances,
  readMemecoinStakingFee,
  resolveBrowserVerseSession,
} from '@/lib/web3/execution-reads'
import { getTokenDecimals, getVerseSession } from '../global/write-session'
import { useVerseSessionPrefetchOnInteract } from '../global/use-verse-session-prefetch'
import { getActiveEip1193Provider } from '@/lib/web3/active-provider'
import { executionChainId } from '@/lib/web3/chains'
import {
  approvalCall,
  buildSessionWrite,
  memecoinStakingCall,
  vaultDelegateCall,
  vaultDepositCall,
  vaultRequestRedeemCall,
  vaultWithdrawCall,
} from '@/lib/web3/session-actions'
import { useParams } from 'next/navigation'
import { parseVerseIdParam } from '../global/routes'
import { formatUnits, isAddress, type Hex } from 'viem'
import {
  estimateBaseUnitsFloor,
  floorDiv,
  formatBaseUnits,
  toBaseUnits,
  WAD,
} from '@/lib/web3/base-units'
import { formatAmount, formatDay, formatMarketCap } from '../global/signal-ui'
import { AMOUNT_MAX_CHARS, amountToInputString, sanitizeAmount, trimFractionZeros } from '../global/amount-input'
import { fmtTokenAmount, fmtTokenAmountExact } from '../global/amount-format'
import { Button } from '@/components/ui/button'
import { FieldError } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

type RedeemMode = 'redeem' | 'pending' | 'withdraw'

/**
 * Yield Vault action cards in two columns: a left column with
 * permanent Stake + a right column toggling Redeem/Pending/Withdraw
 * (a full-width bar would stretch the swap narrow-card primitives to the tab card's
 * full ~1100px width, leaving the sparse content stretched;
 * column ratio/breakpoint 1.15:0.85 (same as the POL tab), collapsing to one column
 * below 1024px). Stake/Redeem cards in-card structure: Amount card → Details card → full-width CTA → footnote;
 * reuses the .swap-panel__*
 * primitives. CTA channels: with both cards on screen, to keep "one primary CTA
 * per screen" — the left column Stake keeps the yellow
 * .swap-panel__cta (deposit=primary action), the right column's CTAs are all outline (same as
 * the POL tab action button).
 * Chain awareness (the chain the page rendered — viewChain — is the only chain input):
 * - The header chain selector writes the page chain; this card follows the rendered route, so a
 *   pick only reaches it when the new chain's data lands (no mixed-chain screen);
 * - Stake on a page chain ≠ governance chain → cross-chain mode (LayerZero banner +
 *   cross-chain fee row + Cross-chain Stake CTA): the send executes on the page chain through
 *   MemeverseOmnichainInteroperation.memecoinStaking, the destination staker places it into the
 *   governance-chain vault on arrival;
 * - Redeem/Withdraw always resolve on the governance chain; submission aligns the wallet there
 *   silently (useEnsureExecutionChain), never a visible switch-chain button.
 * Status lists live inside the card's tabs: Pending (waiting entries only: amount +
 * Redeemed on {date} + seconds countdown, capped at a compact scroll window) sits between
 * Redeem and Withdraw; the Withdraw tab's head=Ready to Withdraw (matured entries only:
 * amount + Ready since {maturity date} + ✓ Ready), empty state '--'.
 * Write-action CTAs arm the real pipeline (prepare → Type-4 / wallet_sendCalls — the wallet's
 * own confirm screen is the review);
 * they stay disabled until execution conditions hold (connection, chain, per-action validity).
 */
export function VaultActions({
  locale,
  symbol,
  shareSymbol,
  assetsPerShare,
  claimableTotal,
  myShares,
  myMemecoin,
  pendingRedeems,
  governanceChain,
  governanceChainName,
  viewChain,
  initialRedeemMode,
  uAssetSymbol,
}: {
  locale: Locale
  symbol: string
  /** Share symbol = s + Memecoin symbol */
  shareSymbol: string
  assetsPerShare: number
  /** Matured withdrawable total; null=accountless (wallet probe overrides when connected) */
  claimableTotal: number | null
  /** Account shares (source of Redeem's Balance/Max); null=accountless (probe overrides) */
  myShares: number | null
  /** SSR fallback for Stake's Balance/Max (the live read is the PAGE chain's memecoin, since
   *  cross-chain staking sends the token from the page chain); null=slot state */
  myMemecoin: number | null
  /** Two-step async redemption entries (including the ready split and the remainingMs countdown start; the display layer filters by tab); null=accountless (probe-owned) */
  pendingRedeems: Array<{
    lockedAssets: number
    requestedAt: string
    maturesAt: string
    ready: boolean
    remainingMs: number
  }> | null
  /** Governance chain chainId (the chain hosting the vault) */
  governanceChain: number
  governanceChainName: string
  /** Chain copy the page rendered (verse.chainId, ?chain=): the Stake card's supply side and a
   *  cross-chain send's origin. Follows the route data, so one screen never mixes two chains. */
  viewChain: number
  /** ?action=withdraw deep-link initial value: landing from the portfolio table's Withdraw shows the Ready to Withdraw list directly; redeem is the default state, no prop preset needed */
  initialRedeemMode?: 'withdraw'
  /** Raise uAsset symbol: lets the page-chain stake probe join the trade desk's shared run
   *  (same probe key) instead of paying a duplicate batch set on mount */
  uAssetSymbol?: string
}) {
  const copy = getCopy(locale).verseDesk
  const center = useAccountCenter()
  const { connected, connectAction: toggle } = center
  const tx = useTxCenter()
  const confirm = useTxConfirm(locale, tx)
  const { successOpen, setSuccessOpen, receipt } = useTxSuccessGate(tx)
  // Receipt legs snapshotted at the click (the amount fields clear on landing).
  const [vaultRows, setVaultRows] = useState<TxSuccessRow[]>([])
  /** Which vault write the receipt belongs to: stake has its own done-title, redeem/withdraw keep the generic one. Cross-chain stake gets its own (the receipt is the source-chain send, not the vault placement). */
  const [doneKind, setDoneKind] = useState<'stake' | 'stakeCross' | 'redeem' | 'withdraw'>('stake')
  const params = useParams()
  const rawVerseId = params?.verseId
  const verseId = parseVerseIdParam(rawVerseId)
  const [resolving, setResolving] = useState(false)
  const [resolveFailed, setResolveFailed] = useState(false)
  // The click's chain reads (alignment, allowance, gas) up to the review card: every action
  // button here says it is preparing while they run.
  const vaultBusy = resolving || confirm.preparing
  const [redeemMode, setRedeemMode] = useState<RedeemMode>(initialRedeemMode ?? 'redeem')
  /** Two cards on screen: left/right column amounts are independent (sharing would bleed values between the two cards) */
  const [stakeAmount, setStakeAmount] = useState('')
  const [redeemAmount, setRedeemAmount] = useState('')
  const [delegateSelf, setDelegateSelf] = useState(true)
  const [delegateAddress, setDelegateAddress] = useState('')
  /** Live cross-chain send fee for the current amount (null = no real quote stands). */
  const [crossStakeFee, setCrossStakeFee] = useState<{
    nativeFee: bigint
    symbol: string
    decimals: number
  } | null>(null)
  useClearOnConfirmed(tx.display, () => {
    setStakeAmount('')
    setRedeemAmount('')
  })

  // Wallet-provider account probe: fills the vault's account half — shares,
  // redeem queue, plus the page-chain memecoin balance behind Stake. Re-reads when a
  // vault write confirms here. Unconnected renders keep the SSR samples (probe returns null).
  const [settleTick, setSettleTick] = useState(0)
  const [placementTick, setPlacementTick] = useState(0)
  const governanceWalletChain = executionChainId(governanceChain)
  const pageWalletChain = executionChainId(viewChain)
  // Receipt reset and subsequent sends must not cancel an earlier destination watch.
  const watches = useRef(new Map<string, () => void>())
  useEffect(() => {
    const active = watches.current
    return () => {
      for (const stop of active.values()) stop()
      active.clear()
    }
  }, [center.address, connected, verseId, pageWalletChain, governanceWalletChain])
  const prevDisplayRef = useRef<string | null>(null)
  useEffect(() => {
    if (tx.display === 'confirmed' && prevDisplayRef.current !== 'confirmed') {
      setSettleTick((tick) => tick + 1)
    }
    prevDisplayRef.current = tx.display
  }, [tx.display])
  const { chainId: sourceChain, receiptLogs, crossChain } = tx.context
  const sourceHash = crossChain?.sourceHash
  const sourceLeg = vaultRows[0]?.echo
  useEffect(() => {
    if (tx.display !== 'confirmed' || !connected || !center.address || !verseId ||
        (sourceLeg && sourceLeg.eoa.toLowerCase() !== center.address.toLowerCase()) ||
        sourceChain !== pageWalletChain || sourceChain === governanceWalletChain ||
        !sourceHash || !receiptLogs?.length || watches.current.has(sourceHash)) return
    const active = watches.current
    const stop = watchVaultPlacement(sourceChain, governanceWalletChain, receiptLogs, (resolved) => {
      active.delete(sourceHash)
      if (resolved) setPlacementTick((tick) => tick + 1)
    }, sourceLeg?.token)
    if (stop) active.set(sourceHash, stop)
  }, [tx.display, sourceHash, sourceChain, receiptLogs, sourceLeg, connected, center.address, verseId, pageWalletChain, governanceWalletChain])
  // No receipt logs (a 5792 wallet that omits them, by-hash refill exhausted): the packet
  // watch cannot identify its guid, so fall back to bounded re-probes — the governance
  // probe re-reads shares/pending entries as the DVN delivery lands, instead of the card
  // sitting at pre-stake values until a manual reload.
  useEffect(() => {
    if (tx.display !== 'confirmed' || !connected || !center.address || !verseId ||
        (sourceLeg && sourceLeg.eoa.toLowerCase() !== center.address.toLowerCase()) ||
        sourceChain !== pageWalletChain || sourceChain === governanceWalletChain ||
        !sourceHash || receiptLogs?.length) return
    const timers = [15_000, 45_000, 120_000].map((ms) =>
      window.setTimeout(() => setSettleTick((tick) => tick + 1), ms),
    )
    return () => timers.forEach((timer) => window.clearTimeout(timer))
  }, [tx.display, sourceHash, sourceChain, receiptLogs, sourceLeg, connected, center.address, verseId, pageWalletChain, governanceWalletChain])
  // A wall row whose countdown lands on 00:00:00 re-probes once: the zero-crossing is a
  // user-approved timer-triggered probe so the Pending/Withdraw split, the Total and the CTA
  // gate flip with the countdown instead of waiting for the next probe trigger (the probe's
  // ready/claimable snapshot is what those render from — the display layer never derives
  // on-chain amounts itself). The throttle collapses same-second rows into one probe; a row
  // crossing inside the window stays Pending until its own re-mount or any other probe
  // trigger — acceptable for an edge the 24h delay makes vanishingly rare.
  const lastMatureProbeAtRef = useRef(0)
  const handleRowMatured = useCallback(() => {
    if (Date.now() - lastMatureProbeAtRef.current < 5_000) return
    lastMatureProbeAtRef.current = Date.now()
    setSettleTick((tick) => tick + 1)
  }, [])
  const live = useVerseBalances({
    verseId,
    chainId: governanceChain,
    refreshKey: settleTick + placementTick,
  })
  // Governance ids can be mainnet; the wallet executes on the governance chain's testnet
  // twin (executionChainId). Cross-chain stake mode follows the page the server rendered
  // (viewChain), the same chain the panel's numbers describe: a selector pick only becomes
  // this card's chain when the route data lands, so the card never shows two chains at once.
  // The first pointer/focus interaction inside the Vault tab is the use that warms the session
  // static half (a `?tab=vault` deep link mounts it on page load: mount is a read). A
  // cross-chain stake resolves on the page chain, everything else on the governance chain, so
  // the warm covers both; it lands for whichever of them the wallet already sits on, and is
  // refused (nothing cached) when the wallet is elsewhere.
  const warmInteraction = useVerseSessionPrefetchOnInteract({
    chainId: governanceWalletChain,
    chainIds: [governanceWalletChain, pageWalletChain],
    verseId: verseId != null ? BigInt(verseId) : null,
  })
  // The Stake card's supply token lives on the page chain: cross-chain staking sends the
  // memecoin from the page chain into the governance-chain vault (OutrunBook
  // omnichain.md §Cross-chain staking), so its Balance/Max is a page-chain read. The vault's
  // own account state (shares/claimable/queue/rate) exists only on the governance chain and
  // stays on the probe above. On a governance-chain page the second probe stays idle and the
  // governance probe answers both legs.
  const stakeChain = pageWalletChain !== governanceWalletChain ? pageWalletChain : null
  const pageLive = useVerseBalances({
    verseId: stakeChain != null ? verseId : null,
    uAssetSymbol,
    chainId: stakeChain ?? governanceWalletChain,
    refreshKey: settleTick,
  })
  const stakeSource = stakeChain != null ? pageLive : live
  const mySharesLive = live?.vault?.shares ?? myShares
  const claimableLive = live?.vault?.claimableTotal ?? claimableTotal
  const pendingLive = live?.vault?.pending ?? pendingRedeems
  const myMemecoinLive = stakeSource?.memecoin ?? myMemecoin
  // Exact wallet reads win over the float aliases whenever the probe landed: float64 can
  // represent a real balance only approximately, and a Max prefill re-parsed from a rounded
  // float can exceed the true balance — tripping the insufficient-balance gate on the very
  // value it prefilled.
  const stakeExact = stakeSource?.exact.memecoin ?? null
  const redeemExact = live?.exact.vault?.shares ?? null
  const withdrawExact = live?.exact.vault?.claimableTotal ?? null
  // The probe's live vault-wide rate wins over the SSR snapshot (30s config cache) whenever
  // it landed — the rate rows and receive previews must not quote a yield jump that already
  // settled on-chain.
  const vaultRate = live?.vault?.assetsPerShare ?? assetsPerShare

  const wrongChain = connected && pageWalletChain !== governanceWalletChain
  const stakeCtaLabel = wrongChain
    ? copy.stakeCrossCta
    : copy.stakeCta.replace('{symbol}', symbol)
  // Cross-chain stake mode: the page chain is the send origin (its memecoin is what the user
  // holds, and the wallet follows the page), while the vault it lands in is on the governance
  // chain (OutrunBook memeverse/omnichain.md §Cross-chain staking).
  const crossStake = wrongChain
  const ensureExecutionChain = useEnsureExecutionChain()
  // A same-chain stake delegates inside its own batch, so Custom only needs a complete address
  // (Myself wins over an address left in the field). A cross-chain send cannot carry the
  // delegate leg — the shares mint on the governance chain when the message lands — so there a
  // custom choice still blocks execution (no silent drop of intent).
  const stakeDelegateBlocked = crossStake
    ? !delegateSelf || delegateAddress !== ''
    : !delegateSelf && !isAddress(delegateAddress, { strict: false })
  const executionReady =
    center.source === 'real' &&
    connected &&
    center.address != null &&
    verseId != null

  async function startVaultReview(
    kind: 'stake' | 'redeem' | 'withdraw',
  ): Promise<void> {
    if (!executionReady || resolving) return
    if (kind === 'stake' && (!stakeValid || stakeOver || stakeDelegateBlocked)) return
    if (kind === 'redeem' && (!redeemValid || redeemOver)) return
    if (kind === 'withdraw' && (claimableLive == null || claimableLive <= 0)) return
    const cross = kind === 'stake' && crossStake
    setDoneKind(cross ? 'stakeCross' : kind)
    // Receipt rows for the vault echo: `streams` enriches the single leg once the session
    // resolves (null on the early click call — the confirm stage paints quotes only).
    const stakeDisplay = formatAmount(Number(stakeAmount), locale)
    const redeemDisplay = formatAmount(Number(redeemAmount), locale)
    const withdrawDisplay = claimableLive != null ? formatAmount(claimableLive, locale) : '—'
    const vaultRows = (
      streams: null | { eoa: Hex; meme: Hex; memeDecimals: number; vault: Hex; vaultDecimals: number },
    ): TxSuccessRow[] =>
      cross
        ? [
            {
              // The confirmed receipt is the source-chain send; vault placement happens later
              // on the governance chain (send, arrival and staking are three stages).
              label: getCopy(locale).common.txSent,
              value: stakeDisplay,
              symbol,
              ...(streams
                ? {
                    echo: {
                      eoa: streams.eoa,
                      token: streams.meme,
                      side: 'out' as const,
                      decimals: streams.memeDecimals,
                    },
                  }
                : {}),
            },
          ]
        : kind === 'stake'
          ? [
              {
                label: getCopy(locale).common.txYouStaked,
                value: stakeDisplay,
                symbol,
                ...(streams
                  ? {
                      echo: {
                        eoa: streams.eoa,
                        token: streams.meme,
                        side: 'out' as const,
                        decimals: streams.memeDecimals,
                      },
                    }
                  : {}),
              },
            ]
          : kind === 'redeem'
            ? [
                {
                  label: getCopy(locale).common.txYouRedeemed,
                  value: redeemDisplay,
                  symbol: shareSymbol,
                  ...(streams
                    ? {
                        echo: {
                          eoa: streams.eoa,
                          token: streams.vault,
                          side: 'out' as const,
                          decimals: streams.vaultDecimals,
                        },
                      }
                    : {}),
                },
              ]
            : [
                {
                  label: getCopy(locale).common.txYouWithdrew,
                  value: withdrawDisplay,
                  symbol,
                  ...(streams
                    ? {
                        echo: {
                          eoa: streams.eoa,
                          token: streams.meme,
                          side: 'in' as const,
                          decimals: streams.memeDecimals,
                        },
                      }
                    : {}),
                },
              ]
    setVaultRows(vaultRows(null))
    const provider = getActiveEip1193Provider()
    const eoa = center.address as Hex | null
    if (!provider || !eoa || verseId == null) return
    setResolving(true)
    setResolveFailed(false)
    try {
      // Submission-time alignment: the vault exists on the governance exec chain; a
      // cross-chain stake executes on the page chain that holds the user's memecoin.
      const targetChain = cross ? pageWalletChain : governanceWalletChain
      if (!(await ensureExecutionChain(targetChain))) {
        setResolveFailed(true)
        return
      }
      // The session static half was warmed by the tab's first interaction (for whichever of
      // its two chains the wallet sits on); the alignment above hands its chain to the resolve.
      // One executable chain: a provider answering another chain is refused (VerseChainError),
      // never silently read — these dialogs' figures are loaded for this chain only.
      const session = await getVerseSession({
        provider,
        chains: [targetChain],
        eoa,
        verseId: BigInt(verseId),
      })
      const vault = session.verse.yieldVault
      const reader = session.reader
      const interoperation = session.contracts.MemeverseOmnichainInteroperation as
        | Hex
        | undefined
      // Click-path budget (performance.md · 点击链路 RPC 预算): the decimals (chain+token
      // cache) and the stake allowance never depend on each other — one parallel round. The
      // cross-chain fee quote takes the parsed amount, so it stays after the decimals.
      const stakeSpender = kind !== 'stake' ? null : cross ? interoperation : vault
      const [memeDecimals, shareDecimals, allowances] = await Promise.all([
        getTokenDecimals(reader, targetChain, session.verse.memecoin),
        // The vault exists only on the governance chain; a cross-chain send never reads it.
        cross ? Promise.resolve(18) : getTokenDecimals(reader, targetChain, vault),
        stakeSpender != null
          ? readAllowances(reader, eoa, [
              { token: session.verse.memecoin, spender: stakeSpender },
            ])
          : Promise.resolve([]),
      ])
      // Echo stream resolvable now: the same click-time displays re-set with the token
      // address so the receipt's real Transfer replaces the quote on the success dialog.
      setVaultRows(
        vaultRows({
          eoa,
          meme: session.verse.memecoin,
          memeDecimals,
          vault,
          vaultDecimals: shareDecimals,
        }),
      )
      let action
      let inputs: string
      let approval
      let nativeFee: bigint | undefined
      if (kind === 'stake') {
        // Parse the raw input string — never the float re-stringified (String(Number()));
        // toBaseUnits truncates, matching the gate (viem parseUnits rounds over-precision
        // input, which could send 1 wei past the gated amount)
        const assets = toBaseUnits(stakeAmount, memeDecimals)
        const allowance = allowances[0] ?? 0n
        if (cross) {
          if (interoperation == null) throw new Error('outrun: interoperation not deployed')
          // Quote at click time: memecoinStaking reverts unless msg.value is the exact fee.
          nativeFee = await readMemecoinStakingFee(reader, interoperation, {
            memecoin: session.verse.memecoin,
            receiver: eoa,
            amount: assets,
          })
          approval =
            allowance < assets
              ? approvalCall(session.verse.memecoin, interoperation, assets)
              : undefined
          action = memecoinStakingCall(interoperation, {
            memecoin: session.verse.memecoin,
            receiver: eoa,
            amount: assets,
            nativeFee,
          })
        } else {
          approval =
            allowance < assets
              ? approvalCall(session.verse.memecoin, vault, assets)
              : undefined
          action = vaultDepositCall(vault, assets, eoa)
        }
        inputs = `${formatUnits(assets, memeDecimals)} ${symbol}`
      } else if (kind === 'redeem') {
        const shares = toBaseUnits(redeemAmount, shareDecimals)
        action = vaultRequestRedeemCall(vault, { shares, controller: eoa, owner: eoa })
        inputs = `${formatUnits(shares, shareDecimals)} ${shareSymbol}`
        approval = undefined
      } else {
        // The exact claimable base wins when the probe landed; the float alias is the
        // sample-fallback only, floored — a withdraw amount above the real claimable
        // would revert on-chain
        const assets =
          withdrawExact != null
            ? withdrawExact.base
            : estimateBaseUnitsFloor(claimableLive ?? 0, memeDecimals)
        action = vaultWithdrawCall(vault, { assets, receiver: eoa, owner: eoa })
        inputs = `${formatUnits(assets, memeDecimals)} ${symbol}`
        approval = undefined
      }
      // Same-chain stake: the vault share token's votes are opt-in — a mint credits the
      // account's standing delegate — so the batch delegates right after the deposit. The leg
      // is idempotent, so it always rides (no read on the click path). The address field takes
      // any casing while viem encodes only lowercase or EIP-55 form: the leg lowercases — the
      // same 20 bytes either way.
      const delegateLeg =
        kind === 'stake' && !cross
          ? vaultDelegateCall(vault, delegateSelf ? eoa : (delegateAddress.toLowerCase() as Hex))
          : undefined
      const { calls, calldata: batch } = buildSessionWrite({
        hook: session.hook,
        action,
        approval,
        ...(delegateLeg ? { postActions: [delegateLeg] } : {}),
      })
      const spec: WriteSpec = {
        account: eoa,
        kernel: session.kernel,
        expectedChainId: targetChain,
        batchCallData: batch,
        calls,
        quoteId: cross
          ? `vault-cross:${verseId}:${inputs}`
          : `vault:${verseId}:${kind}:${inputs}`,
        minOutput: '—',
        slippageBps: 0,
        deadline: Math.floor(Date.now() / 1000) + 3600,
        manifestVersion: session.manifestVersion,
        crossChain: cross,
        ...(nativeFee != null ? { value: nativeFee } : {}),
        writeScope: { kind: 'verse', chainId: targetChain, verseId },
      }
      await confirm.request(spec)
    } catch {
      setResolveFailed(true)
    } finally {
      setResolving(false)
    }
  }
  const stakeParsed = Number(stakeAmount)
  const stakeValid = Number.isFinite(stakeParsed) && stakeParsed > 0
  const redeemParsed = Number(redeemAmount)
  const redeemValid = Number.isFinite(redeemParsed) && redeemParsed > 0
  // Money-path conversion is bigint-only (base-units doctrine: no floats on money) —
  // floorDiv×WAD mirrors the vault's mulDiv-floor convertToShares/convertToAssets. The
  // float branch is the probe-less fallback (samples, or the rate read failed).
  const rateRaw = live?.exact.vault?.assetsPerShare ?? null
  const liveShareDecimals = live?.exact.vault?.shares.decimals ?? 18
  const stakeBase =
    stakeValid && stakeExact != null && rateRaw != null && rateRaw > 0n
      ? toBaseUnits(stakeAmount, stakeExact.decimals)
      : null
  const redeemBase =
    redeemValid && redeemExact != null && rateRaw != null && rateRaw > 0n
      ? toBaseUnits(redeemAmount, liveShareDecimals)
      : null
  const stakeOutRaw = stakeBase != null && rateRaw != null ? floorDiv(stakeBase * WAD, rateRaw) : null
  const redeemOutRaw = redeemBase != null && rateRaw != null ? floorDiv(redeemBase * rateRaw, WAD) : null
  const stakeOut = stakeOutRaw == null && stakeValid ? stakeParsed / vaultRate : null
  const redeemOut = redeemOutRaw == null && redeemValid ? redeemParsed * vaultRate : null
  const stakeOutAmount =
    stakeOutRaw != null
      ? fmtTokenAmountExact(stakeOutRaw, liveShareDecimals, locale)
      : stakeOut != null
        ? fmtTokenAmount(stakeOut, locale)
        : '0.00'
  const redeemOutAmount =
    redeemOutRaw != null
      ? fmtTokenAmountExact(redeemOutRaw, stakeExact?.decimals ?? 18, locale)
      : redeemOut != null
        ? fmtTokenAmount(redeemOut, locale)
        : '0.00'
  const stakeOver =
    stakeExact != null
      ? stakeValid && toBaseUnits(stakeAmount, stakeExact.decimals) > stakeExact.base
      : myMemecoinLive != null && stakeParsed > myMemecoinLive
  const redeemOver =
    redeemExact != null
      ? redeemValid && toBaseUnits(redeemAmount, redeemExact.decimals) > redeemExact.base
      : mySharesLive != null && redeemParsed > mySharesLive
  const delegateInvalid =
    !delegateSelf && delegateAddress !== '' && !isAddress(delegateAddress, { strict: false })
  // Cross-chain fee row: a live quote for the current send shape, debounced like the bridge /
  // create-form quotes. The display read rides the chain-scoped browser RPC (the source-chain
  // quote does not depend on the wallet's chain); the click path re-quotes and funds msg.value
  // with that fresh figure.
  useEffect(() => {
    if (!crossStake || !connected || verseId == null || !stakeValid || center.address == null) {
      setCrossStakeFee(null)
      return
    }
    let cancelled = false
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const session = await resolveBrowserVerseSession({
            chainId: pageWalletChain,
            verseId: BigInt(verseId),
          })
          const interoperation = session.contracts.MemeverseOmnichainInteroperation as
            | Hex
            | undefined
          if (interoperation == null) throw new Error('outrun: interoperation not deployed')
          const decimals = await getTokenDecimals(
            session.reader,
            pageWalletChain,
            session.verse.memecoin,
          )
          const amount = toBaseUnits(stakeAmount, decimals)
          if (amount === 0n) throw new Error('outrun: amount below one base unit')
          const nativeFee = await readMemecoinStakingFee(session.reader, interoperation, {
            memecoin: session.verse.memecoin,
            receiver: center.address as Hex,
            amount,
          })
          if (!cancelled) {
            setCrossStakeFee({
              nativeFee,
              symbol: session.chain.nativeCurrency.symbol,
              decimals: session.chain.nativeCurrency.decimals,
            })
          }
        } catch {
          // A guard hit leaves the send shape unquotable: drop the row instead of letting a
          // quote for a previous shape dangle.
          if (!cancelled) setCrossStakeFee(null)
        }
      })()
    }, 400)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [crossStake, connected, verseId, stakeValid, stakeAmount, pageWalletChain, center.address])
  const waitingRedeems = (pendingLive ?? []).filter((entry) => !entry.ready)
  const readyRedeems = (pendingLive ?? []).filter((entry) => entry.ready)
  /** Queue rows stay exact below one million; from there the panel's KPI compact convention
   * (M/B, two decimals) keeps a long column from forcing the row wider than the card */
  const formatPendingAmount = (value: number) =>
    value >= 1_000_000 ? formatMarketCap(value) : formatAmount(value, locale)

  const connectCta = (
    <Button className="swap-panel__cta" onClick={toggle}>
      {getCopy(locale).common.connect}
    </Button>
  )
  const connectCtaAlt = (
    <Button variant="outline" className="swap-panel__cta" onClick={toggle}>
      {getCopy(locale).common.connect}
    </Button>
  )
  const done = {
    stake: { title: copy.stakeDoneTitle, lead: copy.stakeDoneLead, accent: copy.stakeDoneAccent },
    stakeCross: {
      title: copy.stakeCrossDoneTitle,
      lead: copy.stakeCrossDoneLead,
      accent: copy.stakeCrossDoneAccent,
    },
    redeem: {
      title: copy.redeemDoneTitle,
      lead: copy.redeemDoneLead,
      accent: copy.redeemDoneAccent,
    },
    withdraw: {
      title: copy.withdrawDoneTitle,
      lead: copy.withdrawDoneLead,
      accent: copy.withdrawDoneAccent,
    },
  }[doneKind]

  const commonCopy = getCopy(locale).common
  const confirmTitle =
    doneKind === 'stake'
      ? copy.stakeCta.replace('{symbol}', symbol)
      : doneKind === 'stakeCross'
        ? copy.stakeCrossCta
        : doneKind === 'redeem'
          ? copy.redeemCta.replace('{share}', shareSymbol)
          : copy.withdrawAll.replace('{symbol}', symbol)
  const confirmReview: ConfirmReview = {
    kind: 'exchange',
    input:
      doneKind === 'stake' ? (
        [
          {
            label: commonCopy.txYouStaked,
            amount: formatAmount(Number(stakeAmount), locale),
            symbol,
          },
        ]
      ) : doneKind === 'stakeCross' ? (
        [
          {
            label: commonCopy.txSent,
            amount: formatAmount(Number(stakeAmount), locale),
            symbol,
          },
        ]
      ) : doneKind === 'redeem' ? (
        [
          {
            label: commonCopy.txYouRedeemed,
            amount: formatAmount(Number(redeemAmount), locale),
            symbol: shareSymbol,
          },
        ]
      ) : (
        []
      ),
    output:
      doneKind === 'stake'
        ? [
            {
              label: commonCopy.txReceived,
              amount: `≈ ${stakeOutAmount}`,
              symbol: shareSymbol,
            },
          ]
        : doneKind === 'redeem'
          ? [
              {
                label: copy.youReceiveAfter24h,
                amount: redeemOutAmount,
                symbol,
              },
            ]
          : doneKind === 'withdraw'
            ? [
                {
                  label: commonCopy.txReceived,
                  amount: claimableLive != null ? formatAmount(claimableLive, locale) : '—',
                  symbol,
                },
              ]
            : [],
    ...(doneKind === 'stakeCross'
      ? {
          rows:
            crossStakeFee != null
              ? [
                  {
                    label: copy.crossFee,
                    value: `${formatBaseUnits(crossStakeFee.nativeFee, crossStakeFee.decimals, locale)} ${crossStakeFee.symbol}`,
                  },
                ]
              : undefined,
        }
      : {}),
  }

  return (
    <div className="vault-actions" {...warmInteraction}>
      <div className="vault-card">
        <div className="vault-card__bar">
          <span className="vault-card__bar-label">{copy.stakeTab}</span>
        </div>

        {wrongChain ? (
          <div className="vault-card__banner" role="note">
            <p className="vault-card__banner-head">
              <Zap aria-hidden="true" size={14} />
              <strong>{copy.crossBannerTitle}</strong>
              <span>{copy.crossBannerSub}</span>
            </p>
            <p>{copy.crossBannerBody.replace('{symbol}', symbol).replace('{chain}', governanceChainName)}</p>
          </div>
        ) : null}

        <div className="swap-panel__field">
          <div className="swap-panel__field-head">
            <span>{copy.amount}</span>
            <span className="swap-panel__balance">
              {copy.balance}:{' '}
              {stakeExact != null ? (
                <span data-numeric>{fmtTokenAmountExact(stakeExact.base, stakeExact.decimals, locale)}</span>
              ) : myMemecoinLive == null ? (
                '--'
              ) : (
                <span data-numeric>{formatAmount(myMemecoinLive, locale)}</span>
              )}
              <button
                type="button"
                className="swap-panel__max"
                disabled={
                  stakeExact != null
                    ? stakeExact.base === 0n
                    : myMemecoinLive == null || myMemecoinLive <= 0
                }
                onClick={() =>
                  setStakeAmount(
                    stakeExact != null
                      ? trimFractionZeros(formatUnits(stakeExact.base, stakeExact.decimals))
                      : amountToInputString(myMemecoinLive ?? 0),
                  )
                }
              >
                {copy.max}
              </button>
            </span>
          </div>
          <div className="swap-panel__field-row">
            <Input
              className="numeric-input"
              data-numeric
              inputMode="decimal"
              placeholder="0.00"
              value={stakeAmount}
              maxLength={AMOUNT_MAX_CHARS}
              onChange={(event) => setStakeAmount(sanitizeAmount(event.target.value))}
              aria-label={`${copy.amount} (${symbol})`}
              aria-invalid={stakeOver || undefined}
              aria-describedby={stakeOver ? 'vault-stake-balance-error' : undefined}
            />
            <div className="swap-panel__token">
              <strong>{symbol}</strong>
            </div>
          </div>
          {stakeOver ? (
            <FieldError id="vault-stake-balance-error">
              {getCopy(locale).common.insufficientBalance}
            </FieldError>
          ) : null}
        </div>
        <dl className="swap-panel__details">
          <div>
            <dt>{copy.exchangeRate}</dt>
            <dd data-numeric>
              1 {symbol} ≈ {fmtTokenAmount(1 / vaultRate, locale)}{' '}
              <span className="ax-ticker">{shareSymbol}</span>
            </dd>
          </div>
          <div>
            <dt>{copy.youReceive}</dt>
            <dd data-numeric>
              {stakeOutAmount} <span className="ax-ticker">{shareSymbol}</span>
            </dd>
          </div>
          {wrongChain ? (
            <div>
              <dt className="swap-settings__label">
                {copy.crossFee}
                <Tooltip>
                  <TooltipTrigger className="create-info" aria-label={copy.crossFeeNote}>
                    <Info aria-hidden="true" />
                  </TooltipTrigger>
                  <TooltipContent>{copy.crossFeeNote}</TooltipContent>
                </Tooltip>
              </dt>
              <dd data-numeric>
                {crossStakeFee != null ? (
                  <>
                    {formatBaseUnits(crossStakeFee.nativeFee, crossStakeFee.decimals, locale)}{' '}
                    <span className="ax-ticker">{crossStakeFee.symbol}</span>
                  </>
                ) : (
                  '--'
                )}
              </dd>
            </div>
          ) : null}
          <div>
            <dt className="swap-settings__label">
              {copy.delegateTo}
              <Tooltip>
                <TooltipTrigger className="create-info" aria-label={copy.delegateNote}>
                  <Info aria-hidden="true" />
                </TooltipTrigger>
                <TooltipContent>{copy.delegateNote}</TooltipContent>
              </Tooltip>
            </dt>
            <dd className="vault-card__delegate">
              <button
                type="button"
                className="vault-actions__delegate-option"
                data-selected={delegateSelf}
                onClick={() => setDelegateSelf(true)}
              >
                {copy.delegateSelf}
              </button>
              <button
                type="button"
                className="vault-actions__delegate-option"
                data-selected={!delegateSelf}
                onClick={() => setDelegateSelf(false)}
              >
                {copy.delegateCustom}
              </button>
            </dd>
          </div>
        </dl>
        {!delegateSelf ? (
          <div className="swap-panel__field">
            <div className="swap-panel__field-head">
              <span>{copy.delegateAddressLabel}</span>
            </div>
            <div className="swap-panel__field-row">
              <Input
                className="numeric-input"
                type="text"
                autoComplete="off"
                spellCheck={false}
                maxLength={42}
                placeholder={copy.delegateAddressPlaceholder}
                value={delegateAddress}
                aria-label={copy.delegateAddressLabel}
                aria-invalid={delegateInvalid || undefined}
                aria-describedby={delegateInvalid ? 'vault-delegate-address-error' : undefined}
                data-numeric
                onChange={(event) => setDelegateAddress(event.target.value.replace(/\s+/g, ''))}
              />
            </div>
            {delegateInvalid ? (
              <FieldError id="vault-delegate-address-error">{copy.delegateAddressError}</FieldError>
            ) : null}
          </div>
        ) : null}
        {!connected ? (
          connectCta
        ) : (
          <Button
            className="swap-panel__cta"
            {...ctaBusyProps(vaultBusy)}
            disabled={!vaultBusy && (!stakeValid || stakeOver || stakeDelegateBlocked || !executionReady || tx.running || confirm.open)}
            onClick={() => {
              if (!vaultBusy) void startVaultReview('stake')
            }}
          >
            {vaultBusy ? <CtaBusyLabel locale={locale} action={stakeCtaLabel} /> : stakeCtaLabel}
          </Button>
        )}
        {wrongChain ? <p className="panel-note">{copy.crossNote}</p> : null}
        {resolveFailed ? <FieldError>{getCopy(locale).common.degrade.errorBody}</FieldError> : null}
      </div>

      <div className="vault-card">
        <div className="vault-card__bar">
          <ToggleGroup
            className="vault-actions__bar"
            value={[redeemMode]}
            onValueChange={(value) => {
              if (value[0]) setRedeemMode(value[0] as RedeemMode)
            }}
          >
            <ToggleGroupItem value="redeem">{copy.redeemTab}</ToggleGroupItem>
            <ToggleGroupItem value="pending">{copy.pendingTab}</ToggleGroupItem>
            <ToggleGroupItem value="withdraw">{copy.withdrawTab}</ToggleGroupItem>
          </ToggleGroup>
        </div>

        {redeemMode === 'redeem' ? (
          <>
            <div className="swap-panel__field">
              <div className="swap-panel__field-head">
                <span>{copy.amount}</span>
                <span className="swap-panel__balance">
                  {copy.balance}:{' '}
                  {redeemExact != null ? (
                    <span data-numeric>{fmtTokenAmountExact(redeemExact.base, redeemExact.decimals, locale)}</span>
                  ) : mySharesLive != null ? (
                    <span data-numeric>{formatAmount(mySharesLive, locale)}</span>
                  ) : (
                    '--'
                  )}
                  <button
                    type="button"
                    className="swap-panel__max"
                    disabled={
                      redeemExact != null
                        ? redeemExact.base === 0n
                        : mySharesLive == null || mySharesLive <= 0
                    }
                    onClick={() =>
                      setRedeemAmount(
                        redeemExact != null
                          ? trimFractionZeros(formatUnits(redeemExact.base, redeemExact.decimals))
                          : amountToInputString(mySharesLive ?? 0),
                      )
                    }
                  >
                    {copy.max}
                  </button>
                </span>
              </div>
              <div className="swap-panel__field-row">
                <Input
                  className="numeric-input"
                  data-numeric
                  inputMode="decimal"
                  placeholder="0.00"
                  value={redeemAmount}
                  maxLength={AMOUNT_MAX_CHARS}
                  onChange={(event) => setRedeemAmount(sanitizeAmount(event.target.value))}
                  aria-label={`${copy.amount} (${shareSymbol})`}
                  aria-invalid={redeemOver || undefined}
                  aria-describedby={redeemOver ? 'vault-redeem-balance-error' : undefined}
                />
                <div className="swap-panel__token">
                  <strong>{shareSymbol}</strong>
                </div>
              </div>
              {redeemOver ? (
                <FieldError id="vault-redeem-balance-error">
                  {getCopy(locale).common.insufficientBalance}
                </FieldError>
              ) : null}
            </div>
            <dl className="swap-panel__details">
              <div>
                <dt>{copy.exchangeRate}</dt>
                <dd data-numeric>
                  1 {shareSymbol} ≈ {fmtTokenAmount(vaultRate, locale)}{' '}
                  <span className="ax-ticker">{symbol}</span>
                </dd>
              </div>
              <div>
                <dt>{copy.youReceiveAfter24h}</dt>
                <dd data-numeric>
                  {redeemOutAmount} <span className="ax-ticker">{symbol}</span>
                </dd>
              </div>
            </dl>
            {!connected ? connectCtaAlt : (
              <Button
                variant="outline"
                className="swap-panel__cta"
                {...ctaBusyProps(vaultBusy)}
                disabled={!vaultBusy && (!redeemValid || redeemOver || !executionReady || tx.running || confirm.open)}
                onClick={() => {
                  if (!vaultBusy) void startVaultReview('redeem')
                }}
              >
                {vaultBusy
                  ? <CtaBusyLabel locale={locale} action={copy.redeemCta.replace('{share}', shareSymbol)} />
                  : copy.redeemCta.replace('{share}', shareSymbol)}
              </Button>
            )}
          </>
        ) : redeemMode === 'pending' ? (
          <section>
            <div className="vault-card__status-head">
              <h4 className="panel-subtitle">{copy.pendingRedeems}</h4>
              <span className="vault-card__status-count" data-numeric>
                {waitingRedeems.length}
              </span>
            </div>
            <ul className="vault-card__list vault-card__list--scroll">
              {waitingRedeems.length === 0 ? (
                <li className="panel-note">--</li>
              ) : (
                waitingRedeems.map((entry, index) => (
                  <li key={`${entry.requestedAt}:${index}`}>
                    <div className="vault-card__list-main">
                      <strong data-numeric>
                        {formatPendingAmount(entry.lockedAssets)}{' '}
                        <span className="ax-ticker">{symbol}</span>
                      </strong>
                      <span>{formatDay(entry.requestedAt, locale)}</span>
                    </div>
                    <RedeemCountdown
                      maturesAt={entry.maturesAt}
                      remainingMs={entry.remainingMs}
                      template={copy.remaining}
                      timeBase={live?.vault?.pending != null ? 'wall' : 'frozen'}
                      onMature={handleRowMatured}
                    />
                  </li>
                ))
              )}
            </ul>
          </section>
        ) : (
          <>
            <section>
              <h4 className="panel-subtitle">{copy.readyToWithdraw}</h4>
              <ul className="vault-card__list">
                {readyRedeems.length === 0 ? (
                  <li className="panel-note">--</li>
                ) : (
                  readyRedeems.map((entry, index) => (
                    <li key={`${entry.requestedAt}:${index}`}>
                      <div className="vault-card__list-main">
                        <strong data-numeric>
                          {formatPendingAmount(entry.lockedAssets)} {symbol}
                        </strong>
                        <span>{copy.readySince.replace('{date}', formatDay(entry.maturesAt, locale))}</span>
                      </div>
                      <span data-state="ready">
                        ✓ {copy.ready}
                      </span>
                    </li>
                  ))
                )}
              </ul>
            </section>
            <dl className="swap-panel__details">
              <div>
                <dt>{copy.totalAvailable}</dt>
                <dd data-numeric>
                  {claimableLive != null ? (
                    <>
                      {`${formatAmount(claimableLive, locale)} `}
                      <span className="ax-ticker">{symbol}</span>
                    </>
                  ) : (
                    '--'
                  )}
                </dd>
              </div>
            </dl>
            {!connected ? connectCtaAlt : (
              <Button
                variant="outline"
                className="swap-panel__cta"
                {...ctaBusyProps(vaultBusy)}
                disabled={!vaultBusy && ((claimableLive ?? 0) <= 0 || !executionReady || tx.running || confirm.open)}
                onClick={() => {
                  if (!vaultBusy) void startVaultReview('withdraw')
                }}
              >
                {vaultBusy
                  ? <CtaBusyLabel locale={locale} action={copy.withdrawAll.replace('{symbol}', symbol)} />
                  : copy.withdrawAll.replace('{symbol}', symbol)}
              </Button>
            )}
          </>
        )}
      </div>
      <TxConfirmDialog
        locale={locale}
        confirm={confirm}
        title={confirmTitle}
        confirmLabel={confirmTitle}
        review={confirmReview}
      />
      {/* Feedback pair: progress = its own button-less dialog
          (second-to-last), confirmed yields to the generic receipt dialog (last). */}
      <TxProgressDialog
        locale={locale}
        title={copy.vaultTitle.replace('{symbol}', symbol)}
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
        title={done.title}
        lead={done.lead}
        accent={done.accent}
        rows={vaultRows}
        txHash={receipt?.hash}
        txChainId={receipt?.chainId}
        receiptLogs={receipt?.logs ?? null}
        open={successOpen}
        onOpenChange={(next) => {
          setSuccessOpen(next)
          if (!next) confirm.reset()
        }}
      />
    </div>
  )
}
