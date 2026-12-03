'use client'

/**
 * Generic write-progress dialog: execution progress lives in its own
 * dialog — never a strip appended to the action dialog — and carries no buttons; it is
 * always the second-to-last dialog, yielding on confirmed to a success dialog
 * (components/global/tx-success-dialog.tsx) that closes the sequence. Cancelled/reverted
 * outcomes stay here until dismissed via the shell ✕ (error rows meanwhile render in the
 * underlying action dialog). Without a live, connected account no write runs, so this dialog
 * never opens (tx.active stays inert).
 */
import type { Locale } from '@/lib/data/site-data'
import type { RevertKind } from '@/lib/web3/kernel'
import type { TxErrorKind } from '@/lib/web3/tx-center'

import { getCopy } from './copy'
import { ActionDialogShell } from './action-dialogs'
import { TxStatus, type TxState } from './tx-status'
import { Dialog } from '@/components/ui/dialog'

export function TxProgressDialog({
  locale,
  title,
  state,
  txHash,
  txChainId,
  errorKind,
  submitted,
  open,
  onDismiss,
}: {
  locale: Locale
  title: string
  state: TxState
  /** Reverted-on-chain writes keep their receipt: the failure view links it like success. */
  txHash?: string | null
  txChainId?: number | null
  /** Failed-write class: the dialog renders its concrete, localized reason. */
  errorKind?: TxErrorKind | RevertKind | null
  /** Whether the write reached the chain: pre-broadcast failures read "Not sent". */
  submitted?: boolean
  open: boolean
  onDismiss: () => void
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onDismiss()
      }}
    >
      <ActionDialogShell title={title} closeLabel={getCopy(locale).common.close}>
        <div className="tx-progress-body">
          <TxStatus
            locale={locale}
            state={state}
            txHash={txHash}
            txChainId={txChainId}
            errorKind={errorKind}
            submitted={submitted}
          />
        </div>
      </ActionDialogShell>
    </Dialog>
  )
}
