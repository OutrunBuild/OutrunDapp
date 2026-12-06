'use client'

import { useMemo } from 'react'
import { createPublicClient, custom, type PublicClient } from 'viem'

import { getClientChainConfig } from '@/lib/web3/chains'
import { getActiveEip1193Provider, useActiveEip1193Provider } from '@/lib/web3/active-provider'
import { getBrowserReadClient } from '@/lib/web3/browser-rpc'

import type { ContractReader } from '@/lib/web3/execution-reads'

export type WalletProviderReader = {
  client: PublicClient
  reader: ContractReader
  addresses: Record<string, string>
}

/** Wallet-provider-bound public client for a given chain (null when the chain is undeployed or
 *  no provider exists). Reads route through the wallet's RPC — the client-side path for
 *  personal values (they never ride the server path). Consumers gate the
 *  chainId they pass (a verse-scoped read must pass the verse's execution chain — another
 *  chain's deployment reverts InvalidVerseId). */
export function useWalletProviderReader(chainId: number | null): WalletProviderReader | null {
  const activeProvider = useActiveEip1193Provider()
  return useMemo(() => {
    if (chainId == null) return null
    const resolved = getClientChainConfig(chainId)
    if (resolved.status !== 'ok' || resolved.config.contracts.status !== 'deployed') return null
    const provider = activeProvider ?? getActiveEip1193Provider()
    if (!provider) return null
    const client = createPublicClient({
      chain: resolved.config.viemChain,
      transport: custom({ request: provider.request }),
    })
    return {
      client,
      reader: { read: (params) => client.readContract(params) as Promise<unknown> },
      addresses: resolved.config.contracts.addresses as Record<string, string>,
    }
  }, [chainId, activeProvider])
}

/** Chain-scoped reader on the browser RPC endpoints — the wallet-independent twin of
 *  `useWalletProviderReader` (same shape, different transport). Display reads ride it so
 *  the wallet's live chain can never skew what the page shows; personal values pass the
 *  address as a read parameter, so no signing authority is involved. */
export function browserReaderFor(chainId: number): WalletProviderReader | null {
  const resolved = getClientChainConfig(chainId)
  if (resolved.status !== 'ok' || resolved.config.contracts.status !== 'deployed') return null
  const client = getBrowserReadClient(chainId)
  if (!client) return null
  return {
    client,
    reader: { read: (params) => client.readContract(params) as Promise<unknown> },
    addresses: resolved.config.contracts.addresses as Record<string, string>,
  }
}

export function useBrowserReader(chainId: number | null): WalletProviderReader | null {
  return useMemo(() => (chainId == null ? null : browserReaderFor(chainId)), [chainId])
}
