// @vitest-environment jsdom
// Layer 2 contract of useTxConfirm.prewarm: an embedded session write measures its fee with
// the session calldata and the 7702 preview signer; a direct write prices the real call and
// carries no preview; external wallets never prewarm (they confirm inside their own prompt).
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import type { Hex } from 'viem';

import type { TxConfirmFlow } from '../../components/global/tx-confirm-dialog';

const H = vi.hoisted(() => ({
  prewarm: vi.fn(),
  provider: { request: vi.fn() },
}));

vi.mock('../../components/global/use-gas-quote', () => ({
  useGasQuote: () => ({ ready: true, failed: false, invalid: false }),
  prewarmGasQuote: H.prewarm,
}));
vi.mock('../../lib/web3/active-provider', () => ({
  getActiveEip1193Provider: () => H.provider,
  useActiveEip1193Provider: () => H.provider,
  isWeb3Configured: () => true,
}));
vi.mock('../../components/global/use-account-center', () => ({
  useAccountCenter: () => ({
    connected: true,
    address: '0x00000000000000000000000000000000000000AA',
  }),
}));

import { useTxConfirm } from '../../components/global/tx-confirm-dialog';

const EOA = '0x00000000000000000000000000000000000000aa' as Hex;
const KERNEL = '0xd6CEDDe84be40893d153Be9d467CD6aD37875b28' as Hex;

const previewAuthorization = vi.fn(async () => null);

function flow(overrides: Record<string, unknown> = {}) {
  return {
    walletKind: 'embedded',
    display: 'idle',
    previewAuthorization,
    reset: () => undefined,
    running: false,
    executeDirect: vi.fn(),
    executeSession: vi.fn(),
    ...overrides,
  } as unknown as Parameters<typeof useTxConfirm>[1];
}

function Harness({
  tx,
  api,
}: {
  tx: Parameters<typeof useTxConfirm>[1];
  api: { flow: TxConfirmFlow | null };
}): null {
  api.flow = useTxConfirm('en', tx);
  return null;
}

const api: { flow: TxConfirmFlow | null } = { flow: null };

beforeEach(() => {
  H.prewarm.mockClear();
  previewAuthorization.mockClear();
  H.provider.request.mockReset();
  H.provider.request.mockResolvedValue('0xaa36a7');
  api.flow = null;
});

afterEach(() => {
  cleanup();
});

describe('useTxConfirm.prewarm', () => {
  it('measures an embedded session write with its calldata and the preview signer', () => {
    render(createElement(Harness, { tx: flow(), api }));
    api.flow!.prewarm({
      review: { account: EOA, chainId: 1 } as never,
      kernel: KERNEL,
      expectedChainId: 11155111,
      batchCallData: '0x1234' as Hex,
      account: EOA,
    } as never);

    expect(H.prewarm).toHaveBeenCalledWith(
      expect.objectContaining({
        chainId: 11155111,
        eoa: EOA,
        kernel: KERNEL,
        data: '0x1234',
        previewAuthorization,
      }),
    );
    expect(H.prewarm.mock.calls[0]![0]).toMatchObject({ direct: null });
  });

  it('opens the review window for an embedded direct write', async () => {
    const tx = flow();
    render(createElement(Harness, { tx, api }));
    await act(async () => {
      await api.flow!.request({
        review: { account: EOA, chainId: 1 } as never,
        expectedChainId: 11155111,
        batchCallData: '0xabcd' as Hex,
        direct: { to: '0xA9b08D52D00B00fEB8c09FECF614aa415141d90D' as Hex, data: '0xabcd' as Hex },
        account: EOA,
      } as never);
    });
    expect(api.flow!.pendingSpec).not.toBeNull();
    expect(api.flow!.open).toBe(true);
    expect(tx.executeDirect).not.toHaveBeenCalled();
  });

  it('prewarms an embedded direct write with the real call and no preview signer', () => {
    render(createElement(Harness, { tx: flow(), api }));
    api.flow!.prewarm({
      review: { account: EOA, chainId: 1 } as never,
      expectedChainId: 11184532,
      direct: { to: '0xA9b08D52D00B00fEB8c09FECF614aa415141d90D' as Hex, data: '0xabcd' as Hex },
      account: EOA,
    } as never);
    expect(H.prewarm).toHaveBeenCalledTimes(1);
    expect(H.prewarm.mock.calls[0]![0]).toMatchObject({
      chainId: 11184532,
      eoa: EOA,
      direct: { to: '0xA9b08D52D00B00fEB8c09FECF614aa415141d90D', data: '0xabcd' },
    });
    expect(H.prewarm.mock.calls[0]![0]).not.toHaveProperty('previewAuthorization');
  });

  it('skips external wallets: their confirmation is the wallet prompt', () => {
    render(createElement(Harness, { tx: flow({ walletKind: 'external' }), api }));
    api.flow!.prewarm({
      review: { account: EOA } as never,
      expectedChainId: 11155111,
      batchCallData: '0x1234' as Hex,
      account: EOA,
    } as never);
    expect(H.prewarm).not.toHaveBeenCalled();
  });
});
