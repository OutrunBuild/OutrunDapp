import { formatUnits, isAddress } from 'viem';

import { getChainConfig } from '../../web3/chains.server';
import type { OutrunChainConfig } from '../../web3/chains';
import { LruMap } from '../lru-map';
import { createHttpGraphPort, type GraphPort } from './graph-port';
import { uAssetSymbolEntries } from '../uasset-symbol';

export type ReferralHistoryTx = {
  id: string;
  txId: string;
  chainId: number;
  chainName: string;
  friendAddress: string;
  rebate: { amount: number; symbol: string; usd: number | null };
  at: string;
};

export type ReferralHistoryFriend = {
  address: string;
  joinedAt: string;
  volumeUsd: number | null;
  earnedUsd: number | null;
};

export type ReferralSavedFee = {
  currency: string;
  symbol: string;
  amount: number;
};

export type ReferralHistoryPayload = {
  chainId: number;
  chainName: string;
  /** Exact count when <= 100 bindings exist; null when truncated beyond the 100-row cap. */
  friendsCount: number | null;
  transactions: ReferralHistoryTx[];
  friends: ReferralHistoryFriend[];
  /** Cumulative swap fees saved by this address as a referee via referral discounts, per currency. */
  savedFees: ReferralSavedFee[];
};

export type ReferralHistoryResult =
  | { status: 'ok'; data: ReferralHistoryPayload }
  | { status: 'invalid' }
  | { status: 'not-found' }
  | { status: 'unavailable' };

type RawBinding = {
  referee: string;
  boundAt: string;
  firstTradeAt: string | null;
};

type RawRebate = {
  id: string;
  referee: string | null;
  currency: string;
  amount: string;
  blockTimestamp: string;
  tx: string;
};

type RawDiscount = {
  currency: string;
  amount: string;
};

type ReferralHistoryQueryResult = {
  referralBindings: RawBinding[];
  referralRebates: RawRebate[];
  referralDiscounts?: RawDiscount[];
};

type CacheEntry = {
  data: ReferralHistoryPayload;
  at: number;
};

const MAX_BINDINGS_ROWS = 100;
const REFERRAL_HISTORY_CACHE_LIMIT = 256;
const REFERRAL_HISTORY_TTL_MS = 15_000;

const historyCache = new LruMap<string, CacheEntry>(REFERRAL_HISTORY_CACHE_LIMIT);
const inflight = new Map<string, Promise<ReferralHistoryResult>>();
let cacheEpoch = 0;

export function clearReferralHistoryCache(): void {
  cacheEpoch += 1;
  historyCache.clear();
  inflight.clear();
}

const REFERRAL_HISTORY_DOC = `
  query ReferralHistory($referrer: Bytes!) {
    referralBindings(
      where: { referrer: $referrer }
      orderBy: boundAt
      orderDirection: desc
      first: 101
    ) {
      referee
      boundAt
      firstTradeAt
    }
    referralRebates(
      where: { referrer: $referrer, kind: "accrued" }
      orderBy: blockTimestamp
      orderDirection: desc
      first: 100
    ) {
      id
      referee
      currency
      amount
      blockTimestamp
      tx
    }
    referralDiscounts(
      where: { referee: $referrer }
      orderBy: blockTimestamp
      orderDirection: desc
      first: 1000
    ) {
      currency
      amount
    }
    _meta {
      block {
        number
      }
      hasIndexingErrors
    }
  }
`;

