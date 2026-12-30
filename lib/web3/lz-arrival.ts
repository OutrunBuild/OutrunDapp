// Bridge arrival: did the destination chain execute the message we burned on the source chain?
//
// LayerZero V2's EndpointV2 keeps two facts per (receiver, srcEid, sender) lane:
//   - `lazyInboundNonce`: the highest nonce the lane has *passed* (a path check, not execution),
//   - `inboundPayloadHash(.., nonce)`: the stored hash while a verified message waits to execute.
// Arrival = the lane passed the nonce AND that nonce's slot is empty. Reading only the nonce
// reports "arrived" for a message that was merely verified and then skipped by a later,
// out-of-order execution; reading only the slot misjudges every nonce that was never sent.
//
// Thresholds and the polling ladder are product decisions (spec §7): a bridge that has not landed
// in three minutes is shown as slower than usual, one that has not landed in a day is flagged for
// attention and polled gently instead of being given up on.
import { uAssetOftAbi } from './abis/u-asset-oft';
import type { Hex, PublicClient } from 'viem';

export type LaneClient = Pick<PublicClient, 'readContract'>;
/** Browser client surface needed to find the destination transaction that delivered a message. */
export type DeliveryClient = Pick<PublicClient, 'getBlockNumber' | 'getLogs'>;

/** LayerZero EndpointV2's delivery event; `origin` is the full source lane address. */
export const PACKET_DELIVERED_EVENT = {
  type: 'event',
  name: 'PacketDelivered',
  inputs: [
    {
      name: 'origin',
      type: 'tuple',
      components: [
        { name: 'srcEid', type: 'uint32', indexed: false },
        { name: 'sender', type: 'bytes32', indexed: false },
        { name: 'nonce', type: 'uint64', indexed: false },
      ],
    },
    { name: 'receiver', type: 'address', indexed: false },
  ],
} as const;

/** Bounded lookback: the delivery that made a record arrived is normally found in this window. */
export const DELIVERY_LOOKBACK_BLOCKS = 2_000n;

/** One inbound lane: everything needed to ask the destination endpoint about one message. */
export type InboundLane = {
  /** Destination chain's EndpointV2. */
  endpoint: Hex;
  /** Destination OApp (the OFT on the destination chain). */
  dstOft: Hex;
  /** Source chain's LayerZero endpoint id. */
  srcEid: number;
  /** Source OApp as the packet carried it: bytes32, left-padded. */
  sender: Hex;
};

/** The two EndpointV2 getters, pinned as a literal so the selectors cannot drift silently. */
export const ENDPOINT_READ_ABI = [
  {
    type: 'function',
    name: 'lazyInboundNonce',
    stateMutability: 'view',
    inputs: [
      { name: 'receiver', type: 'address' },
      { name: 'srcEid', type: 'uint32' },
      { name: 'sender', type: 'bytes32' },
    ],
    outputs: [{ name: '', type: 'uint64' }],
  },
  {
    type: 'function',
    name: 'inboundPayloadHash',
    stateMutability: 'view',
    inputs: [
      { name: 'receiver', type: 'address' },
      { name: 'srcEid', type: 'uint32' },
      { name: 'sender', type: 'bytes32' },
      { name: 'nonce', type: 'uint64' },
    ],
    outputs: [{ name: '', type: 'bytes32' }],
  },
] as const;

/** A bridge that has not landed this long after source confirmation is shown as slower than usual. */
export const BRIDGE_DELAY_AFTER_MS = 180_000;
/** After this long the record is flagged for attention and polled every five minutes. */
export const STUCK_AFTER_MS = 86_400_000;
/**
 * How long before a manual retry is offered. The executor retries on its own for a while (the
 * stalled testnet transfer was attempted twice within minutes), so a retry at the three-minute
 * "slower than usual" mark would mostly race it and spend the user's gas for nothing. Ten minutes
 * is well past the normal delivery time (seconds on every working lane) and past the executor's
 * visible attempts, and far earlier than the 24-hour "needs attention" mark.
 */
export const BRIDGE_RETRY_AFTER_MS = 600_000;

