import { getDisplayAccount, getFaucet, type Locale } from '@/lib/data/site-data'

import { OutrunShell } from '../global/app-shell'
import { getCopy } from '../global/copy'
import { PageIntro } from '../global/page-intro'

import { FaucetClaims } from './faucet-claims'

/**
 * /faucet: testnet faucet = a single token ledger panel (no separate mechanism-explanation card).
 * Six functions = daily claims for three tokens (Faucet.claim) + batch claim (batchClaim) +
 * two-way PSM face-value swap (Get UUSD/Back to USDC — the only path to obtain UUSD;
 * fee/headroom details live in the dialog). Yield-bearing assets (sUSDS/aUSDC) skip UUSD and go
 * straight into genesis via stakeForGenesis. Numeric semantics: mock tokens each have a
 * daily limit of 1,000,000×1e18 and a 24h cooldown; fee/headroom come from the hub's on-chain
 * reads (SWR-cached), cooldown remaining is not rendered (no on-chain getter).
 */
export async function FaucetPage({ locale }: { locale: Locale }) {
  const copy = getCopy(locale).faucet
  const faucet = await getFaucet()
  // getFaucet() is nullable by design (unwrap maps any RPC/config failure to null). Throw into
  // the route error boundary (app/error.tsx -> RouteFallback: explanation + Retry) instead of
  // returning null, which would blank /faucet with no shell or recovery surface.
  if (!faucet) throw new Error('outrun: faucet data unavailable')
  const displayAccount = await getDisplayAccount()

  return (
    <OutrunShell locale={locale} current="faucet" accountAddress={displayAccount.address}>
      <PageIntro title={copy.title} dup={copy.title} sub={copy.sub} />

      <FaucetClaims locale={locale} faucet={faucet} />
    </OutrunShell>
  )
}
