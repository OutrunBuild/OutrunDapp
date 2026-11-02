// Actual token spend of one `addLiquidity`, read back from the hook's LiquidityAdded event.
//
// The router treats `amount0Desired/amount1Desired` as budgets: it pulls the full budgets,
// mints only the liquidity the pool's current ratio supports, and refunds the rest to the
// payer in the same transaction (MemeverseSwapRouter._refundUnusedInput). The receipt is
// therefore the only place the UI can learn what was really settled — the click-time
// desired amounts are an upper bound, never the spend.
import { decodeEventLog, encodeEventTopics, type Hex } from 'viem';

import { hookAbi } from './abis';

/** Readable signature for test fixtures; the decode itself rides the frozen hook ABI below,
 *  so a contract-side ABI bump keeps this read aligned (fixtures built from a stale string
 *  would simply stop matching, which the unit tests catch). */
export const LIQUIDITY_ADDED_EVENT =
  'event LiquidityAdded(bytes32 indexed poolId, address indexed provider, address indexed to, uint128 liquidity, uint256 amount0, uint256 amount1)';

const LIQUIDITY_ADDED_TOPICS = encodeEventTopics({
  abi: hookAbi,
  eventName: 'LiquidityAdded',
});
const LIQUIDITY_ADDED_TOPIC = (
  Array.isArray(LIQUIDITY_ADDED_TOPICS) ? LIQUIDITY_ADDED_TOPICS[0] : LIQUIDITY_ADDED_TOPICS
)
  ?.toString()
  .toLowerCase();

/** Amounts in pool currency order (currency0 = lower address), exactly as the hook emitted. */
export type LiquidityAddedAmounts = { currency0: bigint; currency1: bigint };

/** Pool currency order -> the dialog's base/quote side order (the event has no notion of
 *  which side the caller called base). */
export function splitByPoolSide(
  amounts: LiquidityAddedAmounts,
  baseIsCurrency0: boolean,
): { base: bigint; quote: bigint } {
  return baseIsCurrency0
    ? { base: amounts.currency0, quote: amounts.currency1 }
    : { base: amounts.currency1, quote: amounts.currency0 };
}

/** Only the receipt read is needed — a viem PublicClient (or a fake in tests) satisfies it. */
export type ReceiptLogClient = {
  getTransactionReceipt: (args: { hash: Hex }) => Promise<{
    logs: readonly { address: string; data: Hex; topics: [] | [Hex, ...Hex[]] }[];
  }>;
};

type LiquidityAddedArgs = { provider: string; amount0: bigint; amount1: bigint };

/**
 * The add's settled amounts, matched on hook address + event topic + `provider` (the payer
 * the router pulled from). Returns null when the receipt holds no matching event — the caller
 * then keeps its click-time snapshot rather than inventing numbers.
 */
export async function readLiquidityAddedAmounts(
  client: ReceiptLogClient,
  input: { hash: Hex; hook: string; provider: string },
): Promise<LiquidityAddedAmounts | null> {
  const receipt = await client.getTransactionReceipt({ hash: input.hash });
  const hook = input.hook.toLowerCase();
  const provider = input.provider.toLowerCase();
  for (const log of receipt.logs) {
    if (log.address.toLowerCase() !== hook) continue;
    if (log.topics[0]?.toLowerCase() !== LIQUIDITY_ADDED_TOPIC) continue;
    // One undecodable log must not cost the whole accounting read (the caller would fall back
    // to the budgets); skip it and keep scanning.
    let decoded;
    try {
      decoded = decodeEventLog({ abi: hookAbi, data: log.data, topics: log.topics });
    } catch {
      continue;
    }
    if (decoded.eventName !== 'LiquidityAdded') continue;
    // The frozen ABI is a plain `Abi` (no literal typing), hence the shape assertion; the topic
    // filter above already guarantees this branch is the LiquidityAdded event.
    const args = decoded.args as unknown as LiquidityAddedArgs;
    if (args.provider.toLowerCase() !== provider) continue;
    return { currency0: args.amount0, currency1: args.amount1 };
  }
  return null;
}
