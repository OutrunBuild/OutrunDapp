'use client'

// Page-level execution gate for the verse detail page: a community exists only on the chains
// where its registration actually landed, so a wallet connected anywhere else cannot read or
// act on this page — every data panel it renders would be a zero/absent read. The gate
// collapses the whole data area into the network switch instead.
//
// Scope follows the per-panel gates (useVerseExecChain / end-genesis-button): the landed set
// is the verse's execution set (never the registration request), and the harness build keeps
// rendering its sample face — the switch is a real-wallet path only.
//
// The identity hero stays outside this gate: it names the community and its chains, which is
// exactly what the user needs before deciding to switch.

import { useMemo, type ReactNode } from 'react'

import type { Locale } from '@/lib/data/site-data'
import {
  executionChainId,
  getClientChainConfig,
  verseExecutionChains,
  verseSwitchChainId,
} from '@/lib/web3/chains'

import { getCopy } from '../global/copy'
import { SwitchChainCta } from '../global/switch-chain-cta'
import { useAccountCenter } from '../global/use-account-center'

export function VerseChainGate({
  locale,
  governanceChain,
  governanceChainName,
  deployedChainIds,
  children,
}: {
  locale: Locale
  governanceChain: number
  governanceChainName: string
  /** Landed chains (subgraph presence); null = snapshot without per-chain presence */
  deployedChainIds: readonly number[] | null
  children: ReactNode
}) {
  const copy = getCopy(locale)
  const center = useAccountCenter()
  const execChains = useMemo(
    () => verseExecutionChains(governanceChain, deployedChainIds),
    [governanceChain, deployedChainIds],
  )
  const walletInVerse = center.chainId != null && execChains.includes(center.chainId)
  const gated = center.source === 'real' && center.connected && !walletInVerse

  if (!gated) return <>{children}</>

  const switchChainId = verseSwitchChainId(governanceChain, deployedChainIds)
  const switchChainName =
    switchChainId === executionChainId(governanceChain)
      ? governanceChainName
      : (() => {
          const config = getClientChainConfig(switchChainId)
          return config.status === 'ok' ? config.config.viemChain.name : String(switchChainId)
        })()

  return (
    <section className="verse-chain-gate" aria-labelledby="verse-chain-gate-title">
      <div className="empty-state">
        <h2 id="verse-chain-gate-title">{copy.verse.chainGateTitle}</h2>
        <p>{copy.verse.chainGateBody}</p>
        <SwitchChainCta
          locale={locale}
          execChain={switchChainId}
          chainName={switchChainName}
          onSwitch={center.switchChainAction}
          className="ax-ghost-cta"
          size="lg"
        />
      </div>
    </section>
  )
}
