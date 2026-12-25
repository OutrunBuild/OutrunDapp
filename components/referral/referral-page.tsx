import { getReferral, getDisplayAccount, type Locale } from '@/lib/data/site-data'

import { OutrunShell } from '../global/app-shell'
import { TokenIconMark } from '../global/token-icons'
import { getCopy } from '../global/copy'
import { ConnectWalletCta } from '../global/connect-wallet-cta'
import { formatAmount } from '../global/signal-ui'
import { UserDataGate } from '../global/user-data-gate'

import { Button } from '@/components/ui/button'
import { formatBpsPercent, REFERRAL_TIERS } from '@/lib/web3/referral-math'

import { ReferralAccountPanel } from './referral-account-panel'
import { FriendsPanel, TransactionsPanel } from './referral-history-panels'
import { ReferralHistory } from './referral-history-tabs'
import { ReferralLinkPanel } from './referral-link-panel'
import { ReferralStaticGate } from './referral-static-gate'

export { FriendsPanel, TransactionsPanel }

/**
 * /referral: stats cluster → link → how it works → pending → tabs history, following industry
 * referral-page conventions — (1) stats cluster (Earned/Pending/Friends/Rate) as one group
 * in the first screen, each cell gated on its own read (an unwired slot renders no cell);
 * (2) the link up front and prominent
 * (control-height well + right-end embedded copy button); (3) the three-step explanation right after the
 * link; (4) dual-tab history as the ending. Card rhythm: five cards
 * each independent, no grouping, always space-6 between cards. Mechanism = the
 * Memeverse hook swap rebate; the referral relationship is bound when the
 * referee registers (application layer); friend details and the shortcode
 * have no on-chain source (null slots). No-user-participation state: when disconnected, the stats
 * cluster / invite link / pending / history hide entirely (UserDataGate, cards without data
 * do not show); the mechanism intro (how it works + split bar) stays always visible; when
 * disconnected, a yellow connect-wallet CTA appears below the mechanism card
 * (ax-ghost-cta skin, centered).
 */
