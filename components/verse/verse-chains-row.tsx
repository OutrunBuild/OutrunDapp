'use client'

// Verse identity chains row: the governance chain badge and the Spoke chain icons all carry
// the deployment state. A chain that has not landed yet carries a small spinner on its icon's
// top-right corner; once the chain is live the spinner disappears.
//
// A landed chain icon is the page-chain switch: clicking it moves the page to that chain's
// copy of the verse (?chain=, governance = the chainless canonical URL) — the write goes
// through the global page chain and this page's mirror rewrites the URL; the wallet follows
// the pick silently. An unlanded chain icon (and the label while anything is still
// registering) opens the per-chain status progress dialog.
//
// The input is the same server read the Launch dialog uses (`readRegistrationSpread`), so the
// row never claims a chain is live off the registration request alone.

import { useEffect, useState } from 'react'
import { Check, LoaderCircle } from 'lucide-react'

import { Dialog } from '@/components/ui/dialog'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import type { ChainInfo, Locale } from '@/lib/data/site-data'
import type { ChainRegistrationState } from '@/lib/data/types'
import { readRegistrationSpread } from '@/lib/data/registration-spread'

import { ActionDialogShell } from '../global/action-dialogs'
import { ChainLogoMark } from '../global/chain-icons'
import { getCopy } from '../global/copy'
import { usePageChain } from '../global/page-chain-provider'
import { startLivePolling } from './live-poll'

const INITIAL_POLL_MS = 5_000
const MEDIUM_POLL_MS = 15_000
const SLOW_POLL_MS = 30_000
const IDLE_POLL_MS = 60_000

export function verseChainsPollIntervalMs(elapsedMs: number): number {
  if (elapsedMs < 60_000) return INITIAL_POLL_MS
  if (elapsedMs < 180_000) return MEDIUM_POLL_MS
  if (elapsedMs < 600_000) return SLOW_POLL_MS
  return IDLE_POLL_MS
}

/** Interactive props for one chain icon: a landed chain switches the page chain, an unlanded
 *  one opens the status dialog. Unknown (no spread read) keeps the icon inert. */
type ChainTriggerProps = {
  'aria-haspopup'?: 'dialog'
  'data-switch'?: 'ready'
  onClick?: () => void
}

