// Direct EOA writes route through runDirect before any wallet-kind branch
// (write-route.ts:16), so embedded (Privy) users reach it too. A signer that is missing
// at broadcast time must exit through the same 'unsupported' wording as the session
// catches — never as a generic reverted failure. viem wraps the provider error, but its
// top-level message keeps the original line in the details, which is what the shared
// predicate reads.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Chain, Hex } from 'viem';

import type { Eip1193ProviderLike } from '../../../lib/web3/active-provider';
import type { TxEvent } from '../../../lib/web3/tx-center';
import { runDirect, type ExecDeps, type WriteSpec } from '../../../lib/web3/tx-executor';

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

const EOA = '0x1111111111111111111111111111111111111111' as Hex;
const ROUTER = '0x2222222222222222222222222222222222222222' as Hex;
const CHAIN = { id: 97 } as Chain;

/** Provider stub: pre-send reads answer, eth_sendTransaction runs the injected leg. */
function providerWith(send: () => Promise<Hex>): Eip1193ProviderLike {
  return {
    request: async (args) => {
      switch (args.method) {
        case 'eth_chainId':
          return '0x61';
        case 'eth_getTransactionCount':
          return '0x0';
        case 'eth_estimateGas':
          return '0x5208';
        case 'eth_gasPrice':
          return '0x1';
        case 'eth_maxPriorityFeePerGas':
          return '0x1';
        case 'eth_sendTransaction':
          return send();
        default:
          throw Object.assign(new Error('The method does not exist.'), { code: -32601 });
      }
    },
  };
}

function depsFor(provider: Eip1193ProviderLike): { deps: ExecDeps; events: TxEvent[] } {
  const events: TxEvent[] = [];
  return {
    events,
    deps: {
      provider,
      eoa: EOA,
      chain: CHAIN,
      dispatch: (event) => events.push(event),
      dispatchAccount: () => {},
      reportProviderLimitation: () => {},
      signAuthorization: async () => {
        throw new Error('direct writes must not sign an authorization');
      },
      isStale: () => false,
    },
  };
}

function directSpec(): WriteSpec & { direct: NonNullable<WriteSpec['direct']> } {
  return {
    direct: { to: ROUTER, data: '0xdeadbeef' as Hex },
    expectedChainId: 97,
    batchCallData: '0x' as Hex,
    quoteId: 'q',
    minOutput: '—',
    slippageBps: 0,
    deadline: 0,
    manifestVersion: 'v1-rc',
    // Skip estimator/fee round trips: the case is about the send leg's failure.
    gasLimit: 21_000n,
    maxFeePerGas: 2n,
    maxPriorityFeePerGas: 1n,
  };
}

describe('runDirect × signer availability', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('routes a missing Privy signer to the unsupported exit', async () => {
    const { deps, events } = depsFor(
      providerWith(async () => {
        throw new Error('Signing wallet not found.');
      }),
    );
    const outcome = await runDirect(directSpec(), deps);
    expect(outcome).toBe('unsupported');
    expect(events[events.length - 1]).toEqual({ type: 'wallet-unsupported' });
    expect(events.some((event) => event.type === 'tx-reverted')).toBe(false);
  });

  it('matches the alternate signer wording too', async () => {
    const { deps, events } = depsFor(
      providerWith(async () => {
        throw new Error('signer not available');
      }),
    );
    const outcome = await runDirect(directSpec(), deps);
    expect(outcome).toBe('unsupported');
    expect(events[events.length - 1]).toEqual({ type: 'wallet-unsupported' });
  });

  it('keeps ordinary send failures on the reverted path', async () => {
    const { deps, events } = depsFor(
      providerWith(async () => {
        throw new Error('execution reverted');
      }),
    );
    const outcome = await runDirect(directSpec(), deps);
    expect(outcome).toBe('failed');
    expect(events).toContainEqual({ type: 'tx-reverted', kind: 'reverted' });
    expect(events.some((event) => event.type === 'wallet-unsupported')).toBe(false);
  });
});
