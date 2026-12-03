// Click-path budget harness (docs/engineering/performance.md · 点击链路 RPC 预算).
// A wallet provider that answers eth_chainId and eth_call from a selector table and counts
// ROUND TRIPS: a round is one serial wait — reads issued together (Promise.all) share it, a
// read awaited after another opens the next one. Hosts run their real alignment, session and
// read code against it, so the count is the RPC budget the user actually waits for.
//
// The mock factories below are the seams every write dialog shares. A test file lists its
// import of this module FIRST and wraps each factory in an arrow so it runs lazily:
//   vi.mock('@/components/global/use-account-center', () => accountCenterMock())
import { arbitrumSepolia } from 'viem/chains';
import {
  decodeFunctionData,
  encodeFunctionResult,
  getAbiItem,
  multicall3Abi,
  toFunctionSelector,
  type Abi,
  type AbiFunction,
  type Hex,
} from 'viem';

import { launcherAbi } from '@/lib/web3/abis';

export type FakeRoute = {
  abi: Abi;
  name: string;
  /** ABI-encoded with encodeFunctionResult (a positional array for multi-output views). */
  result: unknown;
};

const address = (byte: number): `0x${string}` =>
  `0x${byte.toString(16).padStart(2, '0').repeat(20)}` as `0x${string}`;

/** One deployed test chain and the addresses the click-path fixtures hand around. */
export const CLICK = {
  CHAIN: 421614,
  EOA: address(0x11),
  UASSET: address(0x22),
  MEME: address(0x33),
  POL: address(0x44),
  LP: address(0x55),
  VAULT: address(0x66),
  GOV: address(0x77),
  SP: address(0x88),
  HOOK: address(0x99),
  KERNEL: address(0xaa),
  LAUNCHER: address(0xbb),
  ROUTER: address(0xcc),
  SPLITTER: address(0xdd),
};

export function clickPathChain(chainId: number, routes: FakeRoute[]) {
  const table = new Map<string, FakeRoute>();
  for (const route of routes) {
    // The selector comes from the ABI item itself: a name-only lookup would drop the inputs
    // and key `positions(uint256)` as `positions()`.
    const item = getAbiItem({ abi: route.abi, name: route.name }) as AbiFunction;
    table.set(toFunctionSelector(item), route);
  }
  const encodeRoute = (route: FakeRoute): Hex =>
    encodeFunctionResult({ abi: route.abi, functionName: route.name, result: route.result });
  // viem's `client.multicall` packs every read into one Multicall3 `aggregate3` call: the
  // outer eth_call answers with per-inner-call `(success, returnData)` pairs. The fake chain
  // decodes the batch, serves each inner selector from the same route table and re-encodes
  // the results — one request, one round, exactly like the chain.
  const aggregate3Selector = toFunctionSelector(
    getAbiItem({ abi: multicall3Abi, name: 'aggregate3' }) as AbiFunction,
  );
  const state = { rounds: 0, inflight: 0, calls: [] as string[] };
  // Bumped by reset(): a request still in flight from before it settles, but is no longer
  // counted — neither its call, nor a round, nor the in-flight tally of the new ledger.
  let generation = 0;
  // Every request, whatever its generation: idle() waits on it.
  let pendingAny = 0;
  const provider = {
    request: async ({ method, params }: { method: string; params?: readonly unknown[] }) => {
      const call = params?.[0] as { data?: string } | undefined;
      const data = method === 'eth_call' ? (call?.data ?? '') : '';
      const selector = data.slice(0, 10);
      const batched = method === 'eth_call' && selector === aggregate3Selector;
      const route = batched ? undefined : table.get(selector);
      const label =
        method === 'eth_call'
          ? `call:${batched ? 'aggregate3' : (route?.name ?? selector)}`
          : method;
      const mine = generation;
      pendingAny += 1;
      if (mine === generation) {
        if (state.inflight === 0) state.rounds += 1;
        state.inflight += 1;
        state.calls.push(label);
      }
      try {
        // A macrotask, not a microtask: every read issued within the same task — a Promise.all,
        // or a .then chain that makes no RPC of its own — registers before any of them answers,
        // so they share a round; a read awaited after another lands in a later task and opens
        // the next one.
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        if (method === 'eth_chainId') return `0x${chainId.toString(16)}`;
        // Namespaced storage reads (claim vesting clocks, fee rates) only need a 32-byte word;
        // all-zero is the honest "unset" answer and keeps the ledger one request = one round.
        if (method === 'eth_getStorageAt') return `0x${'0'.repeat(64)}`;
        if (batched) {
          const { args } = decodeFunctionData({ abi: multicall3Abi, data: data as Hex });
          const calls = args[0] as readonly { callData: Hex }[];
          return encodeFunctionResult({
            abi: multicall3Abi,
            functionName: 'aggregate3',
            result: calls.map((inner) => {
              const innerRoute = table.get(inner.callData.slice(0, 10));
              return innerRoute
                ? { success: true, returnData: encodeRoute(innerRoute) }
                : { success: false, returnData: '0x' as Hex };
            }),
          });
        }
        if (method === 'eth_call' && route) {
          return encodeRoute(route);
        }
        throw new Error(`click-path chain: unexpected ${label}`);
      } finally {
        pendingAny -= 1;
        if (mine === generation) state.inflight -= 1;
      }
    },
  };
  return {
    provider,
    state,
    /** Start a clean ledger (right before the click): requests still in flight from before
     *  the reset finish uncouned. Await idle() first so a warm-up's tail cannot land in it. */
    reset: (): void => {
      generation += 1;
      state.rounds = 0;
      state.inflight = 0;
      state.calls = [];
    },
    /** Resolves once no request is in flight — a read that was issued, or that the code under
     *  test is about to issue from a settled response's continuation (a microtask), counts. */
    idle: (): Promise<void> =>
      new Promise((resolve) => {
        const check = (): void => {
          if (pendingAny === 0) resolve();
          else setTimeout(check, 0);
        };
        setTimeout(check, 0);
      }),
    count: (label: string): number => state.calls.filter((call) => call === label).length,
  };
}

