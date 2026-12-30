// @vitest-environment jsdom
// Lifecycle regression: a custom (possibly invalid) gas selection must not survive into
// the next review window — otherwise every new window opens with Confirm pre-blocked.
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { createElement, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hex } from 'viem';

import {
  GAS_REFRESH_MS,
  isCustomGasValid,
  useGasQuote,
  type GasQuote,
} from '../../../components/global/use-gas-quote';

vi.mock('../../../components/global/use-privy-wallet', () => ({
  useWalletList: () => ({
    wallets: [{ address: '0x1111111111111111111111111111111111111111', walletClientType: 'privy' }],
    ready: true,
  }),
  useWalletAuthorization: () => ({ signAuthorization: vi.fn() }),
}));

const resolveSpy = vi.hoisted(() => vi.fn(async (_input: unknown) => 400_000n));

// Mutable RPC answers for the direct-branch tests; the shared provider mock dispatches
// on these so each case can stage its own estimate/delegation standing.
const providerRpc = vi.hoisted(() => ({
  code: '0x' as string,
  estimateGas: '0x0' as string,
  onRequest: null as ((method: string) => Promise<unknown>) | null,
}));

const sharedProvider = vi.hoisted(() => ({
  request: async ({ method }: { method: string }) => {
    if (providerRpc.onRequest) return providerRpc.onRequest(method);
    if (method === 'eth_gasPrice') return '0x5f5e100';
    if (method === 'eth_feeHistory') return null;
    if (method === 'eth_maxPriorityFeePerGas') return '0x5f5e100';
    if (method === 'eth_getBlockByNumber') return { baseFeePerGas: '0x0' };
    if (method === 'eth_getCode') return providerRpc.code;
    if (method === 'eth_estimateGas') return providerRpc.estimateGas;
    throw new Error(`unexpected ${method}`);
  },
}));

vi.mock('../../../lib/web3/active-provider', () => ({
  // The wallet-list seam picks its implementation at module evaluation time.
  isWeb3Configured: () => true,
  useActiveEip1193Provider: () => sharedProvider,
}));

vi.mock('../../../lib/web3/viem-type4-adapter', () => ({
  resolveType4GasLimit: resolveSpy,
}));

vi.mock('../../../lib/web3/native-price', () => ({
  readNativeUsdPrice: async () => null,
}));

const EOA = '0x1111111111111111111111111111111111111111' as Hex;
const KERNEL = '0xd6CEDDe84be40893d153Be9d467CD6aD37875b28' as Hex;

const windowPublished: Array<{ gasLimit: bigint } | null> = [];
const recordWindowResolved = (value: { gasLimit: bigint } | null) => {
  windowPublished.push(value);
};

function Harness({ onQuote }: { onQuote: (q: GasQuote) => void }) {
  const [active, setActive] = useState(true);
  const quote = useGasQuote({
    locale: 'en',
    chainId: 11155111,
    eoa: EOA,
    kernel: KERNEL,
    data: '0x1234' as Hex,
    active,
    resetToken: active,
    onResolved: recordWindowResolved,
  });
  onQuote(quote);
  return createElement('button', { type: 'button', onClick: () => setActive((v) => !v) }, 'toggle');
}

describe('isCustomGasValid', () => {
  it('requires a positive total that covers the next base fee', () => {
    expect(isCustomGasValid({ base: 0n, tip: 100n, nextBase: 0n })).toBe(true); // BSC, base 0
    expect(isCustomGasValid({ base: 0n, tip: 0n, nextBase: 0n })).toBe(false);
    expect(isCustomGasValid({ base: 10n, tip: 5n, nextBase: 20n })).toBe(false); // under base fee
    expect(isCustomGasValid({ base: 20n, tip: 5n, nextBase: 20n })).toBe(true);
    expect(isCustomGasValid({ base: null, tip: 5n, nextBase: 20n })).toBe(false);
  });
});

