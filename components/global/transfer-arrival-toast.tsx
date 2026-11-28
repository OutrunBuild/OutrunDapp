'use client'
// Arrival notice: a transfer landing is an event the user did not trigger — it may happen minutes
// after they walked away. That is a notification, not a modal: no focus steal, no blocking dialog.
// Each line expires on its own; a burst caps at the newest few (cap enforced by the store).
import { useEffect } from 'react'

import type { Locale } from '@/lib/data/site-data'

import { fmtTokenAmountExact } from './amount-format'
import { getCopy } from './copy'
import { dismissTransferArrival, useTransferArrivals, type TransferArrivalNotice } from './cross-chain-transfers'
import { transferChainName } from './transfer-status-dialog'
import { TxHashChip } from './tx-hash-link'

const NOTICE_LIFETIME_MS = 8_000

function ArrivalLine({ locale, notice }: { locale: Locale; notice: TransferArrivalNotice }) {
  const copy = getCopy(locale).portfolio.assets
  const common = getCopy(locale).common
  useEffect(() => {
    const timer = setTimeout(() => dismissTransferArrival(notice.id), NOTICE_LIFETIME_MS)
    return () => clearTimeout(timer)
  }, [notice.id])
  return (
    <li className="cc-toast__item">
      <span className="cc-toast__body">
        <span className="cc-toast__text">
          {copy.arrivalToast
            .replace('{amount}', fmtTokenAmountExact(BigInt(notice.amountLD), notice.decimals, locale))
            .replace('{symbol}', notice.symbol)
            .replace('{chain}', transferChainName(notice.dstChainId))}
        </span>
        <TxHashChip
          locale={locale}
          txHash={notice.deliveredTxHash}
          txChainId={notice.dstChainId}
          label={copy.transferDestTx}
        />
      </span>
      <button
        type="button"
        className="cc-toast__dismiss"
        aria-label={common.close}
        onClick={() => dismissTransferArrival(notice.id)}
      >
        ×
      </button>
    </li>
  )
}

export function TransferArrivalToast({ locale }: { locale: Locale }) {
  const notices = useTransferArrivals()
  return (
    <div className="cc-toast" aria-live="polite">
      {notices.length > 0 ? (
        <ul className="cc-toast__list">
          {notices.map((notice) => (
            <ArrivalLine key={notice.id} locale={locale} notice={notice} />
          ))}
        </ul>
      ) : null}
    </div>
  )
}
