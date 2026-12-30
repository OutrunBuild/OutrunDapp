// @vitest-environment jsdom
// Bridge dialog's cross-chain balance hook: one asset family per selectable chain. The bridge
// owns its From chain (the portfolio is all-chain), so every chain is read; transport failure
// degrades to null while a zero balance is a real onchain read that must render.
import { act, cleanup, render, renderHook, waitFor } from '@testing-library/react';
import { createElement, useLayoutEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  readContract: vi.fn(),
  source: 'real',
  connected: true,
  address: '0xAbC0000000000000000000000000000000000001' as string | null,
  pageChainId: 97,
  writeNonce: 0,
}));

vi.mock('../../components/global/use-account-center', () => ({
  useAccountCenter: () => ({
    source: mocks.source,
    connected: mocks.connected,
    address: mocks.address,
  }),
}));
vi.mock('../../components/global/page-chain-provider', () => ({
  usePageChain: () => ({ pageChainId: mocks.pageChainId, setPageChain: vi.fn() }),
}));
vi.mock('../../components/global/verse-write-signal', () => ({
  useVerseWriteNonce: () => mocks.writeNonce,
}));
vi.mock('../../lib/web3/chains', () => ({
  executionChainId: (chainId: number) => chainId,
  getClientChainConfig: (chainId: number) => ({
    status: 'ok',
    config: {
      viemChain: { id: chainId, name: `chain-${chainId}` },
      contracts: {
        status: 'deployed',
        // 84532 intentionally lacks the UAsset.UETH deployment key → that leg must read null
        addresses:
          chainId === 84532
            ? { 'UAsset.UUSD': '0x00000000000000000000000000000000000000a1' }
            : {
                'UAsset.UUSD': '0x00000000000000000000000000000000000000a1',
                'UAsset.UETH': '0x00000000000000000000000000000000000000a2',
              },
      },
    },
  }),
}));
vi.mock('../../lib/web3/browser-rpc', () => ({
  getBrowserReadClient: () => ({ readContract: mocks.readContract }),
}));
// live-balances (reached through cross-chain-balances) carries the server actions that read
// event logs on the site's own RPC; this unit scope never reaches them.
vi.mock('../../lib/data/verse-reads', () => ({
  readVerseUnlockedAt: vi.fn(async () => null),
  readInterestRefundClaimed: vi.fn(async () => null),
}));

import {
  resetLegsCacheForTests,
  useCrossChainAssetLegs,
  useCrossChainBalancesFor,
} from '../../components/portfolio/cross-chain-balances';

function Harness(props: { symbol: string; chainIds: number[]; enabled: boolean }) {
  const balances = useCrossChainBalancesFor({
    symbol: props.symbol,
    kind: 'uasset',
    chainIds: props.chainIds,
    enabled: props.enabled,
  });
  return createElement('div', { 'data-testid': 'state' }, JSON.stringify(balances));
}

// no vitest globals → no RTL auto-cleanup; without this, stale Harness divs from earlier
// tests collide with view.getByTestId (queries bind to document.body, not the render container)
afterEach(() => {
  cleanup();
});

