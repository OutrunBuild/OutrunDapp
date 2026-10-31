// @vitest-environment jsdom
// Bridge dialog's cross-chain balance hook: one asset family per selectable chain, the wallet
// chain itself skipped (its leg rides the ledger probe), transport failure degrades to null
// while a zero balance is a real onchain read that must render.
import { cleanup, render, waitFor } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  readContract: vi.fn(),
  onchainBuild: true,
  source: 'real',
  connected: true,
  address: '0xAbC0000000000000000000000000000000000001' as string | null,
  chainId: 97 as number | null,
  writeNonce: 0,
}));

// getter, not a plain value: a plain property is captured at factory time (true for every
// test) — the ONCHAIN_BUILD=false case below would deterministically fail
vi.mock('../../lib/data/source-flag', () => ({
  get ONCHAIN_BUILD() {
    return mocks.onchainBuild;
  },
}));
vi.mock('../../components/global/use-account-center', () => ({
  useAccountCenter: () => ({
    source: mocks.source,
    connected: mocks.connected,
    address: mocks.address,
    chainId: mocks.chainId,
  }),
}));
vi.mock('../../components/global/verse-write-signal', () => ({
  useVerseWriteNonce: () => mocks.writeNonce,
}));
vi.mock('../../lib/web3/chains', () => ({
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
  // the fixture-build case flips this mid-file; restore for anything appended after it
  mocks.onchainBuild = true;
});

describe('useCrossChainBalancesFor', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetLegsCacheForTests();
    mocks.chainId = 97;
    mocks.readContract.mockImplementation(
      async ({ functionName, address }: { functionName: string; address: string }) => {
        if (functionName === 'decimals') return 18;
        // balanceOf: distinct balances per token address; zero on 0x...a2
        return address.endsWith('a1') ? 1_500_000_000_000_000_000_000n : 0n;
      },
    );
  });

  it('reads the other chains and skips the wallet chain', async () => {
    const view = render(
      createElement(Harness, { symbol: 'UUSD', chainIds: [97, 84532, 421614], enabled: true }),
    );
    await waitFor(() => expect(view.getByTestId('state').textContent).not.toBe('{}'));
    const state = JSON.parse(view.getByTestId('state').textContent ?? '{}') as Record<
      string,
      number | null
    >;
    // numeric ascending: 84532 < 421614
    expect(Object.keys(state).sort((a, b) => Number(a) - Number(b))).toEqual(['84532', '421614']);
    expect(state['421614']).toBe(1500);
  });

  it('degrades an unreadable chain to null while the wallet chain stays skipped', async () => {
    mocks.readContract.mockRejectedValue(new Error('rate limited'));
    const view = render(
      createElement(Harness, { symbol: 'UUSD', chainIds: [97, 84532], enabled: true }),
    );
    await waitFor(() => expect(view.getByTestId('state').textContent).not.toBe('{}'));
    const state = JSON.parse(view.getByTestId('state').textContent ?? '{}') as Record<
      string,
      number | null
    >;
    // the failing chain degrades to null; the wallet chain (97) has no entry at all — skipped,
    // not read (the brief's interface contract pins the skip; state carries cross chains only)
    expect(state['84532']).toBeNull();
    expect(state['97']).toBeUndefined();
  });

  it('renders a zero balance as 0 (a real onchain read, not a degrade)', async () => {
    // park the wallet on 84532 so both [97, 421614] are cross targets: both carry the UETH key
    // with balanceOf 0n — a zero that must render, not vanish into a '--' slot
    mocks.chainId = 84532;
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

  it('stays inert when disabled or on fixture builds', async () => {
    const view = render(
      createElement(Harness, { symbol: 'UUSD', chainIds: [84532], enabled: false }),
    );
    expect(view.getByTestId('state').textContent).toBe('{}');
  });

  it('resets on wallet chain move and re-reads the new cross set (Review Focus 3)', async () => {
    const view = render(
      createElement(Harness, { symbol: 'UUSD', chainIds: [97, 84532], enabled: true }),
    );
    await waitFor(() => expect(view.getByTestId('state').textContent).not.toBe('{}'));
    mocks.chainId = 84532;
    view.rerender(createElement(Harness, { symbol: 'UUSD', chainIds: [97, 84532], enabled: true }));
    await waitFor(() => expect(view.getByTestId('state').textContent).not.toBe('{}'));
    const state = JSON.parse(view.getByTestId('state').textContent ?? '{}') as Record<
      string,
      number | null
    >;
    expect(state['97']).toBe(1500);
    // the wallet chain itself is skipped — no leg, not null
    expect(state['84532']).toBeUndefined();
  });

  it('stays inert when ONCHAIN_BUILD is false (fixture/e2e builds — Review Focus 5)', async () => {
    mocks.onchainBuild = false;
    const view = render(
      createElement(Harness, { symbol: 'UUSD', chainIds: [84532], enabled: true }),
    );
    expect(view.getByTestId('state').textContent).toBe('{}');
    expect(mocks.readContract).not.toHaveBeenCalled();
  });
});
