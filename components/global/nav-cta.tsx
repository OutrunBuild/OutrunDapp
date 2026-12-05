'use client'

import Link, { useLinkStatus } from 'next/link'
import { useEffect, useState, type ComponentProps, type ReactNode } from 'react'

import { Button } from '@/components/ui/button'
import type { Locale } from '@/lib/data/site-data'

import { ctaBusyProps } from './action-dialogs'
import { getCopy } from './copy'

type NavCtaProps = {
  locale: Locale
  href: string
  /** The action's name: the visible face at rest, kept for assistive tech while the busy face shows */
  label: string
  className?: string
  size?: ComponentProps<typeof Button>['size']
  /** What follows the label at rest (the trailing arrow) */
  trailingIcon?: ReactNode
}

/** Link's pending state is readable only below the link — useLinkStatus reads a context Link
 *  provides around its anchor — while the busy attributes belong on that anchor. The probe sits
 *  inside the link and carries the one bit up to the shell that owns the anchor's props. */
function LinkStatusProbe({ report }: { report: (pending: boolean) => void }) {
  const { pending } = useLinkStatus()
  useEffect(() => {
    report(pending)
  }, [pending, report])
  return null
}

/** A button-shaped in-app link that says it is working from the click until the new route
 *  commits. The app has no loading boundary, so a client navigation keeps the old page on screen
 *  until the whole RSC payload arrives — seconds on a cold route — and a CTA that does nothing
 *  for that long reads as a missed click. */
export function NavCta({ locale, href, label, className, size, trailingIcon }: NavCtaProps) {
  const [pending, setPending] = useState(false)
  return (
    <Button
      className={className}
      size={size}
      nativeButton={false}
      render={<Link href={href} />}
      // The busy skin's pointer-events: none turns the pointer away; Enter on a focused link
      // still activates it, so the handler turns that away too.
      onClick={pending ? (event) => event.preventDefault() : undefined}
      {...ctaBusyProps(pending)}
    >
      {pending ? (
        <>
          <span className="swap-panel__pending-spinner swap-panel__cta-busy" aria-hidden="true" />
          <span className="sr-only">{label}</span>
          <span role="status" aria-live="polite">
            {getCopy(locale).common.loading}
          </span>
        </>
      ) : (
        <>
          {label}
          {trailingIcon}
        </>
      )}
      <LinkStatusProbe report={setPending} />
    </Button>
  )
}
