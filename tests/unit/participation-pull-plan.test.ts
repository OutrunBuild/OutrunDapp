// The participation write's pull plan and its one-round read. The panel settles the tokens and
// the spender from the chosen route before any read runs, so the click path issues the decimals
// and the allowance reads together (docs/engineering/performance.md · 点击链路 RPC 预算) instead
// of awaiting one leg after another.
import { arbitrumSepolia } from 'viem/chains';
import { createPublicClient, custom, type Hex } from 'viem';
import { describe, expect, it } from 'vitest';

import { erc20ReadAbi } from '../../lib/web3/abis';
import { CLICK, clickPathChain } from '../support/click-path';

import type { ContractReader } from '@/components/global/execution-reads';
import {
  participationPullPlan,
  readPullTokenFacts,
} from '@/components/verse/participation-pull-plan';

const token = (byte: number): Hex => `0x${byte.toString(16).padStart(2, '0').repeat(20)}`;
const PAY = token(0xa1);
const PREORDER_RESERVE = token(0xa2);
const CREDIT = token(0xa3);
const UASSET = token(0xa4);

const plan = (overrides: Partial<Parameters<typeof participationPullPlan>[0]> = {}) =>
  participationPullPlan({
    kind: 'genesis',
    route: 'direct',
    payIsUAsset: false,
    preorderPayIsUAsset: false,
    payToken: PAY,
    preorderToken: PREORDER_RESERVE,
    uAsset: UASSET,
    credit: CREDIT,
    ...overrides,
  });

describe('participation pull plan', () => {
  it('pulls the pay asset and lets the router spend it on the reserve-paid genesis routes', () => {
    expect(plan()).toEqual({ tokens: [PAY], spender: 'router' });
    expect(plan({ route: 'stake' })).toEqual({ tokens: [PAY], spender: 'router' });
    // The stake branch is taken before the pay asset is compared with the raise symbol: a stake
    // source whose asset carries that symbol still pulls the source's own token through the
    // router — never the launcher, never the verse uAsset address.
    expect(plan({ route: 'stake', payIsUAsset: true })).toEqual({
      tokens: [PAY],
      spender: 'router',
    });
  });

  it('hands a uAsset-direct single leg to the launcher', () => {
    expect(plan({ payIsUAsset: true })).toEqual({ tokens: [UASSET], spender: 'launcher' });
    expect(plan({ kind: 'preorder-only', payIsUAsset: true })).toEqual({
      tokens: [UASSET],
      spender: 'launcher',
    });
    expect(plan({ kind: 'preorder-only' })).toEqual({ tokens: [PAY], spender: 'router' });
  });

  it('reads both legs of a genesis + preorder write — once each when they share a token', () => {
    expect(plan({ kind: 'genesis-preorder' })).toEqual({
      tokens: [PAY, PREORDER_RESERVE],
      spender: 'router',
    });
    expect(plan({ kind: 'genesis-preorder', route: 'stake', preorderPayIsUAsset: true })).toEqual({
      tokens: [PAY, UASSET],
      spender: 'router',
    });
    expect(plan({ kind: 'genesis-preorder', route: 'stake', payIsUAsset: true })).toEqual({
      tokens: [PAY, PREORDER_RESERVE],
      spender: 'router',
    });
    expect(plan({ kind: 'genesis-preorder', payIsUAsset: true })).toEqual({
      tokens: [UASSET, PREORDER_RESERVE],
      spender: 'router',
    });
    expect(
      plan({ kind: 'genesis-preorder', payIsUAsset: true, preorderPayIsUAsset: true }),
    ).toEqual({ tokens: [UASSET], spender: 'router' });
    // One token spelled two ways across the legs is still one read: the set is keyed by address.
    expect(
      plan({
        kind: 'genesis-preorder',
        payToken: `0x${'A1'.repeat(20)}` as Hex,
        preorderToken: PAY,
      }),
    ).toEqual({ tokens: [PAY], spender: 'router' });
  });

  it('follows the credit route: the credit token is the pulled leg, POLend spends a single one', () => {
    expect(plan({ kind: 'leverage', route: 'credit' })).toEqual({
      tokens: [CREDIT],
      spender: 'polend',
    });
    expect(plan({ kind: 'leverage', payIsUAsset: true })).toEqual({
      tokens: [UASSET],
      spender: 'polend',
    });
    expect(plan({ kind: 'leverage' })).toEqual({ tokens: [PAY], spender: 'router' });
    expect(plan({ kind: 'leverage-preorder', route: 'credit' })).toEqual({
      tokens: [CREDIT, PREORDER_RESERVE],
      spender: 'router',
    });
  });

  it('is the panel branch table: every (kind, route, pay) the panel can settle on', () => {
    // The panel checks its branch against this plan after the reads ran, so the plan must be
    // the branch table itself — stake only on the genesis entries and settled before the pay
    // asset is compared with the raise symbol, credit only on leverage. Literal rows: the
    // expectations are read off the panel's branches, not derived from the plan's own rule.
    type Input = Partial<Parameters<typeof participationPullPlan>[0]>;
    type Expected = { tokens: Hex[]; spender: 'router' | 'launcher' | 'polend' };
    const rows: Array<[Input, Expected]> = [
      [{ kind: 'genesis' }, { tokens: [PAY], spender: 'router' }],
      [
        { kind: 'genesis', payIsUAsset: true },
        { tokens: [UASSET], spender: 'launcher' },
      ],
      [
        { kind: 'genesis', route: 'stake' },
        { tokens: [PAY], spender: 'router' },
      ],
      [
        { kind: 'genesis', route: 'stake', payIsUAsset: true },
        { tokens: [PAY], spender: 'router' },
      ],
      [{ kind: 'preorder-only' }, { tokens: [PAY], spender: 'router' }],
      [
        { kind: 'preorder-only', payIsUAsset: true },
        { tokens: [UASSET], spender: 'launcher' },
      ],
      [{ kind: 'genesis-preorder' }, { tokens: [PAY, PREORDER_RESERVE], spender: 'router' }],
      [
        { kind: 'genesis-preorder', preorderPayIsUAsset: true },
        { tokens: [PAY, UASSET], spender: 'router' },
      ],
      [
        { kind: 'genesis-preorder', payIsUAsset: true },
        { tokens: [UASSET, PREORDER_RESERVE], spender: 'router' },
      ],
      [
        { kind: 'genesis-preorder', payIsUAsset: true, preorderPayIsUAsset: true },
        { tokens: [UASSET], spender: 'router' },
      ],
      [
        { kind: 'genesis-preorder', route: 'stake' },
        { tokens: [PAY, PREORDER_RESERVE], spender: 'router' },
      ],
      [
        { kind: 'genesis-preorder', route: 'stake', preorderPayIsUAsset: true },
        { tokens: [PAY, UASSET], spender: 'router' },
      ],
      [
        { kind: 'genesis-preorder', route: 'stake', payIsUAsset: true },
        { tokens: [PAY, PREORDER_RESERVE], spender: 'router' },
      ],
      [
        { kind: 'genesis-preorder', route: 'stake', payIsUAsset: true, preorderPayIsUAsset: true },
        { tokens: [PAY, UASSET], spender: 'router' },
      ],
      [{ kind: 'leverage' }, { tokens: [PAY], spender: 'router' }],
      [
        { kind: 'leverage', payIsUAsset: true },
        { tokens: [UASSET], spender: 'polend' },
      ],
      [
        { kind: 'leverage', route: 'credit' },
        { tokens: [CREDIT], spender: 'polend' },
      ],
      [{ kind: 'leverage-preorder' }, { tokens: [PAY, PREORDER_RESERVE], spender: 'router' }],
      [
        { kind: 'leverage-preorder', preorderPayIsUAsset: true },
        { tokens: [PAY, UASSET], spender: 'router' },
      ],
      [
        { kind: 'leverage-preorder', payIsUAsset: true },
        { tokens: [UASSET, PREORDER_RESERVE], spender: 'router' },
      ],
      [
        { kind: 'leverage-preorder', payIsUAsset: true, preorderPayIsUAsset: true },
        { tokens: [UASSET], spender: 'router' },
      ],
      [
        { kind: 'leverage-preorder', route: 'credit' },
        { tokens: [CREDIT, PREORDER_RESERVE], spender: 'router' },
      ],
      [
        { kind: 'leverage-preorder', route: 'credit', preorderPayIsUAsset: true },
        { tokens: [CREDIT, UASSET], spender: 'router' },
      ],
    ];
    for (const [overrides, expected] of rows) {
      expect(plan(overrides), JSON.stringify(overrides)).toEqual(expected);
    }
  });
});