describe('useGasQuote window lifecycle', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    providerRpc.onRequest = null;
  });

  it('resets a custom selection to the average preset when a new window opens', async () => {
    let quote: GasQuote | null = null;
    const { getByText, unmount } = render(
      createElement(Harness, {
        onQuote: (q: GasQuote) => {
          quote = q;
        },
      }),
    );

    await waitFor(() => expect(quote?.ready).toBe(true));

    // Invalid custom price (empty priority) — the state a user can leave behind.
    act(() => quote!.toggleCustom());
    act(() => quote!.setBase('0.1'));
    act(() => quote!.setTip(''));
    await waitFor(() => expect(quote!.mode).toBe('custom'));
    expect(quote!.invalid).toBe(true);

    // Close the window (active=false), then open a fresh one.
    act(() => getByText('toggle').click());
    act(() => getByText('toggle').click());

    await waitFor(() => expect(quote!.mode).toBe('market'));
    expect(quote!.invalid).toBe(false);

    // The polling interval reads `document`; unmounting clears it before the jsdom
    // environment tears down (otherwise it can fire with no window and surface as an
    // unhandled error).
    unmount();
  });
});

describe('useGasQuote — first (undelegated) write sizing', () => {
  const AUTH = {
    chainId: 11155111,
    address: KERNEL,
    nonce: 8,
    r: ('0x' + 'ab'.repeat(32)) as Hex,
    s: ('0x' + 'cd'.repeat(32)) as Hex,
    yParity: 0,
  };
  type Preview = { authorization: typeof AUTH; nonce: number } | null;

  function PreviewHarness({
    sign,
    onResolved,
    onQuote,
  }: {
    sign: (kernel: Hex) => Promise<Preview>;
    onResolved: (value: { gasLimit?: bigint } | null) => void;
    onQuote?: (quote: GasQuote) => void;
  }) {
    const quote = useGasQuote({
      locale: 'en',
      chainId: 11155111,
      eoa: EOA,
      kernel: KERNEL,
      data: '0x1234' as Hex,
      active: true,
      resetToken: 'first-write',
      previewAuthorization: sign,
      onResolved,
    });
    onQuote?.(quote);
    return null;
  }

  it('quotes the batch with the preview authorization at the preview nonce', async () => {
    const sign = vi.fn(async () => ({ authorization: AUTH, nonce: 7 }));
    resolveSpy.mockClear();
    const published: Array<{ gasLimit?: bigint } | null> = [];
    const onResolved = (value: { gasLimit?: bigint } | null) => {
      published.push(value);
    };
    const view = render(createElement(PreviewHarness, { sign, onResolved }));
    await waitFor(() => expect(sign).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(resolveSpy).toHaveBeenCalled());
    const args = resolveSpy.mock.calls.at(-1)![0] as {
      authorizationList?: unknown[];
      authorizationCount?: number;
      nonce?: number;
    };
    expect(sign).toHaveBeenCalledWith(KERNEL, 11155111);
    expect(args.authorizationList).toHaveLength(1);
    expect(args.authorizationCount).toBe(1);
    // Quote and send must describe the same request: the estimated nonce is the one the
    // authorization is valid at, not the node's default.
    expect(args.nonce).toBe(7);
    await waitFor(() => expect(published.some((value) => value?.gasLimit != null)).toBe(true));
    view.unmount();
  });

  it('a rejected preview publishes no limit instead of the intrinsic floor', async () => {
    resolveSpy.mockClear();
    const sign = vi.fn(async (): Promise<Preview> => {
      throw new Error('signer refused');
    });
    const published: Array<{ gasLimit?: bigint } | null> = [];
    let quote: GasQuote | null = null;
    const currentQuote = (): GasQuote | null => quote;
    const onResolved = (value: { gasLimit?: bigint } | null) => {
      published.push(value);
    };
    const onQuote = (q: GasQuote) => {
      quote = q;
    };
    const view = render(createElement(PreviewHarness, { sign, onResolved, onQuote }));
    await waitFor(() => expect(sign).toHaveBeenCalled());
    await waitFor(() => expect(currentQuote()?.failed).toBe(true));
    // Nothing is published from a probe that never saw the delegation, and Confirm stays
    // locked: no limit, no fee tiers, no ready fee row.
    expect(resolveSpy).not.toHaveBeenCalled();
    expect(published.every((value) => value?.gasLimit == null)).toBe(true);
    expect(currentQuote()?.ready).toBe(false);
    expect(currentQuote()?.options).toEqual([]);
    expect(currentQuote()?.rowValue).toBe('—');
    view.unmount();
  });
});

