// Shared explorer receipt row: label + truncated hash on one line. Both the success
// receipt and the reverted progress dialog use it, so a write that reached the chain
// always links the same way — success or failure.
import type { Locale } from '@/lib/data/site-data'
import { getClientChainConfig } from '@/lib/web3/chains'

import { getCopy } from './copy'
import { formatHex } from './signal-ui'

/** The external-link mark for receipts: Fluent UI System Icons "open", 24px filled (MIT,
 *  microsoft/fluentui-system-icons) — a box with a gap at its top-right corner and a short
 *  arrow inside pointing at it, so nothing pokes out past the box. The path is fixed to this
 *  asset's shipped form; do not re-trace it from upstream (upstream `main` renders the same
 *  glyph with different bytes). */
function ReceiptExternalIcon() {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      className="size-3.5"
      aria-hidden="true"
    >
      <path
        fill="currentColor"
        d="M6.25 4.5A1.75 1.75 0 0 0 4.5 6.25v11.5c0 .966.783 1.75 1.75 1.75h11.5a1.75 1.75 0 0 0 1.75-1.75v-4a.75.75 0 0 1 1.5 0v4A3.25 3.25 0 0 1 17.75 21H6.25A3.25 3.25 0 0 1 3 17.75V6.25A3.25 3.25 0 0 1 6.25 3h4a.75.75 0 0 1 0 1.5zM13 3.75a.75.75 0 0 1 .75-.75h6.5a.75.75 0 0 1 .75.75v6.5a.75.75 0 0 1-1.5 0V5.56l-5.22 5.22a.75.75 0 0 1-1.06-1.06l5.22-5.22h-4.69a.75.75 0 0 1-.75-.75"
      />
    </svg>
  )
}

function explorerBaseForChain(txChainId?: number | null): string | null {
  const chain = txChainId != null ? getClientChainConfig(txChainId) : null
  return chain?.status === 'ok' ? chain.config.explorer : null
}

function ReceiptHash({ txHash }: { txHash: string }) {
  return (
    <>
      <span data-numeric>{formatHex(txHash)}</span>
      <ReceiptExternalIcon />
    </>
  )
}

export function TxHashLink({
  locale,
  txHash,
  txChainId,
}: {
  locale: Locale
  txHash?: string | null
  txChainId?: number | null
}) {
  const explorer = explorerBaseForChain(txChainId)
  if (!txHash || !explorer) return null
  return (
    <a className="tx-hash" href={`${explorer}/tx/${txHash}`} target="_blank" rel="noreferrer">
      <span className="tx-hash__label">{getCopy(locale).verse.txHash}</span>
      <span className="tx-hash__value">
        <ReceiptHash txHash={txHash} />
      </span>
    </a>
  )
}

/** The value half of the receipt row, for a table cell that already has its own label
 *  (the cross-chain status window puts one beside each route). */
export function TxHashChip({
  locale,
  txHash,
  txChainId,
  label,
}: {
  locale: Locale
  txHash?: string | null
  txChainId?: number | null
  /** Plain-language role ("Source transaction"), used as title and accessible name. */
  label?: string
}) {
  const explorer = explorerBaseForChain(txChainId)
  if (!txHash || !explorer) return null
  const title = label ?? getCopy(locale).verse.txHash
  return (
    <a
      className="tx-hash__value"
      href={`${explorer}/tx/${txHash}`}
      target="_blank"
      rel="noreferrer"
      title={title}
      aria-label={`${title} ${formatHex(txHash)}`}
    >
      <ReceiptHash txHash={txHash} />
    </a>
  )
}
