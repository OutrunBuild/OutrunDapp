'use client'

import { WalletCards } from 'lucide-react'

import { Button } from '@/components/ui/button'
import type { Locale } from '@/lib/data/site-data'
import { isWeb3Configured } from '@/lib/web3/active-provider'

import { ctaBusyProps } from './action-dialogs'
import { getCopy } from './copy'
import { useLiveZonePresence } from './live-presence'
import { NavCta } from './nav-cta'
import { localePath } from './routes'
import { useAccountCenter } from './use-account-center'
import { warmWalletIsland } from './wallet-island-loader'
import { useWalletSelectorPending } from './wallet-selector-state'

/**
 * Page-level connect CTA for the no-user-participation state:
 * renders the yellow primary action while disconnected (vanishes together with the
 * data cards once connected — the dual face of the gate semantics). Styling = same
 * ax-ghost-cta as the header wallet button (transparent body + yellow border and
 * yellow text, powered up on hover), horizontally centered;
 * clicking = the account-center connect action (the wallet selector), not an on-chain write.
 * Slot rhythm differences go through `className` modifier tiers (portfolio page
 * defaults to space-7; the referral page passes connect-cta--ref to sit in-card at
 * space-6); the same-style button at the Launch form's submit slot is inlined in
 * create-form (different slot geometry, does not share this shell).
 */
export function ConnectWalletCta({
  locale,
  className,
}: {
  locale: Locale
  className?: string
}) {
  const { connected, connectAction, privyAvailability } = useAccountCenter()
  const pending = useWalletSelectorPending(privyAvailability)
  const copy = getCopy(locale)
  const warmOnIntent = (): void => {
    if (isWeb3Configured() && !connected) warmWalletIsland()
  }
  if (connected) return null
  return (
    <div className={className ? `connect-cta ${className}` : 'connect-cta'}>
      <Button
        type="button"
        variant="default"
        className="ax-ghost-cta connect-cta__button"
        {...ctaBusyProps(pending)}
        onClick={pending ? undefined : connectAction}
        onPointerEnter={warmOnIntent}
        onFocus={warmOnIntent}
        onTouchStart={warmOnIntent}
      >
        {pending ? (
          <>
            <span className="swap-panel__pending-spinner swap-panel__cta-busy" aria-hidden="true" />
            <span className="sr-only">{copy.common.connect}</span>
            <span>{copy.common.loading}</span>
          </>
        ) : (
          <>
            <WalletCards data-icon="inline-start" aria-hidden="true" />
            {copy.common.connect}
          </>
        )}
      </Button>
      {pending ? <span className="sr-only" role="status" aria-live="polite">{copy.common.loading}</span> : null}
    </div>
  )
}

/**
 * Connected-but-empty counterpart of the connect CTA: when the wallet
 * is connected yet every portfolio zone is empty, the page keeps exactly one action — jump to
 * the discovery page. Same shell/skin as ConnectWalletCta (centered ax-ghost-cta); the page
 * mounts it only in the all-zones-empty state, so data present ⇒ not rendered. The onchain
 * build's zone data is client-only (wallet-provider scans), so the live zone presence — the
 * participations scan AND the ledger probe's rows (live-presence.ts aggregate) — counts toward
 * "not empty" too; SSR hasZoneData cannot see either.
 */
export function ExploreCta({ locale }: { locale: Locale }) {
  const { connected } = useAccountCenter()
  const liveZonesPresent = useLiveZonePresence()
  const copy = getCopy(locale).portfolio
  if (!connected || liveZonesPresent) return null
  // Discovery's no-match pattern lifted into the page slot: .empty-state + h3 + lg ghost CTA
  return (
    <div className="empty-state pf-explore-empty">
      <h3>{copy.exploreNote}</h3>
      <NavCta
        locale={locale}
        className="ax-ghost-cta"
        size="lg"
        href={localePath(locale, '/memeverse/explore')}
        label={copy.exploreCta}
      />
    </div>
  )
}
