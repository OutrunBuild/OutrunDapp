import { isAddress, isHex, padHex, type Hex } from 'viem'

import { stakerAbi } from '@/lib/web3/abis/staker'
import { getBrowserReadClient } from '@/lib/web3/browser-rpc'
import { getClientChainConfig } from '@/lib/web3/chains'
import { BRIDGE_DELAY_AFTER_MS, nextArrivalPollDelayMs } from '@/lib/web3/lz-arrival'
import { parsePacketsFromReceiptLogs } from '@/lib/web3/lz-packet'
import type { ReceiptLogView } from '@/lib/web3/transfer-receipt'

/** A source send does not settle the vault. Watch only the receipt's destination OFT and
 *  guid, and only until the bridge's delayed threshold. Both Settled and Released are hints
 *  to read the real balance, never evidence of how many shares (if any) were minted. */
export function watchVaultPlacement(
  sourceChain: number,
  governanceChain: number,
  logs: readonly ReceiptLogView[],
  finish: (resolved: boolean) => void,
  sourceToken?: Hex,
): (() => void) | null {
  const source = getClientChainConfig(sourceChain)
  const destination = getClientChainConfig(governanceChain)
  if (source.status !== 'ok' || destination.status !== 'ok' ||
      destination.config.contracts.status !== 'deployed') return null
  const staker = destination.config.contracts.addresses.OmnichainMemecoinStaker as Hex | undefined
  if (!staker) return null
  let packet
  try {
    const sender = sourceToken && padHex(sourceToken, { size: 32 }).toLowerCase()
    const matches = parsePacketsFromReceiptLogs(logs).filter((item) =>
      item.srcEid === source.config.layerZeroEid && item.dstEid === destination.config.layerZeroEid &&
      (!sender || item.sender.toLowerCase() === sender) &&
      isAddress(item.receiver) && isHex(item.guid) && item.guid.length === 66,
    )
    if (matches.length === 1) packet = matches[0]
  } catch {
    // A partial wallet receipt cannot drive a destination read.
    return null
  }
  if (!packet) return null
  const { receiver, guid } = packet
  const client = getBrowserReadClient(governanceChain)
  if (!client) return null
  const start = Date.now()
  const deadline = start + BRIDGE_DELAY_AFTER_MS
  let cancelled = false
  let timer: ReturnType<typeof setTimeout>
  const schedule = () => {
    if (cancelled) return
    const now = Date.now()
    const delay = nextArrivalPollDelayMs(now, start)
    if (now + delay > deadline) return finish(false)
    timer = setTimeout(poll, delay)
  }
  const poll = async () => {
    if (cancelled) return
    if (Date.now() > deadline) return finish(false)
    let state: unknown
    try {
      state = await client.readContract({
        address: staker, abi: stakerAbi, functionName: 'composeStates', args: [receiver, guid],
      })
    } catch {
      // An unreadable state is not an arrival. Retry on the same bounded cadence.
    }
    if (cancelled) return
    if (Date.now() > deadline) return finish(false)
    if (state === 1 || state === 2) finish(true)
    else schedule()
  }
  schedule()
  return () => {
    cancelled = true
    clearTimeout(timer)
  }
}
