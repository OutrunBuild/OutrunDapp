// Session-write serialization: two dialogs (faucet + swap) preparing Kernel type-4 batches
// concurrently read the same pending nonce N and sign authorizations at N+1 — whichever
// transaction lands first would consume the sibling's authorization. The cross-tab
// session lock (per chain+eoa, prepare → broadcast) forces the second flow to re-prepare
// on the consumed nonce instead.
import { describe, expect, it, vi } from 'vitest';
import type { Chain, Hex } from 'viem';

import type { Eip1193ProviderLike } from '../../../lib/web3/active-provider';
import {
  defaultSessionFloorStore,
  SESSION_FLOOR_TTL_MS,
  sessionFloorKey,
} from '../../../lib/web3/session-lock';
import type { TxEvent } from '../../../lib/web3/tx-center';
import {
  runDirect,
  runSession,
  type ExecDeps,
  type WriteSpec,
} from '../../../lib/web3/tx-executor';
import type {
  SignedAuthorization,
  Type4Ports,
  UnsignedType4,
} from '../../../lib/web3/type4-pipeline';

const EOA = '0x1111111111111111111111111111111111111111' as Hex;
const ROUTER = '0x2222222222222222222222222222222222222222' as Hex;
const KERNEL = '6c044B5eC6f1E0FD17235A1D0AbAA39b14b0A30f8' as Hex;
const HASH_A = `0x${'aa'.repeat(32)}` as Hex;
const HASH_B = `0x${'bb'.repeat(32)}` as Hex;
const BLOCK_HASH = `0x${'ee'.repeat(32)}` as Hex;
const CHAIN = { id: 97 } as Chain;

function gateReadProvider(options: { missingTxByHash?: boolean } = {}): Eip1193ProviderLike {
  return {
    request: async (args) => {
      switch (args.method) {
        case 'eth_chainId':
          return '0x61';
        case 'eth_getBalance':
          return '0xffffffffffffffff';
        case 'eth_gasPrice':
          return '0x1';
        case 'eth_blockNumber':
          return '0x1';
        case 'eth_getTransactionByHash':
          if (options.missingTxByHash) return null;
          return {
            hash: (args.params as string[])[0],
            from: EOA,
            to: ROUTER,
            nonce: '0x7',
            value: '0x0',
            input: '0xdeadbeef',
            blockNumber: null,
            blockHash: null,
            transactionIndex: null,
            gas: '0x5208',
            gasPrice: '0x1',
            maxFeePerGas: '0x1',
            maxPriorityFeePerGas: '0x1',
            type: '0x2',
            chainId: '0x61',
            v: '0x1',
            r: `0x${'11'.repeat(32)}`,
            s: `0x${'22'.repeat(32)}`,
            yParity: '0x1',
          };
        case 'eth_sendTransaction':
          return HASH_A;
        case 'eth_getTransactionReceipt': {
          const hash = (args.params as string[])[0] as Hex;
          return {
            status: '0x1',
            transactionHash: hash,
            blockNumber: '0x1',
            blockHash: BLOCK_HASH,
            from: EOA,
            to: ROUTER,
            cumulativeGasUsed: '0x1',
            gasUsed: '0x1',
            logs: [],
            logsBloom: `0x${'00'.repeat(256)}`,
            contractAddress: null,
            transactionIndex: '0x0',
            effectiveGasPrice: '0x1',
            type: '0x2',
          };
        }
        default:
          throw Object.assign(new Error('The method does not exist.'), { code: -32601 });
      }
    },
  };
}

const AUTH: SignedAuthorization = {
  chainId: 97,
  address: KERNEL,
  nonce: 0,
  r: `0x${'11'.repeat(32)}` as Hex,
  s: `0x${'22'.repeat(32)}` as Hex,
  yParity: 0,
};

/**
 * A chain-level nonce ledger: prepare reads the next unconsumed nonce, broadcast consumes
 * it. Shared across both flows' ports (module hoist) like the chain itself — per-flow
 * ledgers would hide the race. Unsigned flows racing the same nonce is exactly the bug
 * shape; serialized flows see distinct nonces. `staleReads` simulates RPC lag: the next
 * that many getPendingNonce reads return the pre-broadcast value even after a send.
 */
const ledgerState = vi.hoisted(() => ({
  next: 7,
  staleReads: 0,
  holdFirstSend: false,
  firstSendStarted: (() => {}) as () => void,
  releaseFirstSend: (() => {}) as () => void,
}));

