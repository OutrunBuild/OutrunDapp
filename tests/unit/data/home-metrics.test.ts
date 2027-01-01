// Home-page base numbers (spec §3.4): TVL is the protocol-absorbed value = Σ over chains and
// uAssets of totalSupply × that asset's current USD price. Genesis/preorder funds and pool
// uAssets already live inside totalSupply, so participation totals are never added on top.
// Economies are deduped by verse id across chains; participants stay the sum of each chain's
// own distinct count over the chains that answered (null only when none did). A non-zero leg
// without a USD sample collapses TVL to null — never a partial sum (domain.ts:82-84).
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { deleteSeed, readSeed } from '../../../lib/data/persisted-swr';
import {
  clearHomeMetricsCache,
  CONFIG_SEED_NS,
  getHomeMetrics,
  tvlUsdFromUAssetSupplies,
} from '../../../lib/data/onchain-source';

const graphMock = vi.hoisted(() => ({
  getHomeMetrics: vi.fn(),
  getDeployedVerseIds: vi.fn(),
}));
vi.mock('@/lib/data/graph/graph-repository', () => ({
  getGraphRepository: () => graphMock,
}));

const metricsMock = vi.hoisted(() => ({ getMetricTotals: vi.fn() }));
vi.mock('@/lib/data/metrics-repository', () => metricsMock);

const rpcMock = vi.hoisted(() => ({ getTokenStats: vi.fn() }));
vi.mock('@/lib/data/repository', () => ({ getOnchainRepository: () => rpcMock }));

const publicClientMock = vi.hoisted(() => ({ getPublicClient: vi.fn(() => ({})) }));
vi.mock('@/lib/web3/public-client', () => publicClientMock);

const priceMock = vi.hoisted(() => ({ readNativeUsdPrice: vi.fn(async () => 3000) }));
vi.mock('@/lib/web3/native-price', () => priceMock);

const E = 10n ** 18n;
// Follow deployments/testnet/421614.json so fixtures never drift from the deployed addresses.
const UASSET = (() => {
  const contracts = JSON.parse(
    readFileSync(new URL('../../../deployments/testnet/421614.json', import.meta.url), 'utf8'),
  ).contracts as Record<string, string>;
  return {
    UETH: contracts['UAsset.UETH'],
    UUSD: contracts['UAsset.UUSD'],
    UBNB: contracts['UAsset.UBNB'],
  } as const;
})();
type UAssetSymbol = keyof typeof UASSET;

const ok = <T>(data: T) => ({ status: 'ok' as const, data });
const unavailable = {
  status: 'unavailable' as const,
  reason: 'rpc-error' as const,
  detail: 'test',
};

/** Every deployment table carries UETH/UUSD/UBNB on all three testnets, so the supply read
 *  always covers the full trio; tests choose the per-chain amounts. */
function tokenStats(supplies: Partial<Record<UAssetSymbol, bigint>>, decimals = 18) {
  return ok(
    new Map(
      (Object.keys(UASSET) as UAssetSymbol[]).map((symbol) => [
        UASSET[symbol].toLowerCase(),
        { decimals, totalSupply: supplies[symbol] ?? 0n },
      ]),
    ),
  );
}

