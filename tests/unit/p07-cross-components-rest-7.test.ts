// @vitest-environment jsdom
// sameTiers ignores the tier fee (= gasLimit * maxFee). When a new window measures a
// different gasLimit while the fee market is unchanged, the previous window's tiers are
// kept, so the displayed fee/rowValue stays at the old gas limit's cost while the new
// gasLimit is the one sent as the gas override.
import { render, waitFor } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Hex } from 'viem';

import { useGasQuote, type GasQuote } from '../../components/global/use-gas-quote';

const limits = vi.hoisted(() => ({ next: 400_000n }));
const resolveSpy = vi.hoisted(() =>
  vi.fn(async (_input: unknown) => {
    const value = limits.next;
    limits.next = 800_000n;
    return value;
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
    // Static fee market across both windows: floor 0.1 gwei, no feeHistory.
    if (method === 'eth_gasPrice') return '0x5f5e100';
    if (method === 'eth_feeHistory') return null;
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
  onQuote,
  onResolved,
}: {
  token: string;
  onQuote: (q: GasQuote) => void;
  onResolved: (v: { gasLimit?: bigint } | null) => void;
}) {
  const quote = useGasQuote({
    locale: 'en',
    chainId: 11155111,
    eoa: EOA,
    kernel: KERNEL,
    data: '0x1234' as Hex,
    active: true,
    resetToken: token,
    onResolved,
  });
  onQuote(quote);
  return null;
}

afterEach(() => {
  vi.restoreAllMocks();
  limits.next = 400_000n;
});

describe('useGasQuote tiers refresh when only the gasLimit changes', () => {
  it('recomputes the displayed fee when the new window measures a different gasLimit on an unchanged fee market', async () => {
    let quote: GasQuote | null = null;
    let lastResolved: { gasLimit?: bigint } | null = null;
    const onResolved = vi.fn((v: { gasLimit?: bigint } | null) => {
      lastResolved = v;
    });
    const onQuote = (q: GasQuote) => {
      quote = q;
    };

    const view = render(createElement(Harness, { token: 'window-a', onQuote, onResolved }));
    await waitFor(() => expect(quote?.ready).toBe(true));
    await waitFor(() => expect(lastResolved?.gasLimit).toBe(400_000n));
    // Window A: market fee = 400_000 * 0.125 gwei = 0.00005 ETH.
    expect(quote!.options.find((o) => o.key === 'market')?.fee).toBe('0.00005');

    // Window B measures twice the gas limit on the exact same fee market.
    view.rerender(createElement(Harness, { token: 'window-b', onQuote, onResolved }));
    await waitFor(() => expect(lastResolved?.gasLimit).toBe(800_000n));

    // The fee must track the limit actually being sent: 800_000 * 0.125 gwei = 0.0001 ETH.
    expect(quote!.options.find((o) => o.key === 'market')?.fee).toBe('0.0001');
    expect(quote!.rowValue).toBe('0.0001 ETH');
    view.unmount();
  });
});
