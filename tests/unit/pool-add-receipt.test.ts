// Receipt-side add-liquidity accounting: "You supplied" must report the amounts the pool
// actually settled (LiquidityAdded), not the desired budgets the caller allowed — the router
// refunds the ratio-unmatched remainder in the same transaction. The parser is pure: it
// consumes the settled receipt's logs, which the write pipeline hands up (no fetch here).
import { describe, expect, it } from 'vitest';
import {
  encodeAbiParameters,
  encodeEventTopics,
  getAddress,
  parseAbi,
  type Address,
  type Hex,
} from 'viem';

import {
  LIQUIDITY_ADDED_EVENT,
  parseLiquidityAddedAmounts,
  splitByPoolSide,
} from '../../lib/web3/pool-add-receipt';
import { hookAbi } from '../../lib/web3/abis';
import type { ReceiptLogView } from '../../lib/web3/transfer-receipt';

const EVENT_ABI = parseAbi([LIQUIDITY_ADDED_EVENT]);
const HOOK = getAddress('0x00000000000000000000000000000000000000aa');
const OTHER_CONTRACT = getAddress('0x3333333333333333333333333333333333333333');
const PAYER = getAddress('0x1111111111111111111111111111111111111111');
const OTHER_PAYER = getAddress('0x2222222222222222222222222222222222222222');
const POOL_ID = `0x${'11'.repeat(32)}` as Hex;

type ReceiptLog = { address: string; data: Hex; topics: [] | [Hex, ...Hex[]] };

function liquidityAddedLog(input: {
  provider: Address;
  amount0: bigint;
  amount1: bigint;
  liquidity?: bigint;
  address?: Address;
}): ReceiptLog {
  const topics = encodeEventTopics({
    abi: EVENT_ABI,
    eventName: 'LiquidityAdded',
    args: { poolId: POOL_ID, provider: input.provider, to: input.provider },
  }) as [Hex, ...Hex[]];
  const data = encodeAbiParameters(
    [
      { name: 'liquidity', type: 'uint128' },
      { name: 'amount0', type: 'uint256' },
      { name: 'amount1', type: 'uint256' },
    ],
    [input.liquidity ?? 42n, input.amount0, input.amount1],
  );
  return { address: input.address ?? HOOK, topics, data };
}

describe('parseLiquidityAddedAmounts', () => {
  it('declares the same LiquidityAdded signature as the frozen hook ABI', () => {
    // The read filters and decodes on hookAbi; fixtures here build logs from the readable
    // string. A contract-side ABI change must not leave the fixtures encoding a topic nobody
    // emits — the read would silently fall back to the budgets forever.
    expect(encodeEventTopics({ abi: EVENT_ABI, eventName: 'LiquidityAdded' })).toEqual(
      encodeEventTopics({ abi: hookAbi, eventName: 'LiquidityAdded' }),
    );
  });

  it('returns the settled amounts from the payer’s LiquidityAdded log', () => {
    const logs = [liquidityAddedLog({ provider: PAYER, amount0: 2_000n, amount1: 3_000_000n })];
    expect(parseLiquidityAddedAmounts(logs, { hook: HOOK, provider: PAYER })).toEqual({
      currency0: 2_000n,
      currency1: 3_000_000n,
    });
  });

  it('skips other contracts, other adders in the same receipt, and undecodable topic matches', () => {
    const logs = [
      liquidityAddedLog({ provider: PAYER, amount0: 1n, amount1: 1n, address: OTHER_CONTRACT }),
      liquidityAddedLog({ provider: OTHER_PAYER, amount0: 9n, amount1: 9n }),
      // A different event from the hook address itself: filtered by topic0 before decoding.
      {
        address: HOOK,
        topics: [`0x${'99'.repeat(32)}`],
        data: '0x',
      } as unknown as ReceiptLogView,
      {
        address: HOOK,
        topics: encodeEventTopics({
          abi: EVENT_ABI,
          eventName: 'LiquidityAdded',
          args: { poolId: POOL_ID, provider: PAYER, to: PAYER },
        }) as [Hex, ...Hex[]],
        data: '0x' as Hex,
      },
      liquidityAddedLog({ provider: PAYER, amount0: 5n, amount1: 7n }),
    ];
    expect(parseLiquidityAddedAmounts(logs, { hook: HOOK, provider: PAYER })).toEqual({
      currency0: 5n,
      currency1: 7n,
    });
  });

  it('matches addresses case-insensitively (checksummed log vs lowercase query)', () => {
    const logs = [liquidityAddedLog({ provider: PAYER, amount0: 11n, amount1: 12n })];
    expect(
      parseLiquidityAddedAmounts(logs, { hook: HOOK.toLowerCase(), provider: PAYER.toLowerCase() }),
    ).toEqual({ currency0: 11n, currency1: 12n });
  });

  it('returns null when the receipt holds no add by this payer', () => {
    const logs = [liquidityAddedLog({ provider: OTHER_PAYER, amount0: 9n, amount1: 9n })];
    expect(parseLiquidityAddedAmounts(logs, { hook: HOOK, provider: PAYER })).toBeNull();
  });
});

describe('splitByPoolSide', () => {
  // The event is in pool currency order; the dialog calls the sides base/quote.
  const amounts = { currency0: 10n, currency1: 20n };

  it('keeps the order when the base token is currency0', () => {
    expect(splitByPoolSide(amounts, true)).toEqual({ base: 10n, quote: 20n });
  });

  it('swaps the order when the base token is currency1', () => {
    expect(splitByPoolSide(amounts, false)).toEqual({ base: 20n, quote: 10n });
  });
});
