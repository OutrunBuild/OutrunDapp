'use client'

import type { Locale, Referral } from '@/lib/data/site-data'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

import { ChainLogoMark } from '../global/chain-icons'
import { getCopy } from '../global/copy'
import { formatAmount, formatDay, formatHex } from '../global/signal-ui'
import { TokenIconMark } from '../global/token-icons'
import { RelativeTime } from './relative-time'

export function TransactionsPanel({
  locale,
  referral,
  now,
}: {
  locale: Locale
  referral: Pick<Referral, 'transactions'>
  now: number
}) {
  const copy = getCopy(locale).referral
  if (referral.transactions.length === 0) {
    return (
      <div className="empty-state">
        <h3>{copy.tx.empty}</h3>
      </div>
    )
  }
  return (
    <>
      <div className="pf-table-wrap">
        <table className="pf-table ref-tx">
          <caption className="sr-only">{copy.tabTransactions}</caption>
          <colgroup>
            <col className="ref-tx__col-transaction" />
            <col className="ref-tx__col-commission" />
            <col className="ref-tx__col-network" />
            <col className="ref-tx__col-referred" />
            <col className="ref-tx__col-time" />
          </colgroup>
          <thead>
            <tr>
              <th scope="col">{copy.tx.transaction}</th>
              <th scope="col" className="ref-tx__commission">
                {copy.tx.commission}
              </th>
              <th scope="col" className="ref-tx__net">
                {copy.tx.network}
              </th>
              <th scope="col">{copy.tx.referred}</th>
              <th scope="col" data-numeric>
                {copy.tx.time}
              </th>
            </tr>
          </thead>
          <tbody>
            {referral.transactions.map((tx, index) => (
              <tr key={tx.id ?? `${tx.txId}-${index}`}>
                <th scope="row" className="ref-tx__mono">
                  {formatHex(tx.txId)}
                </th>
                <td className="ref-tx__commission">
                  <span className="ref-tx__rebate">
                    <span data-numeric>{formatAmount(tx.rebate.amount, locale)}</span>
                    <Tooltip>
                      <TooltipTrigger
                        aria-label={tx.rebate.symbol}
                        className="ref-tx__icon-trigger"
                      >
                        <TokenIconMark symbol={tx.rebate.symbol} size={16} aria-hidden="true" />
                      </TooltipTrigger>
                      <TooltipContent>{tx.rebate.symbol}</TooltipContent>
                    </Tooltip>
                  </span>
                </td>
                <td className="ref-tx__net">
                  <Tooltip>
                    <TooltipTrigger aria-label={tx.chainName} className="ref-tx__icon-trigger">
                      <ChainLogoMark chainId={tx.chainId} size={16} />
                    </TooltipTrigger>
                    <TooltipContent>{tx.chainName}</TooltipContent>
                  </Tooltip>
                </td>
                <td className="ref-tx__mono">{formatHex(tx.friendAddress)}</td>
                <td data-numeric>
                  <RelativeTime at={tx.at} locale={locale} now={now} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ul className="pf-mrows">
        {referral.transactions.map((tx, index) => (
          <li key={tx.id ?? `${tx.txId}-${index}`} className="pf-mrow">
            <div className="pf-mrow__head">
              <strong className="ref-mrow__gain" data-numeric>
                {formatAmount(tx.rebate.amount, locale)}
                <TokenIconMark symbol={tx.rebate.symbol} size={16} aria-hidden="true" />
              </strong>
              <span className="ref-mrow__when" data-numeric>
                <RelativeTime at={tx.at} locale={locale} now={now} />
              </span>
            </div>
            <dl className="pf-mrow__facts">
              <div>
                <dt>{copy.tx.referred}</dt>
                <dd className="ref-tx__mono" data-numeric>
                  {formatHex(tx.friendAddress)}
                </dd>
              </div>
              <div>
                <dt>{copy.tx.network}</dt>
                <dd className="ref-mrow__chain">
                  <ChainLogoMark chainId={tx.chainId} size={16} aria-hidden="true" />
                  {tx.chainName}
                </dd>
              </div>
              <div className="ref-mrow__tx">
                <dt>{copy.tx.transaction}</dt>
                <dd className="ref-tx__mono" data-numeric>
                  {formatHex(tx.txId)}
                </dd>
              </div>
            </dl>
          </li>
        ))}
      </ul>
    </>
  )
}

export function FriendsPanel({
  locale,
  referral,
}: {
  locale: Locale
  referral: Pick<Referral, 'friends'>
}) {
  const copy = getCopy(locale).referral
  if (referral.friends.length === 0) {
    return (
      <div className="empty-state">
        <h3>{copy.friendsTable.empty}</h3>
        <p>{copy.friendsTable.emptyBody}</p>
      </div>
    )
  }
  return (
    <>
      <div className="pf-table-wrap">
        <table className="pf-table ref-friends">
          <caption className="sr-only">{copy.tabFriends}</caption>
          <colgroup>
            <col className="ref-friends__col-address" />
            <col className="ref-friends__col-joined" />
            <col className="ref-friends__col-volume" />
            <col />
          </colgroup>
          <thead>
            <tr>
              <th scope="col">{copy.friendsTable.address}</th>
              <th scope="col" className="ref-dim">
                {copy.friendsTable.joined}
              </th>
              <th scope="col" className="ref-dim">
                {copy.friendsTable.volume}
              </th>
              <th scope="col" data-numeric>
                {copy.friendsTable.earned}
              </th>
            </tr>
          </thead>
          <tbody>
            {referral.friends.map((friend) => (
              <tr key={friend.address}>
                <th scope="row" className="ref-tx__mono">
                  {formatHex(friend.address)}
                </th>
                <td className="ref-dim">{formatDay(friend.joinedAt, locale)}</td>
                <td className="ref-dim">
                  {friend.volumeUsd == null ? '—' : `$${formatAmount(friend.volumeUsd, locale)}`}
                </td>
                <td data-numeric>
                  {friend.earnedUsd == null ? '—' : `$${formatAmount(friend.earnedUsd, locale)}`}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ul className="pf-mrows">
        {referral.friends.map((friend) => (
          <li key={friend.address} className="pf-mrow">
            <div className="pf-mrow__head">
              <span className="pf-mrow__id">
                <strong className="ref-tx__mono" data-numeric>
                  {formatHex(friend.address)}
                </strong>
              </span>
              <strong className="ref-mrow__gain ref-mrow__gain--mono" data-numeric>
                {friend.earnedUsd == null ? '—' : `$${formatAmount(friend.earnedUsd, locale)}`}
              </strong>
            </div>
            <dl className="pf-mrow__facts">
              <div>
                <dt>{copy.friendsTable.joined}</dt>
                <dd className="ref-dim" data-numeric>
                  {formatDay(friend.joinedAt, locale)}
                </dd>
              </div>
              <div>
                <dt>{copy.friendsTable.volume}</dt>
                <dd className="ref-dim" data-numeric>
                  {friend.volumeUsd == null ? '—' : `$${formatAmount(friend.volumeUsd, locale)}`}
                </dd>
              </div>
            </dl>
          </li>
        ))}
      </ul>
    </>
  )
}
