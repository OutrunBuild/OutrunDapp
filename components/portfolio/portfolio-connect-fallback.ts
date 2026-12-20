'use server'

// On-demand fallback for the unconnected /portfolio server shell: used only after the client
// wallet is connected but the account cookie could not be synced, so the cookie-gated RSC
// refresh cannot render the connected tree. Reads only the public portfolio inputs (the same
// getters as the connected SSR branch) and fills the personal SSR props with their empty
// accountless shapes — personal values stay on the client probes, keyed by the live wallet.

import type { ReactNode } from 'react'

import {
  getAssetUsdPrice,
  getChainVerses,
  getChains,
  type Locale,
} from '@/lib/data/site-data'
import { getChainConfig } from '@/lib/web3/chains'

import { portfolioConnectedView } from './portfolio-connected-view'
import { verseScanHeads } from './verse-scan-heads'

export async function loadPortfolioConnectedView(locale: Locale): Promise<ReactNode> {
  if (locale !== 'en' && locale !== 'zh') return null
  const [allChains, usdPrices, chainVerses] = await Promise.all([
    getChains(),
    Promise.all([
      getAssetUsdPrice('UETH'),
      getAssetUsdPrice('UUSD'),
      getAssetUsdPrice('UBNB'),
    ]).then(([UETH, UUSD, UBNB]) => ({ UETH, UUSD, UBNB })),
    getChainVerses(),
  ])
  const chains = allChains
    .filter((chain) => chain.env === 'testnet')
    .map((chain) => ({ chainId: chain.chainId, name: chain.name }))
  const graphEndpoints: Record<number, string | null> = {}
  for (const chain of chains) {
    const resolved = getChainConfig(chain.chainId)
    graphEndpoints[chain.chainId] =
      resolved.status === 'ok' ? resolved.config.subgraphEndpoint : null
  }
  return portfolioConnectedView({
    locale,
    signals: { actionCount: 0, claimableVerses: 0 },
    actions: [],
    assets: [],
    usrSavings: [],
    chains,
    reserveBalances: {},
    usdPrices,
    vaultRows: [],
    cdpPositions: [],
    participationRows: [],
    protectionExits: {},
    hasZoneData: false,
    // The fallback has no SSR personal reads, so it cannot know zone presence; force the deck to
    // mount and let each Live* zone self-hide once its account-keyed client probe settles.
    // Leaving it off would hide every personal zone whenever no verse heads exist yet.
    forceZoneDeck: true,
    verseHeads: verseScanHeads(chainVerses),
    graphEndpoints,
    uAssetBalances: {},
    walletUsd: 0,
    savingsUsd: 0,
  })
}
