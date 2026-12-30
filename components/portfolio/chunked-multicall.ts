import type { Hex } from 'viem'

export type MulticallContract = {
  address: Hex
  abi: unknown
  functionName: string
  args?: readonly unknown[]
}

export type MulticallSlot = { status: string; result?: unknown }

/** Chunked multicall: viem issues one eth_call per chunk, so large reads pay one RPC call per
 *  chunk instead of a single gas-capped call. Chunks run sequentially: parallel request bursts
 *  are what trip public-RPC rate limits. An empty list resolves without a round trip. */
export async function chunkedMulticall(
  client: { multicall: (args: { contracts: never; allowFailure: boolean }) => Promise<unknown> },
  contracts: MulticallContract[],
  size: number,
): Promise<MulticallSlot[]> {
  const results: MulticallSlot[] = []
  for (let start = 0; start < contracts.length; start += size) {
    const chunk = (await client.multicall({
      contracts: contracts.slice(start, start + size) as never,
      allowFailure: true,
    })) as MulticallSlot[]
    results.push(...chunk)
  }
  return results
}
