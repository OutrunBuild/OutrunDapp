// The simulation-failed exit of runSession: the prepare stage can fail without the node
// ever returning a verdict (transport, provider). The port carries the classified cause and
// the executor must dispatch it — a generic unknown hides a node blip behind "Something went
// wrong" while the same blip one read earlier already reads as a network failure.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { encodeErrorResult, type Chain, type Hex } from 'viem';

import type { Eip1193ProviderLike } from '../../../lib/web3/active-provider';
import type { AccountEvent } from '../../../lib/web3/account';
import type { TxEvent } from '../../../lib/web3/tx-center';
import { runSession, type ExecDeps, type WriteSpec } from '../../../lib/web3/tx-executor';
import type { SignedAuthorization, Type4Ports } from '../../../lib/web3/type4-pipeline';

// Failure-injection suite: the executor's [tx] console.error observability fires on every
// blocked preparation by design; sink it so the run output carries only the assertions.
beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

const EOA = '0x1111111111111111111111111111111111111111' as Hex;
const KERNEL = '0xd6CEDDe84be40893d153Be9d467CD6aD37875b28' as Hex;
const CHAIN = { id: 97 } as Chain;

const AUTH: SignedAuthorization = {
  chainId: 97,
  address: KERNEL,
  nonce: 6,
  r: `0x${'11'.repeat(32)}` as Hex,
  s: `0x${'22'.repeat(32)}` as Hex,
  yParity: 0,
};

const STANDARD_ERROR_ABI = [
  { type: 'error', name: 'Error', inputs: [{ name: 'message', type: 'string' }] },
] as const;

type SimulationResult = Awaited<ReturnType<Type4Ports['simulateType4']>>;

// Only the simulation leg varies: the real prepareType4 runs against the rest of the ports.
const session = vi.hoisted(() => ({ simulation: { ok: true as const } as SimulationResult }));

vi.mock('../../../lib/web3/viem-type4-adapter', () => ({
  buildType4Ports: (): Type4Ports => ({
    getPendingNonce: async () => 5,
    getChainId: async () => 97,
    getCode: async () => '0x' as Hex,
    signAuthorization: async (req) => ({ ...AUTH, chainId: req.chainId, nonce: req.nonce }),
    estimateType4: async () => 200_000n,
    simulateType4: async () => session.simulation,
    sendType4: async () => {
      throw new Error('nothing is broadcast after a failed simulation');
    },
  }),
}));

/** Provider stub answering only the gate reads; everything else is a missing method. */
function gateReadProvider(): Eip1193ProviderLike {
  return {
    request: async (args) => {
      switch (args.method) {
        case 'eth_chainId':
          return '0x61';
        case 'eth_getBalance':
          return '0xffffffffffffffff';
        case 'eth_gasPrice':
          return '0x1';
        default:
          throw Object.assign(new Error('The method does not exist.'), { code: -32601 });
      }
    },
  };
}

function depsFor(events: TxEvent[], accountEvents: AccountEvent[]): ExecDeps {
  return {
    provider: gateReadProvider(),
    eoa: EOA,
    chain: CHAIN,
    dispatch: (event) => events.push(event),
    dispatchAccount: (event) => accountEvents.push(event),
    reportProviderLimitation: () => {},
    // The ports carry the authorization leg; this executor-level signer is never reached.
    signAuthorization: async () => {
      throw new Error('the executor-level signer must not be called in this suite');
    },
    isStale: () => false,
  };
}

function sessionSpec(): WriteSpec {
  return {
    kernel: KERNEL,
    expectedChainId: 97,
    batchCallData: '0xdeadbeef' as Hex,
    quoteId: 'q',
    minOutput: '—',
    slippageBps: 0,
    deadline: 0,
    manifestVersion: 'v1-rc',
  };
}

describe('runSession × simulation failure without a node verdict', () => {
  afterEach(() => {
    session.simulation = { ok: true };
    vi.restoreAllMocks();
  });

  it('dispatches the classified cause, not a generic unknown', async () => {
    session.simulation = { ok: false, kind: 'network' };
    const events: TxEvent[] = [];
    const outcome = await runSession(sessionSpec(), depsFor(events, []));
    expect(outcome).toBe('failed');
    expect(events).toEqual([
      { type: 'preflight-ok' },
      { type: 'authorization-requested' },
      { type: 'authorization-signed' },
      { type: 'simulation-failed', kind: 'network' },
    ]);
  });

  it('keeps the account-center walk of any other blocked simulation', async () => {
    session.simulation = { ok: false, kind: 'network' };
    const accountEvents: AccountEvent[] = [];
    await runSession(sessionSpec(), depsFor([], accountEvents));
    // The authorization WAS signed before the call failed: nothing is withdrawn from the
    // account center, exactly as for a decoded revert.
    expect(accountEvents).toEqual([
      { type: 'request-authorization' },
      { type: 'authorization-signed' },
    ]);
  });

  it('still dispatches the decoded kind of a revert the node reported', async () => {
    session.simulation = {
      ok: false,
      revertData: encodeErrorResult({
        abi: STANDARD_ERROR_ABI,
        errorName: 'Error',
        args: ['Not enough balance'],
      }),
    };
    const events: TxEvent[] = [];
    const outcome = await runSession(sessionSpec(), depsFor(events, []));
    expect(outcome).toBe('failed');
    expect(events).toEqual([
      { type: 'preflight-ok' },
      { type: 'authorization-requested' },
      { type: 'authorization-signed' },
      { type: 'simulation-failed', kind: 'error-string' },
    ]);
  });

  it('keeps a dataless revert on the generic line', async () => {
    session.simulation = { ok: false };
    const events: TxEvent[] = [];
    await runSession(sessionSpec(), depsFor(events, []));
    expect(events).toEqual([
      { type: 'preflight-ok' },
      { type: 'authorization-requested' },
      { type: 'authorization-signed' },
      { type: 'simulation-failed', kind: 'unknown' },
    ]);
  });
});
