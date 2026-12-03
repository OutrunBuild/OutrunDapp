'use client'

import { useEffect, useState } from 'react'
import { useParams } from 'next/navigation'
import { formatUnits, type Hex } from 'viem'

import type { Locale } from '@/lib/data/site-data'
import { executionChainId } from '@/lib/web3/chains'

import { Button } from '@/components/ui/button'
import { FieldError } from '@/components/ui/field'

import { readErc20Meta, readGenesisLedger, readVerseAddresses } from '../global/execution-reads'
import { readInterestRefundClaimed } from '@/lib/data/verse-reads'
import { getCopy } from '../global/copy'
import { CtaBusyLabel, ctaBusyProps } from '../global/action-dialogs'
import { parseVerseIdParam } from '../global/routes'
import { formatAmount } from '../global/signal-ui'
import { useAccountCenter } from '../global/use-account-center'
import { useBrowserReader } from '../global/wallet-provider-reader'
import { RefundClaimDialogs, refundLegLabel, useRefundClaim, type RefundLeg } from './refund-claim'

/** Refund settlement body (per-kind legs + total + the claim-all CTA). Personal values never
 *  ride the server path (same as the 「你的参与」 stat): the SSR legs come from the SSR
 *  participations (empty on onchain builds), so a real wallet reads its own ledger
 *  client-side — normal/preorder legs drop out once their one-shot isRefunded flag flips
 *  (the claim keeps the amounts on chain, MemeverseSettlementImpl.sol:61). The interest leg's
 *  claimed flag has no view (POLend claimFlags is private), so its claim record is read from
 *  the ClaimRefund / CreditRefunded logs (server-side: a credential-free browser RPC cannot
 *  serve an open-ended log read); an unreadable read leaves the leg out rather than arming a
 *  batch that could revert one-shot. */
