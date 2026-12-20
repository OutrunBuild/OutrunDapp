// @vitest-environment jsdom
// The portfolio page mounts useAllChainLedger in every live zone wrapper and the tab deck
// (7–8 call sites, staggered mounts). Identical inputs must share one probe run and one landed
// result through the page-level scope cache, while account / writeNonce / prices / verse-heads /
// chain-set moves each start a fresh run and never leak rows across wallets.
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, waitFor } from '@testing-library/react';

import type { VerseHead } from '../../components/portfolio/live-balances';

const ACCOUNT_A = '0xAbC0000000000000000000000000000000000001';
const ACCOUNT_B = '0xAbC0000000000000000000000000000000000002';
const SEPOLIA = 11155111;
const ARBITRUM = 421614;

type MockContract = { functionName: string; args?: unknown[] };

const mocks = vi.hoisted(() => ({
  account: '0xAbC0000000000000000000000000000000000001' as string | null,
  connected: true,
  writeNonce: 0,
  chainIds: [11155111] as number[],
  failChain: null as number | null,
  gate: null as Promise<void> | null,
  probeRuns: [] as Array<{ account: string; bust: string; endpoint: string | null }>,
  multicall: vi.fn(),
  emptyClaims: new Map(),
}));

vi.mock('../../components/global/use-account-center', () => ({
  useAccountCenter: () => ({
    source: 'real',
    connected: mocks.connected && mocks.account != null,
    address: mocks.account,
  }),
}));
vi.mock('../../components/global/verse-write-signal', () => ({
  useVerseWriteNonce: () => mocks.writeNonce,
}));
vi.mock('../../components/global/refund-claim-retirement', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../components/global/refund-claim-retirement')>();
  return {
    ...actual,
    useRetiredRefundClaims: () => mocks.emptyClaims,
  };
});
vi.mock('../../components/global/live-presence', () => ({
  publishLiveLedgerZones: vi.fn(),
}));
vi.mock('../../lib/web3/browser-rpc', () => ({
  browserReadChainIds: () => mocks.chainIds,
}));
vi.mock('../../components/global/wallet-provider-reader', () => ({
  browserReaderFor: (chainId: number) => ({
    client: {
      chain: { id: chainId, name: `chain ${chainId}` },
      multicall: (input: { contracts: MockContract[] }) => mocks.multicall(chainId, input),
    },
    reader: { read: vi.fn() },
    addresses: { 'UAsset.UUSD': '0x00000000000000000000000000000000000000a1' },
  }),
}));
vi.mock('../../components/portfolio/cdp-position-hints', () => ({
  fetchOpenCdpPositions: async (
    endpoint: string | null,
    account: string,
    options?: { bust?: string },
  ) => {
    mocks.probeRuns.push({ endpoint, account, bust: options?.bust ?? '' });
    return [];
  },
}));
vi.mock('../../lib/data/verse-reads', () => ({
  readVerseUnlockedAt: vi.fn(async () => null),
  readInterestRefundClaimed: vi.fn(async () => null),
}));

import {
  resetLedgerCacheForTests,
  useAllChainLedger,
  type UsdPriceTable,
} from '../../components/portfolio/live-balances';

const DEFAULT_PRICES: UsdPriceTable = { UUSD: 1 };
const DEFAULT_ENDPOINTS: Record<number, string | null> = { [SEPOLIA]: 'https://graph.test' };
const VERSE_HEAD: VerseHead = {
  id: '7',
  symbol: 'OSMK',
  name: 'Outrun Smoke Verse',
  stage: 'locked',
  raiseAsset: 'UUSD',
  endsAt: null,
  unlockAt: null,
  unlockedAt: null,
  execChain: SEPOLIA,
};

type LedgerState = {
  landed: boolean;
  chains: number[];
  assets: Array<{ symbol: string; total: number; usdPrice: number | null }>;
};

function Harness({
  prices = DEFAULT_PRICES,
  heads = [],
  endpoints = DEFAULT_ENDPOINTS,
}: {
  prices?: UsdPriceTable;
  heads?: VerseHead[];
  endpoints?: Record<number, string | null>;
}) {
  const all = useAllChainLedger(prices, heads, endpoints);
  const state: LedgerState = {
    landed: all.landed,
    chains: Object.keys(all.byChain)
      .map(Number)
      .sort((a, b) => a - b),
    assets: Object.values(all.byChain).flatMap((ledger) =>
      ledger.assets.map((asset) => ({
        symbol: asset.symbol,
        total: asset.total,
        usdPrice: asset.usdPrice,
      })),
    ),
  };
  return createElement('div', { 'data-testid': 'state' }, JSON.stringify(state));
}

