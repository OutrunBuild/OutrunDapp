'use client'

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useRouter } from 'next/navigation'

import { Button } from '@/components/ui/button'
import type { Locale } from '@/lib/data/site-data'

import { ConnectWalletCta } from '../global/connect-wallet-cta'
import { getCopy } from '../global/copy'
import { createLivePresence, LivePresenceContext } from '../global/live-presence'
import { useAccountCenter } from '../global/use-account-center'
import { loadPortfolioConnectedView } from './portfolio-connect-fallback'
import { PortfolioPageIntro } from './portfolio-page-intro'

const ACCOUNT_COOKIE = 'outrun_account'
/** Let the account-center effect write the cookie and start its router.refresh before this
 *  bridge inspects it — the normal connect path stays on that single refresh. */
const COOKIE_SYNC_GRACE_MS = 250
/** If the cookie-gated refresh has not swapped this shell for the connected RSC tree by then,
 *  load the same connected view through the on-demand fallback action instead of leaving the
 *  skeleton up forever. */
const FALLBACK_WAIT_MS = 3000

type HandoffState =
  | { phase: 'pending' }
  | { phase: 'view'; node: ReactNode }
  | { phase: 'error' }

function accountCookieMatches(address: string): boolean {
  if (typeof document === 'undefined') return false
  try {
    const entry = document.cookie
      .split(/;\s*/)
      .find((part) => part.startsWith(`${ACCOUNT_COOKIE}=`))
    return entry != null && entry.slice(ACCOUNT_COOKIE.length + 1) === address
  } catch {
    return false
  }
}

function writeAccountCookie(address: string): boolean {
  try {
    document.cookie = `${ACCOUNT_COOKIE}=${address}; path=/; samesite=lax; secure`
  } catch {
    return false
  }
  return accountCookieMatches(address)
}

/**
 * Client bridge for the unconnected server shell of /portfolio.
 *
 * The server skips every personal read and the gated personal subtree while the account cookie
 * is absent. `useAccountCenter` owns the single connection→server sync: it writes the account
 * cookie and calls router.refresh() when the address changes. This component renders the
 * in-between and recovery faces:
 * - disconnected: the shared page head + the existing connect CTA;
 * - connected while the refreshed connected RSC payload is still in flight: the portfolio
 *   loading skeleton (no personal data, no second refresh, no falsely-empty ExploreCta);
 * - connected but the account cookie is missing after the sync grace: retry the cookie write
 *   and refresh once (a recovery retry, not the normal path);
 * - connected but the cookie cannot be stored, or the refresh never lands: render the same
 *   connected view through the on-demand fallback action (public inputs only; personal data
 *   still comes from the account-keyed client probes) or an inline retry error.
 */
export function PortfolioConnectHandoff({
  locale,
  ssrAddress,
  children,
}: {
  locale: Locale
  /** Account the SSR children were rendered for (cookie account at render); absent = legacy mounts. */
  ssrAddress?: string | null
  children?: ReactNode
}) {
  const { connected, address } = useAccountCenter()
  // SSR children minted for another wallet are never usable under this one — not while a
  // switch refresh is in flight, and not permanently when the cookie cannot be stored.
  const childrenUsable =
    children != null &&
    (ssrAddress === undefined ||
      (ssrAddress != null &&
        address != null &&
        ssrAddress.toLowerCase() === address.toLowerCase()))
  if (!connected) {
    if (childrenUsable && ssrAddress === undefined) return <>{children}</>
    return (
      <>
        <PortfolioPageIntro locale={locale} />
        <ConnectWalletCta locale={locale} />
      </>
    )
  }
  // Keep the same component path for both payloads so a slow refresh cannot remount a
  // fallback form. A different wallet must never inherit the previous wallet's dialogs.
  return (
    <PortfolioConnectRecovery key={locale} locale={locale} address={address ?? null}>
      {childrenUsable ? children : null}
    </PortfolioConnectRecovery>
  )
}

