'use client'

import { useState } from 'react'
import { useExportWallet } from '@privy-io/react-auth'

import type { Locale } from '@/lib/data/site-data'
import type { LoginIdentity } from '@/lib/web3/login-identity'

import { AccountDialogView } from './account-dialog-view'
import { getCopy } from './copy'

/**
 * The export entry renders only when an embedded wallet is present — MetaMask
 * (or any injected) logins have nothing to export and the SDK call would
 * throw. Export opens Privy's own iframe modal; the app never touches the
 * private key.
 */
export function AccountDialog({
  locale,
  open,
  onOpenChange,
  identity,
  address,
  hasEmbedded,
}: {
  locale: Locale
  open: boolean
  onOpenChange: (open: boolean) => void
  identity: LoginIdentity | null
  address: string | null
  hasEmbedded: boolean
}) {
  const selectCopy = getCopy(locale).wallet.select
  const { exportWallet } = useExportWallet()
  const [exportError, setExportError] = useState<string | null>(null)

  const exportKey = (): void => {
    if (!address) return
    setExportError(null)
    void exportWallet({ address }).catch(() => setExportError(selectCopy.exportWalletError))
  }

  return (
    <AccountDialogView
      locale={locale}
      open={open}
      onOpenChange={onOpenChange}
      identity={identity}
      address={address}
      hasEmbedded={hasEmbedded}
      onExportWallet={exportKey}
      exportError={exportError}
    />
  )
}
