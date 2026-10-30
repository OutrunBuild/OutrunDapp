'use client'

// Launch progress dialog: the wallet write is only the source leg. This dialog follows the
// registration across chains — the hub derives the verseId, then every requested chain deploys
// its own Verse when the registration message lands there. The list is read from each launcher
// (`readRegistrationSpread`), not from the registration request, because a requested target can
// still be waiting for delivery.
//
// Two completion gates, per the product rule:
// - the governance chain landing first unlocks "View verse" (the detail page reads that chain);
// - the whole requested set landing turns the footer into "Done", which closes the dialog.

import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, LoaderCircle } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import type { ChainInfo, Locale } from '@/lib/data/fixture-repository'
import type { ChainRegistrationState } from '@/lib/data/types'
import type { TxDisplay } from '@/lib/web3/tx-center'
import { readHubSymbolRegistration, readRegistrationSpread } from '@/lib/data/registration-spread'
import { retryStuckRegistrationDelivery } from '@/lib/data/registration-retry'

import { ActionDialogShell } from '../global/action-dialogs'
import { ChainLogoMark } from '../global/chain-icons'
import { getCopy } from '../global/copy'
import { TxStatus } from '../global/tx-status'

const POLL_MS = 4000
/** Long cross-chain waits are normal on testnets (delivery may need manual relay); past this
 *  point the dialog explains the wait instead of spinning silently. */
const STALLED_AFTER_MS = 3 * 60 * 1000

