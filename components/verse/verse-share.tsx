'use client'

import { useContext, useState } from 'react'
import { Check, Gift, Link2 } from 'lucide-react'

import type { Verse, Locale } from '@/lib/data/site-data'
import { buildVerseReferralUrl } from '@/lib/web3/referral-storage'

import { useReferralCode } from '../referral/use-referral-code'
import { XIcon } from '../global/brand-icons'
import { BrandWordmark } from '../global/brand-wordmark'
import { getCopy } from '../global/copy'
import { ActionDialogShell } from '../global/action-dialogs'
import { AccountCenterContext } from '../global/use-account-center'
import { useCopy } from '../global/use-copy'

import { Button } from '@/components/ui/button'
import { Dialog, DialogTrigger } from '@/components/ui/dialog'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

/**
 * Verse share group: the hero's top-right single gift button=is the share button itself —
 * 1.5s looping wiggle (stops under reduced-motion),
 * hover shows a random promotional bubble, click opens the share dialog.
 * The random copy is only fixed at open time (onOpenChange swaps the index): SSR/hydration do
 * not participate,
 * no mismatch; the dialog's manual trigger source=general — no intro congratulation section,
 * auto-open after execution is not wired.
 */
export function VerseShare({ locale, verse }: { locale: Locale; verse: Verse }) {
  const copy = getCopy(locale).verse
  const common = getCopy(locale).common
  const center = useContext(AccountCenterContext)
  const [hintIndex, setHintIndex] = useState(0)
  const [shareOpen, setShareOpen] = useState(false)
  const [tweetIndex, setTweetIndex] = useState(0)
  const { copied, copy: copyToClipboard, reset: resetCopied } = useCopy()

  const baseUrl = typeof window === 'undefined' ? '' : window.location.href
  const referralCode = useReferralCode(center?.connected ? center.address : null)
  const shareUrl = buildVerseReferralUrl(baseUrl, referralCode.code)
  // A connected user whose short-code lookup is still in flight must not share a link without ref.
  const codePending =
    Boolean(center?.connected && center.address) && referralCode.state.status === 'loading'
  const tweet = copy.shareTweets[tweetIndex]?.replaceAll('{symbol}', verse.symbol) ?? ''

  return (
    <div className="verse-share">
      <Dialog
        open={shareOpen}
        onOpenChange={(open) => {
          setShareOpen(open)
          if (open) {
            setTweetIndex(Math.floor(Math.random() * copy.shareTweets.length))
            resetCopied()
          }
        }}
      >
        {/* Single gift button=is the share button itself — hover shows a random
            promotional bubble, click opens the share dialog; TooltipTrigger is draped directly
            onto DialogTrigger via render
            (base-ui composition pattern, two triggers merged into one button) */}
        <Tooltip
          onOpenChange={(open) => {
            if (open) setHintIndex(Math.floor(Math.random() * copy.shareHints.length))
          }}
        >
          <TooltipTrigger render={<DialogTrigger className="verse-share__button" aria-label={copy.shareLabel} />}>
            <Gift size={16} aria-hidden="true" />
          </TooltipTrigger>
          <TooltipContent side="top">{copy.shareHints[hintIndex]}</TooltipContent>
        </Tooltip>
        <ActionDialogShell
          contentClass="verse-share-pop"
          dataStage={verse.stage}
          glow={false}
          titleClassName="verse-share-card__title"
          closeLabel={common.close}
          title={
            <>
              {copy.shareTitle}
              {/* The hint glyph=is the gift graphic itself: the gift icon doubles as the
                  tooltip trigger, hover shows the referral note */}
              <Tooltip>
                <TooltipTrigger
                  className="verse-share-card__gift"
                  aria-label={copy.shareReferralLabel}
                >
                  <Gift size={18} aria-hidden="true" />
                </TooltipTrigger>
                <TooltipContent side="top">{copy.shareReferralNote}</TooltipContent>
              </Tooltip>
            </>
          }
        >
            <div className="verse-share-card">
              <span className="verse-share-card__thumb" aria-hidden="true">
                {verse.symbol.slice(0, 2)}
              </span>
              <div className="verse-share-card__meta">
                <BrandWordmark
                  className="verse-share-card__logo"
                  sizes="96px"
                  alt={common.brandOutrun}
                  loading="lazy"
                />
                {/* symbol+name on one line: baseline aligned */}
                <span className="verse-share-card__idrow">
                  <strong className="verse-share-card__symbol" data-numeric>
                    {verse.symbol}
                  </strong>
                  <em className="verse-share-card__name">{verse.name}</em>
                </span>
                {verse.description ? (
                  <p className="verse-share-card__desc">{verse.description}</p>
                ) : null}
                <span className="verse-share-card__cta">{copy.shareCardCta}</span>
              </div>
            </div>
            <div className="verse-share-card__actions">
              <Button
                className="verse-share-card__copy"
                variant="outline"
                aria-disabled={codePending || undefined}
                onClick={() => {
                  if (!codePending) copyToClipboard(shareUrl)
                }}
              >
                {copied ? <Check size={16} aria-hidden="true" /> : <Link2 size={16} aria-hidden="true" />}
                {copied ? copy.shareCopied : copy.shareCopyLink}
              </Button>
              {/* The yellow non-solid button=the site-wide standard ax-ghost-cta
                  (reuse the existing ghost-CTA pattern instead of hand-rolled styles).
                  Rendered as a real anchor, not window.open: some WebKit versions treat any
                  non-empty windowFeatures string as a popup request (WebKit bug 259093), and the
                  anchor path also gives middle-click/copy-link semantics. */}
              <Button
                className="verse-share-card__x ax-ghost-cta"
                aria-label={copy.shareOnXLabel}
                nativeButton={false}
                aria-disabled={codePending || undefined}
                onClick={(event) => {
                  if (codePending) event.preventDefault()
                }}
                render={
                  <a
                    href={`https://twitter.com/intent/tweet?text=${encodeURIComponent(tweet)}&url=${encodeURIComponent(shareUrl)}`}
                    target="_blank"
                    rel="noopener noreferrer"
                  />
                }
              >
                {copy.shareOnX}
                <XIcon aria-hidden="true" />
              </Button>
            </div>
      </ActionDialogShell>
      </Dialog>
    </div>
  )
}