function readState(container: HTMLElement): LedgerState {
  return JSON.parse(
    container.querySelector('[data-testid="state"]')?.textContent ?? '{}',
  ) as LedgerState;
}

const defaultMulticall = async (chainId: number, input: { contracts: MockContract[] }) => {
  if (mocks.gate != null) await mocks.gate;
  if (chainId === mocks.failChain) throw new Error('rpc down');
  return input.contracts.map((contract) => {
    if (contract.functionName === 'balanceOf' && contract.args?.[0] === mocks.account) {
      const base = mocks.account?.toLowerCase() === ACCOUNT_A.toLowerCase() ? 111 : 222;
      return {
        status: 'success',
        result: BigInt(base + mocks.writeNonce * 1000) * 10n ** 18n,
      };
    }
    if (contract.functionName === 'decimals') return { status: 'success', result: 18 };
    return { status: 'failure' };
  });
};

beforeEach(() => {
  resetLedgerCacheForTests();
  mocks.account = ACCOUNT_A;
  mocks.connected = true;
  mocks.writeNonce = 0;
  mocks.chainIds = [SEPOLIA];
  mocks.failChain = null;
  mocks.gate = null;
  mocks.probeRuns.length = 0;
  mocks.multicall.mockReset();
  mocks.multicall.mockImplementation(defaultMulticall);
});

afterEach(() => {
  cleanup();
  resetLedgerCacheForTests();
});

