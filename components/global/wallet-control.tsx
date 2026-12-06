'use client'

import { WalletCards } from 'lucide-react'
import { useAccount } from 'wagmi'
import { usePrivy } from '@privy-io/react-auth'

import { Button } from '@/components/ui/button'
import type { Locale } from '@/lib/data/site-data'
import { isWeb3Configured } from '@/lib/web3/active-provider'
import { readLastLogin, resolveLoginIdentity } from '@/lib/web3/login-identity'

import { AccountMenu, AccountPlaceholder } from './account-menu'
import { getCopy } from './copy'
import { useAccountCenter } from './use-account-center'
import { WalletSelectorHost } from './wallet-selector-dialog'
import { formatHex } from './signal-ui'

/**
 * Connected onchain identity label: Google name (else email), X @username
 * (else name), MetaMask falls back to the address. The label renders only
 * when connected; the hook itself runs in every tree — without
 * NEXT_PUBLIC_PRIVY_APP_ID the SDK context default answers (`authenticated`
 * false, `user` null), pinned against the real SDK by
 * tests/unit/web3/privy-out-of-provider.test.ts. The aria-label carries the
 * same string as the visible text (WCAG 2.5.3: accessible name contains
 * visible label).
 */
function useIdentityLabel(fallbackAddress: string): string {
  const { user, authenticated } = usePrivy()
  const { address: activeAddress } = useAccount()
  // A user object can outlive the session for a beat after logout; only an
  // authenticated Privy session may name the active wallet (otherwise a MetaMask
  // login right after logout showed the previous social handle).
  const identity = resolveLoginIdentity(
    authenticated ? user : null,
    activeAddress ?? fallbackAddress,
    readLastLogin(),
  )
  return identity?.name ?? formatHex(fallbackAddress)
}

export function WalletControl({ locale, address }: { locale: Locale; address: string }) {
  const { connected, connectAction, sessionRestoring, privyAvailability } = useAccountCenter()
  const display = useIdentityLabel(address)
  const copy = getCopy(locale)
  const showIdentity = connected && isWeb3Configured()

  if (showIdentity) {
    return (
      <>
        <AccountMenu locale={locale} display={display} />
        <WalletSelectorHost locale={locale} />
      </>
    )
  }

  // Session still restoring: the placeholder spans the whole restore window, not
  // just Privy boot — ready flips true before the wallet link reaches wagmi
  // (setActiveWallet retries) and before a persisted MetaMask connection reconnects
  // (no Privy auth on that path), so releasing at ready alone flashed Login between
  // the skeleton and the restored label. `booting` is the Privy leg of that window;
  // `unavailable` releases it deliberately: a Privy that cannot initialize only
  // takes the social/embedded rows with it, and the injected track must stay
  // reachable (the skeleton is a disabled button, so holding it kills every entry).
  if (isWeb3Configured() && (privyAvailability === 'booting' || sessionRestoring)) {
    return (
      <>
        <AccountPlaceholder label={copy.common.connect} />
        <WalletSelectorHost locale={locale} />
      </>
    )
  }

  return (
    <>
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
      <WalletSelectorHost locale={locale} />
    </>
  )
}
