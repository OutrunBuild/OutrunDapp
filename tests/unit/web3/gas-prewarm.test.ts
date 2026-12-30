// @vitest-environment jsdom
// Layer 2 · gas prewarm: while the user types, the fee for the write they are about to
// submit is measured once and kept for a short window. The confirm window then opens with
// the fee already in place — no placeholder frame, Confirm enabled at once. A stale entry
// (past the window) is never served, and a failed measure stores nothing.
import { createElement, useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hex } from 'viem';
import { act, render } from '@testing-library/react';

import type { Eip1193ProviderLike } from '../../../lib/web3/active-provider';

const rpc = vi.hoisted(() => ({
  methods: [] as string[],
  estimateCalls: 0,
  code: '0x' as string,
  provider: null as Eip1193ProviderLike | null,
}));
const resolveSpy = vi.hoisted(() => vi.fn(async (_input: unknown) => 400_000n));

vi.mock('../../../lib/web3/viem-type4-adapter', () => ({ resolveType4GasLimit: resolveSpy }));
vi.mock('../../../lib/web3/native-price', () => ({ readNativeUsdPrice: async () => null }));
vi.mock('../../../components/global/use-privy-wallet', () => ({
  useWalletList: () => ({
    wallets: [{ address: '0x1111111111111111111111111111111111111111', walletClientType: 'privy' }],
    ready: true,
  }),
  useWalletAuthorization: () => ({ signAuthorization: vi.fn() }),
}));
vi.mock('../../../lib/web3/active-provider', () => ({
  useActiveEip1193Provider: () => rpc.provider,
  // The wallet-list seam picks its implementation at module evaluation time.
  isWeb3Configured: () => true,
}));

import {
  gasPrewarmKey,
  invalidateGasPrewarms,
  prewarmGasQuote,
  readGasPrewarm,
  GAS_PREWARM_TTL_MS,
  GAS_REFRESH_MS,
  useGasQuote,
  type GasPrewarmInput,
  type GasQuote,
} from '../../../components/global/use-gas-quote';

const CHAIN = 11155111;
const EOA = '0x1111111111111111111111111111111111111111' as Hex;
const TARGET = '0xA9b08D52D00B00fEB8c09FECF614aa415141d90D' as Hex;
const DIRECT = { to: TARGET, data: '0x1234' as Hex };

function provider(reportedChain = CHAIN): Eip1193ProviderLike {
  const p: Eip1193ProviderLike = {
    request: async ({ method }: { method: string }) => {
      rpc.methods.push(method);
      if (method === 'eth_chainId') return `0x${reportedChain.toString(16)}`;
      if (method === 'eth_estimateGas') {
        rpc.estimateCalls += 1;
        return '0x86470'; // 550,000
      }
      if (method === 'eth_getCode') return rpc.code;
      if (method === 'eth_gasPrice') return '0x5f5e100';
      if (method === 'eth_feeHistory') {
        return {
          oldestBlock: '0x1',
          baseFeePerGas: ['0x3b9aca00', '0x3b9aca00'],
          gasUsedRatio: [0.5],
          reward: [['0x5f5e100', '0x77359400', '0x9502f900']],
        };
      }
      throw new Error(`unexpected ${method}`);
    },
  };
  rpc.provider = p;
  return p;
}

const input = (overrides: Partial<GasPrewarmInput> = {}): GasPrewarmInput => ({
  provider: provider(),
  chainId: CHAIN,
  eoa: EOA,
  kernel: null,
  data: null,
  direct: DIRECT,
  ...overrides,
});

