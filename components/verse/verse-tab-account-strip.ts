/**
 * Account-mismatch detection for tab panels. The wallet can switch to a different
 * address while the SSR payload still names the previous one (cookie refused on this
 * origin, refresh never lands). Account legs are never carried on the data objects
 * (wallet probes own them client-side), so the hazard is cache mixing: panels fetched
 * under the old scope would otherwise persist beside the new wallet's live probes.
 * VerseTabs folds this mismatch into its cache scope, dropping cached panels on switch;
 * probes then refill account slots for the current wallet.
 */

/** True when the connected wallet is provably not the account the payload was read for. */
export function isAccountMismatched(
  walletAddress: string | null | undefined,
  ssrAccount: string | null | undefined,
): boolean {
  if (!walletAddress || !ssrAccount) return false
  return walletAddress.toLowerCase() !== ssrAccount.toLowerCase()
}
