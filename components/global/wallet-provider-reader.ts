'use client'

import { useMemo } from 'react'
import { type PublicClient } from 'viem'

import { getClientChainConfig } from '@/lib/web3/chains'
import { getBrowserReadClient } from '@/lib/web3/browser-rpc'

import type { ContractReader } from '@/lib/web3/execution-reads'

export type WalletProviderReader = {
  client: PublicClient
  reader: ContractReader
  addresses: Record<string, string>
}

/** Chain-scoped reader on the browser RPC endpoints — the wallet-independent reader (same
 *  shape, browser transport). Display reads ride it so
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
