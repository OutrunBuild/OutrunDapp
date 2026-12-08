'use client'

// Verse execution chain for the trading-desk panels: the desk reads and executes on the
// detail page's VIEW chain (trade/POL/pools are chain-local deployments; each chain settles
// its own genesis independently). Vault surfaces keep passing the governance chain (the
// vault only exists there). There is no wallet-chain verdict here — the page chain is the
// only chain concept; the wallet is aligned to it at submission time
// (components/global/use-execution-chain.ts ensureExecutionChain).
import { executionChainId } from '@/lib/web3/chains'

export function useVerseExecChain(chainId: number) {
  // Chain ids can be mainnet; the wallet executes on the testnet twin.
  const execChain = executionChainId(chainId)
  return { execChain }
}