export async function ReferralPage({ locale, host }: { locale: Locale; host: string | null }) {
  const copy = getCopy(locale).referral
  const referral = await getReferral()
  if (!referral) return null
  // History tabs render only when at least one side has data; a lone dataset still shows both
  // tabs (the empty side keeps its title-only empty state)
  const hasHistory = referral.transactions.length > 0 || referral.friends.length > 0
  const now = Date.now()
  const displayAccount = await getDisplayAccount()

  // Link URL: fixed at SSR from the host header (no hydration flicker); /ref/<shortcode> is
  // locale-independent, shared by both languages. There is no code source on-chain (null) →
  // the link panel renders nothing (never an empty-code /ref/ link)
  const origin = host
    ? host.startsWith('localhost') || host.startsWith('127.')
      ? `http://${host}`
      : `https://${host}`
    : ''
  const linkUrl =
    referral.referralCode != null ? `${origin}/ref/${referral.referralCode}` : null

  // Split bar: LP 65 fixed; rebate + optional friend discount are carved out of the protocol's
  // 35%. Rate unread (null) → only the fixed LP segment stays, never a fabricated 0% split.
  const lpShare = 65
  const discountShare =
    referral.ratePercent != null && referral.discountPercent != null && referral.discountPercent > 0
      ? referral.discountPercent
      : 0
  const splitShares =
    referral.ratePercent != null
      ? {
          you: referral.ratePercent,
          friend: discountShare,
          protocol: 35 - referral.ratePercent - discountShare,
        }
      : null
  const splitAria = splitShares
    ? splitShares.friend > 0
      ? `${copy.split.lp} ${lpShare}% · ${copy.split.protocol} ${splitShares.protocol}% · ${copy.split.you} ${splitShares.you}% · ${copy.split.friend} ${splitShares.friend}%`
      : `${copy.split.lp} ${lpShare}% · ${copy.split.protocol} ${splitShares.protocol}% · ${copy.split.you} ${splitShares.you}%`
    : `${copy.split.lp} ${lpShare}%`
  // The rate-bearing step claim can't render without the rate; the rest of the intro stays
  const steps = splitShares
    ? copy.steps
    : copy.steps.filter((step) => !step.title.includes('{rate}'))
  // Unread per-referrer values arrive as null (never 0): a cell with an unknown value renders
  // no slot, and with every cell unknown the cluster drops too — an empty grid would keep the
  // panel frame with nothing inside
  const hasStats = [
    referral.totalEarnedUsd,
    referral.pendingUsd,
    referral.friendsCount,
    referral.ratePercent,
  ].some((value) => value != null)
  const tierActiveLabels = [copy.tiersActiveT1, copy.tiersActiveT2, copy.tiersActiveT3] as const
  const activityThresholds = referral.activityThresholds ?? []

  return (
    <OutrunShell locale={locale} current="referral" accountAddress={displayAccount.address}>
      <header className="page-intro">
        <div>
          <h1 className="ax-fault-title">
            {copy.title}
            <span className="ax-fault-title__chroma" data-dup={copy.title} aria-hidden="true" />
            <span className="ax-fault-title__rip" data-dup={copy.title} aria-hidden="true" />
          </h1>
          <p>{copy.sub}</p>
        </div>
      </header>

      {/* Live per-chain tier, split configurator, and claimable rebates for connected wallets */}
      <UserDataGate>
        <ReferralAccountPanel locale={locale} />
      </UserDataGate>

      {/* Stats cluster (industry consensus: key metrics grouped in the first screen); hidden
          when there is no user participation, and each cell drops when its read is unknown */}
      <UserDataGate>
        <ReferralStaticGate>
        {hasStats ? (
        <section className="pf-panel ref-stats" aria-label={copy.statsLabel}>
          <div className="pf-panel__body ref-stats__grid" data-numeric>
            {referral.totalEarnedUsd != null ? (
              <div>
                <span className="ref-stats__label">{copy.stats.earned}</span>
                <strong className="ref-stats__value">
                  <span className="ref-stats__approx">≈ </span>${formatAmount(referral.totalEarnedUsd, locale)}
                </strong>
              </div>
            ) : null}
            {referral.pendingUsd != null ? (
              <div>
                <span className="ref-stats__label">{copy.stats.pending}</span>
                <strong className="ref-stats__value">
                  <span className="ref-stats__approx">≈ </span>${formatAmount(referral.pendingUsd, locale)}
                </strong>
              </div>
            ) : null}
            {referral.friendsCount != null ? (
              <div>
                <span className="ref-stats__label">{copy.stats.friends}</span>
                <strong className="ref-stats__value">{referral.friendsCount}</strong>
              </div>
            ) : null}
            {referral.ratePercent != null ? (
              <div>
                <span className="ref-stats__label">{copy.stats.rate}</span>
                <strong className="ref-stats__value">{referral.ratePercent}%</strong>
              </div>
            ) : null}
          </div>
        </section>
        ) : null}
        </ReferralStaticGate>
      </UserDataGate>

      {/* Link → how it works → pending (each card keeps the page's space-6 rhythm); the link =
          the user's own shortcode, hidden along with the data cards */}
      <UserDataGate>
        <ReferralStaticGate>
        {linkUrl != null ? <ReferralLinkPanel locale={locale} url={linkUrl} /> : null}
        </ReferralStaticGate>
      </UserDataGate>

      {/* How it works: right after the link, understand the mechanism before
          seeing pending */}
      <section className="pf-panel ref-how" aria-labelledby="ref-how-title">
        <header className="pf-panel__bar">
          <h2 className="ref-nameplate" id="ref-how-title">
            {copy.howTitle}
          </h2>
        </header>
        <div className="pf-panel__body">
          <ol className="ref-how__steps">
            {steps.map((step, index) => (
              <li key={step.title}>
                <span className="ref-how__index" aria-hidden="true">
                  {String(index + 1).padStart(2, '0')}
                </span>
                <div>
                  <h3>{step.title.replaceAll('{rate}', `${referral.ratePercent}%`)}</h3>
                  <p>{step.desc.replaceAll('{rate}', `${referral.ratePercent}%`)}</p>
                </div>
              </li>
            ))}
          </ol>
          <div className="ref-split">
            <span className="ref-split__label">{copy.splitLabel}</span>
            <div className="ref-split__bar" role="img" aria-label={splitAria}>
              <span className="ref-split__seg ref-split__seg--lp" style={{ flexGrow: lpShare }} />
              {splitShares ? (
                <>
                  <span
                    className="ref-split__seg ref-split__seg--protocol"
                    style={{ flexGrow: splitShares.protocol }}
                  />
                  <span
                    className="ref-split__seg ref-split__seg--you"
                    style={{ flexGrow: splitShares.you }}
                  />
                  {splitShares.friend > 0 ? (
                    <span
                      className="ref-split__seg ref-split__seg--friend"
                      style={{ flexGrow: splitShares.friend }}
                    />
                  ) : null}
                </>
              ) : (
                // Blank filler keeps the LP segment at its honest share (a lone flexGrow
                // segment would stretch to the full bar)
                <span aria-hidden="true" style={{ flexGrow: 100 - lpShare }} />
              )}
            </div>
            <p className="ref-split__legend">
              <span>
                <i className="ref-split__dot ref-split__dot--lp" aria-hidden="true" />
                {copy.split.lp} <span data-numeric>{lpShare}%</span>
              </span>
              {splitShares ? (
                <span>
                  <i className="ref-split__dot ref-split__dot--protocol" aria-hidden="true" />
                  {copy.split.protocol} <span data-numeric>{splitShares.protocol}%</span>
                </span>
              ) : null}
              {splitShares ? (
                <span>
                  <i className="ref-split__dot ref-split__dot--you" aria-hidden="true" />
                  {copy.split.you} <span data-numeric>{splitShares.you}%</span>
                </span>
              ) : null}
              {splitShares && splitShares.friend > 0 ? (
                <span>
                  <i className="ref-split__dot ref-split__dot--friend" aria-hidden="true" />
                  {copy.split.friend} <span data-numeric>{splitShares.friend}%</span>
                </span>
              ) : null}
            </p>
          </div>
          <div className="ref-tiers">
            <span className="ref-split__label">{copy.tiersTitle}</span>
            <div className="pf-table-wrap">
              <table className="pf-table ref-tiers__table">
                <caption className="sr-only">{copy.tiersTitle}</caption>
                <thead>
                  <tr>
                    <th scope="col">{copy.tiersColTier}</th>
                    <th scope="col" data-numeric>
                      {copy.tiersColActive}
                    </th>
                    <th scope="col" data-numeric>{copy.tiersColTotal}</th>
                    <th scope="col" data-numeric>{copy.tiersColRebate}</th>
                    <th scope="col" data-numeric>{copy.tiersColDiscount}</th>
                    <th scope="col" data-numeric>{copy.tiersColTreasury}</th>
                  </tr>
                </thead>
                <tbody>
                  {REFERRAL_TIERS.map((tier, idx) => (
                    <tr key={tier.tier}>
                      <th scope="row" className="ref-tx__mono">
                        {copy.tierLabel.replace('{n}', String(tier.tier))}
                      </th>
                      <td data-numeric>{tierActiveLabels[idx]}</td>
                      <td data-numeric>{formatBpsPercent(tier.carveBps)}</td>
                      <td data-numeric>
                        {`${formatBpsPercent(tier.minRebateBps)}–${formatBpsPercent(tier.carveBps - tier.discountFloorBps)}`}
                      </td>
                      <td data-numeric>
                        {`${formatBpsPercent(tier.discountFloorBps)}–${formatBpsPercent(tier.maxDiscountBps)}`}
                      </td>
                      <td data-numeric className="ref-dim">
                        {formatBpsPercent(tier.treasuryBps)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <ul className="pf-mrows ref-tiers__mrows">
              {REFERRAL_TIERS.map((tier, idx) => (
                <li key={tier.tier} className="pf-mrow">
                  <div className="pf-mrow__head">
                    <span className="pf-mrow__id">
                      <strong className="ref-tx__mono">
                        {copy.tierLabel.replace('{n}', String(tier.tier))}
                      </strong>
                    </span>
                    <span className="ref-tiers__mhead-total">
                      <span className="ref-mrow__when">{copy.tiersColTotal}</span>
                      <strong className="ref-mrow__gain ref-mrow__gain--mono" data-numeric>
                        {formatBpsPercent(tier.carveBps)}
                      </strong>
                    </span>
                  </div>
                  <dl className="pf-mrow__facts">
                    <div>
                      <dt>{copy.tiersColActive}</dt>
                      <dd data-numeric>{tierActiveLabels[idx]}</dd>
                    </div>
                    <div>
                      <dt>{copy.tiersColRebate}</dt>
                      <dd data-numeric>
                        {`${formatBpsPercent(tier.minRebateBps)}–${formatBpsPercent(tier.carveBps - tier.discountFloorBps)}`}
                      </dd>
                    </div>
                    <div>
                      <dt>{copy.tiersColDiscount}</dt>
                      <dd data-numeric>
                        {`${formatBpsPercent(tier.discountFloorBps)}–${formatBpsPercent(tier.maxDiscountBps)}`}
                      </dd>
                    </div>
                    <div>
                      <dt>{copy.tiersColTreasury}</dt>
                      <dd className="ref-dim" data-numeric>
                        {formatBpsPercent(tier.treasuryBps)}
                      </dd>
                    </div>
                  </dl>
                </li>
              ))}
            </ul>
            <p className="ref-tiers__note">{copy.tiersWindowNote}</p>
            {activityThresholds.length > 0 ? (
              <p className="ref-tiers__thresholds" data-numeric>
                <span>{copy.tiersThresholdLabel}: </span>
                {activityThresholds
                  .map((item) => `${formatAmount(item.threshold, locale)} ${item.symbol}`)
                  .join(' · ')}
              </p>
            ) : null}
          </div>
        </div>
      </section>

      {/* When there is no user participation, the connect CTA sits below the mechanism card
          (yields back to the data cards once connected) */}
      <ConnectWalletCta locale={locale} className="connect-cta--ref" />

      {/* Pending (hidden along with the stats cluster when there is no user participation;
          not rendered at all when nothing is pending) */}
      <UserDataGate>
        <ReferralStaticGate>
        {referral.pending.length > 0 ? (
        <section className="pf-panel ref-pending" aria-labelledby="ref-pending-title">
          <header className="pf-panel__bar">
            <h2 className="ref-nameplate" id="ref-pending-title">
              {copy.pendingTitle}
            </h2>
          </header>
          <div className="pf-panel__body">
            {referral.pending.map((row) => (
              <div className="pf-claim-row" key={`${row.chainId}-${row.symbol}`}>
                <TokenIconMark symbol={row.symbol} size={28} aria-hidden="true" />
                <div className="pf-claim-row__id">
                  <strong>{row.symbol}</strong>
                  <span>{row.chainName}</span>
                </div>
                <div className="pf-claim-row__amount">
                  <strong data-numeric>
                    {formatAmount(row.amount, locale)} {row.symbol}
                  </strong>
                  {row.usd != null ? (
                    <span data-numeric>≈ ${formatAmount(row.usd, locale)}</span>
                  ) : null}
                </div>
                <div className="pf-claim-row__actions">
                  {/* The prototype does not fake settlement: the claimRebate hook is per-currency
                      pull, no session builder wired — Claim stays permanently disabled */}
                  <Button variant="outline" disabled>
                    {copy.claim}
                  </Button>
                </div>
              </div>
            ))}
          </div>
        </section>
        ) : null}
        </ReferralStaticGate>
      </UserDataGate>

      <UserDataGate>
        <ReferralStaticGate>
        {hasHistory ? (
        <ReferralHistory locale={locale} friendsCount={referral.friendsCount}>
          {{
            transactions: <TransactionsPanel locale={locale} referral={referral} now={now} />,
            friends: <FriendsPanel locale={locale} referral={referral} />,
          }}
        </ReferralHistory>
        ) : null}
        </ReferralStaticGate>
      </UserDataGate>
    </OutrunShell>
  )
}