beforeEach(() => {
  invalidateGasPrewarms();
  rpc.code = '0x';
  rpc.methods = [];
  rpc.estimateCalls = 0;
  resolveSpy.mockClear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('prewarmGasQuote: measured once, served inside the window', () => {
  it('stores nothing when the wallet sits on another chain', async () => {
    const p = provider(84532);
    await prewarmGasQuote(input({ provider: p }));
    expect(readGasPrewarm(gasPrewarmKey(input({ provider: p })))).toBeNull();
    expect(rpc.estimateCalls).toBe(0);
  });

  it('measures once per fingerprint and serves the same fee back', async () => {
    const p = provider();
    const spec = input({ provider: p });
    await prewarmGasQuote(spec);

    const warm = readGasPrewarm(gasPrewarmKey(spec));
    // A plain EOA: 1.2× the node's estimate, no delegation margin.
    expect(warm?.limit).toBe((550_000n * 120n) / 100n);
    expect(warm?.tiers).toHaveLength(3);

    await prewarmGasQuote(spec);
    expect(rpc.estimateCalls).toBe(1);
  });

  it('never serves an entry older than the window', async () => {
    let now = 1_000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const spec = input();
    await prewarmGasQuote(spec);
    now += GAS_PREWARM_TTL_MS + 1;
    expect(readGasPrewarm(gasPrewarmKey(spec))).toBeNull();
    // The expired entry is gone, not just hidden: a later read re-measures.
    now += 1;
    await prewarmGasQuote(input({ provider: spec.provider }));
    expect(rpc.estimateCalls).toBe(2);
  });

  it('keys by chain and calldata: another write is another entry', async () => {
    const first = input();
    await prewarmGasQuote(first);
    const other = input({ direct: { ...DIRECT, data: '0x5678' as Hex } });
    expect(gasPrewarmKey(other)).not.toBe(gasPrewarmKey(first));
    expect(readGasPrewarm(gasPrewarmKey(other))).toBeNull();
  });

  it('stores nothing when the measure fails, and never throws', async () => {
    const failing: Eip1193ProviderLike = {
      request: async ({ method }: { method: string }) => {
        rpc.methods.push(method);
        // Answer the chain gate and the fee-market reads so measurement is actually reached;
        // throw only from the gas estimate the measurement depends on.
        if (method === 'eth_chainId') return `0x${CHAIN.toString(16)}`;
        if (method === 'eth_getCode') return rpc.code;
        if (method === 'eth_gasPrice') return '0x5f5e100';
        if (method === 'eth_feeHistory') {
          return {
            oldestBlock: '0x1',
            baseFeePerGas: ['0x3b9aca00', '0x3b9aca00'],
            gasUsedRatio: [0.5],
            reward: [['0x5f5e100', '0x77359400', '0x9502f900']],
          };
        }
        if (method === 'eth_estimateGas') {
          rpc.estimateCalls += 1;
          // A coded JSON-RPC error: viem retries bare unknown errors, which would obscure
          // the "the measurement ran and rejected exactly once" assertion below.
          throw Object.assign(new Error('node down'), { code: -32000 });
        }
        throw new Error(`unexpected ${method}`);
      },
    };
    const spec = input({ provider: failing });
    await expect(prewarmGasQuote(spec)).resolves.toBeUndefined();
    expect(rpc.methods).toContain('eth_estimateGas');
    expect(rpc.estimateCalls).toBe(1);
    expect(readGasPrewarm(gasPrewarmKey(spec))).toBeNull();
  });

  it('keeps the cache bounded: past the cap the oldest entry is dropped', async () => {
    for (let i = 0; i < 9; i++) {
      await prewarmGasQuote(
        input({ direct: { ...DIRECT, data: `0x${i.toString(16).padStart(4, '0')}` as Hex } }),
      );
    }
    const first = input({ provider: provider(), direct: { ...DIRECT, data: '0x0000' as Hex } });
    // The oldest was the first one measured ("0x0000" went in first) — re-measure it.
    expect(readGasPrewarm(gasPrewarmKey(first))).toBeNull();
  });

  it('drops everything on invalidate (a send ends, the market may have moved)', async () => {
    const spec = input();
    await prewarmGasQuote(spec);
    invalidateGasPrewarms();
    expect(readGasPrewarm(gasPrewarmKey(spec))).toBeNull();
  });

  it('stores nothing when the chain probe itself fails', async () => {
    const noChainProbe: Eip1193ProviderLike = {
      request: async ({ method }: { method: string }) => {
        rpc.methods.push(method);
        throw new Error(`unexpected ${method}`);
      },
    };
    const spec = input({ provider: noChainProbe });
    await prewarmGasQuote(spec);
    expect(rpc.methods).toEqual(['eth_chainId']);
    expect(rpc.estimateCalls).toBe(0);
    expect(readGasPrewarm(gasPrewarmKey(spec))).toBeNull();
  });

  it('a late result from before the invalidate does not land', async () => {
    const slowProvider = (gate: Promise<void>): Eip1193ProviderLike => ({
      request: async ({ method }: { method: string }) => {
        await gate;
        rpc.methods.push(method);
        if (method === 'eth_chainId') return `0x${CHAIN.toString(16)}`;
        if (method === 'eth_estimateGas') {
          rpc.estimateCalls += 1;
          return '0x86468'; // 550,000
        }
        if (method === 'eth_getCode') return rpc.code;
        if (method === 'eth_gasPrice') return '0x5f5e100';
        if (method === 'eth_feeHistory') {
          return { baseFeePerGas: ['0x3b9aca00'], gasUsedRatio: [], reward: [] };
        }
        throw new Error(`unexpected ${method}`);
      },
    });

    // Positive control: without an invalidate the same slow provider reaches measurement and
    // stores a fee, so the late-result null below is falsifiable.
    let releaseControl!: () => void;
    const controlGate = new Promise<void>((resolve) => {
      releaseControl = resolve;
    });
    const controlSpec = input({ provider: slowProvider(controlGate) });
    const controlWarm = prewarmGasQuote(controlSpec);
    releaseControl();
    await controlWarm;
    expect(rpc.estimateCalls).toBe(1);
    expect(readGasPrewarm(gasPrewarmKey(controlSpec))).not.toBeNull();

    // Invalidate while the measurement is parked on the gate: the generation guard must drop
    // the late result instead of storing it.
    invalidateGasPrewarms();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const spec = input({ provider: slowProvider(gate) });
    const warm = prewarmGasQuote(spec);
    invalidateGasPrewarms();
    release();
    await warm;
    expect(rpc.estimateCalls).toBe(2);
    expect(readGasPrewarm(gasPrewarmKey(spec))).toBeNull();
  });
});

describe('signing before intent', () => {
  const KERNEL = '0xd6CEDDe84be40893d153Be9d467CD6aD37875b28' as Hex;
  const DELEGATED = '0xef0100' + '11'.repeat(20);

  it('does not prewarm a session write for an undelegated account (no silent 7702 signature)', async () => {
    const sign = vi.fn(async () => null);
    const spec = input({
      kernel: KERNEL,
      data: '0x1234' as Hex,
      direct: null,
      previewAuthorization: sign,
    });
    await prewarmGasQuote(spec);
    // The account carries no delegation yet: pricing it would need a signature the user
    // did not ask for. The window measures (and signs) only after the click.
    expect(sign).not.toHaveBeenCalled();
    expect(resolveSpy).not.toHaveBeenCalled();
    expect(readGasPrewarm(gasPrewarmKey(spec))).toBeNull();
  });

  it('prewarms a delegated account (no signature is needed there)', async () => {
    rpc.code = DELEGATED;
    const sign = vi.fn(async () => null);
    const spec = input({
      kernel: KERNEL,
      data: '0x1234' as Hex,
      direct: null,
      previewAuthorization: sign,
    });
    await prewarmGasQuote(spec);
    expect(sign).toHaveBeenCalledTimes(1);
    expect(resolveSpy).toHaveBeenCalledTimes(1);
    expect(readGasPrewarm(gasPrewarmKey(spec))).not.toBeNull();
  });
});

describe('the confirm window opens with the prewarmed fee already in place', () => {
  // Effects only run for committed renders: the first entry is the window's first paint,
  // not the render-phase pass React discards when the seed lands.
  function Harness({
    onCommit,
    onQuote,
  }: {
    onCommit: (ready: boolean) => void;
    onQuote: (quote: GasQuote) => void;
  }): null {
    const quote = useGasQuote({
      locale: 'en',
      chainId: CHAIN,
      eoa: EOA,
      kernel: null,
      data: null,
      direct: DIRECT,
      active: true,
      resetToken: 'window-1',
      nativeUsdPrice: null,
      onResolved: () => {},
    });
    onQuote(quote);
    useEffect(() => {
      onCommit(quote.ready);
    }, [quote.ready, onCommit]);
    return null;
  }

  it('is ready on the first committed render and never re-measures the limit', async () => {
    await prewarmGasQuote(input());
    expect(rpc.estimateCalls).toBe(1);
    rpc.methods = [];

    const committed: boolean[] = [];
    let latest: GasQuote | null = null;
    const view = render(
      createElement(Harness, {
        onCommit: (ready: boolean) => {
          committed.push(ready);
        },
        onQuote: (quote: GasQuote) => {
          latest = quote;
        },
      }),
    );

    expect(committed[0]).toBe(true);
    expect(latest!.options).toHaveLength(3);
    // Fresh prewarm hit: 0 immediate duplicate RPCs on dialog open.
    expect(rpc.methods).toEqual([]);
    expect(rpc.estimateCalls).toBe(1);
    view.unmount();
  });

  it('skips immediate load on prewarm hit and refreshes fee market after GAS_REFRESH_MS', async () => {
    vi.useFakeTimers();
    try {
      await prewarmGasQuote(input());
      expect(rpc.estimateCalls).toBe(1);
      rpc.methods = [];

      const view = render(
        createElement(Harness, {
          onCommit: () => {},
          onQuote: () => {},
        }),
      );

      // No immediate duplicate fee-market reads right after a fresh prewarm.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(GAS_REFRESH_MS - 1);
      });
      expect(rpc.methods).toEqual([]);
      expect(rpc.estimateCalls).toBe(1);

      // Once GAS_REFRESH_MS elapses, refresh fee market only (limit remains cached).
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(rpc.methods).toEqual(['eth_gasPrice', 'eth_feeHistory']);
      expect(rpc.estimateCalls).toBe(1);
      view.unmount();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('a window opened while the prewarm is still measuring', () => {
  function Harness({
    onCommit,
    onQuote,
  }: {
    onCommit: (ready: boolean) => void;
    onQuote: (quote: GasQuote) => void;
  }): null {
    const quote = useGasQuote({
      locale: 'en',
      chainId: CHAIN,
      eoa: EOA,
      kernel: null,
      data: null,
      direct: DIRECT,
      active: true,
      resetToken: 'opened-while-measuring',
      nativeUsdPrice: null,
      onResolved: () => {},
    });
    onQuote(quote);
    useEffect(() => {
      onCommit(quote.ready);
    }, [quote.ready, onCommit]);
    return null;
  }
  it('waits for that measurement instead of running a second one', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const slow = provider();
    const inner = slow.request;
    slow.request = async (args: { method: string }) => {
      if (args.method === 'eth_estimateGas') await gate;
      return inner(args);
    };
    const spec = input({ provider: slow });
    const flight = prewarmGasQuote(spec);

    const committed: boolean[] = [];
    let latest: GasQuote | null = null;
    const view = render(
      createElement(Harness, {
        onCommit: (ready: boolean) => committed.push(ready),
        onQuote: (quote: GasQuote) => {
          latest = quote;
        },
      }),
    );
    release();
    await act(async () => {
      await flight;
    });
    await act(async () => {
      await Promise.resolve();
    });

    // One measurement for both: the window consumed the flight instead of duplicating it.
    expect(rpc.estimateCalls).toBe(1);
    expect(latest!.ready).toBe(true);
    view.unmount();
  });
});