export function bridgeTransitPhase(
  now: number,
  confirmedAt: number,
): 'transit' | 'delayed' | 'stuck' {
  const elapsed = now - confirmedAt;
  if (elapsed >= STUCK_AFTER_MS) return 'stuck';
  if (elapsed >= BRIDGE_DELAY_AFTER_MS) return 'delayed';
  return 'transit';
}

/**
 * How long to wait before the next arrival read. Early transfers get the dense cadence (they are
 * the ones that actually land in the first minute), older ones are asked less often, and a
 * day-old transfer is checked every five minutes rather than dropped.
 */
export function nextArrivalPollDelayMs(now: number, confirmedAt: number): number {
  const elapsed = now - confirmedAt;
  if (elapsed >= STUCK_AFTER_MS) return 300_000;
  if (elapsed >= 600_000) return 60_000;
  if (elapsed >= 60_000) return 30_000;
  return 10_000;
}

/** The OFT's own EndpointV2 address (cached by the caller per destination chain). */
export async function readOftEndpoint(client: LaneClient, oft: Hex): Promise<Hex> {
  const endpoint = (await client.readContract({
    address: oft,
    abi: uAssetOftAbi,
    functionName: 'endpoint',
  })) as Hex;
  return endpoint;
}

/** Highest nonce the lane has passed. Throws on transport failure — the caller decides what a read error means. */
export async function readInboundLane(client: LaneClient, lane: InboundLane): Promise<bigint> {
  return (await client.readContract({
    address: lane.endpoint,
    abi: ENDPOINT_READ_ABI,
    functionName: 'lazyInboundNonce',
    args: [lane.dstOft, lane.srcEid, lane.sender],
  })) as bigint;
}

/** Hash stored for a verified-but-not-yet-executed message; zero once it executed (or was never sent). */
export async function readInboundPayloadHash(
  client: LaneClient,
  lane: InboundLane,
  nonce: number,
): Promise<Hex> {
  return (await client.readContract({
    address: lane.endpoint,
    abi: ENDPOINT_READ_ABI,
    functionName: 'inboundPayloadHash',
    args: [lane.dstOft, lane.srcEid, lane.sender, BigInt(nonce)],
  })) as Hex;
}

/** Arrival: the lane passed the nonce and nothing is waiting in that nonce's slot. */
export function isBridgeArrived(
  lazyInboundNonce: bigint,
  payloadHash: Hex,
  nonce: number,
): boolean {
  return lazyInboundNonce >= BigInt(nonce) && /^0x0+$/.test(payloadHash);
}

/**
 * Destination transactions for the given nonces of one lane, read from the endpoint's
 * `PacketDelivered` logs. The event carries no indexed fields, so this scans a bounded window
 * and matches the lane locally; a message delivered outside it degrades to no link, never a
 * guessed one. Throws on transport failure — the caller decides what an unreadable log means.
 */
export async function readDeliveredTxHashes(
  client: DeliveryClient,
  endpoint: Hex,
  lane: Pick<InboundLane, 'dstOft' | 'srcEid' | 'sender'>,
  nonces: readonly number[],
  lookbackBlocks: bigint = DELIVERY_LOOKBACK_BLOCKS,
): Promise<Map<number, Hex>> {
  const wanted = new Set(nonces);
  if (wanted.size === 0) return new Map();
  const latest = await client.getBlockNumber();
  const fromBlock = latest > lookbackBlocks ? latest - lookbackBlocks : 0n;
  const logs = await client.getLogs({
    address: endpoint,
    event: PACKET_DELIVERED_EVENT,
    fromBlock,
    toBlock: latest,
  });
  const found = new Map<number, Hex>();
  for (const log of logs) {
    const origin = log.args.origin;
    const receiver = log.args.receiver;
    if (origin == null || receiver == null) continue;
    const nonce = Number(origin.nonce);
    if (!wanted.has(nonce) || found.has(nonce)) continue;
    if (Number(origin.srcEid) !== lane.srcEid) continue;
    if (origin.sender.toLowerCase() !== lane.sender.toLowerCase()) continue;
    if (receiver.toLowerCase() !== lane.dstOft.toLowerCase()) continue;
    found.set(nonce, log.transactionHash);
  }
  return found;
}
