import {
  getAssetUsdPrice,
  type Locale,
  type Staking,
  type Verse,
} from '@/lib/data/site-data'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

import { CopyAddress } from '../global/copy-address'
import { getCopy } from '../global/copy'
import { formatMarketCap, SourceRef } from '../global/signal-ui'
import { fmtUsd } from '../global/amount-format'
import { VaultActions } from './vault-actions'
import { VaultAprStat } from './vault-apr-stat'
import { VaultRateStat } from './vault-rate-stat'
import { PendingDeployment } from './pending-deployment'

/**
 * Yield Vault tab: Memecoin staking yield vault; APR=7D realized, simple-annualized (the vault
 * does not reinvest yield, so share-price growth is additive and must not be compounded).
 * Redemption is two-step async with per-entry status lists living inside the action card's
 * tabs (Redeem=waiting entries only with seconds countdown / Withdraw=matured entries only),
 * see VaultActions; staking is chain-aware (operations target the verse's governance chain).
 * Title row: title left, contract address centered (no VAULT prefix copy),
 * Live on {governance chain} right-aligned — always on one line. Header spacing rhythm:
 * head+stats tucked into .vault-overview (gap-3) + panel row gap space-4,
 * consistent with the DAO panel's head row. Exchange-rate stat is VaultRateStat — a client
 * shell that overrides the SSR snapshot with the probe's live vault rate when connected.
 */
export async function VaultPanel({
  locale,
  verse,
  staking,
  myMemecoin,
  initialView,
  price,
}: {
  locale: Locale
  verse: Verse
  staking: Staking | null
  /** This-verse memecoin balance (pol-positions SSR leg; null on the accountless path=slot state; the stake card's live stake-source balance overrides when connected) */
  myMemecoin: number | null
  /** ?action=withdraw deep link: the action card lands directly on the Withdraw sub-tab (redeem is the default state, no prop preset needed) */
  initialView?: 'withdraw'
  /** Main-pool memecoin price quoted in the raise asset (Total staked USD hint); null=no price read */
  price: number | null
}) {
  const copy = getCopy(locale).verseDesk
  const shareSymbol = `s${verse.symbol}`
  // Total staked USD: the price is quoted in uAsset, so the fiat leg is stake × price × uAssetUsd
  // (same conversion as the Tokenization panel); any missing leg hides the hint.
  const uAssetUsd = await getAssetUsdPrice(verse.raiseAsset)
  const totalStakedUsd =
    staking != null && price != null && uAssetUsd != null
      ? staking.totalStaked * price * uAssetUsd
      : null

  return (
    <div className="vault-panel">
      <section className="vault-overview">
        <header className="vault-panel__head" data-pending={staking ? undefined : 'true'}>
          <h3 className="panel-title">{copy.vaultTitle.replace('{symbol}', verse.symbol)}</h3>
          {staking ? (
            <>
              <div className="vault-panel__head-vault" data-numeric>
                <CopyAddress locale={locale} value={staking.vaultAddress} />
              </div>
              <dl className="vault-panel__head-live" data-numeric>
                <dt>{copy.liveIn}</dt>
                <dd>{verse.governanceChainName}</dd>
              </dl>
            </>
          ) : (
            <dl className="vault-panel__head-live" data-numeric>
              <dt>{copy.deploysOn}</dt>
              <dd>{verse.governanceChainName}</dd>
            </dl>
          )}
        </header>
        {staking ? (
          <dl className="vault-panel__stats" data-numeric>
            <div>
              <dt>{copy.totalStaked}</dt>
              <dd>
                {totalStakedUsd != null ? (
                  <Tooltip>
                    <TooltipTrigger className="vault-panel__stat-trigger">
                      {formatMarketCap(staking.totalStaked)} <span className="ax-ticker">{verse.symbol}</span>
                    </TooltipTrigger>
                    <TooltipContent>
                      {copy.totalStakedUsd} ·{' '}
                      <span data-numeric>{`$${fmtUsd(totalStakedUsd, locale)}`}</span>
                    </TooltipContent>
                  </Tooltip>
                ) : (
                  <>
                    {formatMarketCap(staking.totalStaked)} <span className="ax-ticker">{verse.symbol}</span>
                  </>
                )}
              </dd>
            </div>
            <VaultRateStat
              locale={locale}
              ssrRate={staking.assetsPerShare}
              symbol={verse.symbol}
              shareSymbol={shareSymbol}
              verseId={verse.id}
              governanceChain={verse.governanceChain}
            />
            <VaultAprStat locale={locale} apr={staking.apr} />
          </dl>
        ) : null}
      </section>
      {staking ? (
        <>
          <VaultActions
            locale={locale}
            symbol={verse.symbol}
            shareSymbol={shareSymbol}
            assetsPerShare={staking.assetsPerShare}
            claimableTotal={staking.claimableTotal}
            myShares={staking.myShares}
            myMemecoin={myMemecoin}
            pendingRedeems={staking.pendingRedeems}
            delegatee={staking.delegatee}
            governanceChain={verse.governanceChain}
            governanceChainName={verse.governanceChainName}
            viewChain={verse.chainId}
            initialRedeemMode={initialView}
            uAssetSymbol={verse.raiseAsset ?? undefined}
          />
        </>
      ) : (
        <PendingDeployment
          label={copy.pendingDeploymentLabel}
          note={copy.pendingDeploymentNote}
        />
      )}
      <SourceRef value="docs/page-briefs/source-map.md#M10" />
    </div>
  )
}
