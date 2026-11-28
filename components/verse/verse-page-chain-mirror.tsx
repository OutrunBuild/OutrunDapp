'use client'

// Two-way mirror between the global page chain and this page's ?chain= URL. The
// selector and the hero icons only write the global pick; this component rewrites the
// URL so the server render follows it. The URL wins back in exactly three cases: a
// document boot onto a deep link, a user back/forward navigation, and a soft
// navigation whose URL carries an explicit ?chain= (the sender's view intent — a
// param-less soft navigation keeps the pick). Every other mismatch is the page
// chain's own write landing (the URL prop lags one render) and must be corrected,
// never adopted.
//
// The two writes race inside one commit: when the pick changes, the URL prop still
// holds the previous chain. An unconditional URL→context effect would therefor re-adopt
// the stale value and silently undo the user's click (URL rewritten, pick reverted —
// the exact "selector says X, page shows Y" bug). Hence the direction gates below.
import { useEffect, useRef } from 'react'
import { useRouter } from 'next/navigation'

import type { Locale } from '@/lib/data/site-data'

import { verseHref } from '../global/routes'
import { usePageChain } from '../global/page-chain-provider'

// The document's landing location, snapshotted once at module init (one evaluation per
// document). Boot adoption applies only when the mirror mounts on the route the document
// actually landed on — that is a refresh/deep-link of THIS page (the URL wins, ratified:
// a param-less detail page IS the governance-chain view). A mirror mounted after a soft
// navigation from another page keeps the global pick instead of clobbering it.
const bootPathname = typeof window === 'undefined' ? '' : window.location.pathname;

export function VersePageChainMirror({
  locale,
  verseId,
  tab,
  action,
  urlChain,
  governanceChain,
}: {
  locale: Locale
  verseId: string
  tab?: Parameters<typeof verseHref>[2]
  action?: Parameters<typeof verseHref>[3]
  /** Server-narrowed ?chain= value (undefined = governance copy); decimal when present */
  urlChain?: string
  governanceChain: number
}) {
  const { pageChainId, setPageChain } = usePageChain()
  const router = useRouter()
  const urlValue = urlChain === undefined ? governanceChain : Number(urlChain)
  // The pageChainId value this component last wrote into the URL; a URL landing on it
  // is our own replace settling, not an external navigation to adopt.
  const lastPushedRef = useRef<number | null>(null)
  const lastUrlRef = useRef<number | null>(null)
  const popstateRef = useRef(false)
  /** An in-flight URL adoption: `from` = the context value when the URL was adopted
   *  (what a lagging render still shows), `to` = the adopted URL chain. It must survive
   *  effect re-runs — React re-invokes mount effects in development (StrictMode) before
   *  the adopted state update renders, and a marker cleared by the second run would let
   *  the context→URL effect rewrite the URL back to the stale global pick (the
   *  two-chain ping-pong this mirror exists to prevent). It exempts ONLY the lag window:
   *  a context value that is neither `from` nor `to` is a pick that moved under its own
   *  steam and must push, not be held hostage by a stale adoption. */
  const adoptedFromUrlRef = useRef<{ from: number; to: number } | null>(null)

  // Back/forward navigation is a user's explicit URL intent: let the URL win once.
  useEffect(() => {
    const mark = () => {
      popstateRef.current = true
    }
    window.addEventListener('popstate', mark)
    return () => window.removeEventListener('popstate', mark)
  }, [])

  // URL → context: adopt ONLY a URL prop move (deep-link boot, manual edit, back/forward).
  // A context change with a lagging URL prop is ours to fix below, never to adopt.
  useEffect(() => {
    const prev = lastUrlRef.current
    lastUrlRef.current = urlValue
    if (pageChainId === urlValue) return
    if (prev === urlValue) return
    if (lastPushedRef.current === urlValue) return
    const softLanding = !popstateRef.current && window.location.pathname !== bootPathname
    // A param-less soft navigation keeps the global pick (portfolio/create entries).
    // An explicit ?chain= is the sender page's view intent (discovery cards carry the
    // filter chain) and seeds the pick — the same ratification a boot deep link gets.
    if (softLanding && urlChain === undefined) {
      return;
    }
    adoptedFromUrlRef.current = { from: pageChainId, to: urlValue }
    setPageChain(urlValue)
  }, [urlValue, pageChainId, setPageChain])

  // Context → URL: follow the global pick.
  useEffect(() => {
    if (pageChainId === urlValue) {
      // Context caught up with the adopted URL (or was already there).
      adoptedFromUrlRef.current = null
      return
    }
    const adopted = adoptedFromUrlRef.current
    if (adopted !== null && adopted.to === urlValue && pageChainId === adopted.from) {
      // The adoption's state update has not rendered yet: the URL is right, the context
      // prop still shows the pre-adoption pick. Do not rewrite the URL back to it; this
      // guard must stay put across effect re-runs for the same reason.
      return
    }
    adoptedFromUrlRef.current = null
    lastPushedRef.current = pageChainId
    popstateRef.current = false
    router.replace(
      verseHref(
        locale,
        verseId,
        tab,
        action,
        pageChainId === governanceChain ? undefined : String(pageChainId),
      ),
    )
  }, [pageChainId, urlValue, locale, verseId, tab, action, governanceChain, router])

  return null
}
