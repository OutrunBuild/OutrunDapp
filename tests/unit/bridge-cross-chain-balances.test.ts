// @vitest-environment jsdom
// Bridge dialog's cross-chain balance hook: one asset family per selectable chain. The bridge
// owns its From chain (the portfolio is all-chain), so every chain is read; transport failure
// degrades to null while a zero balance is a real onchain read that must render.
import { cleanup, render, waitFor } from '@testing-library/react';
import { createElement } from 'react';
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
    const view = render(
      createElement(Harness, { symbol: 'UUSD', chainIds: [84532], enabled: false }),
    );
    expect(view.getByTestId('state').textContent).toBe('{}');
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
