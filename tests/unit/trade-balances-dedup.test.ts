// sharedVerseProbe dedup contract tests (no chain): concurrent same-key callers join ONE
// network run, distinct keys run apart, a shared failure rejects every joiner and clears the
// in-flight slot so the next call starts fresh. The probe rides the chain-scoped browser
// RPC (wallet-independent read), so the mocks pin the browser client, the chain config and
// the verse address resolution.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hex } from 'viem';

import { sharedVerseProbe } from '../../components/verse/trade-balances';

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

vi.mock('../../lib/web3/browser-rpc', () => ({
  getBrowserReadClient: () => ({ multicall: rpc.multicall, readContract: rpc.readContract }),
}));

vi.mock('../../lib/web3/chains', () => ({
  getClientChainConfig: () => ({
    status: 'ok',
    config: {
      viemChain: { id: 11155111, name: 'Test Chain' },
      contracts: {
        status: 'deployed',
        abiVersion: 'test',
        addresses: { MemeverseLauncher: LAUNCHER },
      },
    },
  }),
}));

vi.mock('../../components/global/execution-reads', () => ({
  readVerseAddresses: async () => ({
    uAsset: UASSET,
    memecoin: MEMECOIN,
    pol: POL,
    yieldVault: ZERO,
    governor: ZERO,
  }),
}));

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

describe('sharedVerseProbe', () => {
  beforeEach(() => {
    rpc.multicall.mockReset();
    rpc.readContract.mockReset();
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
});
