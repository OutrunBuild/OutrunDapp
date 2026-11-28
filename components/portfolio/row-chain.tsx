'use client'

// Chain mark for an all-chain portfolio row (brief portfolio.md A3; user ruling 2026-11-22):
// the page is all-chain, so a row can come from any landed chain — the official chain logo
// marks it and the chain name demotes to the hover bubble (the positions table's chain-column
// grammar). A null chain = SSR sample row: nothing renders.
import { getClientChainConfig } from '@/lib/web3/chains'

import { ChainLogoMark } from '../global/chain-icons'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

/** Chain display name for a row's chain (the positions chain-filter vocabulary: the viem chain
 *  name the probes stamp on their rows); unknown id → null */
export function chainDisplayName(chainId: number): string | null {
  const resolved = getClientChainConfig(chainId)
  return resolved.status === 'ok' ? resolved.config.viemChain.name : null
}

/** The chain a row's links target: the decimal `?chain=` deep-link value. undefined when the
 *  row carries no chain truth (SSR sample rows keep the page-chain pick). */
export function rowChainParam(chainId: number | null | undefined): string | undefined {
  return chainId == null ? undefined : String(chainId)
}

export function RowChainMark({
  chainId,
  size = 14,
}: {
  chainId: number | null | undefined
  size?: number
}) {
  const name = chainId == null ? null : chainDisplayName(chainId)
  if (chainId == null || name == null) return null
  return (
    <Tooltip>
      <TooltipTrigger aria-label={name} className="pf-row-chain">
        <ChainLogoMark chainId={chainId} size={size} aria-hidden="true" />
      </TooltipTrigger>
      <TooltipContent>{name}</TooltipContent>
    </Tooltip>
  )
}
