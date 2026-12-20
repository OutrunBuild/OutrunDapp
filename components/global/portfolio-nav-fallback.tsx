'use client'

import { useContext } from 'react'
import Link from 'next/link'
import { PieChart } from 'lucide-react'

import type { Locale } from '@/lib/data/site-data'

import { getCopy } from './copy'
import { localePath } from './routes'
import { AccountCenterContext } from './account-center-context'

/**
 * Client-side Portfolio nav fallback for the cookie-unavailable edge: when the account cookie
 * cannot be read/written, the server shell initially omits the sixth nav item. Once the lazy
 * wallet island publishes a connected account, this restores the same link without changing the
 * disconnected SSR output (null on the server and while disconnected).
 */
export function PortfolioNavFallback({
  locale,
  current,
  mobile = false,
}: {
  locale: Locale
  current?: string
  mobile?: boolean
}) {
  const connected = useContext(AccountCenterContext)?.connected ?? false
  if (!connected) return null
  const copy = getCopy(locale)
  const active = current === 'portfolio'
  const href = localePath(locale, '/portfolio')
  const label = <span>{copy.common.portfolio}</span>
  if (mobile) {
    return (
      <Link href={href} data-active={active} aria-current={active ? 'page' : undefined}>
        <PieChart aria-hidden="true" />
        {label}
      </Link>
    )
  }
  return (
    <Link
      className="product-nav__item"
      data-active={active}
      href={href}
      aria-current={active ? 'page' : undefined}
    >
      <PieChart aria-hidden="true" />
      {label}
    </Link>
  )
}
