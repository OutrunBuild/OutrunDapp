'use client'

/**
 * Shared transaction feedback pair: progress dialog (button-less, second-to-last) and the
 * generic receipt dialog (last), which dismisses the write flow's confirmation state on close.
 * Imports the raw dialogs from their existing module paths so test mocks keep intercepting.
 */
import type { Locale } from '@/lib/data/site-data'

import { TxProgressDialog } from '../global/tx-progress-dialog'
import { TxSuccessDialog, type TxSuccessRow } from '../global/tx-success-dialog'
import type { TxConfirmFlow } from '../global/tx-confirm-dialog'
import type { WriteFlow } from '../global/use-tx-center'
import type { TxReceipt } from '../global/use-tx-success'

export function TxFeedbackDialogs({
  locale,
  progressTitle,
  successTitle,
  successLead,
  successAccent,
  rows,
  tx,
  confirm,
  successOpen,
  setSuccessOpen,
  receipt,
}: {
  locale: Locale
  progressTitle: string
  successTitle: string
  successLead: string
  successAccent: string
  rows: readonly TxSuccessRow[]
  tx: WriteFlow
  confirm: Pick<TxConfirmFlow, 'reset'>
  successOpen: boolean
  setSuccessOpen: (open: boolean) => void
  receipt: TxReceipt | null
}) {
  return (
    <>
      <TxProgressDialog
        locale={locale}
        title={progressTitle}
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
          if (!next) confirm.reset()
        }}
      />
    </>
  )
}
