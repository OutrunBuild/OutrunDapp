// The participation write's pull plan and its one-round read. The panel settles the tokens and
// the spender from the chosen route before any read runs, so the click path issues the decimals
// and the allowance reads together (docs/engineering/performance.md · 点击链路 RPC 预算) instead
// of awaiting one leg after another.
import { arbitrumSepolia } from 'viem/chains';
import { createPublicClient, custom, type Hex } from 'viem';
import { describe, expect, it, vi } from 'vitest';

import { erc20ReadAbi } from '../../lib/web3/abis';
import { CLICK, clickPathChain } from '../support/click-path';

import type { ContractReader } from '@/lib/web3/execution-reads';
import {
  participationApprovalPlan,
  participationPullPlan,
  readPullTokenFacts,
  resolveComboCredit,
} from '@/components/verse/participation-pull-plan';

const token = (byte: number): Hex => `0x${byte.toString(16).padStart(2, '0').repeat(20)}`;
const PAY = token(0xa1);
const PREORDER_RESERVE = token(0xa2);
const CREDIT = token(0xa3);
const UASSET = token(0xa4);
const FRESH = token(0xa5);
const ZERO = `0x${'00'.repeat(20)}` as Hex;
const FACTORY = token(0xf1);
const POLEND = token(0xab);

