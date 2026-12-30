// @vitest-environment jsdom
// A new review window whose gas prewarm missed must open on the pending fee row, never
// on the previous window's fee/limit. Opening the next window with stale gas state marks
// the quote ready before the new measurement lands and can hand the old limit to the
// confirm dialog's gasOverride.
import { act, render, waitFor } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hex } from 'viem';

import { useGasQuote, type GasQuote } from '../../components/global/use-gas-quote';

const limits = vi.hoisted(() => ({
  calls: 0,
  pending: null as Promise<bigint> | null,
}));

const resolveSpy = vi.hoisted(() =>
  vi.fn(async (_input: unknown) => {
    limits.calls += 1;
    if (limits.pending) {
      const p = limits.pending;
      limits.pending = null;
      return p;
    }
    return 400_000n;
  }),
);

vi.mock('../../lib/web3/viem-type4-adapter', () => ({ resolveType4GasLimit: resolveSpy }));
vi.mock('../../lib/web3/native-price', () => ({ readNativeUsdPrice: async () => null }));
vi.mock('../../components/global/use-privy-wallet', () => ({
  useWalletList: () => ({
    wallets: [{ address: '0x1111111111111111111111111111111111111111', walletClientType: 'privy' }],
    ready: true,
  }),
  useWalletAuthorization: () => ({ signAuthorization: vi.fn() }),
}));
const provider = vi.hoisted(() => ({
  request: async ({ method }: { method: string }) => {
    if (method === 'eth_gasPrice') return '0x5f5e100';
    if (method === 'eth_feeHistory') return null;
    if (method === 'eth_getCode') return '0x';
    throw new Error(`unexpected ${method}`);
  },
}));

vi.mock('../../lib/web3/active-provider', () => ({
  isWeb3Configured: () => true,
  useActiveEip1193Provider: () => provider,
}));

const EOA = '0x1111111111111111111111111111111111111111' as Hex;
const KERNEL = '0xd6CEDDe84be40893d153Be9d467CD6aD37875b28' as Hex;

function Harness({
  token,
  data,
  onQuote,
  onResolved,
}: {
  token: string;
  data: Hex;
  onQuote: (q: GasQuote) => void;
  onResolved: (v: unknown) => void;
}) {
  const quote = useGasQuote({
    locale: 'en',
    chainId: 11155111,
    eoa: EOA,
    kernel: KERNEL,
    data,
    active: true,
    resetToken: token,
    onResolved,
  });
  onQuote(quote);
  return null;
}

beforeEach(() => {
  limits.calls = 0;
  limits.pending = null;
  resolveSpy.mockClear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('useGasQuote new-window reset on prewarm miss', () => {
  it('a new window whose prewarm missed does not inherit the previous window ready/fee/gas limit', async () => {
    let quote: GasQuote | null = null;
    const lastResolved: { current: { gasLimit?: bigint } | null } = { current: null };
    const readLastResolved = () => lastResolved.current;
    const onResolved = vi.fn((v: unknown) => {
      lastResolved.current = v as { gasLimit?: bigint } | null;
    });
    const onQuote = (q: GasQuote) => {
      quote = q;
    };

    const view = render(
      createElement(Harness, { token: 'window-a', data: '0xaaaa' as Hex, onQuote, onResolved }),
    );
    await waitFor(() => expect(quote?.ready).toBe(true));
    // Leave the first window on a non-default preset so the new-window reset changes mode.
    act(() => quote!.select('fast'));
    await waitFor(() => expect(quote!.mode).toBe('fast'));
    expect(readLastResolved()?.gasLimit).toBe(400_000n);

    // Stage a second write whose prewarm missed; its measurement has not landed yet.
    let release: ((value: bigint) => void) | null = null;
    limits.pending = new Promise<bigint>((resolve) => {
      release = resolve;
    });
    onResolved.mockClear();
    lastResolved.current = null;

    view.rerender(
      createElement(Harness, { token: 'window-b', data: '0xbbbb' as Hex, onQuote, onResolved }),
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    // Contract: a prewarm miss draws the pending row ("A miss draws the pending row as
    // before"); the window is NOT ready with the previous window's fee/limit.
    expect(quote!.ready).toBe(false);
    expect(quote!.rowValue).toBe('—');
    // Nor may the previous window's gas limit be published as this window's override.
    const emittedLimit = readLastResolved()?.gasLimit;
    expect(emittedLimit).not.toBe(400_000n);

    await act(async () => {
      release?.(800_000n);
      await Promise.resolve();
      await Promise.resolve();
    });
    view.unmount();
  });
});
