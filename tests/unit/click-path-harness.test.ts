// The click-path harness itself: its "round" is the number every budget test asserts on, so
// the counter's own behaviour is pinned here — reads issued together share a round, a read
// awaited after another opens the next one, and a reset starts a clean ledger.
import { describe, expect, it } from 'vitest';
import {
  decodeFunctionResult,
  encodeFunctionData,
  encodeFunctionResult,
  multicall3Abi,
  type Hex,
} from 'viem';

import { erc20ReadAbi } from '@/lib/web3/abis';

import { CLICK, clickPathChain } from '../support/click-path';

const EOA = '0x1111111111111111111111111111111111111111';

const allowanceRoute = {
  abi: erc20ReadAbi,
  name: 'allowance',
  result: 1n,
};

const read = (
  provider: ReturnType<typeof clickPathChain>['provider'],
  token: `0x${string}`,
): Promise<unknown> =>
  provider.request({
    method: 'eth_call',
    params: [
      {
        to: token,
        data: encodeFunctionData({
          abi: erc20ReadAbi,
          functionName: 'allowance',
          args: [EOA, token],
        }),
      },
    ],
  });

describe('clickPathChain round counter', () => {
  it('counts reads issued together — even one microtask apart — as one round', async () => {
    const chain = clickPathChain(CLICK.CHAIN, [allowanceRoute]);
    await Promise.all([
      read(chain.provider, CLICK.UASSET),
      Promise.resolve().then(() => read(chain.provider, CLICK.MEME)),
    ]);
    expect(chain.state.rounds).toBe(1);
    expect(chain.state.calls).toHaveLength(2);
  });

  it('counts a read awaited after another as the next round', async () => {
    const chain = clickPathChain(CLICK.CHAIN, [allowanceRoute]);
    await read(chain.provider, CLICK.UASSET);
    await read(chain.provider, CLICK.MEME);
    expect(chain.state.rounds).toBe(2);
  });

  it('keeps a request still in flight across a reset off the new ledger', async () => {
    const chain = clickPathChain(CLICK.CHAIN, [allowanceRoute]);
    const before = read(chain.provider, CLICK.UASSET);
    chain.reset();

    await Promise.all([before, read(chain.provider, CLICK.MEME), read(chain.provider, CLICK.POL)]);

    // Only the two reads issued after the reset: one round, two calls.
    expect(chain.state.rounds).toBe(1);
    expect(chain.state.calls).toEqual(['call:allowance', 'call:allowance']);
  });

  it('idle resolves once every request in flight has settled', async () => {
    const chain = clickPathChain(CLICK.CHAIN, [allowanceRoute]);
    const inFlight = read(chain.provider, CLICK.UASSET);
    let drained = false;
    const idle = chain.idle().then(() => {
      drained = true;
    });
    await Promise.resolve();
    expect(drained).toBe(false);
    await inFlight;
    await idle;
    expect(drained).toBe(true);
    expect(chain.state.inflight).toBe(0);
  });

  it('serves a Multicall3 aggregate3 batch: routed inner calls succeed, missing ones fail', async () => {
    const chain = clickPathChain(CLICK.CHAIN, [allowanceRoute]);
    const data = encodeFunctionData({
      abi: multicall3Abi,
      functionName: 'aggregate3',
      args: [
        [
          {
            target: CLICK.UASSET,
            allowFailure: true,
            callData: encodeFunctionData({
              abi: erc20ReadAbi,
              functionName: 'allowance',
              args: [EOA, CLICK.UASSET],
            }),
          },
          // No route for this selector: the harness answers a failed inner call instead of
          // throwing, mirroring the chain (and viem's allowFailure handling).
          { target: CLICK.MEME, allowFailure: true, callData: '0x12345678' },
        ],
      ],
    });
    const result = (await chain.provider.request({
      method: 'eth_call',
      params: [{ to: '0xca11bde05977b3631167028862be2a173976ca11', data }],
    })) as Hex;

    const decoded = decodeFunctionResult({
      abi: multicall3Abi,
      functionName: 'aggregate3',
      data: result,
    }) as ReadonlyArray<{ success: boolean; returnData: Hex }>;
    expect(decoded[0]).toEqual({
      success: true,
      returnData: encodeFunctionResult({
        abi: erc20ReadAbi,
        functionName: 'allowance',
        result: 1n,
      }),
    });
    expect(decoded[1]).toEqual({ success: false, returnData: '0x' });
    // The whole batch is one outer request: one round, one ledger call.
    expect(chain.state.rounds).toBe(1);
    expect(chain.state.calls).toEqual(['call:aggregate3']);
  });
});
