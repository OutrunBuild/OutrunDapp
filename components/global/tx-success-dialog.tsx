'use client'

/**
 * Generic transaction-success dialog: ONE success UI for every transaction on the site.
 * Anatomy is extracted from the participation-genesis receipt
 * (participation-panel confirmed state, components.md 交易签名状态 row): green ✓ plate +
 * two-tone title head, receipt ledger rows, explorer hash link, one full-width CTA. The
 * shell header carries the flow's own done-title. Echo rows must be captured by the caller
 * at click time — live flow state is usually cleared by the time the receipt opens. Rows
 * that declare an `echo` stream get their value replaced by the receipt's real ERC20
 * movement once it resolves; unresolvable legs keep the click-time quote.
 */
import { Check } from 'lucide-react'
import Link from 'next/link'
import type { Hex } from 'viem'

import type { Locale } from '@/lib/data/site-data'
import type { ReceiptLogView, TransferSide } from '@/lib/web3/transfer-receipt'

import { fmtTokenAmountExact } from './amount-format'
import { getCopy } from './copy'
import { ActionDialogShell } from './action-dialogs'
import { TxHashLink } from './tx-hash-link'
import { useReceiptEcho } from './use-receipt-echo'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'

/** One parseable ERC20 stream behind a row: the receipt's Transfers on `token` touching
 *  `eoa` in `side` direction are the row's real amount. */
export type TxSuccessEcho = {
  eoa: Hex
  token: Hex
  side: TransferSide
  decimals: number
}

export type TxSuccessRow = {
  label: string
  value: string
  symbol?: string
  echo?: TxSuccessEcho
}

/**
 * Replace quoted row values with receipt actuals where the parser found the stream. Pure,
 * unit-tested; `totals` aligns with `rows` by index (undefined = leg not on the receipt =
 * keep the quote).
 */
export function mergeEchoRows(
  rows: readonly TxSuccessRow[],
  totals: readonly (bigint | undefined)[] | null,
  locale: Locale,
): TxSuccessRow[] {
  if (totals == null) return [...rows]
  return rows.map((row, index) => {
    const total = totals[index]
    if (row.echo == null || total == null) return row
    return { ...row, value: fmtTokenAmountExact(total, row.echo.decimals, locale) }
  })
}

export function TxSuccessDialog({
  locale,
  open,
  onOpenChange,
  title,
  lead,
  accent,
  rows,
  txHash,
  txChainId,
  receiptLogs,
  cta,
}: {
  locale: Locale
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Shell header title (the flow's done-title, e.g. 参与成功). */
  title: string
  /** Body two-tone title: lead word + green accent word (empty accent = no split, en). */
  lead: string
  accent: string
  /** Receipt echo legs. */
  rows: readonly TxSuccessRow[]
  /** Optional receipt link: rendered only when the chain resolves an explorer URL. */
  txHash?: string | null
  txChainId?: number | null
  /** The settled receipt's logs (from useTxSuccessGate): echo rows decode their real
   *  amounts from these; absent/failed paths keep the click-time quotes. */
  receiptLogs?: readonly ReceiptLogView[] | null
  /** Primary nav CTA; absent = a full-width Close that dismisses the dialog. */
  cta?: { label: string; href: string }
}) {
  const copy = getCopy(locale)
  // Echo backfill: rows carrying an echo stream get the receipt's real movement, decoded
  // in place from the logs the pipeline handed up — no fetch, quotes stay on any gap.
  const echoEoa = rows.find((row) => row.echo != null)?.echo?.eoa ?? null
  const totals = useReceiptEcho({
    logs: receiptLogs ?? null,
    eoa: echoEoa,
    legs: rows.map((row) => (row.echo ? { token: row.echo.token, side: row.echo.side } : null)),
    enabled: open,
  })
  const mergedRows = mergeEchoRows(rows, totals, locale)
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <ActionDialogShell title={title} closeLabel={copy.common.close} compactTop>
        <div className="tx-success">
          <div className="tx-success__head">
            <span className="review-check" aria-hidden="true">
              <Check />
            </span>
            <p className="tx-success__title">
              {lead}
              {accent ? <span className="create-success-pop__title-accent">{accent}</span> : null}
            </p>
          </div>
          {mergedRows.length > 0 ? (
            <div className="tx-success__rows">
              {mergedRows.map((row, index) => (
                // Receipt legs are static once captured, and label+value can legitimately
                // repeat across legs (batch faucet claim echoes equal amounts per token).
                <div key={index} className="tx-success__row">
                  <span>{row.label}</span>
                  <span data-numeric>
                    {row.value}
                    {row.symbol ? <> <span className="ax-ticker">{row.symbol}</span></> : null}
                  </span>
                </div>
              ))}
            </div>
          ) : null}
          <TxHashLink locale={locale} txHash={txHash} txChainId={txChainId} />
          {cta ? (
            <Button className="ax-ghost-cta" nativeButton={false} render={<Link href={cta.href} />}>
              {cta.label}
            </Button>
          ) : (
            <Button className="ax-ghost-cta" onClick={() => onOpenChange(false)}>
              {copy.common.close}
            </Button>
          )}
        </div>
      </ActionDialogShell>
    </Dialog>
  )
}