describe('useCrossChainBalancesFor', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetLegsCacheForTests();
    mocks.pageChainId = 97;
    mocks.address = '0xAbC0000000000000000000000000000000000001';
    mocks.connected = true;
    mocks.source = 'real';
    mocks.writeNonce = 0;
    mocks.readContract.mockImplementation(
      async ({ functionName, address }: { functionName: string; address: string }) => {
        if (functionName === 'decimals') return 18;
        // balanceOf: distinct balances per token address; zero on 0x...a2
        return address.endsWith('a1') ? 1_500_000_000_000_000_000_000n : 0n;
      },
    );
  });

  it('reads every selectable chain, including the stored page chain', async () => {
    const view = render(
      createElement(Harness, { symbol: 'UUSD', chainIds: [97, 84532, 421614], enabled: true }),
    );
    await waitFor(() => expect(view.getByTestId('state').textContent).not.toBe('{}'));
    const state = JSON.parse(view.getByTestId('state').textContent ?? '{}') as Record<
      string,
      number | null
    >;
    // numeric ascending
    expect(Object.keys(state).sort((a, b) => Number(a) - Number(b))).toEqual([
      '97',
      '84532',
      '421614',
    ]);
    expect(state['97']).toBe(1500);
    expect(state['421614']).toBe(1500);
  });

  it('degrades an unreadable chain to null on every chain', async () => {
    mocks.readContract.mockRejectedValue(new Error('rate limited'));
    const view = render(
      createElement(Harness, { symbol: 'UUSD', chainIds: [97, 84532], enabled: true }),
    );
    await waitFor(() => expect(view.getByTestId('state').textContent).not.toBe('{}'));
    const state = JSON.parse(view.getByTestId('state').textContent ?? '{}') as Record<
      string,
      number | null
    >;
    expect(state['84532']).toBeNull();
    expect(state['97']).toBeNull();
  });

  it('renders a zero balance as 0 (a real onchain read, not a degrade)', async () => {
    // both [97, 421614] carry the UETH key with balanceOf 0n — a zero that must render,
    // not vanish into a '--' slot
    const view = render(
      createElement(Harness, { symbol: 'UETH', chainIds: [97, 421614], enabled: true }),
    );
    await waitFor(() => expect(view.getByTestId('state').textContent).not.toBe('{}'));
    const state = JSON.parse(view.getByTestId('state').textContent ?? '{}') as Record<
      string,
      number | null
    >;
    expect(state['97']).toBe(0);
    expect(state['421614']).toBe(0);
  });

  it('missing deployment key reads null, never zero', async () => {
    const view = render(
      createElement(Harness, { symbol: 'UETH', chainIds: [84532], enabled: true }),
    );
    await waitFor(() => expect(view.getByTestId('state').textContent).not.toBe('{}'));
    const state = JSON.parse(view.getByTestId('state').textContent ?? '{}') as Record<
      string,
      number | null
    >;
    expect(state['84532']).toBeNull();
  });

  it('stays inert when disabled or without an account bridge', async () => {
    const disabled = render(
      createElement(Harness, { symbol: 'UUSD', chainIds: [84532], enabled: false }),
    );
    expect(disabled.getByTestId('state').textContent).toBe('{}');
    expect(mocks.readContract).not.toHaveBeenCalled();
    cleanup();

    // Enabled, but the account-bridge gate is closed: no connected wallet, no address, or a
    // non-real source. The hook must stay empty without spending a contract read.
    const expectInert = async () => {
      const view = render(
        createElement(Harness, { symbol: 'UUSD', chainIds: [84532], enabled: true }),
      );
      await act(async () => {});
      expect(view.getByTestId('state').textContent).toBe('{}');
      expect(mocks.readContract).not.toHaveBeenCalled();
      cleanup();
    };

    mocks.connected = false;
    await expectInert();

    mocks.connected = true;
    mocks.address = null;
    await expectInert();

    mocks.address = '0xAbC0000000000000000000000000000000000001';
    mocks.source = 'none';
    await expectInert();
  });

  it.each(['account', 'symbol', 'kind', 'chains', 'disabled'] as const)(
    'never commits the old bridge balance on a change of %s',
    async (change) => {
      const commits: Record<number, number | null>[] = [];
      const input = {
        symbol: 'UUSD',
        kind: 'uasset' as 'uasset' | 'credit',
        chainIds: [97],
        enabled: true,
      };
      const view = renderHook(() => {
        const balances = useCrossChainBalancesFor(input);
        useLayoutEffect(() => {
          commits.push(balances);
        });
        return balances;
      });
      await waitFor(() => expect(view.result.current).toEqual({ 97: 1500 }));
      commits.length = 0;
      if (change === 'account') {
        mocks.address = '0xAbC0000000000000000000000000000000000002';
        mocks.readContract.mockImplementation(async ({ functionName }) =>
          functionName === 'decimals' ? 18 : 7n * 10n ** 18n,
        );
      }
      if (change === 'symbol') input.symbol = 'UETH';
      if (change === 'kind') input.kind = 'credit';
      if (change === 'chains') input.chainIds = [84532];
      if (change === 'disabled') input.enabled = false;
      await act(async () => view.rerender());
      expect(commits[0]).not.toEqual({ 97: 1500 });
      expect(view.result.current).toEqual(
        {
          account: { 97: 7 },
          symbol: { 97: 0 },
          kind: { 97: null },
          chains: { 84532: 1500 },
          disabled: {},
        }[change],
      );
    },
  );

  it('retries an uncached failed chain when the requested token changes', async () => {
    mocks.readContract.mockRejectedValueOnce(new Error('offline'));
    const view = renderHook(
      (symbol: string) =>
        useCrossChainBalancesFor({ symbol, kind: 'uasset', chainIds: [97], enabled: true }),
      { initialProps: 'UETH' },
    );
    await waitFor(() => expect(view.result.current).toEqual({ 97: null }));
    await act(async () => view.rerender('UUSD'));
    expect(view.result.current).toEqual({ 97: 1500 });
  });

  it.each(['account', 'page', 'chains', 'disconnect'] as const)(
    'does not commit previous asset legs on a change of %s',
    async (change) => {
      const commits: number[][] = [];
      let chains = [{ chainId: 84532 }];
      const view = renderHook(() => {
        const rows = useCrossChainAssetLegs(chains, { UUSD: 1 });
        useLayoutEffect(() => {
          commits.push(rows.flatMap((row) => row.chains.map((leg) => leg.chainId)));
        });
        return rows;
      });
      await waitFor(() => expect(view.result.current[0]?.total).toBe(1500));
      commits.length = 0;
      if (change === 'account') {
        mocks.address = '0xAbC0000000000000000000000000000000000002';
        mocks.readContract.mockRejectedValue(new Error('offline'));
      }
      if (change === 'page') mocks.pageChainId = 84532;
      if (change === 'chains') chains = [{ chainId: 421614 }];
      if (change === 'disconnect') mocks.connected = false;
      await act(async () => view.rerender());
      expect(commits.flat()).not.toContain(84532);
      expect(commits.at(-1)).toEqual(change === 'chains' ? [421614] : []);
    },
  );

  it('reprices landed raw balances immediately without a new read even past cache TTL', async () => {
    const view = renderHook(
      (price: number | null) => useCrossChainAssetLegs([{ chainId: 84532 }], { UUSD: price }),
      { initialProps: 1 as number | null },
    );
    await waitFor(() => expect(view.result.current[0]?.usdPrice).toBe(1));
    const calls = mocks.readContract.mock.calls.length;
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000);
    try {
      view.rerender(3);
      expect(view.result.current[0]?.usdPrice).toBe(3);
      view.rerender(null);
      expect(view.result.current[0]?.usdPrice).toBeNull();
      expect(mocks.readContract).toHaveBeenCalledTimes(calls);
    } finally {
      now.mockRestore();
    }
  });

  it('re-reads every chain on a write-nonce bump', async () => {
    const view = render(
      createElement(Harness, { symbol: 'UUSD', chainIds: [97, 84532], enabled: true }),
    );
    await waitFor(() => expect(view.getByTestId('state').textContent).not.toBe('{}'));
    const callsAfterLanding = mocks.readContract.mock.calls.length;
    mocks.writeNonce = 1;
    view.rerender(createElement(Harness, { symbol: 'UUSD', chainIds: [97, 84532], enabled: true }));
    await waitFor(() =>
      expect(mocks.readContract.mock.calls.length).toBeGreaterThan(callsAfterLanding),
    );
    const state = JSON.parse(view.getByTestId('state').textContent ?? '{}') as Record<
      string,
      number | null
    >;
    expect(state['97']).toBe(1500);
    expect(state['84532']).toBe(1500);
  });
});
