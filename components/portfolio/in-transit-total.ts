// In-transit amounts in the totals. The money has moved to another chain but has not landed yet;
// counting it keeps the row total (and the page hero) from dipping and recovering on every
// bridge. Nothing is printed per row — only the cross-chain status window says where it is.
import { formatUnits } from 'viem'

import type { BridgeTransferView } from '../global/cross-chain-transfers'
import type { AssetRowView } from './assets-zone'
import type { UsdPriceTable } from './live-balances'

export type AssetWithInTransit = AssetRowView & { inTransit: readonly BridgeTransferView[] }

/** Amount in the same unit the asset rows use (whole tokens). */
export function inTransitAmount(transfer: BridgeTransferView): number {
  return Number(formatUnits(BigInt(transfer.amountLD), transfer.decimals))
}

/** USD value of what is on its way; a transfer without a price contributes nothing. */
export function inTransitUsd(
  transfers: readonly BridgeTransferView[],
  usdPrices: UsdPriceTable,
): number {
  return transfers.reduce((sum, transfer) => {
    if (transfer.phase === 'arrived') return sum
    const price = usdPrices[transfer.symbol]
    if (price == null) return sum
    return sum + inTransitAmount(transfer) * price
  }, 0)
}

const familyKey = (kind: string, symbol: string) => `${kind}:${symbol}`

/**
 * Fold what is on its way into the asset rows: same family (kind + symbol) gets the amount added
 * to its total, and a family with nothing on-chain yet still gets a row — a fully bridged-out
 * wallet should not see the asset vanish from the list while its transfer is in the air.
 */
export function withInTransit(
  rows: readonly AssetRowView[],
  transfers: readonly BridgeTransferView[],
  usdPrices: UsdPriceTable,
): AssetWithInTransit[] {
  const pending = transfers.filter((transfer) => transfer.phase !== 'arrived')
  const byFamily = new Map<string, BridgeTransferView[]>()
  for (const transfer of pending) {
    const key = familyKey(transfer.tokenKind, transfer.symbol)
    const mine = byFamily.get(key)
    if (mine == null) byFamily.set(key, [transfer])
    else mine.push(transfer)
  }

  const out: AssetWithInTransit[] = rows.map((row) => {
    const mine = byFamily.get(familyKey(row.kind, row.symbol)) ?? []
    if (mine.length === 0) return { ...row, inTransit: [] }
    const added = mine.reduce((sum, transfer) => sum + inTransitAmount(transfer), 0)
    return { ...row, total: row.total + added, inTransit: mine }
  })

  const seen = new Set(rows.map((row) => familyKey(row.kind, row.symbol)))
  for (const [key, mine] of byFamily) {
    if (seen.has(key)) continue
    const [kind, symbol] = key.split(':') as ['uasset' | 'credit', string]
    const total = mine.reduce((sum, transfer) => sum + inTransitAmount(transfer), 0)
    out.push({
      assetId: `live:${key}`,
      symbol,
      kind,
      bridgeable: true,
      usdPrice: usdPrices[symbol] ?? null,
      total,
      psm: null,
      chains: [],
      inTransit: mine,
    })
  }
  return out
}
