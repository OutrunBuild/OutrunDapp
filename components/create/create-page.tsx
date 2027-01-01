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
  // Launch offers the active environment's chains — the same set the header selector lists.
  const chains = await getChains()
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
        /* Active-environment chain list: the quote looks up the origin chain's native symbol
           by the wallet's connected chain */
        walletChains={chains}
        config={config}
        occupiedSymbols={occupiedSymbols}
      />
    </OutrunShell>
  )
}
