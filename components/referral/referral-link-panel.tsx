'use client'

import { Check, Copy } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { FieldError } from '@/components/ui/field'

import type { Locale } from '@/lib/data/site-data'

import { CtaBusyLabel, ctaBusyProps } from '../global/action-dialogs'
import { getCopy } from '../global/copy'
import { useCopy } from '../global/use-copy'
import type { ReferralCodeErrorReason, ReferralCodeState } from './use-referral-code'

export type ReferralCreateAction = {
  state: ReferralCodeState
  onCreate: () => void
}

function shortCodeErrorCopy(
  copy: ReturnType<typeof getCopy>['referral'],
  reason: ReferralCodeErrorReason,
): string {
  switch (reason) {
    case 'user-rejected':
      return copy.shortLinkErrors.userRejected
    case 'wrong-network':
      return copy.shortLinkErrors.wrongNetwork
    case 'rate-limited':
      return copy.shortLinkErrors.rateLimited
    case 'unavailable':
      return copy.shortLinkErrors.unavailable
  }
}

/**
 * Invite link panel: a single-line link well + an embedded copy icon button at the right end —
 * yellow icon, hover energizes to pure yellow-on-black, the only
 * yellow primary action on the page:
 * - The link URL is computed by the RSC via the host header or live account state
 * - On copy success, swaps to ✓ for 1.6s (copying goes through useCopy, the single shared
 *   implementation with CopyAddress/VerseShare; the aria-label stays the Copy link label in both
 *   states)
 * - Mobile (≤54rem): the action takes center stage —
 *   the well degrades to a frameless evidence line (monospace 14px muted, always the full URL
 *   incl. scheme), and a full-width solid yellow cut-corner CTA below (Button default channel)
 *   takes over copying; on desktop the well's embedded icon button stays as-is, one trigger shown
 *   per breakpoint (display:none removes it from the a11y tree)
 * - The URL display splits into three segments: scheme / host (shrinks into an ellipsis) / path
 *   (/ref/shortcode never truncated) — the middle segment truncates so the shortcode is not
 *   squeezed out at narrow viewports; copying always writes the full url
 * - Links only ever carry a short code. Without `url` (no code yet) the well is replaced by the
 *   yellow primary "Create Short Link" action (gas-free EIP-712 signature) with a hint and a
 *   nearby retryable error; while the code is loading or the service is unconfigured the panel
 *   renders nothing (null slot).
 */
export function ReferralLinkPanel({
  locale,
  url,
  create,
}: {
  locale: Locale
  url?: string
  create?: ReferralCreateAction
}) {
  const copy = getCopy(locale).referral
  const { copied, copy: copyUrl } = useCopy()

  const fullUrl = url ?? ''
  const schemeEnd = fullUrl.indexOf('://')
  const pathStart = fullUrl.indexOf('/', schemeEnd === -1 ? 0 : schemeEnd + 3)
  const scheme = schemeEnd === -1 ? '' : fullUrl.slice(0, schemeEnd + 3)
  const host = fullUrl.slice(
    schemeEnd === -1 ? 0 : schemeEnd + 3,
    pathStart === -1 ? fullUrl.length : pathStart,
  )
  const path = pathStart === -1 ? '' : fullUrl.slice(pathStart)

  const onCopy = () => copyUrl(fullUrl)

  const createState = create?.state
  const showCreate =
    !url &&
    createState !== undefined &&
    (createState.status === 'uncreated' ||
      createState.status === 'signing' ||
      createState.status === 'submitting' ||
      createState.status === 'error')
  if (!url && !showCreate) return null
  const createBusy = createState?.status === 'signing' || createState?.status === 'submitting'
  const createBusyLabel =
    createState?.status === 'signing' ? copy.signingShortLink : copy.creatingShortLink
  const createIdleLabel =
    createState?.status === 'error' ? copy.retryShortLink : copy.createShortLink

  return (
    <section className="action-panel ref-link" aria-labelledby="ref-link-title">
      <h2 className="ref-link__title" id="ref-link-title">
        {copy.linkLabel}
      </h2>
      {url ? (
        <>
          <div className="ref-link__url" data-numeric>
            <span className="ref-link__url-text">
              {scheme ? <span className="ref-link__url-scheme">{scheme}</span> : null}
              <span className="ref-link__url-host">{host}</span>
              {path ? <span className="ref-link__url-tail">{path}</span> : null}
            </span>
            <button
              type="button"
              className="ref-link__copy"
              aria-label={copy.copyLink}
              title={copy.copyLink}
              data-copied={copied ? 'true' : undefined}
              onClick={onCopy}
            >
              {copied ? (
                <Check size={18} aria-hidden="true" />
              ) : (
                <Copy size={18} aria-hidden="true" />
              )}
            </button>
          </div>
          <Button type="button" variant="default" className="ref-link__cta" onClick={onCopy}>
            {copied ? <Check size={16} aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />}
            {copied ? copy.copied : copy.copyLink}
          </Button>
        </>
      ) : null}
      {showCreate && create ? (
        <div className="ref-link__short">
          <Button
            type="button"
            variant="default"
            className="ref-link__create"
            disabled={createBusy}
            {...ctaBusyProps(createBusy)}
            onClick={create.onCreate}
          >
            {createBusy ? (
              <CtaBusyLabel locale={locale} action={createBusyLabel} />
            ) : (
              createIdleLabel
            )}
          </Button>
          <p className="ref-link__short-hint">{copy.shortLinkHint}</p>
          {createState?.status === 'error' ? (
            <FieldError className="ref-link__short-error">
              {shortCodeErrorCopy(copy, createState.code)}
            </FieldError>
          ) : null}
        </div>
      ) : null}
    </section>
  )
}
