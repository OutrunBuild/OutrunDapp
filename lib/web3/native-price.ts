// Chainlink native/USD read for the in-app gas control.
// Client-side through the wallet provider (no RPC keys on the client path, §14); the
// feed address is a deployment-manifest fact (deployments/<env>/{chainId}.json -> nativeUsdFeed).
// Staleness is enforced here, not in the UI: a stale or non-positive round reads as
// "no price" and the USD line simply does not render.
import { parseAbi, type Hex, type PublicClient } from 'viem';

const aggregatorAbi = parseAbi([
  'function latestRoundData() view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)',
  'function decimals() view returns (uint8)',
]);

/** Chainlink testnet heartbeats vary; anything older than a day is not a price. */
export const MAX_PRICE_AGE_SEC = 24 * 60 * 60;
/** Reuse validated Chainlink USD reads within this window across callers. */
export const NATIVE_PRICE_TTL_MS = 30_000;

const decimalsCache = new Map<string, number>();
const priceCache = new Map<string, { value: number; expiresAt: number }>();
const inFlightReads = new Map<string, Promise<number | null>>();
let cacheGeneration = 0;

function feedCacheKey(client: PublicClient, feed: Hex): string {
  const chainId = client.chain?.id ?? 'unknown';
  return `${chainId}:${feed.toLowerCase()}`;
}

/** Clear module-level Chainlink price/decimals caches (test helper). */
export function resetNativePriceCacheForTest(): void {
  cacheGeneration += 1;
  decimalsCache.clear();
  priceCache.clear();
  inFlightReads.clear();
}

/** Pure validation/normalization half (unit-tested without a client). */
export function chainlinkAnswerToUsd(input: {
  answer: bigint;
  decimals: number;
  updatedAt: number;
  now: number;
}): number | null {
  const { answer, decimals, updatedAt, now } = input;
  if (answer <= 0n) return null;
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 18) return null;
  if (!Number.isFinite(updatedAt) || updatedAt <= 0 || now - updatedAt > MAX_PRICE_AGE_SEC)
    return null;
  const value = Number(answer) / 10 ** decimals;
  return Number.isFinite(value) && value > 0 ? value : null;
}

export async function readNativeUsdPrice(client: PublicClient, feed: Hex): Promise<number | null> {
  const key = feedCacheKey(client, feed);
  const cachedPrice = priceCache.get(key);
  if (cachedPrice != null) {
    if (Date.now() < cachedPrice.expiresAt) return cachedPrice.value;
    priceCache.delete(key);
  }
  const existing = inFlightReads.get(key);
  if (existing != null) return existing;

  const generation = cacheGeneration;
  const flightRef: { current: Promise<number | null> | null } = { current: null };
  const promise = (async (): Promise<number | null> => {
    try {
      const cachedDecimals = decimalsCache.get(key);
      const [round, decimals] = await Promise.all([
        client.readContract({ address: feed, abi: aggregatorAbi, functionName: 'latestRoundData' }),
        cachedDecimals !== undefined
          ? Promise.resolve(cachedDecimals)
          : client.readContract({ address: feed, abi: aggregatorAbi, functionName: 'decimals' }),
      ]);
      if (
        cachedDecimals === undefined &&
        generation === cacheGeneration &&
        Number.isInteger(decimals) &&
        decimals >= 0 &&
        decimals <= 18
      ) {
        decimalsCache.set(key, decimals);
      }
      const usd = chainlinkAnswerToUsd({
        answer: round[1],
        decimals,
        updatedAt: Number(round[3]),
        now: Math.floor(Date.now() / 1000),
      });
      if (usd != null && generation === cacheGeneration) {
        priceCache.set(key, { value: usd, expiresAt: Date.now() + NATIVE_PRICE_TTL_MS });
      }
      return usd;
    } catch {
      return null;
    } finally {
      if (inFlightReads.get(key) === flightRef.current) {
        inFlightReads.delete(key);
      }
    }
  })();
  flightRef.current = promise;
  inFlightReads.set(key, promise);
  return promise;
}