function PortfolioConnectRecovery({
  locale,
  address,
  children,
}: {
  locale: Locale
  address: string | null
  children?: ReactNode
}) {
  const router = useRouter()
  const routerRef = useRef(router)
  routerRef.current = router
  const [state, setState] = useState<HandoffState>({ phase: 'pending' })
  const [attempt, setAttempt] = useState(0)
  const cookieBlocked = useRef(false)

  useEffect(() => {
    // Only the action's accountless inputs can bridge a wallet change. Never retain a
    // superseded fallback behind SSR, or reuse the previous wallet's error.
    setState((current) => {
      if (current.phase === 'pending' || (children == null && current.phase === 'view')) return current
      return { phase: 'pending' }
    })
    if (children != null) return
    let cancelled = false
    let fallbackTimer: number | null = null

    const loadFallback = (): void => {
      if (cancelled) return
      let pending: Promise<ReactNode>
      try {
        pending = Promise.resolve(loadPortfolioConnectedView(locale))
      } catch {
        setState({ phase: 'error' })
        return
      }
      void pending
        .then((node) => {
          if (cancelled) return
          setState(node == null ? { phase: 'error' } : { phase: 'view', node })
        })
        .catch(() => {
          if (!cancelled) setState({ phase: 'error' })
        })
    }

    // Always let the account-center effect run first, even when storage was refused.
    const syncTimer = window.setTimeout(() => {
      if (cancelled) return
      cookieBlocked.current = false
      if (address != null && !accountCookieMatches(address)) {
        if (!writeAccountCookie(address)) {
          cookieBlocked.current = true
          // The browser/session refuses the account cookie, so the server cookie gate can never
          // open: go straight to the on-demand view instead of waiting for an unreachable refresh.
          loadFallback()
          return
        }
        // Account-center's sync missed the cookie (or did not run): our write lets the server
        // read the account, and this refresh is the one recovery attempt.
        try {
          routerRef.current.refresh()
        } catch {
          // A router without a live refresh context still recovers through the fallback timer.
        }
      }
      fallbackTimer = window.setTimeout(loadFallback, FALLBACK_WAIT_MS)
    }, cookieBlocked.current ? 0 : COOKIE_SYNC_GRACE_MS)

    return () => {
      cancelled = true
      window.clearTimeout(syncTimer)
      if (fallbackTimer != null) window.clearTimeout(fallbackTimer)
    }
  }, [address, locale, attempt, children])

  const view = children ?? (state.phase === 'view' ? state.node : null)
  if (view != null) return <WalletView key={address?.toLowerCase()}>{view}</WalletView>
  if (state.phase === 'error') {
    return (
      <>
        <PortfolioPageIntro locale={locale} />
        <PortfolioConnectError
          locale={locale}
          onRetry={() => {
            setState({ phase: 'pending' })
            setAttempt((value) => value + 1)
          }}
        />
      </>
    )
  }
  return (
    <>
      <PortfolioPageIntro locale={locale} />
      <PortfolioConnectSkeleton locale={locale} />
    </>
  )
}

// The public view is reusable, not its mounted forms, presence or personal probes.
function WalletView({ children }: { children: ReactNode }) {
  const [presence] = useState(createLivePresence)
  return <LivePresenceContext.Provider value={presence}>{children}</LivePresenceContext.Provider>
}

export function PortfolioConnectSkeleton({ locale }: { locale: Locale }) {
  const copy = getCopy(locale)
  return (
    <div className="pf-zone-group">
      <div className="pf-panel">
        <div className="pf-panel__bar" aria-busy="true">
          <span className="wallet-control__placeholder-bar" aria-hidden="true" />
        </div>
        <div className="pf-panel__body flex flex-col gap-3">
          <span className="wallet-control__placeholder-bar" aria-hidden="true" />
          <span className="wallet-control__placeholder-bar" aria-hidden="true" />
          <span className="wallet-control__placeholder-bar" aria-hidden="true" />
          <p
            role="status"
            aria-live="polite"
            className="text-muted-foreground text-sm"
            tabIndex={-1}
            data-portfolio-loading-status=""
          >
            {copy.common.loading}
          </p>
        </div>
      </div>
    </div>
  )
}

export function PortfolioConnectError({ locale, onRetry }: { locale: Locale; onRetry: () => void }) {
  const copy = getCopy(locale)
  return (
    <div className="pf-zone-group">
      <div className="pf-panel" role="alert">
        <div className="pf-panel__body flex flex-col gap-3">
          <p>{copy.common.degrade.errorBody}</p>
          <div>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                onRetry()
                // The error face (and this button) unmounts into the loading skeleton;
                // land focus on its status line instead of dropping it to <body>.
                requestAnimationFrame(() =>
                  requestAnimationFrame(() => {
                    document
                      .querySelector<HTMLElement>('[data-portfolio-loading-status]')
                      ?.focus({ preventScroll: true })
                  }),
                )
              }}
            >
              {copy.common.routeFallback.retry}
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}