type Spender = 'router' | 'launcher' | 'polend';
const pulls = (...pairs: [Hex, Spender][]) => ({
  pulls: pairs.map(([token_, spender]) => ({
    token: token_.toLowerCase() as Hex,
    spender,
  })),
});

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
    expect(plan()).toEqual(pulls([PAY, 'router']));
    expect(plan({ route: 'stake' })).toEqual(pulls([PAY, 'router']));
    // The stake branch is taken before the pay asset is compared with the raise symbol: a stake
    // source whose asset carries that symbol still pulls the source's own token through the
    // router — never the launcher, never the verse uAsset address.
    expect(plan({ route: 'stake', payIsUAsset: true })).toEqual(pulls([PAY, 'router']));
  });

  it('hands a uAsset-direct single leg to the launcher', () => {
    expect(plan({ payIsUAsset: true })).toEqual(pulls([UASSET, 'launcher']));
    expect(plan({ kind: 'preorder-only', payIsUAsset: true })).toEqual(pulls([UASSET, 'launcher']));
    expect(plan({ kind: 'preorder-only' })).toEqual(pulls([PAY, 'router']));
  });

  it('reads both legs of a genesis + preorder write — once each when they share a token', () => {
    expect(plan({ kind: 'genesis-preorder' })).toEqual(
      pulls([PAY, 'router'], [PREORDER_RESERVE, 'router']),
    );
    expect(plan({ kind: 'genesis-preorder', route: 'stake', preorderPayIsUAsset: true })).toEqual(
      pulls([PAY, 'router'], [UASSET, 'router']),
    );
    expect(plan({ kind: 'genesis-preorder', route: 'stake', payIsUAsset: true })).toEqual(
      pulls([PAY, 'router'], [PREORDER_RESERVE, 'router']),
    );
    expect(plan({ kind: 'genesis-preorder', payIsUAsset: true })).toEqual(
      pulls([UASSET, 'router'], [PREORDER_RESERVE, 'router']),
    );
    expect(
      plan({ kind: 'genesis-preorder', payIsUAsset: true, preorderPayIsUAsset: true }),
    ).toEqual(pulls([UASSET, 'router']));
    // One token spelled two ways across the legs is still one read: the set is keyed by address.
    expect(
      plan({
        kind: 'genesis-preorder',
        payToken: `0x${'A1'.repeat(20)}` as Hex,
        preorderToken: PAY,
      }),
    ).toEqual(pulls([PAY, 'router']));
  });

  it('follows the credit route: the credit token is the pulled leg, POLend spends a single one', () => {
    expect(plan({ kind: 'leverage', route: 'credit' })).toEqual(pulls([CREDIT, 'polend']));
    expect(plan({ kind: 'leverage', payIsUAsset: true })).toEqual(pulls([UASSET, 'polend']));
    expect(plan({ kind: 'leverage' })).toEqual(pulls([PAY, 'router']));
    // Dedicated Credit combo: Credit is spent by POLend, the preorder asset by Router.
    expect(
      plan({ kind: 'leverage-preorder', route: 'credit', preorderPayIsUAsset: true }).pulls,
    ).toEqual([
      { token: CREDIT, spender: 'polend' },
      { token: UASSET, spender: 'router' },
    ]);
    expect(plan({ kind: 'leverage-preorder', route: 'credit' })).toEqual(
      pulls([CREDIT, 'polend'], [PREORDER_RESERVE, 'router']),
    );
    // Native reserve legs are native-value calls, not ERC20 pulls: the Credit combo still
    // approves only the Credit leg to POLend.
    expect(plan({ kind: 'leverage-preorder', route: 'credit', preorderToken: ZERO })).toEqual(
      pulls([CREDIT, 'polend']),
    );
  });

  it('is the panel branch table: every (kind, route, pay) the panel can settle on', () => {
    // The panel checks its branch against this plan after the reads ran, so the plan must be
    // the branch table itself — stake only on the genesis entries and settled before the pay
    // asset is compared with the raise symbol, credit only on leverage. Literal rows: the
    // expectations are read off the panel's branches, not derived from the plan's own rule.
    type Input = Partial<Parameters<typeof participationPullPlan>[0]>;
    type Expected = { pulls: { token: Hex; spender: Spender }[] };
    const rows: Array<[Input, Expected]> = [
      [{ kind: 'genesis' }, pulls([PAY, 'router'])],
      [{ kind: 'genesis', payIsUAsset: true }, pulls([UASSET, 'launcher'])],
      [{ kind: 'genesis', route: 'stake' }, pulls([PAY, 'router'])],
      [{ kind: 'genesis', route: 'stake', payIsUAsset: true }, pulls([PAY, 'router'])],
      [{ kind: 'preorder-only' }, pulls([PAY, 'router'])],
      [{ kind: 'preorder-only', payIsUAsset: true }, pulls([UASSET, 'launcher'])],
      [{ kind: 'genesis-preorder' }, pulls([PAY, 'router'], [PREORDER_RESERVE, 'router'])],
      [
        { kind: 'genesis-preorder', preorderPayIsUAsset: true },
        pulls([PAY, 'router'], [UASSET, 'router']),
      ],
      [
        { kind: 'genesis-preorder', payIsUAsset: true },
        pulls([UASSET, 'router'], [PREORDER_RESERVE, 'router']),
      ],
      [
        { kind: 'genesis-preorder', payIsUAsset: true, preorderPayIsUAsset: true },
        pulls([UASSET, 'router']),
      ],
      [
        { kind: 'genesis-preorder', route: 'stake' },
        pulls([PAY, 'router'], [PREORDER_RESERVE, 'router']),
      ],
      [
        { kind: 'genesis-preorder', route: 'stake', preorderPayIsUAsset: true },
        pulls([PAY, 'router'], [UASSET, 'router']),
      ],
      [
        { kind: 'genesis-preorder', route: 'stake', payIsUAsset: true },
        pulls([PAY, 'router'], [PREORDER_RESERVE, 'router']),
      ],
      [
        { kind: 'genesis-preorder', route: 'stake', payIsUAsset: true, preorderPayIsUAsset: true },
        pulls([PAY, 'router'], [UASSET, 'router']),
      ],
      [{ kind: 'leverage' }, pulls([PAY, 'router'])],
      [{ kind: 'leverage', payIsUAsset: true }, pulls([UASSET, 'polend'])],
      [{ kind: 'leverage', route: 'credit' }, pulls([CREDIT, 'polend'])],
      [{ kind: 'leverage-preorder' }, pulls([PAY, 'router'], [PREORDER_RESERVE, 'router'])],
      [
        { kind: 'leverage-preorder', preorderPayIsUAsset: true },
        pulls([PAY, 'router'], [UASSET, 'router']),
      ],
      [
        { kind: 'leverage-preorder', payIsUAsset: true },
        pulls([UASSET, 'router'], [PREORDER_RESERVE, 'router']),
      ],
      [
        { kind: 'leverage-preorder', payIsUAsset: true, preorderPayIsUAsset: true },
        pulls([UASSET, 'router']),
      ],
      [
        { kind: 'leverage-preorder', route: 'credit' },
        pulls([CREDIT, 'polend'], [PREORDER_RESERVE, 'router']),
      ],
      [
        { kind: 'leverage-preorder', route: 'credit', preorderPayIsUAsset: true },
        pulls([CREDIT, 'polend'], [UASSET, 'router']),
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

    const facts = await readPullTokenFacts(readerFor(chain), CLICK.EOA, CLICK.CHAIN, [
      { token: PAY, spender: CLICK.ROUTER },
      { token: UASSET, spender: CLICK.ROUTER },
    ]);

    expect(facts.decimalsOf(PAY)).toBe(18);
    expect(facts.allowanceOf(UASSET, CLICK.ROUTER)).toBe(7n);
    // decimals ‖ decimals ‖ allowance ‖ allowance: one serial wait for the whole set.
    expect(chain.state.rounds).toBe(1);
    expect([...chain.state.calls].sort()).toEqual([
      'call:allowance',
      'call:allowance',
      'call:decimals',
      'call:decimals',
    ]);
  });

  it('keeps spender-specific allowances while reading decimals once per token', async () => {
    const chain = clickPathChain(CLICK.CHAIN, [
      { abi: erc20ReadAbi, name: 'decimals', result: 18 },
      { abi: erc20ReadAbi, name: 'allowance', result: 7n },
    ]);

    const facts = await readPullTokenFacts(readerFor(chain), CLICK.EOA, CLICK.CHAIN, [
      { token: CREDIT, spender: POLEND },
      { token: CREDIT, spender: CLICK.ROUTER },
      // UASSET was cached by the previous case: use a fresh token so this case proves the
      // per-token decimals deduplication instead of observing the module-level cache.
      { token: FRESH, spender: CLICK.ROUTER },
    ]);

    expect(facts.decimalsOf(CREDIT)).toBe(18);
    expect(facts.allowanceOf(CREDIT, POLEND)).toBe(7n);
    expect(facts.allowanceOf(CREDIT, CLICK.ROUTER)).toBe(7n);
    expect(chain.state.rounds).toBe(1);
    expect(chain.state.calls.filter((call) => call === 'call:decimals')).toHaveLength(2);
    expect(chain.state.calls.filter((call) => call === 'call:allowance')).toHaveLength(3);
  });

  it('skips native zero-address tokens from ERC20 reads', async () => {
    const chain = clickPathChain(CLICK.CHAIN, []);
    const facts = await readPullTokenFacts(readerFor(chain), CLICK.EOA, CLICK.CHAIN, [
      { token: ZERO, spender: CLICK.ROUTER },
    ]);

    expect(chain.state.calls).toEqual([]);
    expect(() => facts.allowanceOf(ZERO, CLICK.ROUTER)).toThrow(/not read/);
  });

  it('a token outside the read set has no facts: the lookups throw instead of guessing', async () => {
    const chain = clickPathChain(CLICK.CHAIN, [
      { abi: erc20ReadAbi, name: 'decimals', result: 18 },
      { abi: erc20ReadAbi, name: 'allowance', result: 7n },
    ]);
    const facts = await readPullTokenFacts(readerFor(chain), CLICK.EOA, CLICK.CHAIN, [
      { token: PAY, spender: CLICK.ROUTER },
    ]);

    expect(() => facts.decimalsOf(CREDIT)).toThrow(/not read/);
    expect(() => facts.allowanceOf(CREDIT, CLICK.ROUTER)).toThrow(/not read/);
  });
});