describe('shared portfolio ledger scope cache', () => {
  it('concurrent subscribers with identical inputs share one in-flight probe run', async () => {
    let release!: () => void;
    mocks.gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const first = render(createElement(Harness, {}));
    const second = render(createElement(Harness, {}));
    await waitFor(() => expect(mocks.multicall).toHaveBeenCalledTimes(1));
    // Still in flight: neither subscriber has a landed face yet.
    expect(mocks.probeRuns).toHaveLength(0);
    release();
    const expected = [{ symbol: 'UUSD', total: 111, usdPrice: 1 }];
    await waitFor(() => expect(readState(first.container).assets).toEqual(expected));
    await waitFor(() => expect(readState(second.container).assets).toEqual(expected));
    expect(mocks.probeRuns).toHaveLength(1);
  });

  it('a staggered subscriber reuses the landed result without another probe run', async () => {
    const first = render(createElement(Harness, {}));
    await waitFor(() =>
      expect(readState(first.container).assets).toEqual([
        { symbol: 'UUSD', total: 111, usdPrice: 1 },
      ]),
    );
    expect(mocks.probeRuns).toHaveLength(1);

    const second = render(createElement(Harness, {}));
    await waitFor(() =>
      expect(readState(second.container).assets).toEqual([
        { symbol: 'UUSD', total: 111, usdPrice: 1 },
      ]),
    );
    expect(mocks.probeRuns).toHaveLength(1);
    expect(mocks.multicall).toHaveBeenCalledTimes(1);
  });

  it('a writeNonce bump starts a fresh run and replaces the rows once it lands', async () => {
    const view = render(createElement(Harness, {}));
    await waitFor(() =>
      expect(readState(view.container).assets).toEqual([
        { symbol: 'UUSD', total: 111, usdPrice: 1 },
      ]),
    );
    expect(mocks.probeRuns).toHaveLength(1);

    mocks.writeNonce = 1;
    view.rerender(createElement(Harness, {}));
    await waitFor(() =>
      expect(readState(view.container).assets).toEqual([
        { symbol: 'UUSD', total: 1111, usdPrice: 1 },
      ]),
    );
    expect(mocks.probeRuns).toHaveLength(2);
    expect(mocks.probeRuns.map((run) => run.bust)).toEqual(['0', '1']);
  });

  it('an account switch starts a fresh probe, hides the old account rows, and never reuses them', async () => {
    const view = render(createElement(Harness, {}));
    await waitFor(() =>
      expect(readState(view.container).assets).toEqual([
        { symbol: 'UUSD', total: 111, usdPrice: 1 },
      ]),
    );
    expect(mocks.probeRuns).toHaveLength(1);

    mocks.account = ACCOUNT_B;
    view.rerender(createElement(Harness, {}));
    // The previous wallet's rows must not render under the new account, even for a frame.
    expect(readState(view.container).assets.some((asset) => asset.total === 111)).toBe(false);
    await waitFor(() =>
      expect(readState(view.container).assets).toEqual([
        { symbol: 'UUSD', total: 222, usdPrice: 1 },
      ]),
    );
    expect(mocks.probeRuns).toHaveLength(2);
    expect(mocks.probeRuns.map((run) => run.account.toLowerCase())).toEqual([
      ACCOUNT_A.toLowerCase(),
      ACCOUNT_B.toLowerCase(),
    ]);

    // Switching back is a fresh probe too: pre-switch scope entries were dropped.
    mocks.account = ACCOUNT_A;
    view.rerender(createElement(Harness, {}));
    await waitFor(() =>
      expect(readState(view.container).assets).toEqual([
        { symbol: 'UUSD', total: 111, usdPrice: 1 },
      ]),
    );
    expect(mocks.probeRuns).toHaveLength(3);
  });

  it('price and verse-head input changes start fresh runs; equal serialized inputs reuse the cache', async () => {
    const view = render(createElement(Harness, { prices: { UUSD: 1 }, heads: [] }));
    await waitFor(() =>
      expect(readState(view.container).assets).toEqual([
        { symbol: 'UUSD', total: 111, usdPrice: 1 },
      ]),
    );
    expect(mocks.probeRuns).toHaveLength(1);

    // Fresh object references with the same serialized identity are not a probe input change.
    view.rerender(createElement(Harness, { prices: { UUSD: 1 }, heads: [] }));
    expect(mocks.probeRuns).toHaveLength(1);

    view.rerender(createElement(Harness, { prices: { UUSD: 2 }, heads: [] }));
    await waitFor(() =>
      expect(readState(view.container).assets).toEqual([
        { symbol: 'UUSD', total: 111, usdPrice: 2 },
      ]),
    );
    expect(mocks.probeRuns).toHaveLength(2);

    view.rerender(createElement(Harness, { prices: { UUSD: 2 }, heads: [VERSE_HEAD] }));
    await waitFor(() => expect(mocks.probeRuns).toHaveLength(3));
  });

  it('a chain-set change starts fresh runs and drops removed chains', async () => {
    const view = render(createElement(Harness, {}));
    await waitFor(() => expect(readState(view.container).chains).toEqual([SEPOLIA]));
    expect(mocks.probeRuns).toHaveLength(1);

    mocks.chainIds = [SEPOLIA, ARBITRUM];
    view.rerender(createElement(Harness, {}));
    await waitFor(() => expect(readState(view.container).chains).toEqual([ARBITRUM, SEPOLIA]));
    expect(mocks.probeRuns).toHaveLength(3);

    mocks.chainIds = [ARBITRUM];
    view.rerender(createElement(Harness, {}));
    await waitFor(() => expect(readState(view.container).chains).toEqual([ARBITRUM]));
    expect(mocks.probeRuns).toHaveLength(4);
  });

  it('a failed chain stays absent, lands the others, and retries on the next refresh', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mocks.chainIds = [SEPOLIA, ARBITRUM];
    mocks.failChain = ARBITRUM;
    const view = render(createElement(Harness, {}));
    await waitFor(() => expect(readState(view.container).chains).toEqual([SEPOLIA]));
    expect(readState(view.container).landed).toBe(true);
    expect(mocks.probeRuns).toHaveLength(1);
    expect(errorSpy).toHaveBeenCalledOnce();

    // The failed chain was not cached as landed: a refresh retries it and it now lands.
    mocks.failChain = null;
    mocks.writeNonce = 1;
    view.rerender(createElement(Harness, {}));
    await waitFor(() => expect(readState(view.container).chains).toEqual([ARBITRUM, SEPOLIA]));
    expect(mocks.probeRuns).toHaveLength(3);
    errorSpy.mockRestore();
  });

  it('a chain that failed transiently retries when a new subscriber joins the same scope', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mocks.chainIds = [SEPOLIA, ARBITRUM];
    mocks.failChain = ARBITRUM;
    const first = render(createElement(Harness, {}));
    await waitFor(() => expect(readState(first.container).chains).toEqual([SEPOLIA]));
    expect(mocks.probeRuns).toHaveLength(1);
    expect(mocks.probeRuns[0]?.endpoint).toBe(DEFAULT_ENDPOINTS[SEPOLIA]);
    expect(errorSpy).toHaveBeenCalledOnce();

    // Same inputs (same scope key, no writeNonce bump): the new subscriber's effect joins the
    // existing scope and retries only the chain that failed — SEPOLIA is not re-probed.
    mocks.failChain = null;
    const second = render(createElement(Harness, {}));
    await waitFor(() => expect(readState(second.container).chains).toEqual([ARBITRUM, SEPOLIA]));
    await waitFor(() => expect(readState(first.container).chains).toEqual([ARBITRUM, SEPOLIA]));
    expect(mocks.probeRuns).toHaveLength(2);
    expect(mocks.probeRuns.map((run) => run.endpoint)).toEqual([DEFAULT_ENDPOINTS[SEPOLIA], null]);
    errorSpy.mockRestore();
  });
});