beforeEach(() => {
  for (const key of [
    'ALCHEMY_KEY_ETHEREUM_SEPOLIA',
    'INFURA_KEY_ETHEREUM_SEPOLIA',
    'ALCHEMY_KEY_ARB_SEPOLIA',
    'INFURA_KEY_ARB_SEPOLIA',
    'ALCHEMY_KEY_BASE_SEPOLIA',
    'INFURA_KEY_BASE_SEPOLIA',
  ]) {
    vi.stubEnv(key, 'test');
  }
  graphMock.getHomeMetrics.mockReset().mockImplementation((chainId: number) =>
    Promise.resolve(
      ok({
        verseCount: 1,
        deployedVerseCount: 1,
        participantCount: chainId === 11155111 ? 5 : chainId === 421614 ? 7 : 3,
        participationTotal: 0n,
      }),
    ),
  );
  graphMock.getDeployedVerseIds
    .mockReset()
    .mockImplementation(() => Promise.resolve(ok({ verseIds: ['42'], complete: true })));
  rpcMock.getTokenStats.mockReset().mockImplementation((chainId: number) =>
    Promise.resolve(
      tokenStats({
        UUSD: chainId === 11155111 ? 100n * E : chainId === 421614 ? 50n * E : 0n,
      }),
    ),
  );
  priceMock.readNativeUsdPrice.mockClear();
  metricsMock.getMetricTotals.mockReset().mockResolvedValue(null);
  // A price sample written by a dev server (real price) must not leak into the test's sample.
  deleteSeed(CONFIG_SEED_NS, 'asset-usd-UETH');
  // Supply reads carry a 30 s config-tier cache; each test starts from a cold cache.
  clearHomeMetricsCache();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe('getHomeMetrics', () => {
  it('counts a verse deployed on three chains as one economy', async () => {
    const metrics = await getHomeMetrics();
    expect(metrics.deployedVerseCount).toBe(1);
    expect(graphMock.getDeployedVerseIds).toHaveBeenCalledTimes(3);
  });

  it('a cleared in-flight supply settle does not rewrite the seed', async () => {
    let release: (value: unknown) => void = () => {};
    const gate = new Promise<unknown>((resolve) => {
      release = resolve;
    });
    rpcMock.getTokenStats.mockReturnValueOnce(gate);

    const pending = getHomeMetrics();
    await vi.waitFor(() => expect(rpcMock.getTokenStats).toHaveBeenCalled());
    clearHomeMetricsCache();
    release(tokenStats({ UUSD: 100n * E }));
    await pending;

    // home-uasset-supplies is persistable; only the cachedConfig detach guard keeps this
    // pre-invalidation settle off the disk.
    expect(readSeed(CONFIG_SEED_NS, 'home-uasset-supplies')).toBeNull();
  });

  it('returns last-good immediately after a rejected supply refresh', async () => {
    vi.useFakeTimers();
    const base = Date.now();
    await getHomeMetrics(); // warm home-uasset-supplies at base

    vi.setSystemTime(base + 31_000); // past the 30s TTL, inside the 60s stale window
    rpcMock.getTokenStats.mockRejectedValueOnce(new Error('down'));
    await getHomeMetrics(); // stale value returns; the background refresh rejects
    await Promise.resolve();
    await Promise.resolve();

    // A hanging refresh after the rejection must not add the 2s wait: the recent failure
    // makes the gate return last-good immediately (graph-tier failedRecently parity).
    rpcMock.getTokenStats.mockReturnValueOnce(new Promise(() => {}));
    const metrics = await getHomeMetrics();
    expect(metrics).not.toBeNull();
  });

  it('dedupes economies by verse id, not by chain row', async () => {
    graphMock.getDeployedVerseIds.mockImplementation((chainId: number) =>
      Promise.resolve(
        ok({
          verseIds:
            chainId === 11155111 ? ['1', '2'] : chainId === 421614 ? ['2', '3'] : ['3', '4'],
          complete: true,
        }),
      ),
    );
    const metrics = await getHomeMetrics();
    expect(metrics.deployedVerseCount).toBe(4);
  });

  it('prices each uAsset separately and sums each chain supply', async () => {
    rpcMock.getTokenStats.mockImplementation((chainId: number) =>
      Promise.resolve(
        tokenStats({
          UUSD: chainId === 11155111 ? 100n * E : chainId === 421614 ? 50n * E : 0n,
          UETH: chainId === 11155111 ? 2n * E : chainId === 421614 ? 1n * E : 0n,
        }),
      ),
    );
    const metrics = await getHomeMetrics();
    // UUSD: (100 + 50) × $1; UETH: (2 + 1) × $3000. UBNB carries zero supply, so its missing
    // sample cannot affect the value.
    expect(metrics.tvlUsd).toBe(150 + 9000);
  });

  it('keeps participants as the sum of per-chain distinct counts', async () => {
    const metrics = await getHomeMetrics();
    expect(metrics.participantCount).toBe(5 + 7 + 3);
  });

  it('does not add participation totals (genesis funds) on top of uAsset supply', async () => {
    graphMock.getHomeMetrics.mockImplementation(() =>
      Promise.resolve(
        ok({
          verseCount: 1,
          deployedVerseCount: 1,
          participantCount: 0,
          participationTotal: 5000n * E,
        }),
      ),
    );
    rpcMock.getTokenStats.mockImplementation((chainId: number) =>
      Promise.resolve(tokenStats({ UUSD: chainId === 11155111 ? 100n * E : 0n })),
    );
    const metrics = await getHomeMetrics();
    expect(metrics.tvlUsd).toBe(100);
  });

  it('returns null rather than approximating an unpriced uAsset leg', async () => {
    rpcMock.getTokenStats.mockImplementation(() =>
      Promise.resolve(tokenStats({ UUSD: 100n * E, UBNB: 10n * E })),
    );
    const metrics = await getHomeMetrics();
    // UBNB has no USD feed on these testnets; borrowing UETH's quote would be a fabricated
    // value (100 + 10 × 3000 = 30100), and the priced UUSD leg alone (100) is a partial sum.
    expect(metrics.tvlUsd).toBeNull();
    expect(metrics.tvlUsd).not.toBe(30_100);
  });

  it('returns null when any chain supply read fails (never a partial sum)', async () => {
    rpcMock.getTokenStats.mockImplementation((chainId: number) =>
      Promise.resolve(chainId === 421614 ? unavailable : tokenStats({ UUSD: 100n * E })),
    );
    const metrics = await getHomeMetrics();
    expect(metrics.tvlUsd).toBeNull();
  });

  it('returns null for the economy count when a chain read is missing or truncated', async () => {
    graphMock.getDeployedVerseIds.mockImplementation((chainId: number) =>
      Promise.resolve(chainId === 84532 ? unavailable : ok({ verseIds: ['42'], complete: true })),
    );
    expect((await getHomeMetrics()).deployedVerseCount).toBeNull();

    graphMock.getDeployedVerseIds.mockImplementation(() =>
      Promise.resolve(ok({ verseIds: ['42'], complete: false })),
    );
    expect((await getHomeMetrics()).deployedVerseCount).toBeNull();
  });

  it('uses the derived-index total for economies instead of the Graph 1000-row window', async () => {
    metricsMock.getMetricTotals.mockResolvedValue({ deployedVerseCount: 5000 });
    const metrics = await getHomeMetrics();
    expect(metrics.deployedVerseCount).toBe(5000);
    expect(graphMock.getDeployedVerseIds).not.toHaveBeenCalled();
  });

  it('falls back to the Graph count when the derived index is unavailable', async () => {
    metricsMock.getMetricTotals.mockRejectedValue(new Error('database down'));
    const metrics = await getHomeMetrics();
    expect(metrics.deployedVerseCount).toBe(1);
    expect(graphMock.getDeployedVerseIds).toHaveBeenCalledTimes(3);
  });

  it('sums participants over the chains that answered when a chain stats read fails', async () => {
    graphMock.getHomeMetrics.mockImplementation((chainId: number) =>
      Promise.resolve(
        chainId === 421614
          ? unavailable
          : ok({
              verseCount: 1,
              deployedVerseCount: 1,
              participantCount: chainId === 11155111 ? 5 : 3,
              participationTotal: 0n,
            }),
      ),
    );
    expect((await getHomeMetrics()).participantCount).toBe(5 + 3);
  });

  it('returns null for participants when every chain stats read fails', async () => {
    graphMock.getHomeMetrics.mockImplementation(() => Promise.resolve(unavailable));
    expect((await getHomeMetrics()).participantCount).toBeNull();
  });

  it('keeps a readable zero participants count as 0, not null', async () => {
    graphMock.getHomeMetrics.mockImplementation(() =>
      Promise.resolve(
        ok({ verseCount: 0, deployedVerseCount: 0, participantCount: 0, participationTotal: 0n }),
      ),
    );
    expect((await getHomeMetrics()).participantCount).toBe(0);
  });

  it('caches the per-chain uAsset supply reads', async () => {
    await getHomeMetrics();
    await getHomeMetrics();
    expect(rpcMock.getTokenStats).toHaveBeenCalledTimes(3);
  });
});

describe('tvlUsdFromUAssetSupplies', () => {
  const priceOf = (symbol: string) => ({ UUSD: 1, UETH: 3000 })[symbol] ?? null;

  it('prices each asset separately after summing its supply exactly', () => {
    expect(
      tvlUsdFromUAssetSupplies(
        [
          { symbol: 'UUSD', decimals: 18, totalSupply: 100n * E },
          { symbol: 'UUSD', decimals: 18, totalSupply: 50n * E },
          { symbol: 'UETH', decimals: 18, totalSupply: 2n * E },
        ],
        priceOf,
      ),
    ).toBe(150 + 6000);
  });

  it('collapses to null for a non-zero leg without a price sample', () => {
    expect(
      tvlUsdFromUAssetSupplies(
        [
          { symbol: 'UUSD', decimals: 18, totalSupply: 100n * E },
          { symbol: 'UBNB', decimals: 18, totalSupply: 10n * E },
        ],
        priceOf,
      ),
    ).toBeNull();
  });

  it('treats a zero-supply unpriced leg as exactly zero', () => {
    expect(
      tvlUsdFromUAssetSupplies(
        [
          { symbol: 'UUSD', decimals: 18, totalSupply: 100n * E },
          { symbol: 'UBNB', decimals: 18, totalSupply: 0n },
        ],
        priceOf,
      ),
    ).toBe(100);
  });
});

describe('getDeployedVerseIds', () => {
  it('queries only deployed stages and reports the 1000-row cap as incomplete', async () => {
    const actual = await vi.importActual<typeof import('../../../lib/data/graph/graph-repository')>(
      '../../../lib/data/graph/graph-repository',
    );
    const documents: string[] = [];
    let rows: Array<{ verseId: string }> = [{ verseId: '7' }, { verseId: '8' }];
    const port = {
      async query<T>(
        _endpoint: string,
        document: string,
      ): Promise<{ data: T; meta: { block: { number: number; hasIndexingErrors: boolean } } }> {
        documents.push(document);
        return {
          data: { verses: rows } as unknown as T,
          meta: { block: { number: 1, hasIndexingErrors: false } },
        };
      },
    };
    const repo = actual.buildGraphRepository(
      port,
      (chainId) =>
        ({
          status: 'ok',
          config: { subgraphEndpoint: `http://graph.test/${chainId}` },
        }) as never,
    );

    expect(await repo.getDeployedVerseIds(421614)).toEqual({
      status: 'ok',
      data: { verseIds: ['7', '8'], complete: true },
    });
    expect(documents[0]).toContain('stage_in: ["locked", "unlocked"]');

    rows = Array.from({ length: 1000 }, (_, i) => ({ verseId: String(i) }));
    expect(await repo.getDeployedVerseIds(84532)).toEqual({
      status: 'ok',
      data: { verseIds: rows.map((row) => row.verseId), complete: false },
    });
  });
});
