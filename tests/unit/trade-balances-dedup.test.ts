// @vitest-environment jsdom
// sharedVerseProbe dedup contract tests (no chain): concurrent same-key callers join ONE
// network run, distinct keys run apart, a shared failure rejects every joiner and clears the
// in-flight slot so the next call starts fresh. The probe rides the chain-scoped browser
// RPC (wallet-independent read), so the mocks pin the browser client, the chain config and
// the verse address resolution.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { useLayoutEffect } from 'react';
import type { Hex } from 'viem';

import { sharedVerseProbe, useVerseBalances } from '../../components/verse/trade-balances';

const wallet = vi.hoisted(() => ({ address: null as string | null, nonce: 0 }));
vi.mock('../../components/global/use-account-center', () => ({
  useAccountCenter: () => ({ address: wallet.address }),
}));
vi.mock('../../components/global/verse-write-signal', () => ({
  useVerseWriteNonce: () => wallet.nonce,
}));

const ZERO = '0x0000000000000000000000000000000000000000' as const;
const MEMECOIN = '0x1111111111111111111111111111111111111111' as const;
const UASSET = '0x2222222222222222222222222222222222222222' as const;
const POL = '0x3333333333333333333333333333333333333333' as const;
const ACCOUNT: Hex = '0x4444444444444444444444444444444444444444';
const LAUNCHER = '0x5555555555555555555555555555555555555555' as const;

const rpc = vi.hoisted(() => ({
  multicall: vi.fn(),
  readContract: vi.fn(),
}));
const chainState = vi.hoisted(() => ({ addresses: {} as Record<string, string> }));

vi.mock('../../lib/web3/browser-rpc', () => ({
  getBrowserReadClient: () => ({ multicall: rpc.multicall, readContract: rpc.readContract }),
}));

vi.mock('../../lib/web3/chains', () => ({
  executionChainId: (chainId: number) => chainId,
  getClientChainConfig: () => ({
    status: 'ok',
    config: {
      viemChain: { id: 11155111, name: 'Test Chain' },
      contracts: {
        status: 'deployed',
        abiVersion: 'test',
        addresses: { MemeverseLauncher: LAUNCHER, ...chainState.addresses },
      },
    },
  }),
}));

vi.mock('../../lib/web3/execution-reads', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/web3/execution-reads')>();
  return {
    ...actual,
    readVerseAddresses: async () => ({
      uAsset: UASSET,
      memecoin: MEMECOIN,
      pol: POL,
      yieldVault: ZERO,
      governor: ZERO,
    }),
  };
});

const slotOk = (result: unknown) => ({ status: 'success', result }) as const;

// The probe walks its dependency-ordered batches across awaited seams (verse addresses,
// then the LP resolve, then the core batch); with no splitter/router/psm/vault only the
// core batch fires — 3 core legs × (balanceOf + decimals). Gate its promise to hold the
// run open mid-flight.
const stubSession = () => {
  let release!: (value: unknown) => void;
  const gated = new Promise((resolve) => {
    release = resolve;
  });
  rpc.multicall.mockImplementation(() => gated);
  const settle = () =>
    release(
      Array.from({ length: 6 }, (_, index) =>
        index % 2 === 0 ? slotOk(1_000_000_000_000_000_000n) : slotOk(18),
      ),
    );
  return { settle };
};

const stubRejectingSession = () => {
  rpc.multicall.mockImplementation(() => Promise.reject(new Error('transport down')));
};

// The run only reaches the network after its awaited seams resolve; a macrotask tick lets
// the whole pre-batch chain land before call-count assertions.
const flushProbe = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

const depsOf = (overrides?: Partial<Parameters<typeof sharedVerseProbe>[0]>) => ({
  execChain: 11155111,
  account: ACCOUNT,
  verseId: '42',
  ...overrides,
});