export function RefundSettlement({
  locale,
  raiseAsset,
  viewChain,
  harness,
}: {
  locale: Locale
  /** null = raise asset unresolved from the deployment tables; unit slots render empty */
  raiseAsset: string | null
  /** The chain the page rendered (verse.chainId): the ledger is read and the claim executes
   *  here. Genesis settles per chain and the card renders off THIS chain's Refund stage, so
   *  the refundable legs are this launcher's own — a governance-chain read would show another
   *  chain's locked-stage ledger and arm a claim that reverts NotRefundStage there. */
  viewChain: number
  /** SSR harness legs (SSR participations; empty on onchain builds) */
  harness: RefundLeg[]
}) {
  const copy = getCopy(locale)
  const center = useAccountCenter()
  const params = useParams()
  const verseId = parseVerseIdParam(params?.verseId)
  const claim = useRefundClaim(locale)
  const [live, setLive] = useState<RefundLeg[] | null>(null)
  const [retry, setRetry] = useState(0)
  // Legs this browser session already claimed: the claim retires them on the spot, a beat
  // before the ledger re-read lands with the flipped flags.
  const [claimedKinds, setClaimedKinds] = useState<ReadonlySet<RefundLeg['kind']>>(() => new Set())
  const execChain = executionChainId(viewChain)
  const real = center.source === 'real'
  const eligible = real && center.connected && center.address != null && verseId != null
  // The wallet silently follows the page chain; the submission aligns it before any signature.
  const providerReader = useBrowserReader(eligible ? execChain : null)

  useEffect(() => {
    if (!eligible || verseId == null || providerReader == null) return
    const account = center.address as Hex
    const launcher = providerReader.addresses.MemeverseLauncher as Hex | undefined
    const polend = providerReader.addresses.POLend as Hex | undefined
    if (!launcher || !polend) return
    let cancelled = false
    void (async () => {
      try {
        const reader = providerReader.reader
        const { uAsset } = await readVerseAddresses(reader, launcher, BigInt(verseId))
        const [{ decimals }, ledger] = await Promise.all([
          readErc20Meta(reader, uAsset),
          readGenesisLedger(reader, launcher, polend, BigInt(verseId), account),
        ])
        const asAmount = (value: bigint) => Number(formatUnits(value, decimals))
        const legs: RefundLeg[] = []
        if (ledger.normal > 0n && !ledger.normalRefunded) legs.push({ kind: 'normal', amount: asAmount(ledger.normal) })
        if (ledger.interest > 0n) {
          // Only a confirmed "not yet claimed" arms the interest leg (see the header note).
          const claimed = await readInterestRefundClaimed({ chainId: execChain, verseId, account })
          if (claimed === false) legs.push({ kind: 'leverage', amount: asAmount(ledger.interest) })
        }
        if (ledger.preorder > 0n && !ledger.preorderRefunded) legs.push({ kind: 'preorder', amount: asAmount(ledger.preorder) })
        if (!cancelled) setLive(legs)
      } catch {
        // read failure keeps the '--' body until the next trigger
        if (!cancelled) setLive(null)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [eligible, center.address, providerReader, verseId, retry])

  const legs = (!real ? harness : live)?.filter((leg) => !claimedKinds.has(leg.kind)) ?? null
  const unknown = real && center.connected && live == null

  // A confirmed claim-all retires exactly the legs that were batched (claim is one-shot per
  // leg) and re-syncs the ledger read.
  useEffect(() => {
    if (claim.tx.display !== 'confirmed' || claim.batchLegs.length === 0) return
    setClaimedKinds((prev) => new Set([...prev, ...claim.batchLegs.map((leg) => leg.kind)]))
    setRetry((count) => count + 1)
  }, [claim.tx.display, claim.batchLegs])

  async function startClaim(): Promise<void> {
    if (legs == null || legs.length === 0) return
    await claim.startClaim({ chainId: execChain, verseId: verseId as string, legs })
  }

  // The dialogs sit OUTSIDE the body branches on purpose: a confirmed claim retires the
  // legs in the same commit that opens the receipt, so an early return on an empty leg set
  // would unmount the receipt it just opened (both legs landed on the fork, no dialog).
  const body = unknown ? (
    <p className="refund-settle__empty">--</p>
  ) : legs == null || legs.length === 0 ? (
    <p className="refund-settle__empty">{copy.verse.refundNone}</p>
  ) : (
    <>
      <dl className="refund-settle__participations">
        {legs.map((leg) => (
          <div key={leg.kind}>
            <dt>{refundLegLabel(leg.kind, locale)}</dt>
            <dd data-numeric>
              {formatAmount(leg.amount, locale, true)} {raiseAsset}
            </dd>
          </div>
        ))}
        <div className="refund-settle__total">
          <dt>{copy.verse.refundTotal}</dt>
          <dd data-numeric>
            {formatAmount(
              legs.reduce((sum, leg) => sum + leg.amount, 0),
              locale,
              true,
            )}{' '}
            {raiseAsset}
          </dd>
        </div>
      </dl>
      {real ? (
        // Busy keeps the button clickable (it stays lit) and says it is preparing; the click
        // is ignored meanwhile.
        <Button
          {...ctaBusyProps(claim.busy)}
          onClick={() => {
            if (!claim.busy) void startClaim()
          }}
        >
          {claim.busy ? (
            <CtaBusyLabel locale={locale} action={copy.verse.claimAllCta} />
          ) : (
            copy.verse.claimAllCta
          )}
        </Button>
      ) : (
        // The non-live account source (the `source: 'harness'` seam unit tests inject) keeps
        // the inert CTA.
        <Button disabled>{copy.verse.claimAllCta}</Button>
      )}
    </>
  )
  return (
    <>
      {body}
      {claim.resolveFailed ? <FieldError>{copy.common.degrade.errorBody}</FieldError> : null}
      <RefundClaimDialogs locale={locale} claim={claim} raiseAsset={raiseAsset} />
    </>
  )
}
