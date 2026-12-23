// @vitest-environment jsdom
// The portfolio page mounts useAllChainLedger in every live zone wrapper and the tab deck
// (7–8 call sites, staggered mounts). Identical inputs must share one probe run and one landed
// result through the page-level scope cache, while account / writeNonce / prices / verse-heads /
// chain-set moves each start a fresh run and never leak rows across wallets.
import { createElement, useLayoutEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, waitFor } from '@testing-library/react';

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
  additionalContracts: {} as Record<string, string>,
  gate: null as Promise<void> | null,
  probeRuns: [] as Array<{ account: string; bust: string; endpoint: string | null }>,
  multicall: vi.fn(),
  readContract: vi.fn(),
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
vi.mock('../../components/global/page-chain-provider', () => ({
  usePageChain: () => ({ pageChainId: SEPOLIA }),
}));
vi.mock('../../components/global/cross-chain-transfers', () => ({ useBridgeTransfers: () => [] }));
vi.mock('../../components/portfolio/portfolio-dialogs', () => ({
  BridgeDialog: () => null,
  AssetActionsSheet: () => null,
}));
vi.mock('../../lib/web3/browser-rpc', () => ({
  browserReadChainIds: () => mocks.chainIds,
  getBrowserReadClient: (chainId: number) => ({
    readContract: (input: MockContract) => mocks.readContract(input, chainId),
  }),
}));
vi.mock('../../components/global/wallet-provider-reader', () => ({
  browserReaderFor: (chainId: number) => ({
    client: {
      chain: { id: chainId, name: `chain ${chainId}` },
      multicall: (input: { contracts: MockContract[] }) => mocks.multicall(chainId, input),
    },
    reader: { read: vi.fn() },
    addresses: {
      'UAsset.UUSD': '0x00000000000000000000000000000000000000a1',
      ...mocks.additionalContracts,
    },
  }),
}));
vi.mock('../../components/portfolio/cdp-position-hints', () => ({
  fetchOpenCdpPositions: async (
    endpoint: string | null,
    account: string,
    options?: { bust?: string },
  ) => {
    mocks.probeRuns.push({ endpoint, account, bust: options?.bust ?? '' });
    const sp = mocks.additionalContracts['OutrunStakingPosition.UUSD'];
    return sp ? [{ sp, positionId: 12 }] : [];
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

import { getClientChainConfig } from '../../lib/web3/chains';
import { LiveAssetsZone, LiveNetWorthHero } from '../../components/portfolio/live-zones';
import { resetLegsCacheForTests } from '../../components/portfolio/cross-chain-balances';
import { portfolioConnectedView } from '../../components/portfolio/portfolio-connected-view';
import { PortfolioConnectHandoff } from '../../components/portfolio/portfolio-connect-handoff';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('../../components/portfolio/portfolio-connect-fallback', () => ({
  loadPortfolioConnectedView: vi.fn(),
}));
vi.mock('next/link', () => ({
  default: (props: Record<string, unknown>) => createElement('a', props),
  useLinkStatus: () => ({ pending: false }),
}));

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
  commits,
}: {
  prices?: UsdPriceTable;
  heads?: VerseHead[];
  endpoints?: Record<number, string | null>;
  commits?: LedgerState[];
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
  useLayoutEffect(() => {
    commits?.push(state);
  });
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
  mocks.additionalContracts = {};
  mocks.gate = null;
  mocks.probeRuns.length = 0;
  mocks.multicall.mockReset();
  mocks.multicall.mockImplementation(defaultMulticall);
});

afterEach(() => {
  cleanup();
  resetLedgerCacheForTests();
});

function connectedPortfolio(chains = [SEPOLIA], heads: VerseHead[] = []) {
  return createElement(
    PortfolioConnectHandoff,
    { locale: 'en' },
    portfolioConnectedView({
      locale: 'en',
      chains: chains.map((chainId) => ({ chainId, name: String(chainId) })),
      signals: { actionCount: 0, claimableVerses: 0 },
      actions: [],
      assets: [],
      usrSavings: [],
      vaultRows: [],
      cdpPositions: [],
      participationRows: [],
      usdPrices: DEFAULT_PRICES,
      verseHeads: heads,
      hasZoneData: false,
      uAssetBalances: {},
      protectionExits: {},
      walletUsd: 0,
      savingsUsd: 0,
    }),
  );
}

const emptyBalances = async (_: number, { contracts }: { contracts: MockContract[] }) =>
  contracts.map(({ functionName }) => ({
    status: 'success',
    result: functionName === 'decimals' ? 18 : 0n,
  }));

describe('connected portfolio empty gate', () => {
  beforeEach(() => resetLegsCacheForTests());

  it('never claims empty while a nonzero wallet is loading, including on account changes', async () => {
    const first = Promise.withResolvers<void>();
    mocks.gate = first.promise;
    const view = render(connectedPortfolio());
    expect.soft(view.container.querySelector('.pf-explore-empty')).toBeNull();
    expect.soft(view.container.querySelector('[role=status]')).not.toBeNull();
    await act(async () => first.resolve());
    expect(view.container.querySelector('.pf-asset-row__total')?.textContent).toBe('111.00');
    expect(view.container.querySelector('.pf-explore-empty')).toBeNull();
    const second = Promise.withResolvers<void>();
    mocks.gate = second.promise;
    mocks.account = ACCOUNT_B;
    view.rerender(connectedPortfolio());
    expect(view.container.querySelector('.pf-asset-row__total')).toBeNull();
    expect.soft(view.container.querySelector('.pf-explore-empty')).toBeNull();
    expect.soft(view.container.querySelector('[role=status]')).not.toBeNull();
    await act(async () => second.resolve());
    expect(view.container.querySelector('.pf-asset-row__total')?.textContent).toBe('222.00');
    expect(view.container.querySelector('[role=status]')).toBeNull();
    expect(mocks.multicall).toHaveBeenCalledTimes(2);
  });

  it('only renders the single Explore action after every probe returns empty; never an orphan tab bar', async () => {
    mocks.multicall.mockImplementation(emptyBalances);
    const view = render(connectedPortfolio());
    await act(async () => {});
    expect(view.container.querySelectorAll('.pf-explore-empty a')).toHaveLength(1);
    expect.soft(view.container.querySelector('.pf-zone-tabs')).toBeNull();
    const gate = Promise.withResolvers<void>();
    mocks.gate = gate.promise;
    mocks.multicall.mockImplementation(defaultMulticall);
    mocks.writeNonce++;
    view.rerender(connectedPortfolio());
    expect.soft(view.container.querySelector('.pf-explore-empty')).toBeNull();
    await act(async () => gate.resolve());
    expect(view.container.querySelector('.pf-asset-row__total')?.textContent).toBe('1.11\u2009K');
    expect(view.container.querySelector('.pf-zone-tabs')).not.toBeNull();
  });

  it.each(['rejection', 'failed multicall legs', 'failed balance with readable decimals'])(
    '%s is not proof of zero; retry only reopens personal reads',
    async (failure) => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      try {
        mocks.multicall.mockImplementation(
          async (_: number, { contracts }: { contracts: MockContract[] }) => {
            if (failure === 'rejection') throw new Error('offline');
            return contracts.map(({ functionName }) =>
              failure === 'failed balance with readable decimals' && functionName === 'decimals'
                ? { status: 'success', result: 18 }
                : { status: 'failure' },
            );
          },
        );
        const view = render(connectedPortfolio());
        await act(async () => {});
        expect.soft(view.container.querySelector('.pf-explore-empty')).toBeNull();
        const retry = view.container.querySelector<HTMLButtonElement>('[role=alert] button');
        expect(retry).not.toBeNull();
        mocks.multicall.mockImplementation(defaultMulticall);
        await act(async () => retry!.click());
        expect(view.container.querySelector('[role=alert]')).toBeNull();
        expect(view.container.querySelector('.pf-asset-row__total')?.textContent).toBe('111.00');
        expect(mocks.multicall).toHaveBeenCalledTimes(2);
      } finally {
        error.mockRestore();
      }
    },
  );

  it.each(['prefilter', 'ledger'])(
    'uses a readable remote balance once when the other %s fails',
    async (failure) => {
      mocks.chainIds = [SEPOLIA, ARBITRUM];
      const config = getClientChainConfig(ARBITRUM);
      if (config.status !== 'ok' || config.config.contracts.status !== 'deployed')
        throw new Error('fixture chain');
      const token = config.config.contracts.addresses['UAsset.UUSD'];
      mocks.multicall.mockImplementation(
        async (chain: number, input: { contracts: MockContract[] }) => {
          if (chain === SEPOLIA) return emptyBalances(chain, input);
          if (failure === 'ledger') return input.contracts.map(() => ({ status: 'failure' }));
          return defaultMulticall(chain, input);
        },
      );
      mocks.readContract.mockImplementation(async ({ address, functionName }) => {
        if (failure === 'prefilter') throw new Error('unreadable remote chain');
        return functionName === 'decimals' ? 18 : address === token ? 7n * 10n ** 18n : 0n;
      });
      const view = render(connectedPortfolio(mocks.chainIds));
      await act(async () => {});
      expect(view.container.querySelector('.pf-explore-empty')).toBeNull();
      expect(view.container.querySelector('.pf-hero__value')?.textContent).toBe(
        failure === 'ledger' ? '≈ $7' : '≈ $111',
      );
      expect(view.container.querySelectorAll('.pf-asset-row')).toHaveLength(1);
    },
  );

  it.each(['positions', 'positionDebt'])(
    'does not certify empty on a failed CDP %s read',
    async (fail) => {
      const sp = '0x00000000000000000000000000000000000000c3';
      mocks.additionalContracts = { 'OutrunStakingPosition.UUSD': sp };
      mocks.multicall.mockImplementation(
        async (_: number, { contracts }: { contracts: MockContract[] }) =>
          contracts.map(({ functionName }) => {
            if (functionName === fail) return { status: 'failure' };
            const values: Record<string, unknown> = {
              positions: [ACCOUNT_A, 123n],
              uAsset: '0x00000000000000000000000000000000000000a1',
              SY: sp,
              decimals: 18,
              idCounter: 12n,
              balanceOf: 0n,
            };
            return { status: 'success', result: values[functionName] };
          }),
      );
      const view = render(connectedPortfolio());
      await act(async () => {});
      expect(view.container.querySelector('.pf-explore-empty')).toBeNull();
      expect(view.container.querySelector('[role=alert] button')).not.toBeNull();
    },
  );

  it('a failed uAsset leg does not hide a readable credit of the same family', async () => {
    const credit = '0x00000000000000000000000000000000000000c1';
    mocks.additionalContracts = { 'GenesisCredit.UUSD': credit };
    mocks.multicall.mockImplementation(
      async (_: number, { contracts }: { contracts: (MockContract & { address: string })[] }) =>
        contracts.map(({ address, functionName }) =>
          address === credit
            ? { status: 'success', result: functionName === 'decimals' ? 18 : 3n * 10n ** 18n }
            : { status: 'failure' },
        ),
    );
    const view = render(connectedPortfolio());
    await act(async () => {});
    expect(view.container.querySelector('.pf-hero__value')?.textContent).toBe('≈ $3');
    expect(
      view.container.querySelector('[data-kind="credit"] .pf-asset-row__total')?.textContent,
    ).toBe('3.00');
  });

  it('never declares empty when a positive savings share balance cannot be converted', async () => {
    const vault = '0x00000000000000000000000000000000000000c2';
    mocks.additionalContracts = { 'OutrunUSRVault.UUSD': vault };
    mocks.multicall.mockImplementation(
      async (_: number, { contracts }: { contracts: (MockContract & { address: string })[] }) =>
        contracts.map(({ address, functionName }) => {
          if (functionName === 'convertToAssets') return { status: 'failure' };
          if (functionName === 'symbol') return { status: 'success', result: 'sUUSD' };
          return {
            status: 'success',
            result: functionName === 'decimals' ? 18 : address === vault ? 1n : 0n,
          };
        }),
    );
    const view = render(connectedPortfolio());
    await act(async () => {});
    expect(view.container.querySelector('.pf-explore-empty')).toBeNull();
    expect(view.container.querySelector('[role=alert] button')).not.toBeNull();
  });

  it('does not show a blank deck while a remote prefilter is slow and its ledger is already readable', async () => {
    mocks.chainIds = [SEPOLIA, ARBITRUM];
    mocks.multicall.mockImplementation(
      async (chain: number, input: { contracts: MockContract[] }) =>
        chain === ARBITRUM ? defaultMulticall(chain, input) : emptyBalances(chain, input),
    );
    const gate = Promise.withResolvers<void>();
    mocks.readContract.mockImplementation(async ({ functionName }) => {
      await gate.promise;
      return functionName === 'decimals' ? 18 : 0n;
    });
    const view = render(connectedPortfolio(mocks.chainIds));
    await act(async () => {});
    expect.soft(view.container.querySelector('.pf-hero__value')?.textContent).toBe('≈ $111');
    await act(async () => gate.resolve());
    expect(view.container.querySelector('.pf-hero__value')).toBeNull();
    expect(view.container.querySelector('.pf-zone-tabs')).toBeNull();
    expect(view.container.querySelector('.pf-explore-empty')).toBeNull();
    expect(view.container.querySelector('[role=alert] button')).not.toBeNull();
  });

  it.each(['ledger', 'prefilter'] as const)(
    'retry rechecks only the disputed zero prefilter once when the %s settled first',
    async (first) => {
      const base = 84532;
      mocks.chainIds = [SEPOLIA, ARBITRUM, base];
      const config = getClientChainConfig(ARBITRUM);
      if (config.status !== 'ok' || config.config.contracts.status !== 'deployed')
        throw new Error('fixture chain');
      const token = config.config.contracts.addresses['UAsset.UUSD'];
      const gate = Promise.withResolvers<void>();
      mocks.multicall.mockImplementation(
        async (chain: number, input: { contracts: MockContract[] }) => {
          if (chain !== ARBITRUM) return emptyBalances(chain, input);
          if (first === 'prefilter') await gate.promise;
          return defaultMulticall(chain, input);
        },
      );
      let recovered = false;
      const reads: number[] = [];
      mocks.readContract.mockImplementation(async ({ address, functionName }, chain: number) => {
        if (first === 'ledger') await gate.promise;
        if (functionName === 'decimals') return 18;
        if (address === token) reads.push(chain);
        return recovered && chain === ARBITRUM && address === token ? 111n * 10n ** 18n : 0n;
      });
      const view = render(connectedPortfolio(mocks.chainIds));
      await act(async () => {});
      await act(async () => gate.resolve());
      expect(reads.slice().sort()).toEqual([ARBITRUM, base]);
      const retry = view.container.querySelector<HTMLButtonElement>('[role=alert] button');
      expect(retry).not.toBeNull();
      recovered = true;
      await act(async () => retry!.click());
      expect.soft(view.container.querySelector('[role=alert]')).toBeNull();
      expect.soft(view.container.querySelector('.pf-asset-row__total')?.textContent).toBe('111.00');
      expect.soft(view.container.querySelector('.pf-hero__value')?.textContent).toBe('≈ $111');
      expect(reads.slice().sort()).toEqual([ARBITRUM, ARBITRUM, base]);
    },
  );

  it('shows the first remote chain without waiting for another, then merges both into one family', async () => {
    const gate = Promise.withResolvers<void>();
    const tokens = [ARBITRUM, 84532].map((id) => {
      const config = getClientChainConfig(id);
      if (config.status !== 'ok' || config.config.contracts.status !== 'deployed')
        throw new Error('fixture chain');
      return config.config.contracts.addresses['UAsset.UUSD'];
    });
    mocks.multicall.mockImplementation(emptyBalances);
    mocks.readContract.mockImplementation(async ({ address, functionName }, chainId: number) => {
      if (chainId === 84532) await gate.promise;
      return functionName === 'decimals' ? 18 : tokens.includes(address) ? 7n * 10n ** 18n : 0n;
    });
    const view = render(connectedPortfolio([SEPOLIA, ARBITRUM, 84532]));
    await act(async () => {});
    expect.soft(view.container.querySelector('.pf-asset-row__total')?.textContent).toBe('7.00');
    await act(async () => gate.resolve());
    expect(view.container.querySelector('.pf-hero__value')?.textContent).toBe('≈ $14');
    expect(view.container.querySelector('.pf-asset-row__total')?.textContent).toBe('14.00');
    expect(view.container.querySelectorAll('.pf-asset-row')).toHaveLength(1);
  });

  it('a missing reader for a candidate cannot turn a failed scan into an empty portfolio', async () => {
    mocks.multicall.mockImplementation(emptyBalances);
    const view = render(connectedPortfolio([SEPOLIA], [VERSE_HEAD]));
    await act(async () => {});
    expect(view.container.querySelector('.pf-explore-empty')).toBeNull();
    expect(view.container.querySelector('[role=alert] button')).not.toBeNull();
  });

  it.each(['first', 'last'])(
    'keeps a delayed nonzero remote balance when the empty ledger lands %s',
    async (order) => {
      const gate = Promise.withResolvers<void>();
      const config = getClientChainConfig(ARBITRUM);
      if (config.status !== 'ok' || config.config.contracts.status !== 'deployed')
        throw new Error('fixture chain');
      const token = config.config.contracts.addresses['UAsset.UUSD'];
      mocks.multicall.mockImplementation(
        async (chain: number, input: { contracts: MockContract[] }) => {
          if (order === 'last') await gate.promise;
          return emptyBalances(chain, input);
        },
      );
      mocks.readContract.mockImplementation(async ({ address, functionName }) => {
        if (order === 'first') await gate.promise;
        return functionName === 'decimals' ? 18 : address === token ? 7n * 10n ** 18n : 0n;
      });
      const view = render(connectedPortfolio([SEPOLIA, ARBITRUM]));
      await act(async () => {});
      expect.soft(view.container.querySelector('.pf-explore-empty')).toBeNull();
      if (order === 'last')
        expect(view.container.querySelector('.pf-asset-row__total')?.textContent).toBe('7.00');
      await act(async () => gate.resolve());
      expect(view.container.querySelector('.pf-hero__value')?.textContent).toBe('≈ $7');
      expect(view.container.querySelector('.pf-explore-empty')).toBeNull();
    },
  );
});

describe('live assets and hero', () => {
  it.each(['absent', 'failed', 'landed'] as const)(
    'counts remote balances once with the page chain %s',
    async (page) => {
      resetLegsCacheForTests();
      mocks.chainIds = page === 'absent' ? [ARBITRUM] : [SEPOLIA, ARBITRUM];
      mocks.failChain = page === 'failed' ? SEPOLIA : null;
      const resolved = getClientChainConfig(ARBITRUM);
      if (resolved.status !== 'ok' || resolved.config.contracts.status !== 'deployed') {
        throw new Error('test chain not deployed');
      }
      const token = resolved.config.contracts.addresses['UAsset.UUSD'];
      mocks.readContract.mockImplementation(async ({ address, functionName }) => {
        if (functionName === 'decimals') return 18;
        return address === token ? 7n * 10n ** 18n : 0n;
      });
      const props = {
        locale: 'en' as const,
        chains: [SEPOLIA, ARBITRUM].map((chainId) => ({ chainId, name: String(chainId) })),
        usdPrices: { UUSD: 2 },
        verseHeads: [],
        graphEndpoints: DEFAULT_ENDPOINTS,
      };
      const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      try {
        const view = render(
          createElement(
            'main',
            null,
            createElement(LiveAssetsZone, { ...props, ssrAssets: [] }),
            createElement(LiveNetWorthHero, { ...props, ssrWalletUsd: 0, ssrSavingsUsd: 0 }),
          ),
        );
        await act(async () => {});
        expect(mocks.probeRuns).toHaveLength(page === 'landed' ? 2 : 1);
        expect(error).toHaveBeenCalledTimes(page === 'failed' ? 1 : 0);
        const row = view.container.querySelector('.pf-asset-row__total');
        const hero = view.container.querySelector('.pf-hero__value');
        expect.soft(row?.textContent).toBe(page === 'landed' ? '118.00' : '7.00');
        expect(hero?.textContent).toBe(page === 'landed' ? '≈ $236' : '≈ $14');
      } finally {
        error.mockRestore();
      }
    },
  );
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
    const commits: LedgerState[] = [];
    const view = render(createElement(Harness, { commits }));
    await waitFor(() =>
      expect(readState(view.container).assets).toEqual([
        { symbol: 'UUSD', total: 111, usdPrice: 1 },
      ]),
    );
    expect(mocks.probeRuns).toHaveLength(1);

    mocks.account = ACCOUNT_B;
    commits.length = 0;
    view.rerender(createElement(Harness, { commits }));
    expect(commits[0]?.assets).toEqual([]);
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

  it('retires only the failed chain on refresh and retries it on a staggered mount', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      mocks.chainIds = [SEPOLIA, ARBITRUM];
      const first = render(createElement(Harness, {}));
      await waitFor(() => expect(readState(first.container).chains).toEqual([ARBITRUM, SEPOLIA]));

      const gate = Promise.withResolvers<void>();
      mocks.writeNonce++;
      mocks.failChain = ARBITRUM;
      mocks.multicall.mockImplementation(
        async (id: number, input: { contracts: MockContract[] }) => {
          if (id === ARBITRUM) await gate.promise;
          return defaultMulticall(id, input);
        },
      );
      first.rerender(createElement(Harness, {}));
      await waitFor(() =>
        expect(readState(first.container).assets.map((asset) => asset.total)).toEqual([111, 1111]),
      );
      await act(async () => gate.resolve());
      expect(error).toHaveBeenCalledOnce();
      expect(readState(first.container).chains).toEqual([SEPOLIA]);
      expect(readState(first.container).assets).toEqual([
        { symbol: 'UUSD', total: 1111, usdPrice: 1 },
      ]);

      mocks.failChain = null;
      const second = render(createElement(Harness, {}));
      await waitFor(() => expect(readState(first.container).chains).toEqual([ARBITRUM, SEPOLIA]));
      expect(readState(second.container).assets.map((asset) => asset.total)).toEqual([1111, 1111]);
      expect(mocks.multicall).toHaveBeenCalledTimes(5);
    } finally {
      error.mockRestore();
    }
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
