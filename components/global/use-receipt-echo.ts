'use client'

import { useMemo } from 'react'
import type { Hex } from 'viem'

import {
  parseErc20TransferTotals,
  type ReceiptLogView,
  type TransferSide,
} from '@/lib/web3/transfer-receipt'

export type ReceiptEchoLeg = { token: Hex; side: TransferSide }

/**
 * Receipt echo for success-dialog rows: decode the actual ERC20 movement per leg from the
 * receipt logs the write pipeline handed up with the confirmation. Pure derivation — no
 * fetching, no retries: logs are already in hand when the dialog opens, so totals render
 * on the first paint. Null totals (dialog closed / no logs / no eoa / no legs) keeps the
 * click-time quotes.
 */
export function useReceiptEcho(input: {
  logs: readonly ReceiptLogView[] | null
  eoa: string | null
  legs: readonly (ReceiptEchoLeg | null)[]
  enabled: boolean
}): (bigint | undefined)[] | null {
  const { logs, eoa, legs, enabled } = input
  // Rows are rebuilt every render, so the leg list is identified by its serialized content.
  const legsKey = useMemo(() => JSON.stringify({ eoa, legs }), [eoa, legs])
  return useMemo(() => {
    if (!enabled || logs == null || logs.length === 0) return null
    const parsed = JSON.parse(legsKey) as { eoa: string | null; legs: (ReceiptEchoLeg | null)[] }
    const echoEoa = parsed.eoa
    const defined = parsed.legs.filter((leg): leg is ReceiptEchoLeg => leg != null)
    if (!echoEoa || defined.length === 0) return null
    const result = parseErc20TransferTotals(logs, { eoa: echoEoa, legs: defined })
    // Re-expand the compacted totals to row alignment: slot i of the result belongs to the
    // i-th DEFINED leg, so undefined re-enters at each row without an echo stream.
    let cursor = 0
    return parsed.legs.map((leg) => (leg == null ? undefined : result[cursor++]))
  }, [enabled, logs, legsKey])
}
