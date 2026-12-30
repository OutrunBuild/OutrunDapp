'use client'

/**
 * Shared transaction feedback stack for the portfolio write dialogs: the pre-signature review
 * dialog, the button-less progress dialog (second-to-last) and the receipt dialog that yields
 * from confirmed and dismisses the flow's confirmation state on close. Imports the raw dialogs
 * from their existing module paths so test mocks keep intercepting.
 */
import type { ReactNode } from 'react'

import type { Locale } from '@/lib/data/site-data'

import { TxConfirmDialog, type ConfirmReview, type TxConfirmFlow } from '../global/tx-confirm-dialog'
import { TxProgressDialog } from '../global/tx-progress-dialog'
import { TxSuccessDialog, type TxSuccessRow } from '../global/tx-success-dialog'
import type { WriteFlow } from '../global/use-tx-center'
import type { TxReceipt } from '../global/use-tx-success'

export function TxFeedbackDialogs({
  locale,
  confirm,
  title,
  confirmLabel,
  reviseLabel,
  review,
  confirmFooter,
  onConfirmClose,
  tx,
  successOpen,
  setSuccessOpen,
  receipt,
  successTitle,
  successLead,
  successAccent,
  rows,
  onSuccessClose,
}: {
  locale: Locale
  confirm: TxConfirmFlow
  title: string
  confirmLabel: string
  reviseLabel?: string
  review: ConfirmReview
  confirmFooter?: ReactNode
  onConfirmClose?: () => void
  tx: WriteFlow
  successOpen: boolean
  setSuccessOpen: (open: boolean) => void
  receipt: TxReceipt | null
  successTitle: string
  successLead: string
  successAccent: string
  rows: readonly TxSuccessRow[]
  onSuccessClose?: () => void
}) {
  return (
    <>
      <TxConfirmDialog
        locale={locale}
        confirm={confirm}
        title={title}
        confirmLabel={confirmLabel}
        reviseLabel={reviseLabel}
        review={review}
        footer={confirmFooter}
        onClose={onConfirmClose}
      />
      {/* Feedback pair: progress = its own button-less dialog
          (second-to-last), confirmed yields to the generic receipt dialog (last). */}
      <TxProgressDialog
        locale={locale}
        title={title}
        state={tx.display}
        txHash={tx.context.txHash}
        txChainId={tx.context.chainId}
        errorKind={tx.context.errorKind}
        submitted={tx.context.submitted}
        open={tx.active && !successOpen}
        onDismiss={tx.reset}
      />
      <TxSuccessDialog
        locale={locale}
        title={successTitle}
        lead={successLead}
        accent={successAccent}
        rows={rows}
        txHash={receipt?.hash}
        txChainId={receipt?.chainId}
        receiptLogs={receipt?.logs ?? null}
        open={successOpen}
        onOpenChange={(next) => {
          setSuccessOpen(next)
          if (!next) onSuccessClose?.()
        }}
      />
    </>
  )
}
