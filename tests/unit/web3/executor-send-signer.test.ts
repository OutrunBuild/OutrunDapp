// Send-stage signer classification for the session path. On an already-delegated account
// prepare never signs (no authorization to build), so the send is the first signature touch:
// a Privy signer that went missing after the batch was accepted surfaces here, and it must
// land on the same 'unsupported' exit as the prepare catch (wallet-unsupported, panel stays
// open) instead of tx-reverted/unknown. The order case also pins that the signer branch runs
// before isMethodUnavailable, whose /not available/ would otherwise claim the same text.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Chain, Hex } from 'viem';

import type { Eip1193ProviderLike } from '../../../lib/web3/active-provider';
import type { TxEvent } from '../../../lib/web3/tx-center';
import { runSession, type ExecDeps, type WriteSpec } from '../../../lib/web3/tx-executor';

// The executor's dev-only [tx] console.error fires on every injected failure by design;
// silence it so the suite output carries the assertions, not the stack traces.
beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

const EOA = '0x1111111111111111111111111111111111111111' as Hex;
const KERNEL = '0xd6CEDDe84be40893d153Be9d467CD6aD37875b28' as Hex;
const CHAIN = { id: 97 } as Chain;

const session = vi.hoisted(() => ({
  send: async (): Promise<`0x${string}`> => `0x${'ab'.repeat(32)}`,
  prepare: async (): Promise<unknown> => ({ prepared: { scope: {} } }),
  ports: {
    getPendingNonce: async () => 5,
    getChainId: async () => 97,
    getCode: async () => '0x' as Hex,
  },
}));

vi.mock('../../../lib/web3/viem-type4-adapter', () => ({
  buildType4Ports: () => session.ports,
}));
vi.mock('../../../lib/web3/type4-pipeline', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../lib/web3/type4-pipeline')>();
  return {
    ...actual,
    // Empty scope neutralizes the freshness comparison (needsReprepare is pinned false) and
    // leaves the nonce floor unset: no case here broadcasts, so the fill-trio prerequisite
    // documented in executor-read-failures.test.ts never applies.
    prepareType4: () => session.prepare(),
    sendPrepared: () => session.send(),
    needsReprepare: () => false,
  };
});

function depsFor(): { deps: ExecDeps; events: TxEvent[]; limitations: () => number } {
  const events: TxEvent[] = [];
  let limited = 0;
  const provider: Eip1193ProviderLike = {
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
  return {
    events,
    limitations: () => limited,
    deps: {
      provider,
      eoa: EOA,
      chain: CHAIN,
      dispatch: (event) => events.push(event),
      dispatchAccount: () => {},
      reportProviderLimitation: () => {
        limited += 1;
      },
      signAuthorization: async () => {
        throw new Error('prepare is mocked; the injected signer must not be reached');
      },
      isStale: () => false,
    },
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

describe('runSession × send-stage signer availability', () => {
  afterEach(() => {
    session.send = async () => `0x${'ab'.repeat(32)}`;
    session.prepare = async () => ({ prepared: { scope: {} } });
    vi.restoreAllMocks();
  });

  it('routes a missing Privy signer at send to the unsupported exit', async () => {
    session.send = async () => {
      throw new Error('Signing wallet not found.');
    };
    const { deps, events, limitations } = depsFor();
    const outcome = await runSession(sessionSpec(), deps);
    expect(outcome).toBe('unsupported');
    expect(events[events.length - 1]).toEqual({ type: 'wallet-unsupported' });
    expect(events.some((event) => event.type === 'tx-reverted')).toBe(false);
    expect(limitations()).toBe(0);
  });

  it('checks the signer before isMethodUnavailable for the overlapping "not available" text', async () => {
    session.send = async () => {
      throw new Error('signer not available');
    };
    const { deps, events, limitations } = depsFor();
    const outcome = await runSession(sessionSpec(), deps);
    expect(outcome).toBe('unsupported');
    expect(events[events.length - 1]).toEqual({ type: 'wallet-unsupported' });
    // isMethodUnavailable also matches /not available/; reaching it would mark the provider
    // limited even though the failure is a missing signer.
    expect(limitations()).toBe(0);
  });

  it('keeps ordinary send failures on the reverted path', async () => {
    session.send = async () => {
      throw new Error('execution reverted');
    };
    const { deps, events, limitations } = depsFor();
    const outcome = await runSession(sessionSpec(), deps);
    expect(outcome).toBe('failed');
    expect(events).toContainEqual({ type: 'tx-reverted', kind: 'reverted' });
    expect(events.some((event) => event.type === 'wallet-unsupported')).toBe(false);
    expect(limitations()).toBe(0);
  });

  it('keeps the prepare-stage signer failure on the same exit', async () => {
    session.prepare = async () => {
      throw new Error('Signing wallet not found.');
    };
    const { deps, events } = depsFor();
    const outcome = await runSession(sessionSpec(), deps);
    expect(outcome).toBe('unsupported');
    expect(events.some((event) => event.type === 'wallet-unsupported')).toBe(true);
    expect(events.some((event) => event.type === 'tx-reverted')).toBe(false);
  });
});