function ledgerPorts(timeline: string[]): Type4Ports {
  return {
    getPendingNonce: async () => {
      if (ledgerState.staleReads > 0) {
        ledgerState.staleReads -= 1;
        return ledgerState.next - 1;
      }
      return ledgerState.next;
    },
    getChainId: async () => 97,
    getCode: async () => '0x' as Hex,
    signAuthorization: async (req) => ({ ...AUTH, nonce: req.nonce }),
    estimateType4: async () => 200_000n,
    simulateType4: async () => ({ ok: true as const }),
    sendType4: async (tx: UnsignedType4) => {
      const first = timeline.filter((line) => line.startsWith('send')).length === 0;
      timeline.push(`send:nonce=${tx.nonce}:auth=${tx.authorizationList?.[0]?.nonce ?? 'none'}`);
      // The broadcast consumes the pending nonce the preparation read: a second flow that
      // prepared against the same nonce would reuse the consumed authorization.
      ledgerState.next = tx.nonce + 1;
      if (first && ledgerState.holdFirstSend) {
        ledgerState.firstSendStarted();
        await new Promise<void>((resolve) => {
          ledgerState.releaseFirstSend = resolve;
        });
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
      return (first ? HASH_A : HASH_B) as Hex;
    },
  };
}

const portsState = vi.hoisted(() => ({ timeline: [] as string[] }));

vi.mock('../../../lib/web3/viem-type4-adapter', () => ({
  buildType4Ports: () => ledgerPorts(portsState.timeline),
}));

vi.mock('../../../lib/web3/type4-pipeline', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../lib/web3/type4-pipeline')>();
  return {
    ...actual,
    // The real prepareType4 reads its nonce through the ports; timestamp it so the test can
    // order prepare vs broadcast across the two flows, then delegate.
    prepareType4: async (ports: Type4Ports, input: never) => {
      portsState.timeline.push('prepare');
      return actual.prepareType4(ports, input);
    },
    needsReprepare: () => false,
  };
});

function depsFor(
  events: TxEvent[],
  eoa: Hex = EOA,
  sessionLockWaitMs = 60_000,
  provider = gateReadProvider(),
): ExecDeps {
  return {
    provider,
    eoa,
    chain: CHAIN,
    dispatch: (event) => events.push(event),
    dispatchAccount: () => {},
    reportProviderLimitation: () => {},
    signAuthorization: async (req) => ({ ...AUTH, nonce: req.nonce }),
    isStale: () => false,
    sessionLockWaitMs,
  };
}

function sessionSpec(tag: string): WriteSpec {
  return {
    review: {
      chainId: 97,
      account: EOA,
      targetContract: ROUTER,
      functionName: tag,
      inputs: '1',
      minOutput: '—',
      fee: '—',
      gasPayer: EOA,
      authorizationChange: '—',
      estimatedGas: '—',
      nativeBalance: '—',
    },
    kernel: KERNEL,
    expectedChainId: 97,
    batchCallData: '0xdeadbeef' as Hex,
    quoteId: tag,
    minOutput: '—',
    slippageBps: 0,
    deadline: 0,
    manifestVersion: 'v1-rc',
  };
}

function directSpec(): WriteSpec & { direct: NonNullable<WriteSpec['direct']> } {
  return {
    expectedChainId: 97,
    batchCallData: '0xdeadbeef' as Hex,
    quoteId: 'direct',
    minOutput: '—',
    slippageBps: 0,
    deadline: 0,
    manifestVersion: 'v1-rc',
    direct: { to: ROUTER, data: '0xcafef00d' as Hex },
  };
}

