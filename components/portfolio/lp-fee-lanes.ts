import type { Hex } from 'viem'

import { swapRouterAbi } from '@/lib/web3/abis/swap-router'
import { isEvmAddress } from '@/lib/web3/evm-address'
import { claimLpFeesCall, type BatchExecution, type PoolKey } from '@/lib/web3/session-actions'

/** A usable ERC-20 lane token: address-shaped and not the zero address (v4 treats the zero
 *  address as the native currency — getHookPoolKey reverts on it, so the lane is skipped). */
export function usableToken(value: unknown): value is Hex {
  return isEvmAddress(value) && BigInt(value) !== 0n
}

/** Resolve the click-time LP-fee claim legs for the four owner-keyed pools: filter usable token
 *  pairs, batch getHookPoolKey + previewClaimableFees in one allowFailure multicall, and emit one
 *  claimFeesCore leg per pool with pending fees. A routerless deployment or empty pair list
 *  resolves to no LP legs. */
export async function resolveLpFeeClaimLegs({
  client,
  router,
  tokenPairs,
  eoa,
}: {
  client: { multicall: (args: { contracts: never; allowFailure: boolean }) => Promise<unknown> }
  router: Hex | undefined
  tokenPairs: ReadonlyArray<readonly [unknown, unknown]>
  eoa: Hex
}): Promise<BatchExecution[]> {
  const pairs: Array<[Hex, Hex]> = []
  for (const [a, b] of tokenPairs) {
    if (usableToken(a) && usableToken(b) && a.toLowerCase() !== b.toLowerCase()) {
      pairs.push([a, b])
    }
  }
  if (router == null || pairs.length === 0) return []
  // Keys + previews in one batch (preview takes owner as an arg, so aggregate3 cannot skew it —
  // only msg.sender-scoped reads must stay outside multicall).
  const decoded = (await client.multicall({
    contracts: pairs.flatMap(([a, b]) => [
      { address: router, abi: swapRouterAbi, functionName: 'getHookPoolKey', args: [a, b] },
      {
        address: router,
        abi: swapRouterAbi,
        functionName: 'previewClaimableFees',
        args: [a, b, eoa],
      },
    ]) as never,
    allowFailure: true,
  })) as Array<{ status: 'success' | 'failure'; result: unknown } | null>
  const legs: BatchExecution[] = []
  for (let i = 0; i < pairs.length; i++) {
    const keyRaw = decoded[i * 2]
    const previewRaw = decoded[i * 2 + 1]
    if (keyRaw?.status !== 'success' || previewRaw?.status !== 'success') continue
    const keyTuple = Array.isArray(keyRaw.result)
      ? keyRaw.result
      : Object.values(keyRaw.result as Record<string, unknown>)
    const feeTuple = Array.isArray(previewRaw.result)
      ? previewRaw.result
      : Object.values(previewRaw.result as Record<string, unknown>)
    if (BigInt(String(feeTuple[0])) > 0n || BigInt(String(feeTuple[1])) > 0n) {
      const key: PoolKey = {
        currency0: keyTuple[0] as Hex,
        currency1: keyTuple[1] as Hex,
        fee: Number(keyTuple[2]),
        tickSpacing: Number(keyTuple[3]),
        hooks: keyTuple[4] as Hex,
      }
      legs.push(claimLpFeesCall(key.hooks, key, eoa))
    }
  }
  return legs
}