describe('useVerseBalances identity and freshness', () => {
  beforeEach(() => {
    wallet.address = ACCOUNT;
    wallet.nonce = 0;
    rpc.multicall.mockReset();
  });
  afterEach(cleanup);

  it.each(['account', 'verse', 'reserve'])(
    'never commits old values on a %s change',
    async (change) => {
      const first = stubSession();
      const committed: (number | null)[] = [];
      const view = renderHook(
        ({ verseId, uAssetSymbol }) => {
          const value = useVerseBalances({ verseId, chainId: 11155111, uAssetSymbol });
          useLayoutEffect(() => {
            committed.push(value?.memecoin ?? null);
          });
          return value;
        },
        { initialProps: { verseId: '42', uAssetSymbol: 'UUSD' } },
      );
      first.settle();
      await waitFor(() => expect(view.result.current?.memecoin).toBe(1));
      const second = stubSession();
      committed.length = 0;
      if (change === 'account') wallet.address = '0x6666666666666666666666666666666666666666';
      view.rerender({
        verseId: change === 'verse' ? '43' : '42',
        uAssetSymbol: change === 'reserve' ? 'UETH' : 'UUSD',
      });
      const firstCommit = committed[0];
      await act(async () => {
        second.settle();
        await flushProbe();
      });
      expect(firstCommit).toBeNull();
    },
  );

  it.each(['write', 'local'])(
    'starts a new run for a %s refresh and ignores a late pre-write response',
    async (change) => {
      const before = stubSession();
      const view = renderHook(
        (refreshKey) => useVerseBalances({ verseId: '7', chainId: 11155111, refreshKey }),
        { initialProps: 0 },
      );
      await waitFor(() => expect(rpc.multicall).toHaveBeenCalledTimes(1));
      rpc.multicall.mockResolvedValue(
        Array.from({ length: 6 }, (_, index) =>
          index % 2 === 0 ? slotOk(2n * 10n ** 18n) : slotOk(18),
        ),
      );
      if (change === 'write') wallet.nonce += 1;
      view.rerender(change === 'local' ? 1 : 0);
      await act(async () => {
        await flushProbe();
        before.settle();
        await flushProbe();
      });
      expect(view.result.current?.memecoin).toBe(2);
      expect(rpc.multicall).toHaveBeenCalledTimes(2);
    },
  );
});