export function RegistrationSpreadDialog({
  locale,
  open,
  symbol,
  startedAt,
  chainIds,
  governanceChainId,
  chains,
  txState,
  sourceChainId,
  sourceTxHash,
  onClose,
  onViewVerse,
}: {
  locale: Locale
  open: boolean
  symbol: string
  /** Unix seconds captured before the wallet prompt. The hub's `symbolRegistry[symbol].endTime`
   *  for THIS registration is always above it; a previous window's endTime is already past. */
  startedAt: number
  /** Governance chain first, then the chosen spokes — the same order as `omnichainIds`. */
  chainIds: number[]
  governanceChainId: number
  chains: ChainInfo[]
  txState: TxDisplay
  /** The chain the wallet signed the registration on, and its transaction hash — the inputs a
   *  stuck-packet retry needs. Null when the wallet write never reached broadcast. */
  sourceChainId: number | null
  sourceTxHash: string | null
  onClose: () => void
  onViewVerse: (verseId: string) => void
}) {
  const copy = getCopy(locale)
  const [verseId, setVerseId] = useState<string | null>(null)
  const [spread, setSpread] = useState<ChainRegistrationState[] | null>(null)
  const [stalled, setStalled] = useState(false)
  // OutrunTODO testnet-only (remove before mainnet): the retry rides the owner-as-DVN relay in
  // `lib/data/registration-retry.ts`; mainnet DVNs deliver automatically, so neither the button
  // nor the action has a reason to exist there.
  const [retrying, setRetrying] = useState(false)
  const [retryError, setRetryError] = useState<string | null>(null)
  const verseIdRef = useRef<string | null>(null)

  const failed =
    txState === 'reverted' || txState === 'cancelled' || txState === 'cancelled-after-send'
  // Stable identity: the parent re-renders on every poll of its own, and a fresh array would
  // restart this effect (and the poll clock) each time.
  const chainKey = chainIds.join(',')
  const pollChainIds = useMemo(() => chainKey.split(',').map(Number), [chainKey])

  useEffect(() => {
    if (!open) {
      verseIdRef.current = null
      setVerseId(null)
      setSpread(null)
      setStalled(false)
      setRetryError(null)
      setRetrying(false)
      return
    }
    if (failed) return
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | null = null

    const tick = async () => {
      let current = verseIdRef.current
      if (current == null) {
        const record = await readHubSymbolRegistration(symbol)
        if (cancelled) return
        if (record != null && Number(record.endTime) > startedAt) {
          current = record.uniqueId
          verseIdRef.current = current
          setVerseId(current)
        }
      }
      if (current != null) {
        const next = await readRegistrationSpread(current, pollChainIds)
        if (cancelled) return
        setSpread(next)
      }
      if (!cancelled) {
        if (Date.now() - startedAt * 1000 > STALLED_AFTER_MS) setStalled(true)
        timer = setTimeout(() => void tick(), POLL_MS)
      }
    }
    void tick()
    return () => {
      cancelled = true
      if (timer != null) clearTimeout(timer)
    }
  }, [open, failed, symbol, startedAt, pollChainIds])

  const rows = chainIds.map(
    (chainId): ChainRegistrationState =>
      spread?.find((entry) => entry.chainId === chainId) ?? { chainId, registered: false },
  )
  const allRegistered = spread != null && spread.length > 0 && spread.every((entry) => entry.registered)
  const governanceRegistered =
    spread?.find((entry) => entry.chainId === governanceChainId)?.registered === true

  const chainName = (chainId: number) =>
    chains.find((chain) => chain.chainId === chainId)?.name ?? String(chainId)

  // One-shot provenance relay: walks the stuck packet(s) from the source transaction through
  // verify → commit → lzReceive server-side. Success and failure both leave the poll running —
  // the spread either turns green or the stalled row keeps offering another attempt.
  async function retryDelivery() {
    if (sourceChainId == null || sourceTxHash == null || retrying) return
    setRetrying(true)
    setRetryError(null)
    try {
      const result = await retryStuckRegistrationDelivery(sourceChainId, sourceTxHash)
      if (result == null) {
        setRetryError(copy.create.registrationSpreadRetryUnavailable)
      } else if (!result.ok) {
        setRetryError(copy.create.registrationSpreadRetryFailed)
      }
    } catch {
      setRetryError(copy.create.registrationSpreadRetryFailed)
    } finally {
      setRetrying(false)
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose()
      }}
    >
      <ActionDialogShell title={copy.create.registrationSpreadTitle} closeLabel={copy.common.close}>
        <div className="registration-spread">
          <TxStatus locale={locale} state={txState} />
          {failed ? null : (
            <>
              <p className="registration-spread__hint" aria-live="polite">
                {verseId == null
                  ? copy.create.registrationSpreadWaiting
                  : copy.create.registrationSpreadHint}
              </p>
              <ul className="registration-spread__list" aria-live="polite">
                {rows.map((row) => (
                  <li
                    key={row.chainId}
                    className="registration-spread__row"
                    data-state={row.registered ? 'registered' : 'pending'}
                  >
                    <span className="registration-spread__chain">
                      <ChainLogoMark chainId={row.chainId} size={16} />
                      {chainName(row.chainId)}
                    </span>
                    {row.chainId === governanceChainId ? (
                      <span className="registration-spread__tag">
                        {copy.create.registrationSpreadGovernance}
                      </span>
                    ) : null}
                    <span className="registration-spread__state">
                      {row.registered ? (
                        <>
                          <Check aria-hidden="true" size={14} />
                          {copy.create.registrationSpreadRegistered}
                        </>
                      ) : (
                        <>
                          <LoaderCircle className="registration-spread__spinner" aria-hidden="true" size={14} />
                          {copy.create.registrationSpreadPending}
                        </>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
              {stalled ? (
                <div className="registration-spread__stalled-row">
                  <p className="registration-spread__stalled">
                    {copy.create.registrationSpreadStalled}
                  </p>
                  {sourceTxHash != null && sourceChainId != null ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={retrying}
                      onClick={() => void retryDelivery()}
                    >
                      {retrying
                        ? copy.create.registrationSpreadRetrying
                        : copy.create.registrationSpreadRetry}
                    </Button>
                  ) : null}
                </div>
              ) : null}
              {retryError ? (
                <p className="registration-spread__retry-error" role="alert">
                  {retryError}
                </p>
              ) : null}
            </>
          )}
          {allRegistered || (governanceRegistered && verseId != null) || failed ? (
            <div className="registration-spread__actions">
              {allRegistered ? (
                <Button type="button" className="ax-ghost-cta" size="lg" onClick={onClose}>
                  {copy.create.registrationSpreadDone}
                </Button>
              ) : governanceRegistered && verseId != null ? (
                <Button
                  type="button"
                  className="ax-ghost-cta"
                  size="lg"
                  onClick={() => onViewVerse(verseId)}
                >
                  {copy.create.registrationSpreadView}
                </Button>
              ) : (
                <Button type="button" variant="outline" size="lg" onClick={onClose}>
                  {copy.common.close}
                </Button>
              )}
            </div>
          ) : null}
        </div>
      </ActionDialogShell>
    </Dialog>
  )
}