describe('pull-token facts', () => {
  function readerFor(chain: ReturnType<typeof clickPathChain>): ContractReader {
    const client = createPublicClient({
      chain: arbitrumSepolia,
      transport: custom({ request: chain.provider.request }),
    });
    return { read: (readParams) => client.readContract(readParams) as Promise<unknown> };
  }

  it("reads every token's decimals and allowance in one round", async () => {
    const chain = clickPathChain(CLICK.CHAIN, [
      { abi: erc20ReadAbi, name: 'decimals', result: 18 },
      { abi: erc20ReadAbi, name: 'allowance', result: 7n },
    ]);

    const facts = await readPullTokenFacts(
      readerFor(chain),
      CLICK.EOA,
      CLICK.CHAIN,
      [PAY, UASSET],
      CLICK.ROUTER,
    );

    expect(facts.decimalsOf(PAY)).toBe(18);
    expect(facts.allowanceOf(UASSET)).toBe(7n);
    // decimals ‖ decimals ‖ allowance ‖ allowance: one serial wait for the whole set.
    expect(chain.state.rounds).toBe(1);
    expect([...chain.state.calls].sort()).toEqual([
      'call:allowance',
      'call:allowance',
      'call:decimals',
      'call:decimals',
    ]);
  });

  it('a token outside the read set has no facts: the lookups throw instead of guessing', async () => {
    const chain = clickPathChain(CLICK.CHAIN, [
      { abi: erc20ReadAbi, name: 'decimals', result: 18 },
      { abi: erc20ReadAbi, name: 'allowance', result: 7n },
    ]);
    const facts = await readPullTokenFacts(
      readerFor(chain),
      CLICK.EOA,
      CLICK.CHAIN,
      [PAY],
      CLICK.ROUTER,
    );

    expect(() => facts.decimalsOf(CREDIT)).toThrow(/not read/);
    expect(() => facts.allowanceOf(CREDIT)).toThrow(/not read/);
  });
});
