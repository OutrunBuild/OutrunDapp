// Shared uAsset symbol → native Chainlink USD feed rule. Kept in lib/web3 (client-safe,
// no data reads) so the server adapter and browser portfolio scan price uAssets identically.

/** uAsset symbol → chain whose native Chainlink USD feed prices it. UUSD is PSM face-value
 *  par (1:1) and handled separately; UBNB has no feed in this chain set (no BSC testnet) so
 *  its USD row hides instead of borrowing another chain's feed. */
export const NATIVE_USD_FEED_CHAIN: Readonly<Record<string, number>> = { UETH: 11155111 };

/** The feed chain for `symbol`, or null when the symbol has no configured USD feed. */
export function uAssetUsdFeedChain(symbol: string | null): number | null {
  if (symbol == null || !Object.hasOwn(NATIVE_USD_FEED_CHAIN, symbol)) return null;
  return NATIVE_USD_FEED_CHAIN[symbol] ?? null;
}

/** Whether `symbol` structurally has a configured USD price feed. UBNB has no chain set
 *  feed (no BSC testnet), so its USD value is deterministically null rather than a transient
 *  RPC miss; list caches may treat that null as complete without fabricating a USD figure. */
export function hasConfiguredUsdFeed(symbol: string | null): boolean {
  return symbol === 'UUSD' || uAssetUsdFeedChain(symbol) != null;
}
