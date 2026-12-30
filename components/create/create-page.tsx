import { OutrunShell } from '../global/app-shell'
import { getCopy } from '../global/copy'
import { PageIntro } from '../global/page-intro'
import { CreateForm } from './create-form'
import { SourceRef } from '../global/signal-ui'
import {
  getChains,
  getCreateConfig,
  getOccupiedSymbols,
  getAssets,
  getDisplayAccount,
  type Locale,
} from '@/lib/data/site-data'

export async function CreatePage({ locale }: { locale: Locale }) {
  const [displayAccount, assets] = await Promise.all([getDisplayAccount(), getAssets()])
  // Launch offers the deployed testnets — the same three chains the header chain selector
  // lists; the undeployed mainnets are structurally unlaunchable (lib/web3/chains.ts)
  const chains = (await getChains()).filter((chain) => chain.env === 'testnet')
  const config = await getCreateConfig()
  const occupiedSymbols = await getOccupiedSymbols()
  const copy = getCopy(locale)

  return (
    <OutrunShell
      locale={locale}
      current="create"
      accountAddress={displayAccount.address}
    >
      <PageIntro
        className="page-intro create-intro"
        title={`${copy.create.titleLead} ${copy.create.titleAccent}`}
        dup={`${copy.create.titleLead} ${copy.create.titleAccent}`}
        aside={<SourceRef value="docs/page-briefs/memeverse-create.md#2" />}
      />
      <CreateForm
        locale={locale}
        assets={assets}
        chains={chains}
        /* Full six-chain list (incl. testnet stand-ins): the quote looks up the origin chain's
           native symbol by the wallet's connected chain */
        walletChains={await getChains()}
        config={config}
        occupiedSymbols={occupiedSymbols}
      />
    </OutrunShell>
  )
}