export type ClickPathChain = ReturnType<typeof clickPathChain>;

/** What the chain had seen the moment confirm.request was called (a receipt-only read may
 *  still be running after it — it must not be on the click path). */
export type ClickSnapshot = { probes: number; rounds: number; calls: string[] };

export function snapshotAtRequest(chain: ClickPathChain): {
  seen: ClickSnapshot[];
  onRequest: () => void;
} {
  const seen: ClickSnapshot[] = [];
  return {
    seen,
    onRequest: () =>
      seen.push({
        probes: chain.count('eth_chainId'),
        rounds: chain.state.rounds,
        calls: [...chain.state.calls],
      }),
  };
}

/** The verse registry tuple (getMemeverseByVerseId) for one verse on CLICK's addresses.
 *  `memecoin` can be moved to a token no earlier case read decimals for: the decimals cache is
 *  module state keyed on chain + token, and a cold round count must be real. */
export function verseRegistryRoute(verse: { memecoin?: `0x${string}` } = {}): FakeRoute {
  return {
    abi: launcherAbi,
    name: 'getMemeverseByVerseId',
    // One tuple output: viem takes the struct's own positional array, not a wrapper around it.
    result: [
      'Verse',
      'VRS',
      'uri',
      'desc',
      CLICK.UASSET,
      3,
      false,
      verse.memecoin ?? CLICK.MEME,
      CLICK.POL,
      CLICK.VAULT,
      CLICK.GOV,
      CLICK.GOV,
      0n,
      0n,
      [],
    ],
  };
}

export function accountCenterMock() {
  return {
    useAccountCenter: () => ({
      source: 'real',
      connected: true,
      address: CLICK.EOA,
      connectAction: () => undefined,
      switchChainAction: async () => true,
      switchChainError: null,
      clearSwitchChainError: () => undefined,
      sessionRestoring: false,
      reportProviderLimitation: () => undefined,
      dispatchAccount: () => undefined,
    }),
  };
}

export function txCenterMock() {
  return {
    useTxCenter: () => ({
      display: 'idle',
      running: false,
      active: false,
      reset: () => undefined,
      context: { txHash: null, chainId: null, errorKind: null, submitted: false },
    }),
    useClearOnConfirmed: () => undefined,
  };
}

export function txConfirmMock(request: (spec: unknown) => Promise<unknown>) {
  return {
    TxConfirmDialog: () => null,
    // `prewarm` exists because a prewarm host's build wrapper calls it: without it the wrapper
    // throws, the click's cold-miss build returns null, and the click falls back to a second
    // build — a path production never takes.
    useTxConfirm: () => ({
      request,
      preparing: false,
      open: false,
      reset: () => undefined,
      prewarm: () => undefined,
    }),
  };
}

export function txSuccessGateMock() {
  return {
    useTxSuccessGate: () => ({
      successOpen: false,
      setSuccessOpen: () => undefined,
      receipt: null,
    }),
  };
}

/** Renders nothing: the progress / success / confirm surfaces are not on the click path. */
export function silentComponentsMock(...names: string[]): Record<string, () => null> {
  return Object.fromEntries(names.map((name) => [name, () => null]));
}

/** `@/lib/web3/chains` with one deployed chain carrying the given contract addresses. */
export async function chainConfigMock(addresses: Record<string, `0x${string}`>) {
  const actual = await import('@/lib/web3/chains');
  const deployed = {
    status: 'ok',
    config: {
      viemChain: arbitrumSepolia,
      contracts: { status: 'deployed', addresses, abiVersion: 'test' },
      kernel7702Implementation: CLICK.KERNEL,
      nativeUsdFeed: null,
    },
  };
  return {
    ...actual,
    getClientChainConfig: (chainId: number) =>
      chainId === CLICK.CHAIN ? deployed : actual.getClientChainConfig(chainId),
  };
}

/** The deployment keys a verse write resolves (launcher + hook for the session, router and
 *  splitter for pool reads). */
export const VERSE_ADDRESSES = {
  MemeverseLauncher: CLICK.LAUNCHER,
  MemeverseUniswapHook: CLICK.HOOK,
  MemeverseSwapRouter: CLICK.ROUTER,
  POLSplitter: CLICK.SPLITTER,
} satisfies Record<string, `0x${string}`>;
