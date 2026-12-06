// @vitest-environment jsdom
// Click-path budget for the PSM mint/redeem hook (docs/engineering/performance.md · 点击链路 RPC
// 预算) that the faucet swap and the portfolio Mint dialog share. The hook is the unit: a host
// only hands it the draft, so the budget is pinned through the hook's own start(). The hook's
// static pre-read rides the browser RPC, so that channel lands in the same ledger as the wallet.
import {
  CLICK,
  accountCenterMock,
  browserReadClient,
  clickPathChain,
  snapshotAtRequest,
  txCenterMock,
  txConfirmMock,
  walletOnOtherChain,
} from '../support/click-path';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { toFunctionSelector, type PublicClient } from 'viem';

import { setActiveEip1193Provider } from '../../lib/web3/active-provider';
import { erc20ReadAbi, psmAbi } from '../../lib/web3/abis';
import { usePsmSwap } from '../../components/global/use-psm-swap';

const H = vi.hoisted(() => ({
  request: vi.fn(async (_spec: unknown) => undefined),
  onRequest: null as null | (() => void),
  /** Runs when the click's alignment moves the wallet: the off-chain cases flip its provider. */
  onSwitchChain: null as null | (() => void),
  /** The browser read client over the case's own fake chain, handed out by the module mock;
   *  null where a case has no browser endpoint for the chain. */
  browserClient: null as PublicClient | null,
  /** The account's connection state, read by the hook's pre-read effect on every render. */
  connected: true,
}));

vi.mock('@/components/global/use-account-center', () => ({
  useAccountCenter: () => ({
    ...accountCenterMock().useAccountCenter(),
    connected: H.connected,
    switchChainAction: async () => {
      H.onSwitchChain?.();
      return true;
    },
  }),
}));
vi.mock('@/components/global/page-chain-provider', () => ({
  usePageChain: () => ({ pageChainId: CLICK.CHAIN, setPageChain: () => undefined }),
}));
vi.mock('@/components/global/use-tx-center', () => txCenterMock());
vi.mock('@/components/global/tx-confirm-dialog', () => txConfirmMock(H.request));
vi.mock('@/lib/web3/browser-rpc', () => ({
  getBrowserReadClient: () => H.browserClient,
}));

const LABELS = { paySymbol: 'USDC', outSymbol: 'UUSD', feeText: '0.1%' };
const ALLOWANCE_SELECTOR = toFunctionSelector('allowance(address,address)');

/** The reads the hook issues — its mount-time pre-read and the click — served from one selector
 *  table: the PSM's pair, token decimals and the pay leg's allowance (zero unless a case says
 *  it covers: then the send needs no approval). */
function psmChain(allowance = 0n) {
  const chain = clickPathChain(CLICK.CHAIN, [
    { abi: psmAbi, name: 'reserveToken', result: CLICK.SP },
    { abi: psmAbi, name: 'uAsset', result: CLICK.UASSET },
    { abi: erc20ReadAbi, name: 'decimals', result: 18 },
    { abi: erc20ReadAbi, name: 'allowance', result: allowance },
  ]);
  H.browserClient = browserReadClient(chain);
  const snap = snapshotAtRequest(chain);
  H.onRequest = snap.onRequest;
  return { chain, snap };
}

/** A mint of 1 reserve unit, driven the way a host drives it (no quote on the click path). */
async function mint(hook: { start: ReturnType<typeof usePsmSwap>['start'] }) {
  await act(async () => {
    await hook.start('mint', '1', LABELS, { previewQuote: false });
  });
  expect(H.request).toHaveBeenCalledTimes(1);
}

beforeEach(() => {
  H.request.mockClear();
  H.request.mockImplementation(async () => {
    H.onRequest?.();
  });
});

afterEach(() => {
  setActiveEip1193Provider(null);
  H.onRequest = null;
  H.onSwitchChain = null;
  H.browserClient = null;
  H.connected = true;
});

