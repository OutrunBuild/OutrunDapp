'use client'

// Launch registration dialog: opens once the source-leg wallet write confirms — the write's own
// three-step progress lives in TxProgressDialog (house dialog-sequence discipline: a write's
// progress is never a strip inside the next dialog). This dialog follows the registration across
// chains — the hub derives the verseId, then every requested chain deploys its own Verse when
// the registration message lands there. The list is read from each launcher
// (`readRegistrationSpread`), not from the registration request, because a requested target can
// still be waiting for delivery.
//
// Two completion gates, per the product rule:
// - the first chain landing unlocks "View verse" — a hub-direct submit lands the hub chain in
//   the submit tx itself while the governance leg can still be cross-chain in flight, and the
//   detail page already routes participation by the deployed set, not by the governance chain;
// - the whole requested set landing flips the head readout to "all chains live".

import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, LoaderCircle } from 'lucide-react'

import { Dialog } from '@/components/ui/dialog'
import type { ChainInfo, Locale } from '@/lib/data/site-data'
import type { ChainRegistrationState } from '@/lib/data/types'
import { readHubSymbolRegistration, readRegistrationSpread } from '@/lib/data/registration-spread'

import { ActionDialogShell } from '../global/action-dialogs'
import { ChainLogoMark } from '../global/chain-icons'
import { getCopy } from '../global/copy'
import { NavCta } from '../global/nav-cta'
import { verseHref } from '../global/routes'
import { startLivePolling } from '../verse/live-poll'

const INITIAL_POLL_MS = 4_000
const MEDIUM_POLL_MS = 10_000
const STALLED_POLL_MS = 30_000
/** Long cross-chain waits are normal (official DVN delivery can still take minutes); past this
 *  point the dialog explains the wait instead of spinning silently. */
const STALLED_AFTER_MS = 3 * 60 * 1000

export function registrationSpreadPollIntervalMs(elapsedMs: number): number {
  if (elapsedMs < 60_000) return INITIAL_POLL_MS
  if (elapsedMs < STALLED_AFTER_MS) return MEDIUM_POLL_MS
  return STALLED_POLL_MS
}

export function RegistrationSpreadDialog({
  locale,
  open,
  symbol,
  startedAt,
  chainIds,
  governanceChainId,
  chains,
  onClose,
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
  onClose: () => void
}) {
  const copy = getCopy(locale)
  const [verseId, setVerseId] = useState<string | null>(null)
  const [spread, setSpread] = useState<ChainRegistrationState[] | null>(null)
  const [stalled, setStalled] = useState(false)
  const verseIdRef = useRef<string | null>(null)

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
      return
    }
    let cancelled = false
    setStalled(false)

    const stop = startLivePolling({
      intervalMs: registrationSpreadPollIntervalMs,
      task: async () => {
        let complete = false
        try {
          let current = verseIdRef.current
          if (current == null) {
            const record = await readHubSymbolRegistration(symbol)
            if (cancelled) return false
            if (record != null && Number(record.endTime) > startedAt) {
              current = record.uniqueId
              verseIdRef.current = current
              setVerseId(current)
            }
          }
          if (current != null) {
            const next = await readRegistrationSpread(current, pollChainIds)
            if (cancelled) return false
            setSpread(next)
            complete = next.length > 0 && next.every((entry) => entry.registered)
          }
        } catch {
          // A rejected read is not completion: keep the last spread and retry on the next tick.
        }
        if (cancelled) return false
        if (complete) {
          setStalled(false)
          return false
        }
        if (Date.now() - startedAt * 1000 > STALLED_AFTER_MS) setStalled(true)
        return true
      },
    })
    return () => {
      cancelled = true
      stop()
    }
  }, [open, symbol, startedAt, pollChainIds])

  const rows = chainIds.map(
    (chainId): ChainRegistrationState =>
      spread?.find((entry) => entry.chainId === chainId) ?? { chainId, registered: false },
  )
  const allRegistered = spread != null && spread.length > 0 && spread.every((entry) => entry.registered)
  const anyRegistered = rows.some((row) => row.registered)
  // Signal readout: one status line that holds for the whole run ("registering" covers the hub
  // confirmation too — no copy swap mid-flight), then a single completion flip. The per-chain
  // progress lives in the count and the track, not in more words.
  const liveCount = rows.filter((row) => row.registered).length
  const progressPct = chainIds.length === 0 ? 0 : Math.round((liveCount / chainIds.length) * 100)

  const chainName = (chainId: number) =>
    chains.find((chain) => chain.chainId === chainId)?.name ?? String(chainId)

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose()
      }}
    >
      <ActionDialogShell title={copy.create.registrationSpreadTitle} closeLabel={copy.common.close}>
        <div className="registration-spread">
          <div className="registration-spread__head">
            <p className="registration-spread__status" aria-live="polite">
              {allRegistered ? (
                <Check className="registration-spread__status-check" aria-hidden="true" size={16} />
              ) : (
                <LoaderCircle className="registration-spread__spinner" aria-hidden="true" size={16} />
              )}
              {/* key restarts the fade when the status flips, so the swap reads as a step in
                  one continuous readout instead of two unrelated lines */}
              <span
                key={allRegistered ? 'live' : 'registering'}
                className="registration-spread__status-text"
                data-state={allRegistered ? 'live' : 'registering'}
              >
                {allRegistered
                  ? copy.create.registrationSpreadAllLive
                  : copy.create.registrationSpreadRegistering}
              </span>
              <span className="registration-spread__count" data-numeric>
                {liveCount}/{chainIds.length}
              </span>
            </p>
            <div className="registration-spread__track" aria-hidden="true">
              <span
                className="registration-spread__fill"
                style={{ inlineSize: `${progressPct}%` }}
              />
            </div>
          </div>
          <ul className="registration-spread__list">
            {rows.map((row) => (
              <li
                key={row.chainId}
                className="registration-spread__row"
                data-state={row.registered ? 'registered' : 'pending'}
              >
                <span className="registration-spread__chain">
                  <ChainLogoMark chainId={row.chainId} size={16} />
                  {chainName(row.chainId)}
                  {row.chainId === governanceChainId ? (
                    <span className="registration-spread__tag">
                      {copy.create.registrationSpreadGovernance}
                    </span>
                  ) : null}
                </span>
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
          {stalled && !allRegistered ? (
            <div className="registration-spread__stalled-row">
              <p className="registration-spread__stalled">
                {copy.create.registrationSpreadStalled}
              </p>
            </div>
          ) : null}
          {anyRegistered && verseId != null ? (
            <div className="registration-spread__actions">
              {/* One jump CTA from the moment the first chain lands (partial deployment is a
                  supported detail-page state: participation routes by the deployed set) — it
                  stays the same action through full liveness; the head's status text carries
                  the completion, not the button. A real link (render, not onClick+push):
                  Ctrl/middle-click open the detail page in a new tab like any link, a plain
                  click still soft-navigates. */}
              <NavCta
                locale={locale}
                className="ax-ghost-cta"
                size="lg"
                href={verseHref(locale, verseId)}
                label={copy.create.registrationSpreadView}
              />
            </div>
          ) : null}
        </div>
      </ActionDialogShell>
    </Dialog>
  )
}