export function VerseChainsRow({
  locale,
  verseId,
  governanceChainId,
  governanceChainName,
  chains,
  spokeChains,
  initialSpread,
  currentChainId,
}: {
  locale: Locale
  verseId: string
  governanceChainId: number
  governanceChainName: string
  chains: ChainInfo[]
  spokeChains: { chainId: number; name: string }[]
  /** null = single-chain / source snapshot: plain icons, no badge and no dialog. */
  initialSpread: ChainRegistrationState[] | null
  /** View chain the page is rendering (?chain=): governance = the chainless canonical URL. */
  currentChainId: number
}) {
  const copy = getCopy(locale)
  const { setPageChain } = usePageChain()
  const [spread, setSpread] = useState<ChainRegistrationState[] | null>(initialSpread)
  const [open, setOpen] = useState(false)

  const pending = spread?.some((entry) => !entry.registered) ?? false
  const governanceRegistered = spread?.find(
    (entry) => entry.chainId === governanceChainId,
  )?.registered

  const chainTriggerProps = (chainId: number): ChainTriggerProps => {
    const registered = spread?.find((entry) => entry.chainId === chainId)?.registered
    if (registered === false) return { 'aria-haspopup': 'dialog', onClick: () => setOpen(true) }
    if (registered === true && chainId !== currentChainId) {
      return { 'data-switch': 'ready', onClick: () => setPageChain(chainId) }
    }
    return {}
  }

  useEffect(() => {
    if (!pending || initialSpread == null) return
    let cancelled = false
    const chainIds = initialSpread.map((entry) => entry.chainId)
    const stop = startLivePolling({
      intervalMs: verseChainsPollIntervalMs,
      initialDelayMs: INITIAL_POLL_MS,
      task: async () => {
        try {
          const next = await readRegistrationSpread(verseId, chainIds)
          if (cancelled) return false
          setSpread(next)
          if (!next.some((entry) => !entry.registered)) return false
        } catch {
          // A rejected read (server-action transport failure) is not a landing: keep the previous
          // spread and retry on the next tick instead of leaving the row frozen mid-registration.
        }
        return true
      },
    })
    return () => {
      cancelled = true
      stop()
    }
  }, [pending, verseId, initialSpread])

  return (
    <>
      <span>
        {copy.verse.governanceChain}
        <Tooltip>
          <TooltipTrigger
            className="verse-identity__chain"
            aria-label={governanceChainName}
            aria-current={governanceChainId === currentChainId ? 'true' : undefined}
            {...chainTriggerProps(governanceChainId)}
          >
            <ChainLogoMark chainId={governanceChainId} size={20} />
            {governanceRegistered === false ? (
              <span className="verse-identity__chain-pulse" aria-hidden="true" />
            ) : null}
          </TooltipTrigger>
          <TooltipContent>{governanceChainName}</TooltipContent>
        </Tooltip>
      </span>

      {spokeChains.length > 0 ? (
        <span className="verse-identity__spoke-group">
          {pending ? (
            <button
              type="button"
              className="verse-identity__spoke-label"
              aria-haspopup="dialog"
              onClick={() => setOpen(true)}
            >
              {copy.verse.spokeChains}
            </button>
          ) : (
            <span className="verse-identity__spoke-label">{copy.verse.spokeChains}</span>
          )}
          {spokeChains.map((chain) => {
            const registered = spread?.find((entry) => entry.chainId === chain.chainId)?.registered
            return (
              <Tooltip key={chain.chainId}>
                <TooltipTrigger
                  className="verse-identity__chain"
                  aria-label={chain.name}
                  aria-current={chain.chainId === currentChainId ? 'true' : undefined}
                  {...chainTriggerProps(chain.chainId)}
                >
                  <ChainLogoMark chainId={chain.chainId} size={20} />
                  {registered === false ? (
                    <span className="verse-identity__chain-pulse" aria-hidden="true" />
                  ) : null}
                </TooltipTrigger>
                <TooltipContent>{chain.name}</TooltipContent>
              </Tooltip>
            )
          })}
        </span>
      ) : null}

      <Dialog open={open} onOpenChange={setOpen}>
        <ActionDialogShell
          title={copy.verse.registrationSpreadTitle}
          closeLabel={copy.common.close}
        >
          <div className="registration-spread">
            <p className="registration-spread__hint">{copy.verse.registrationSpreadBody}</p>
            <ul className="registration-spread__list" aria-live="polite">
              {(spread ?? []).map((entry) => (
                <li
                  key={entry.chainId}
                  className="registration-spread__row"
                  data-state={entry.registered ? 'registered' : 'pending'}
                >
                  <span className="registration-spread__chain">
                    <ChainLogoMark chainId={entry.chainId} size={16} />
                    {chains.find((chain) => chain.chainId === entry.chainId)?.name ??
                      String(entry.chainId)}
                  </span>
                  {entry.chainId === governanceChainId ? (
                    <span className="registration-spread__tag">
                      {copy.verse.registrationSpreadGovernance}
                    </span>
                  ) : null}
                  <span className="registration-spread__state">
                    {entry.registered ? (
                      <>
                        <Check aria-hidden="true" size={14} />
                        {copy.verse.registrationSpreadRegistered}
                      </>
                    ) : (
                      <>
                        <LoaderCircle
                          className="registration-spread__spinner"
                          aria-hidden="true"
                          size={14}
                        />
                        {copy.verse.registrationSpreadPending}
                      </>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        </ActionDialogShell>
      </Dialog>
    </>
  )
}