describe('useGasQuote — direct write gas sizing', () => {
  const TARGET = '0xA9b08D52D00B00fEB8c09FECF614aa415141d90D' as Hex;
  const DIRECT_SPEC = { to: TARGET, data: '0x1234' as Hex };
  // 546,493 — the wallet-priced (codeless) estimate Sepolia reported for the delegated
  // requestRedeem that OOG'd on-chain as 655,791 = 546,493 × 1.2.
  const ESTIMATE = '0x856bd' as string;

  function DirectHarness({
    onOverride,
    onQuote,
  }: {
    onOverride: (value: { gasLimit: bigint } | null) => void;
    onQuote?: (quote: GasQuote) => void;
  }) {
    const quote = useGasQuote({
      locale: 'en',
      chainId: 11155111,
      eoa: EOA,
      kernel: KERNEL,
      data: null,
      direct: DIRECT_SPEC,
      active: true,
      resetToken: 'direct-write',
      nativeUsdPrice: null,
      onResolved: onOverride,
    });
    onQuote?.(quote);
    return null;
  }

  afterEach(() => {
    cleanup();
    providerRpc.onRequest = null;
  });

  it('pads the quote-shortfall margin onto the underestimated estimate when delegated', async () => {
    providerRpc.code = '0xef010063c0c19a282a1b52b07dd5a65b58948a07dae32b';
    providerRpc.estimateGas = ESTIMATE;
    let published: { gasLimit: bigint } | null = null;
    const view = render(
      createElement(DirectHarness, {
        onOverride: (value: { gasLimit: bigint } | null) => {
          published = value;
        },
      }),
    );
    await waitFor(() => expect(published).not.toBeNull());
    // 1.2× alone rebuilds the on-chain OOG (655,791 < the ~658.6k single-shave minimum);
    // the margin carries the ~98k quote shortfall the wallet estimate never saw.
    expect(published!.gasLimit).toBe((546_493n * 120n) / 100n + 200_000n);
    view.unmount();
  });

  it('quotes a plain EOA without the margin', async () => {
    providerRpc.code = '0x';
    providerRpc.estimateGas = ESTIMATE;
    let published: { gasLimit: bigint } | null = null;
    const view = render(
      createElement(DirectHarness, {
        onOverride: (value: { gasLimit: bigint } | null) => {
          published = value;
        },
      }),
    );
    await waitFor(() => expect(published).not.toBeNull());
    expect(published!.gasLimit).toBe((546_493n * 120n) / 100n);
    view.unmount();
  });

  it('dispatches eth_estimateGas and eth_getCode in parallel (1 sequential RTT)', async () => {
    let releaseEstimate!: () => void;
    const estimateGate = new Promise<void>((resolve) => {
      releaseEstimate = resolve;
    });
    let getCodeDispatchedBeforeEstimateResolved = false;
    let estimateResolved = false;

    providerRpc.onRequest = async (method) => {
      if (method === 'eth_gasPrice') return '0x5f5e100';
      if (method === 'eth_feeHistory') return null;
      if (method === 'eth_estimateGas') {
        await estimateGate;
        estimateResolved = true;
        return ESTIMATE;
      }
      if (method === 'eth_getCode') {
        getCodeDispatchedBeforeEstimateResolved = !estimateResolved;
        return '0x';
      }
      throw new Error(`unexpected ${method}`);
    };

    let published: { gasLimit: bigint } | null = null;
    const view = render(
      createElement(DirectHarness, {
        onOverride: (value: { gasLimit: bigint } | null) => {
          published = value;
        },
      }),
    );

    await waitFor(() => expect(getCodeDispatchedBeforeEstimateResolved).toBe(true));
    releaseEstimate();
    await waitFor(() => expect(published).not.toBeNull());
    expect(published!.gasLimit).toBe((546_493n * 120n) / 100n);
    view.unmount();
  });

  it('preserves eth_estimateGas error even when eth_getCode rejects first', async () => {
    let releaseEstimate!: () => void;
    const estimateGate = new Promise<void>((resolve) => {
      releaseEstimate = resolve;
    });
    let getCodeRejected = false;

    providerRpc.onRequest = async (method) => {
      if (method === 'eth_gasPrice') return '0x5f5e100';
      if (method === 'eth_feeHistory') return null;
      if (method === 'eth_getCode') {
        getCodeRejected = true;
        throw Object.assign(new Error('network timeout'), { code: -32603 });
      }
      if (method === 'eth_estimateGas') {
        await estimateGate;
        throw Object.assign(new Error('execution reverted: InsufficientBalance'), { code: -32000 });
      }
      throw new Error(`unexpected ${method}`);
    };

    let quote: GasQuote | null = null;
    const view = render(
      createElement(DirectHarness, {
        onOverride: () => {},
        onQuote: (q: GasQuote) => {
          quote = q;
        },
      }),
    );

    await waitFor(() => expect(getCodeRejected).toBe(true));
    releaseEstimate();
    await waitFor(() => expect(quote?.failed).toBe(true));
    expect(quote!.failureKind).toBe('reverted');
    view.unmount();
  });
});

