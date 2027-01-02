'use client'

import { X } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Dialog, DialogClose, DialogContent, DialogTitle } from '@/components/ui/dialog'
import type { Locale } from '@/lib/data/site-data'
import type { LoginIdentity } from '@/lib/web3/login-identity'
import type { TxActivityRecord } from '@/lib/web3/tx-activity-journal'

import { CopyAddress } from './copy-address'
import { getCopy } from './copy'
import { TxActivityList } from './tx-activity-list'

/**
 * Pure presentation shell for the account modal (no wallet-SDK imports):
 * Username (when present) → Wallet full address → Recent Activity ledger → Export wallet
 * (embedded wallets only).
 */
export function AccountDialogView({
  locale,
  open,
  onOpenChange,
  identity,
  address,
  hasEmbedded,
  onExportWallet,
  exportError = null,
  recordsOverride,
  onClearOverride,
}: {
  locale: Locale
  open: boolean
  onOpenChange: (open: boolean) => void
  identity: LoginIdentity | null
  address: string | null
  hasEmbedded: boolean
  onExportWallet?: () => void
  exportError?: string | null
  recordsOverride?: readonly TxActivityRecord[]
  onClearOverride?: () => void
}) {
  const copy = getCopy(locale)
  const selectCopy = copy.wallet.select

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="chain-dialog__panel account-dialog">
        <div className="account-dialog__head">
          <DialogTitle className="account-dialog__title">{selectCopy.accountTitle}</DialogTitle>
          <DialogClose className="account-dialog__close" aria-label={copy.common.close}>
            <X aria-hidden="true" className="size-4" />
          </DialogClose>
        </div>
        {identity?.name ? (
          <div className="account-dialog__identity">
            <h3 className="account-dialog__label">{selectCopy.usernameGroup}</h3>
            <p className="wallet-select__note">
              <span data-numeric>{identity.name.replace(/^@/, '')}</span>
            </p>
          </div>
        ) : null}
        {address ? (
          <section
            className="account-dialog__group"
            data-testid="account-dialog-group"
            data-group="wallet"
          >
            <h3 className="account-dialog__label">{selectCopy.walletGroup}</h3>
            <CopyAddress locale={locale} value={address} full />
          </section>
        ) : null}
        {address ? (
          <TxActivityList
            locale={locale}
            address={address}
            recordsOverride={recordsOverride}
            onClearOverride={onClearOverride}
          />
        ) : null}
        {hasEmbedded && address ? (
          <section
            className="account-dialog__group"
            data-testid="account-dialog-group"
            data-group="backup"
          >
            <Button
              type="button"
              variant="default"
              className="ax-ghost-cta"
              onClick={onExportWallet}
            >
              {selectCopy.exportWallet}
            </Button>
            {exportError ? (
              <p className="wallet-select__note" role="alert">
                {exportError}
              </p>
            ) : null}
          </section>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}