describe('runSession × concurrent dialogs: the second flow re-prepares on the consumed nonce', () => {
  it('serializes prepare → broadcast so authorizations never share a nonce', async () => {
    portsState.timeline.length = 0;
    ledgerState.next = 7;
    ledgerState.staleReads = 0;
    const first: TxEvent[] = [];
    const second: TxEvent[] = [];
    const [outcomeA, outcomeB] = await Promise.all([
      runSession(sessionSpec('faucet-claim'), depsFor(first)),
      runSession(sessionSpec('swap'), depsFor(second)),
    ]);
    expect(outcomeA).toBe('confirmed');
    expect(outcomeB).toBe('confirmed');
    const sends = portsState.timeline.filter((line) => line.startsWith('send'));
    expect(sends).toHaveLength(2);
    // Distinct broadcast nonces with matching authorization nonces (auth = nonce + 1 each).
    expect(sends[0]).toBe('send:nonce=7:auth=8');
    expect(sends[1]).toBe('send:nonce=8:auth=9');
  });

  it('fails closed with retry guidance when RPC lag hides the consumed nonce', async () => {
    // Both prepares and both freshness re-reads observe the pre-broadcast value (lag);
    // the first broadcast consumes nonce 7 while every read still returns it. The shared
    // nonce floor aborts the second flow with the session-busy error instead of broadcasting.
    // A distinct EOA isolates the module-level nonce floor from the previous test.
    const LAG_EOA = '0x2222222222222222222222222222222222222222' as Hex;
    portsState.timeline.length = 0;
    ledgerState.next = 7;
    ledgerState.staleReads = 4;
    const first: TxEvent[] = [];
    const second: TxEvent[] = [];
    const [outcomeA, outcomeB] = await Promise.all([
      runSession(sessionSpec('faucet-claim'), depsFor(first, LAG_EOA)),
      runSession(sessionSpec('swap'), depsFor(second, LAG_EOA)),
    ]);
    const outcomes = [outcomeA, outcomeB].sort();
    expect(outcomes).toEqual(['confirmed', 'failed']);
    const sends = portsState.timeline.filter((line) => line.startsWith('send'));
    expect(sends).toHaveLength(1);
    expect(sends[0]).toBe('send:nonce=6:auth=7');
    const failedEvents = outcomeA === 'failed' ? first : second;
    expect(failedEvents).toContainEqual({ type: 'tx-reverted', kind: 'session-busy' });
  });

  it('a timed-out waiter never releases a successor and never poisons the queue', async () => {
    // The old promise-chain lock let a timed-out second flow resolve its own promise, which
    // released a third flow while the first was still preparing/broadcasting. This is the
    // regression: A holds the lock in sendPrepared, B times out, C must wait for A.
    const TIMEOUT_EOA = '0x3333333333333333333333333333333333333333' as Hex;
    portsState.timeline.length = 0;
    ledgerState.next = 7;
    ledgerState.staleReads = 0;
    ledgerState.holdFirstSend = true;
    let startedResolve!: () => void;
    const started = new Promise<void>((resolve) => {
      startedResolve = resolve;
    });
    ledgerState.firstSendStarted = startedResolve;
    const eventsA: TxEvent[] = [];
    const eventsB: TxEvent[] = [];
    const eventsC: TxEvent[] = [];
    const a = runSession(sessionSpec('a'), depsFor(eventsA, TIMEOUT_EOA, 25));
    try {
      await started; // A is inside sendPrepared and holds the lock.
      const b = await runSession(sessionSpec('b'), depsFor(eventsB, TIMEOUT_EOA, 25));
      expect(b).toBe('failed');
      expect(eventsB).toContainEqual({ type: 'tx-reverted', kind: 'session-busy' });
      const c = runSession(sessionSpec('c'), depsFor(eventsC, TIMEOUT_EOA, 2_000));
      await new Promise((resolve) => setTimeout(resolve, 30));
      // C must not have entered sendPrepared while A is still working.
      expect(portsState.timeline.filter((line) => line.startsWith('send'))).toHaveLength(1);
      ledgerState.releaseFirstSend();
      const [outcomeA, outcomeC] = await Promise.all([a, c]);
      expect(outcomeA).toBe('confirmed');
      expect(outcomeC).toBe('confirmed');
      const sends = portsState.timeline.filter((line) => line.startsWith('send'));
      expect(sends).toEqual(['send:nonce=7:auth=8', 'send:nonce=8:auth=9']);
    } finally {
      ledgerState.holdFirstSend = false;
    }
  });

  it('clears an expired floor when the node reports the tx is gone', async () => {
    // Wiring pin for N1: the executor must combine the bounded read with the not-found
    // name mapping. Without the mapping the expired floor stays, the fresh pending nonce
    // is below it, and the flow fails session-busy instead of broadcasting.
    const GONE_EOA = '0x5555555555555555555555555555555555555555' as Hex;
    const GONE_HASH = `0x${'cc'.repeat(32)}` as Hex;
    const key = sessionFloorKey(97, GONE_EOA);
    defaultSessionFloorStore.write(key, {
      nonce: 8,
      hash: GONE_HASH,
      at: Date.now() - SESSION_FLOOR_TTL_MS - 1,
    });
    portsState.timeline.length = 0;
    ledgerState.next = 7;
    ledgerState.staleReads = 0;
    const events: TxEvent[] = [];
    const outcome = await runSession(
      sessionSpec('floor-gone'),
      depsFor(events, GONE_EOA, 60_000, gateReadProvider({ missingTxByHash: true })),
    );
    expect(outcome).toBe('confirmed');
    // The expired floor was cleared before the send; the successful send then records the
    // next broadcast nonce (7 + 1) as the new floor.
    expect(defaultSessionFloorStore.read(key)?.nonce).toBe(8);
    expect(portsState.timeline.some((line) => line.startsWith('send:nonce=7:auth=8'))).toBe(true);
  });

  it('records the direct wallet nonce + 1 in the shared floor', async () => {
    const DIRECT_EOA = '0x6666666666666666666666666666666666666666' as Hex;
    const key = sessionFloorKey(97, DIRECT_EOA);
    defaultSessionFloorStore.clear(key);
    const events: TxEvent[] = [];
    const outcome = await runDirect(directSpec(), depsFor(events, DIRECT_EOA));
    expect(outcome).toBe('confirmed');
    // The provider's returned tx is nonce 7; the floor is the next broadcast nonce.
    expect(defaultSessionFloorStore.read(key)).toMatchObject({ nonce: 8 });
    defaultSessionFloorStore.clear(key);
  });

  it('keeps a broadcast direct write confirmed when the node cannot serve its tx yet', async () => {
    const MISSING_EOA = '0x7777777777777777777777777777777777777777' as Hex;
    const key = sessionFloorKey(97, MISSING_EOA);
    defaultSessionFloorStore.clear(key);
    const events: TxEvent[] = [];
    const outcome = await runDirect(
      directSpec(),
      depsFor(events, MISSING_EOA, 60_000, gateReadProvider({ missingTxByHash: true })),
    );
    expect(outcome).toBe('confirmed');
    expect(events.some((event) => event.type === 'tx-reverted')).toBe(false);
    // The optional floor is skipped, not turned into a failure.
    expect(defaultSessionFloorStore.read(key)).toBeNull();
    defaultSessionFloorStore.clear(key);
  });
});