describe('useGasQuote — completion-paced polling and visibility gating', () => {
  let visibility: DocumentVisibilityState = 'visible';

  function setVisibility(next: DocumentVisibilityState): void {
    visibility = next;
    document.dispatchEvent(new Event('visibilitychange'));
  }

  beforeEach(() => {
    vi.useFakeTimers();
    visibility = 'visible';
    providerRpc.onRequest = null;
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => visibility,
    });
  });

  afterEach(() => {
    cleanup();
    providerRpc.onRequest = null;
    vi.useRealTimers();
    delete (document as { visibilityState?: unknown }).visibilityState;
  });

  function PollHarness() {
    useGasQuote({
      locale: 'en',
      chainId: 11155111,
      eoa: EOA,
      kernel: KERNEL,
      data: '0x1234' as Hex,
      active: true,
      resetToken: 'poll-test',
      nativeUsdPrice: null,
      onResolved: () => {},
    });
    return null;
  }

  it('never overlaps slow wallet RPC ticks and paces the next tick from completion', async () => {
    let gasPriceCalls = 0;
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    providerRpc.onRequest = async (method) => {
      if (method === 'eth_gasPrice') {
        gasPriceCalls += 1;
        if (gasPriceCalls === 1) await firstGate;
        return '0x5f5e100';
      }
      if (method === 'eth_feeHistory') return null;
      throw new Error(`unexpected ${method}`);
    };

    const view = render(createElement(PollHarness));
    expect(gasPriceCalls).toBe(1);

    // Advance past GAS_REFRESH_MS while first RPC is still pending: must NOT overlap.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(GAS_REFRESH_MS * 2);
    });
    expect(gasPriceCalls).toBe(1);

    // Complete first RPC; next tick must wait a full GAS_REFRESH_MS after completion.
    await act(async () => {
      releaseFirst();
      await vi.advanceTimersByTimeAsync(0);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(GAS_REFRESH_MS - 1);
    });
    expect(gasPriceCalls).toBe(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(gasPriceCalls).toBe(2);
    view.unmount();
  });

  it('pauses while hidden and refreshes immediately on return only if stale', async () => {
    let gasPriceCalls = 0;
    providerRpc.onRequest = async (method) => {
      if (method === 'eth_gasPrice') {
        gasPriceCalls += 1;
        return '0x5f5e100';
      }
      if (method === 'eth_feeHistory') return null;
      throw new Error(`unexpected ${method}`);
    };

    const view = render(createElement(PollHarness));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(gasPriceCalls).toBe(1);

    // Hide briefly (< GAS_REFRESH_MS) and return: still fresh, no immediate RPC.
    setVisibility('hidden');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    setVisibility('visible');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(gasPriceCalls).toBe(1);

    // Hide for longer than GAS_REFRESH_MS: no ticks while hidden, immediate refresh on return.
    setVisibility('hidden');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(GAS_REFRESH_MS * 2);
    });
    expect(gasPriceCalls).toBe(1);

    setVisibility('visible');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(gasPriceCalls).toBe(2);
    view.unmount();
  });
});