async function fetchReferralHistory(
  chainId: number,
  normalizedAddress: string,
  config: OutrunChainConfig,
  endpoint: string,
  port: GraphPort,
): Promise<ReferralHistoryResult> {
  const currencyMap = new Map<string, string>();
  if (config.contracts.status === 'deployed') {
    for (const [symbol, address] of uAssetSymbolEntries(config.contracts.addresses)) {
      currencyMap.set(address, symbol);
    }
  }

  try {
    const res = await port.query<ReferralHistoryQueryResult>(endpoint, REFERRAL_HISTORY_DOC, {
      referrer: normalizedAddress,
    });

    const transactions: ReferralHistoryTx[] = res.data.referralRebates.map((row) => {
      const symbol = currencyMap.get(row.currency.toLowerCase()) ?? 'TOKEN';
      const amount = Number(formatUnits(BigInt(row.amount || '0'), 18));
      return {
        id: row.id,
        txId: row.tx,
        chainId,
        chainName: config.viemChain.name,
        friendAddress: row.referee ?? row.tx,
        rebate: { amount, symbol, usd: null },
        at: new Date(Number(row.blockTimestamp || '0') * 1000).toISOString(),
      };
    });

    const truncated = res.data.referralBindings.length > MAX_BINDINGS_ROWS;
    const bindingRows = truncated
      ? res.data.referralBindings.slice(0, MAX_BINDINGS_ROWS)
      : res.data.referralBindings;
    const friends: ReferralHistoryFriend[] = bindingRows.map((row) => ({
      address: row.referee,
      joinedAt: new Date(Number(row.firstTradeAt ?? row.boundAt ?? '0') * 1000).toISOString(),
      volumeUsd: null,
      earnedUsd: null,
    }));

    const savedByCurrency = new Map<string, bigint>();
    for (const row of res.data.referralDiscounts ?? []) {
      const key = row.currency.toLowerCase();
      // ReferralDiscount.amount is non-null BigInt! in the subgraph schema; an absent/blank
      // value is malformed data, never a zero fee — fail closed instead of dropping the row.
      if (typeof row.amount !== 'string' || row.amount.trim() === '') {
        throw new Error(`referralDiscounts row has invalid amount: ${String(row.amount)}`);
      }
      const amt = BigInt(row.amount);
      if (amt <= 0n) continue;
      savedByCurrency.set(key, (savedByCurrency.get(key) ?? 0n) + amt);
    }
    const savedFees: ReferralSavedFee[] = Array.from(savedByCurrency.entries())
      .map(([currency, total]) => ({
        currency,
        symbol: currencyMap.get(currency) ?? 'TOKEN',
        amount: Number(formatUnits(total, 18)),
      }))
      .sort((a, b) => a.symbol.localeCompare(b.symbol));

    return {
      status: 'ok',
      data: {
        chainId,
        chainName: config.viemChain.name,
        friendsCount: truncated ? null : friends.length,
        transactions,
        friends,
        savedFees,
      },
    };
  } catch {
    return { status: 'unavailable' };
  }
}

export async function loadReferralHistory(
  input: { address: string; chainId: number },
  port?: GraphPort,
): Promise<ReferralHistoryResult> {
  if (!isAddress(input.address) || !Number.isInteger(input.chainId)) {
    return { status: 'invalid' };
  }
  const resolved = getChainConfig(input.chainId);
  if (resolved.status !== 'ok') return { status: 'not-found' };
  const endpoint = resolved.config.subgraphEndpoint;
  if (!endpoint) return { status: 'not-found' };

  const normalizedAddress = input.address.toLowerCase();
  if (port !== undefined) {
    return fetchReferralHistory(input.chainId, normalizedAddress, resolved.config, endpoint, port);
  }

  const cacheKey = `${input.chainId}:${normalizedAddress}`;
  const cached = historyCache.get(cacheKey);
  if (cached !== undefined) {
    if (Date.now() - cached.at < REFERRAL_HISTORY_TTL_MS) {
      return { status: 'ok', data: cached.data };
    }
    historyCache.delete(cacheKey);
  }

  const pending = inflight.get(cacheKey);
  if (pending !== undefined) {
    return pending;
  }

  const epoch = cacheEpoch;
  const request = fetchReferralHistory(
    input.chainId,
    normalizedAddress,
    resolved.config,
    endpoint,
    createHttpGraphPort(),
  )
    .then((result) => {
      if (result.status === 'ok' && epoch === cacheEpoch) {
        historyCache.set(cacheKey, { data: result.data, at: Date.now() });
      }
      return result;
    })
    .finally(() => {
      if (inflight.get(cacheKey) === request) {
        inflight.delete(cacheKey);
      }
    });

  inflight.set(cacheKey, request);
  return request;
}
