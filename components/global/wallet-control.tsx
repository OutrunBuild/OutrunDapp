'use client'

import { WalletCards } from 'lucide-react'

import { Button } from '@/components/ui/button'
import type { Locale } from '@/lib/data/site-data'
import { isWeb3Configured } from '@/lib/web3/active-provider'

import { AccountPlaceholder } from './account-placeholder'
import { getCopy } from './copy'
import { formatHex } from './signal-ui'
import { useAccountCenter } from './use-account-center'
import { setWalletControlSlot } from './wallet-control-slot'
import { useWalletIslandStatus, warmWalletIsland } from './wallet-island-loader'
import { useWalletSelectorOpen } from './wallet-selector-state'

/**
 * Header wallet control (public shell, no SDK hooks). The slot wrapper uses
 * display:contents so the logged-out button / restore placeholder / portaled account
 * menu stays a direct flex item of the shell header. Anonymous visitors get the final
 * styled clickable Login button from the first frame; returning sessions keep the
 * restore skeleton; the lazy wallet island portals the connected AccountMenu into the
 * slot once the session lands.
 */
export function WalletControl({ locale, address }: { locale: Locale; address: string }) {
  const { connected, connectAction, sessionRestoring, privyAvailability } = useAccountCenter()
  const configured = isWeb3Configured()
  const copy = getCopy(locale)
  const [selectorOpen] = useWalletSelectorOpen()
  const islandStatus = useWalletIslandStatus()
  const showConnected = connected && configured
  // A click before the island/Privy is ready reuses the existing disabled restore
  // placeholder; the dialog opens once Privy has settled (ready or unavailable).
  const pending =
    configured &&
    selectorOpen &&
    islandStatus !== 'error' &&
    (islandStatus !== 'ready' || privyAvailability === 'booting')
  const showRestoring = configured && !showConnected && (sessionRestoring || pending)
  const warmOnIntent = (): void => {
    if (configured && !showConnected) warmWalletIsland()
  }

  return (
    <span
      ref={setWalletControlSlot}
      data-wallet-control-slot=""
      style={{ display: 'contents' }}
    >
      {showConnected ? null : showRestoring ? (
        <AccountPlaceholder label={copy.common.connect} />
      ) : (
        <Button
          type="button"
          size="default"
          /* Skin = yellow ghost primary CTA — the same ax-ghost-cta
             as the home page's Explore Communities; the variant follows the site-wide
             pattern's default tier */
          className="wallet-control ax-ghost-cta"
          aria-pressed={connected}
          /* At the ultra-narrow tier (≤18.75rem) the label span is CSS-hidden into a pure
             icon — the aria-label carries the accessible name
             (display:none text does not enter the acc name; same string as the visible
             text, so zero behavior difference in the normal tier) */
          aria-label={connected ? formatHex(address) : copy.common.connect}
          onClick={connectAction}
          onPointerEnter={warmOnIntent}
          onFocus={warmOnIntent}
          onTouchStart={warmOnIntent}
        >
          <WalletCards data-icon="inline-start" aria-hidden="true" />
          {connected ? (
            <span className="wallet-control__connected">
              <span>{formatHex(address)}</span>
            </span>
          ) : (
            <>
              <span className="wallet-control__label-full">{copy.common.connect}</span>
              <span className="wallet-control__label-short">{copy.common.connectShort}</span>
            </>
          )}
        </Button>
      )}
    </span>
  )
}