describe('participationApprovalPlan', () => {
  const leg = (token_: Hex, spender: Hex, amount: bigint, symbol: string) => ({
    token: token_,
    spender,
    amount,
    display: `${amount} ${symbol}`,
  });

  it('keeps a stale Router Credit allowance from covering the POLend approval', () => {
    const plannedPulls = [
      { token: CREDIT, spender: POLEND },
      { token: UASSET, spender: CLICK.ROUTER },
    ];
    const pulls = [leg(CREDIT, POLEND, 3n, 'cUUSD'), leg(UASSET, CLICK.ROUTER, 5n, 'UUSD')];
    const { approvals } = participationApprovalPlan({
      plannedPulls,
      pulls,
      decimalsOf: () => 18,
      allowanceOf: (token, spender) =>
        token === CREDIT && spender === POLEND
          ? 0n
          : token === CREDIT && spender === CLICK.ROUTER
            ? 999n
            : 5n,
    });

    expect(approvals).toEqual([leg(CREDIT, POLEND, 3n, 'cUUSD')]);
  });

  it('merges one (token, spender) pair and approves only the summed missing amount', () => {
    const one = 10n ** 18n;
    const plannedPulls = [{ token: UASSET, spender: CLICK.ROUTER }];
    const { approvals, displays } = participationApprovalPlan({
      plannedPulls,
      pulls: [
        leg(UASSET, CLICK.ROUTER, 2n * one, 'UUSD'),
        leg(UASSET, CLICK.ROUTER, 3n * one, 'UUSD'),
      ],
      decimalsOf: () => 18,
      allowanceOf: () => 4n * one,
    });

    expect(approvals).toEqual([
      { ...leg(UASSET, CLICK.ROUTER, 5n * one, 'UUSD'), display: '5 UUSD' },
    ]);
    expect(displays).toEqual(['5 UUSD']);
  });

  it('omits approvals when every pair is already covered and rejects plan drift', () => {
    expect(
      participationApprovalPlan({
        plannedPulls: [{ token: UASSET, spender: CLICK.ROUTER }],
        pulls: [leg(UASSET, CLICK.ROUTER, 5n, 'UUSD')],
        decimalsOf: () => 18,
        allowanceOf: () => 5n,
      }),
    ).toEqual({ approvals: [], displays: [] });

    expect(() =>
      participationApprovalPlan({
        plannedPulls: [{ token: UASSET, spender: CLICK.ROUTER }],
        pulls: [leg(UASSET, POLEND, 5n, 'UUSD')],
        decimalsOf: () => 18,
        allowanceOf: () => 0n,
      }),
    ).toThrow(/drifted/);
  });
});

