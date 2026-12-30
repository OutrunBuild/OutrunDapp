import { createPublicClient, custom, type Chain, type PublicClient } from 'viem'

import type { Eip1193ProviderLike } from '@/lib/web3/active-provider'
import type { ContractReader } from '@/lib/web3/execution-reads'

export function readerFromClient(client: PublicClient): ContractReader {
  return {
    read: (readParams) => client.readContract(readParams) as Promise<unknown>,
  }
}

/** Provider-backed reader for a chain-bound write flow: the wallet provider rides the custom
 *  transport, and callers read through the same ContractReader adapter as the browser reader. */
export function readerFromProvider(chain: Chain, provider: Eip1193ProviderLike): ContractReader {
  return readerFromClient(
    createPublicClient({
      chain,
      transport: custom({ request: provider.request }),
    }),
  )
}
