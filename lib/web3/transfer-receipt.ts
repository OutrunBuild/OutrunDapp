// Actual ERC20 movements of one settled transaction, decoded from its Transfer events.
//
// Success-dialog echo rows quote at click time; an AMM leg's real fill drifts inside the
// slippage tolerance by the time the transaction lands. The receipt is the only place the
// UI can learn what really moved. Acquisition belongs to the write pipeline (the executor
// hands the settled receipt's logs to the success dialog) — this module is pure decoding:
// same doctrine as pool-add-receipt.ts (LiquidityAdded) — decode on the frozen ABI, match
// case-insensitively, never invent numbers when the logs hold nothing matching.
import { decodeEventLog, encodeEventTopics, type Hex } from 'viem';

import { erc20ReadAbi } from './abis/erc20-read';

/** Readable signature for test fixtures; the decode itself rides the frozen ERC20 ABI below,
 *  so a contract-side ABI bump keeps this read aligned (fixtures built from a stale string
 *  would simply stop matching, which the unit tests catch). */
export const ERC20_TRANSFER_EVENT =
  'event Transfer(address indexed from, address indexed to, uint256 value)';

const TRANSFER_TOPICS = encodeEventTopics({ abi: erc20ReadAbi, eventName: 'Transfer' });
const TRANSFER_TOPIC = (Array.isArray(TRANSFER_TOPICS) ? TRANSFER_TOPICS[0] : TRANSFER_TOPICS)
  ?.toString()
  .toLowerCase();

export type TransferSide = 'in' | 'out';

/** One stream the caller wants totaled: which token, and which direction relative to `eoa`. */
export type TransferLeg = { token: Hex; side: TransferSide };

/** Minimal receipt-log shape the parsers decode (viem and 5792 receipts both satisfy it). */
export type ReceiptLogView = { address: string; data: Hex; topics: [] | [Hex, ...Hex[]] };

type TransferArgs = { from: string; to: string; value: bigint };

/**
 * Per-leg ERC20 totals for one receipt's logs, aligned with `legs` by index. A leg the logs
 * never touch stays `undefined` — the caller keeps its click-time quote rather than
 * rendering a fabricated zero. Multiple matching transfers of one stream (batched legs)
 * sum, matching the stream's real net movement.
 */
export function parseErc20TransferTotals(
  logs: readonly ReceiptLogView[],
  input: { eoa: string; legs: readonly TransferLeg[] },
): (bigint | undefined)[] {
  const eoa = input.eoa.toLowerCase();
  const tokens = input.legs.map((leg) => leg.token.toLowerCase());
  const totals: (bigint | undefined)[] = input.legs.map(() => undefined);
  for (const log of logs) {
    if (log.topics[0]?.toLowerCase() !== TRANSFER_TOPIC) continue;
    // One undecodable log must not cost the whole accounting read (the caller would fall back
    // to the quotes); skip it and keep scanning.
    let decoded;
    try {
      decoded = decodeEventLog({ abi: erc20ReadAbi, data: log.data, topics: log.topics });
    } catch {
      continue;
    }
    if (decoded.eventName !== 'Transfer') continue;
    // The frozen ABI is a plain `Abi` (no literal typing), hence the shape assertion; the topic
    // filter above already guarantees this branch is the Transfer event.
    const args = decoded.args as unknown as TransferArgs;
    const token = log.address.toLowerCase();
    for (let index = 0; index < input.legs.length; index += 1) {
      if (tokens[index] !== token) continue;
      const matched =
        input.legs[index].side === 'out'
          ? args.from.toLowerCase() === eoa
          : args.to.toLowerCase() === eoa;
      if (!matched) continue;
      totals[index] = (totals[index] ?? 0n) + args.value;
    }
  }
  return totals;
}