describe('usePsmSwap: click → confirm.request', () => {
  it('with the pair pre-read, the click costs one probe and the allowance round', async () => {
    const { chain, snap } = psmChain();
    setActiveEip1193Provider(chain.provider as never);
    const { result } = renderHook(() => usePsmSwap('en', 'UUSD', CLICK.CHAIN));
    // The mount's pre-read is off the click path: the pair and its decimals over the browser
    // RPC, both allowances over the wallet provider, which sits on this chain.
    await waitFor(() => expect(result.current.pair).not.toBeNull());
    // The pre-read's own ledger, read before any draft exists: the wallet's chain is probed
    // twice, around both legs' allowances.
    expect(chain.count('call:reserveToken')).toBe(1);
    expect(chain.count('call:uAsset')).toBe(1);
    expect(chain.count('call:decimals')).toBe(2);
    expect(chain.count('call:allowance')).toBe(2);
    expect(chain.count('eth_chainId')).toBe(2);

    await chain.idle();
    chain.reset();
    await mint(result.current);

    // probe · allowance: the pair and its decimals came from the pre-read, so the pay leg's
    // allowance is the one mutable value the send waits for.
    expect(snap.seen[0]).toEqual({
      probes: 1,
      rounds: 2,
      calls: ['eth_chainId', 'call:allowance'],
    });
  });

  it('with the wallet on another chain, the pair is still pre-read: the click aligns and costs one probe and the allowance round', async () => {
    const { chain, snap } = psmChain();
    // The static pre-read rides the browser RPC, which serves this chain whatever chain the
    // wallet sits on. The allowance rides the wallet provider and is not warmed off-chain.
    const wallet = walletOnOtherChain(chain, 84532);
    H.onSwitchChain = wallet.align;
    setActiveEip1193Provider(wallet.provider as never);
    const { result } = renderHook(() => usePsmSwap('en', 'UUSD', CLICK.CHAIN));
    await waitFor(() => expect(result.current.pair).not.toBeNull());
    await chain.idle();
    // Off the wallet's chain nothing of the wallet's is warmed: one probe, no allowance.
    expect(chain.count('eth_chainId')).toBe(1);
    expect(chain.count('call:allowance')).toBe(0);

    chain.reset();
    await mint(result.current);

    // probe · allowance: the pair and its decimals were warm before the click, so the only read
    // the send waits for is the pay leg's allowance, on the chain the alignment just selected.
    expect(snap.seen[0]).toEqual({
      probes: 1,
      rounds: 2,
      calls: ['eth_chainId', 'call:allowance'],
    });
  });

  it('without a browser endpoint the pair is not pre-read: the click aligns and reads it inline, two read rounds', async () => {
    const { chain, snap } = psmChain();
    H.browserClient = null;
    const wallet = walletOnOtherChain(chain, 84532);
    H.onSwitchChain = wallet.align;
    setActiveEip1193Provider(wallet.provider as never);
    const { result } = renderHook(() => usePsmSwap('en', 'UUSD', CLICK.CHAIN));
    await chain.idle();
    expect(result.current.pair).toBeNull();

    chain.reset();
    await mint(result.current);

    // probe · pair · decimals ‖ allowance: with no wallet-independent channel the cache stays
    // cold and the click reads the pair first. The decimals and the pay leg's allowance both
    // depend on that pair alone, so they share one round.
    expect(snap.seen[0]).toEqual({
      probes: 1,
      rounds: 3,
      calls: [
        'eth_chainId',
        'call:reserveToken',
        'call:uAsset',
        'call:decimals',
        'call:decimals',
        'call:allowance',
      ],
    });
  });

  it('a failed wallet probe leaves the pair pre-read with no warmed allowance', async () => {
    const { chain } = psmChain();
    // The wallet answers nothing while it is locked or reconnecting: its chain probe rejects.
    const wallet = {
      request: async (args: { method: string; params?: readonly unknown[] }) => {
        if (args.method === 'eth_chainId') throw new Error('wallet busy');
        return chain.provider.request(args);
      },
    };
    setActiveEip1193Provider(wallet as never);
    const { result } = renderHook(() => usePsmSwap('en', 'UUSD', CLICK.CHAIN));
    await waitFor(() => expect(result.current.pair).not.toBeNull());
    await chain.idle();

    // The statics are the browser channel's to give: no wallet probe ever reached the chain,
    // and nothing was warmed for the allowance.
    expect(chain.count('call:reserveToken')).toBe(1);
    expect(chain.count('eth_chainId')).toBe(0);
    expect(chain.count('call:allowance')).toBe(0);
  });

  it('an allowance probed inline is kept for the next click once the pre-read lands', async () => {
    const { chain, snap } = psmChain(10n ** 18n);
    // No endpoint when the hook mounts: nothing is pre-read, so the click handler captured
    // now carries a cold cache even after one lands.
    H.browserClient = null;
    const wallet = walletOnOtherChain(chain, 84532);
    H.onSwitchChain = wallet.align;
    // A gate on allowance reads: closed, it shows whether a click waits for one.
    const held: Array<() => void> = [];
    let hold = false;
    setActiveEip1193Provider({
      request: async (args: { method: string; params?: readonly unknown[] }) => {
        const call = args.params?.[0] as { data?: string } | undefined;
        const gated = args.method === 'eth_call' && call?.data?.startsWith(ALLOWANCE_SELECTOR);
        if (hold && gated) {
          await new Promise<void>((resolve) => {
            held.push(resolve);
          });
        }
        return wallet.provider.request(args);
      },
    } as never);
    const { result, rerender } = renderHook(() => usePsmSwap('en', 'UUSD', CLICK.CHAIN));
    await chain.idle();
    expect(result.current.pair).toBeNull();
    const coldStart = result.current.start;

    // The endpoint appears and the account reconnects: the pre-read re-runs and lands. The
    // wallet still sits elsewhere, so it warms the statics and no allowance.
    H.browserClient = browserReadClient(chain);
    H.connected = false;
    rerender();
    H.connected = true;
    rerender();
    await waitFor(() => expect(result.current.pair).not.toBeNull());
    await chain.idle();

    // The cold click aligns the wallet and probes the allowance inline.
    await mint({ start: coldStart });
    expect(chain.count('call:allowance')).toBe(1);

    // The next click must not wait for the allowance again: the value it probed is kept.
    hold = true;
    H.request.mockClear();
    chain.reset();
    await act(async () => {
      void result.current.start('mint', '1', LABELS, { previewQuote: false });
      await chain.idle();
    });
    expect(H.request).toHaveBeenCalledTimes(1);
    await act(async () => {
      held.forEach((release) => release());
      await chain.idle();
    });

    // probe only: the allowance the cold click probed is kept, so this click waits for nothing
    // but the chain probe while its background refresh is still held short of the ledger. The
    // ledger was reset for this click, the snapshot list was not: the cold click above is its
    // first entry.
    expect(held.length).toBe(1);
    expect(snap.seen[1]).toEqual({
      probes: 1,
      rounds: 1,
      calls: ['eth_chainId'],
    });
  });
});
