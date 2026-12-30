import type { AccountCenter } from '../global/use-account-center'

type ReferralAccountCenter = Pick<AccountCenter, 'source' | 'connected' | 'address'>

/** True when the account center carries a real connected wallet address. Shared by the live
 *  referral panel and the static gate so their predicates stay exact complements. */
export function isLiveReferralAccount(
  center: ReferralAccountCenter,
): center is ReferralAccountCenter & { source: 'real'; connected: true; address: string } {
  return center.source === 'real' && center.connected && Boolean(center.address)
}