describe('shared retry coordination', () => {
  beforeEach(() => {
    wallet.address = ACCOUNT;
    wallet.nonce = 0;
    rpc.multicall.mockReset();
  });
  afterEach(cleanup);

  it('does not fire fresh probes on visibilitychange when no retry is waiting', async () => {
    const first = stubSession();
    const view = renderHook(() => useVerseBalances({ verseId: '70', chainId: 11155111 }));
    first.settle();
    await waitFor(() => expect(view.result.current?.memecoin).toBe(1));
    expect(rpc.multicall).toHaveBeenCalledTimes(1);
    document.dispatchEvent(new Event('visibilitychange'));
    await flushProbe();
    expect(rpc.multicall).toHaveBeenCalledTimes(1);
    view.unmount();
  });

  it('shares one backoff timer across mounted consumers of the same scope', async () => {
    vi.useFakeTimers();
    const random = vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      stubRejectingSession();
      const a = renderHook(() => useVerseBalances({ verseId: '71', chainId: 11155111 }));
      const b = renderHook(() => useVerseBalances({ verseId: '71', chainId: 11155111 }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(rpc.multicall).toHaveBeenCalledTimes(1);

      // One retry tick from the shared 2s backoff fans out to both consumers, whose simultaneous
      // re-reads collapse into one shared probe. The next failure must keep the shared budget and
      // schedule the 4s step, not reset to 2s when subscribers re-render.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2_000);
      });
      expect(rpc.multicall).toHaveBeenCalledTimes(2);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3_999);
      });
      expect(rpc.multicall).toHaveBeenCalledTimes(2);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(rpc.multicall).toHaveBeenCalledTimes(3);
      a.unmount();
      b.unmount();
    } finally {
      random.mockRestore();
      errors.mockRestore();
      vi.useRealTimers();
    }
  });

  it('a stale shared success does not cancel the retry armed by a newer failed run', async () => {
    vi.useFakeTimers();
    const random = vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const okArray = Array.from({ length: 6 }, (_, index) =>
      index % 2 === 0 ? slotOk(10n ** 18n) : slotOk(18),
    );
    try {
      let releaseP0!: (value: unknown) => void;
      const p0 = new Promise((resolve) => {
        releaseP0 = resolve;
      });
      let calls = 0;
      rpc.multicall.mockImplementation(() => {
        calls += 1;
        if (calls === 1) return p0;
        if (calls === 2) return Promise.reject(new Error('transient transport down'));
        return Promise.resolve(okArray);
      });

      // Two same-scope consumers (the real VaultActions + VaultRateStat pairing): both join P0.
      const a = renderHook(
        (refreshKey: number) => useVerseBalances({ verseId: '72', chainId: 11155111, refreshKey }),
        { initialProps: 0 },
      );
      const b = renderHook(() => useVerseBalances({ verseId: '72', chainId: 11155111 }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(rpc.multicall).toHaveBeenCalledTimes(1);

      // A's local refresh starts P1 (replace=true) while P0 is still pending for B; P1 fails
      // and arms the shared retry timer.
      a.rerender(1);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(rpc.multicall).toHaveBeenCalledTimes(2);
      expect(a.result.current).toBeNull();

      // P0 resolves for B; its stale success must not clear the backoff A armed.
      await act(async () => {
        releaseP0(okArray);
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(b.result.current?.memecoin).toBe(1);

      // The shared 2s backoff still fires and recovers A.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      expect(rpc.multicall.mock.calls.length).toBeGreaterThanOrEqual(3);
      expect(a.result.current?.memecoin).toBe(1);
      a.unmount();
      b.unmount();
    } finally {
      random.mockRestore();
      errors.mockRestore();
      vi.useRealTimers();
    }
  });
});

describe('sharedVerseProbe', () => {
  beforeEach(() => {
    rpc.multicall.mockReset();
    rpc.readContract.mockReset();
    chainState.addresses = {};
  });

  it('joins concurrent same-key callers into one network run and self-cleans on settle', async () => {
    const first = stubSession();
    const deps = depsOf();

    const runA = sharedVerseProbe(deps);
    const runB = sharedVerseProbe(deps);
    expect(runA).toBe(runB);
    await flushProbe();
    expect(rpc.multicall).toHaveBeenCalledTimes(1);

    first.settle();
    await Promise.all([runA, runB]);

    // Settled runs leave the map: the next caller starts a fresh run, not a stale result.
    const rerun = stubSession();
    const runC = sharedVerseProbe(deps);
    await flushProbe();
    expect(rpc.multicall).toHaveBeenCalledTimes(2);
    rerun.settle();
    await runC;
  });

  it('runs distinct probe shapes apart (uAssetSymbol is part of the key)', async () => {
    const one = stubSession();
    const two = stubSession();
    const withReserve = sharedVerseProbe(depsOf({ uAssetSymbol: 'UUSD' }));
    const withoutReserve = sharedVerseProbe(depsOf());
    expect(withReserve).not.toBe(withoutReserve);
    await flushProbe();
    expect(rpc.multicall).toHaveBeenCalledTimes(2);

    one.settle();
    two.settle();
    await Promise.all([withReserve, withoutReserve]);
  });

  it('a shared failure rejects every joiner and clears the in-flight slot', async () => {
    stubRejectingSession();
    const deps = depsOf();

    const first = sharedVerseProbe(deps);
    const second = sharedVerseProbe(deps);
    await expect(first).rejects.toThrow('transport down');
    await expect(second).rejects.toThrow('transport down');
    expect(rpc.multicall).toHaveBeenCalledTimes(1);

    // The rejected run left the map: the next caller starts a new run.
    await expect(sharedVerseProbe(deps)).rejects.toThrow('transport down');
    expect(rpc.multicall).toHaveBeenCalledTimes(2);
  });

  it('reuses deployment topology across probes while still reading balances', async () => {
    const SPLITTER = '0x7777777777777777777777777777777777777777';
    const PSM = '0x8888888888888888888888888888888888888888';
    const ROUTER = '0x9999999999999999999999999999999999999999';
    const PT = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const YT = '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
    const RESERVE = '0xcccccccccccccccccccccccccccccccccccccccc';
    const LP_TOKENS = [
      '0xdddddddddddddddddddddddddddddddddddddddd',
      '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee',
      '0x1212121212121212121212121212121212121212',
      '0x3434343434343434343434343434343434343434',
    ];
    const { invalidateStaticReads } = await import('../../lib/web3/execution-reads');
    invalidateStaticReads(11155111);
    chainState.addresses = {
      POLSplitter: SPLITTER,
      'OutrunPSM.UUSD': PSM,
      MemeverseSwapRouter: ROUTER,
    };
    rpc.multicall.mockImplementation(
      async ({ contracts }: { contracts: Array<{ functionName: string }> }) => {
        const names = contracts.map((call) => call.functionName);
        if (names.includes('getPTAndYT')) return [slotOk([PT, YT]), slotOk(RESERVE)];
        if (names.includes('lpToken')) return LP_TOKENS.map((token) => slotOk(token));
        return contracts.map((call) =>
          call.functionName === 'balanceOf'
            ? slotOk(10n ** 18n)
            : call.functionName === 'decimals'
              ? slotOk(18)
              : slotOk(1_000n * 10n ** 18n),
        );
      },
    );

    const deps = depsOf({ uAssetSymbol: 'UUSD' });
    await sharedVerseProbe(deps);
    expect(rpc.multicall).toHaveBeenCalledTimes(3);

    rpc.multicall.mockClear();
    const second = await sharedVerseProbe(deps);
    expect(second.memecoin).toBe(1);
    // PT/YT、reserve、四个 LP 代币全部命中静态缓存，只剩余额/供应/金库那一批
    expect(rpc.multicall).toHaveBeenCalledTimes(1);
    invalidateStaticReads(11155111);
  });
});
