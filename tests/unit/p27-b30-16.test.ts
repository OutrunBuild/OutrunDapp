// @vitest-environment jsdom
// Page-chain moves must drop the previous chain's probe on the committing render, not after
// a post-render effect flush: `aggregates` is chain-scoped truth and outranks the new chain's
// SSR row in `useViewChainFunds`, so stale probe state would feed the meters and the live
// threshold verdict for the previous chain (contracts/verse.md: 写后刷新层 — 账号/链变化清空,
// 探针 > 视图链 SSR 行; 达标判定同源).
import { createElement, useLayoutEffect, useRef } from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const A = 11155111;
const B = 84532;
const E18 = 10n ** 18n;

const H = vi.hoisted(() => ({
  clients: new Map<number, unknown>(),
  reads: new Map<number, () => Promise<unknown>>(),
}));

vi.mock('@/lib/web3/chains', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/web3/chains')>();
  return {
    ...actual,
    getClientChainConfig: (chainId: number) =>
      chainId === A || chainId === B
        ? {
            status: 'ok',
            config: {
              contracts: {
                status: 'deployed',
                addresses: {
                  MemeverseLauncher: '0x00000000000000000000000000000000000000a1',
                  POLend: '0x00000000000000000000000000000000000000a2',
                },
              },
            },
          }
        : { status: 'error' },
  };
});

vi.mock('@/lib/web3/browser-rpc', () => ({
  getBrowserReadClient: (chainId: number) => H.clients.get(chainId) ?? null,
}));

vi.mock('@/lib/web3/execution-reads', () => ({
  // The reader closure is built over the chain's client; each client answers with its own
  // chain marker so the ledger returned proves which chain was probed.
  readVerseAggregates: async (reader: {
    read: (p: { functionName: string }) => Promise<unknown>;
  }) => {
    const chain = Number(String(await reader.read({ functionName: 'chainMarker' })));
    const override = H.reads.get(chain);
    if (override) return override();
    return {
      normalBase: chain === A ? 100n * E18 : 10n * E18,
      interestBase: 0n,
      debtBase: 0n,
      interestRateBase: 0n,
      debtCapBase: 0n,
      remainingPreorderBase: 0n,
      preorderCapRatioBps: 2500n,
    };
  },
}));

import {
  VerseLiveProvider,
  useVerseLive,
  useVerseThresholdMet,
} from '@/components/verse/genesis-live';

const commits: string[] = [];

function Probe() {
  const live = useVerseLive();
  const met = useVerseThresholdMet(50, false);
  const text = `${live.viewChainId}:${live.aggregates != null ? Number(live.aggregates.normalBase) / 1e18 : 'null'}:${live.chainRow?.normalRaised ?? 'null'}:${met}`;
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    commits.push(ref.current?.textContent ?? '');
  }, [text]);
  return createElement('span', { ref, 'data-testid': 'probe' }, text);
}

const CHAIN_ROWS = {
  [String(A)]: { normalRaised: 0, leverageInterest: 0, preorderRaised: 0, participantCount: 0 },
  // The new rendered chain's baseline row: 10 raised (unmet vs threshold 50).
  [String(B)]: { normalRaised: 10, leverageInterest: 0, preorderRaised: 0, participantCount: 1 },
};

function tree(dataChainId: number) {
  return createElement(VerseLiveProvider, {
    verseIdParam: '21',
    dataChainId,
    deployedChainIds: [A, B],
    chainAggregates: CHAIN_ROWS,
    children: createElement(Probe),
  });
}

function armClient(chainId: number) {
  H.clients.set(chainId, {
    readContract: async (params: { functionName: string }) => {
      if (params.functionName === 'chainMarker') return BigInt(chainId);
      return 0n;
    },
  });
}

afterEach(() => {
  cleanup();
  commits.length = 0;
  H.clients.clear();
  H.reads.clear();
});

describe('p27 b30-16: chain prop moves drop the previous chain probe', () => {
  it('first commit after dataChainId changes selects the new chain row, not the old probe', async () => {
    armClient(A);
    armClient(B);

    const view = render(tree(A));
    // Chain A probe lands: 100 raised, threshold 50 -> met.
    await waitFor(() => expect(screen.getByTestId('probe').textContent).toBe(`${A}:100:0:true`));
    commits.length = 0;

    // Page chain moves to B (verse.chainId prop changes on soft navigation). B's row is 10
    // raised (unmet). The first committed paint after the prop change must describe B.
    view.rerender(tree(B));

    expect(commits[0]).toBe(`${B}:null:10:false`);
    // And once B's probe lands, the state converges on the same answer; no commit paired B
    // with chain A's 100 or its met verdict.
    await waitFor(() => expect(screen.getByTestId('probe').textContent).toBe(`${B}:10:10:false`));
    expect(commits.some((c) => c.startsWith(`${B}:100`) || c.endsWith(':true'))).toBe(false);
  });

  it('an old-chain probe resolving after the move cannot win', async () => {
    armClient(A);
    armClient(B);
    let releaseA: (value: unknown) => void = () => {};
    H.reads.set(
      A,
      () =>
        new Promise((resolve) => {
          releaseA = resolve;
        }),
    );

    const view = render(tree(A));
    // A's probe is in flight (no aggregate landed yet).
    expect(screen.getByTestId('probe').textContent).toBe(`${A}:null:0:false`);

    // Move to B; B's probe lands with 10 raised.
    view.rerender(tree(B));
    await waitFor(() => expect(screen.getByTestId('probe').textContent).toBe(`${B}:10:10:false`));

    // A's slow probe now settles with 100 raised — the moved page must ignore it.
    releaseA({
      normalBase: 100n * E18,
      interestBase: 0n,
      debtBase: 0n,
      interestRateBase: 0n,
      debtCapBase: 0n,
      remainingPreorderBase: 0n,
      preorderCapRatioBps: 2500n,
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(screen.getByTestId('probe').textContent).toBe(`${B}:10:10:false`);
  });
});