describe('resolveComboCredit', () => {
  const market = (creditToken: Hex) => [UASSET, token(0xb1), 1n, 0n, 0n, 0n, 0n, creditToken];

  it('uses the warm market cache without consulting the factory', async () => {
    const read = vi.fn(async (call: { functionName: string }) => {
      if (call.functionName === 'getLendMarket') return market(CREDIT);
      throw new Error(`unexpected read: ${call.functionName}`);
    });
    const reader: ContractReader = { read };

    await expect(resolveComboCredit(reader, POLEND, 7n, UASSET, CREDIT)).resolves.toBe(CREDIT);
    expect(read).toHaveBeenCalledTimes(1);
    expect(read.mock.calls.some(([call]) => call.functionName === 'creditOf')).toBe(false);
  });

  it('resolves a cold market through creditFactory().creditOf(uAsset)', async () => {
    const read = vi.fn(async (call: { functionName: string }) => {
      if (call.functionName === 'getLendMarket') return market(ZERO);
      if (call.functionName === 'creditFactory') return FACTORY;
      if (call.functionName === 'creditOf') return CREDIT;
      throw new Error(`unexpected read: ${call.functionName}`);
    });
    const reader: ContractReader = { read };

    await expect(resolveComboCredit(reader, POLEND, 7n, UASSET, CREDIT)).resolves.toBe(CREDIT);
    expect(read.mock.calls.filter(([call]) => call.functionName === 'creditOf')).toHaveLength(1);
    expect(read.mock.calls.find(([call]) => call.functionName === 'creditOf')?.[0]).toMatchObject({
      address: FACTORY,
      args: [UASSET],
    });
  });

  it('rejects a resolved address that conflicts with the deployment table', async () => {
    const read = vi.fn(async (call: { functionName: string }) => {
      if (call.functionName === 'getLendMarket') return market(CREDIT);
      throw new Error(`unexpected read: ${call.functionName}`);
    });
    const reader: ContractReader = { read };

    await expect(resolveComboCredit(reader, POLEND, 7n, UASSET, UASSET)).rejects.toThrow(
      /deployment table/,
    );
  });

  it('rejects a zero factory resolution and propagates read failures', async () => {
    const zeroFactoryReader: ContractReader = {
      read: vi.fn(async (call: { functionName: string }) => {
        if (call.functionName === 'getLendMarket') return market(ZERO);
        if (call.functionName === 'creditFactory') return FACTORY;
        if (call.functionName === 'creditOf') return ZERO;
        throw new Error('unexpected read');
      }),
    };
    await expect(resolveComboCredit(zeroFactoryReader, POLEND, 7n, UASSET, CREDIT)).rejects.toThrow(
      /resolved zero/,
    );

    const missingFactoryReader: ContractReader = {
      read: vi.fn(async (call: { functionName: string }) => {
        if (call.functionName === 'getLendMarket') return market(ZERO);
        if (call.functionName === 'creditFactory') return ZERO;
        throw new Error('unexpected read');
      }),
    };
    await expect(
      resolveComboCredit(missingFactoryReader, POLEND, 7n, UASSET, CREDIT),
    ).rejects.toThrow(/factory is not configured/);

    const failingReader: ContractReader = {
      read: vi.fn(async () => {
        throw new Error('rpc down');
      }),
    };
    await expect(resolveComboCredit(failingReader, POLEND, 7n, UASSET, CREDIT)).rejects.toThrow(
      /rpc down/,
    );
  });
});
