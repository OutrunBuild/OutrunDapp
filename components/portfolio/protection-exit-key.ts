import { executionChainId } from '@/lib/web3/chains'

// Protection contexts are per (verse, chain): the same verse can carry a card on several
// deployed chains. Both the server page builder and the client card use this key, so it
// lives outside the 'use client' dialog module.
export function protectionExitKey(verseId: string, chainId: number | null | undefined): string {
  return `${verseId}:${chainId ?? ''}`
}

/** The execution chain an Exit card targets: the card's own chain when present, else the
 *  page chain; governance ids map through executionChainId (identity on the testnets). */
export function protectionExitChain(
  contextChainId: number | null | undefined,
  pageChainId: number | null | undefined,
): number | null {
  const picked = contextChainId ?? pageChainId
  return picked == null ? null : executionChainId(picked)
}
