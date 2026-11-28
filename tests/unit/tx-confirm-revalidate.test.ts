// @vitest-environment jsdom
// Confirm-time revalidation (market best practice): never sign a quote fetched before the
// click. A moved market stages the replacement spec and asks for another confirmation; a
// failed re-check keeps the window open with a retry message instead of signing blind.
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import type { Hex } from 'viem';

import type { TxConfirmFlow, TxConfirmOptions } from '../../components/global/tx-confirm-dialog';

const H = vi.hoisted(() => ({
  executeSession: vi.fn(async () => 'confirmed'),
  executeDirect: vi.fn(async () => 'confirmed'),
}));

vi.mock('@/components/global/use-gas-quote', () => ({
  useGasQuote: () => ({ ready: true, failed: false, invalid: false, settled: true }),
  prewarmGasQuote: () => undefined,
}));
vi.mock('@/lib/web3/active-provider', () => ({
  getActiveEip1193Provider: () => ({
    request: async ({ method }: { method: string }) =>
      method === 'eth_chainId' ? '0x66eee' : null,
  }),
  useActiveEip1193Provider: () => ({ request: async () => '0x66eee' }),
  isWeb3Configured: () => true,
}));
vi.mock('@/components/global/use-account-center', () => ({
  useAccountCenter: () => ({
    connected: true,
    address: '0x00000000000000000000000000000000000000aa',
  }),
}));

import { useTxConfirm } from '../../components/global/tx-confirm-dialog';

const EOA = '0x00000000000000000000000000000000000000aa' as Hex;

function spec(quoteId: string) {
  return {
    expectedChainId: 421614,
    account: EOA,
    batchCallData: '0x1234' as Hex,
    kernel: '0xd6CEDDe84be40893d153Be9d467CD6aD37875b28' as Hex,
    quoteId,
    minOutput: '100',
    slippageBps: 50,
    deadline: Math.floor(Date.now() / 1000) + 3600,
    manifestVersion: 'test',
    writeScope: { kind: 'verse', chainId: 421614, verseId: '1' },
  };
}

function flow() {
  return {
    walletKind: 'embedded',
    display: 'idle',
    reset: () => undefined,
    running: false,
    executeDirect: H.executeDirect,
    executeSession: H.executeSession,
  } as unknown as Parameters<typeof useTxConfirm>[1];
}

function Harness({ api }: { api: { flow: TxConfirmFlow | null } }): null {
  api.flow = useTxConfirm('en', flow());
  return null;
}

let api: { flow: TxConfirmFlow | null } = { flow: null };

async function stage(options?: TxConfirmOptions): Promise<void> {
  await act(async () => {
    await api.flow!.request(spec('staged') as never, options);
  });
}

async function execute(): Promise<void> {
  await act(async () => {
    await api.flow!.execute();
  });
}

beforeEach(() => {
  H.executeSession.mockClear();
  H.executeDirect.mockClear();
  api = { flow: null };
});

afterEach(() => {
  cleanup();
});

describe('confirm-time revalidation', () => {
  it('stages the fresh spec instead of signing a moved quote', async () => {
    render(createElement(Harness, { api }));
    const revalidate = vi.fn(async () => spec('fresh') as never);
    await stage({ revalidate });
    await execute();
    expect(revalidate).toHaveBeenCalledTimes(1);
    expect(H.executeSession).not.toHaveBeenCalled();
    expect(api.flow!.pendingSpec?.quoteId).toBe('fresh');
    expect(api.flow!.priceNote).toBe('refreshed');
  });

  it('signs once the fresh market still meets the staged spec', async () => {
    render(createElement(Harness, { api }));
    const revalidate = vi.fn(async () => null);
    await stage({ revalidate });
    await execute();
    expect(H.executeSession).toHaveBeenCalledTimes(1);
    expect(api.flow!.priceNote).toBeNull();
  });

  it('keeps the window open when the re-check cannot run', async () => {
    render(createElement(Harness, { api }));
    const revalidate = vi.fn(async () => {
      throw new Error('rpc down');
    });
    await stage({ revalidate });
    await execute();
    expect(H.executeSession).not.toHaveBeenCalled();
    expect(api.flow!.priceNote).toBe('unavailable');
    expect(api.flow!.pendingSpec?.quoteId).toBe('staged');
  });

  it('skips the re-check for writes that carry no option', async () => {
    render(createElement(Harness, { api }));
    await stage();
    await execute();
    expect(H.executeSession).toHaveBeenCalledTimes(1);
  });
});
