// Shared mapping helpers. Every entity primary key embeds the chainId ("{chainId}-…"); the chain
// comes from dataSource.network() (graph-node exposes no numeric chainId for studio networks).
import { BigInt, Bytes, dataSource, ethereum } from '@graphprotocol/graph-ts';
import { ProtocolStats, Verse, VerseParticipant } from '../generated/schema';

export function chainId(): string {
  const network = dataSource.network();
  if (network == 'sepolia') return '11155111'; // The Graph canonical id for Ethereum Sepolia
  if (network == 'arbitrum-sepolia') return '421614';
  if (network == 'base-sepolia') return '84532';
  return network; // unknown network: fall back to its name so keys stay unique per network
}

export function chainIdInt(): i32 {
  const network = dataSource.network();
  if (network == 'sepolia') return 11155111;
  if (network == 'arbitrum-sepolia') return 421614;
  if (network == 'base-sepolia') return 84532;
  return 0;
}

/** {chainId}-{scope}-{txHash}-{logIndex} */
export function scopedId(scope: string, event: ethereum.Event): string {
  return (
    chainId() +
    '-' +
    scope +
    '-' +
    event.transaction.hash.toHexString() +
    '-' +
    event.logIndex.toString()
  );
}

/** Chain-wide totals row (see ProtocolStats in schema.graphql): one row per chain, updated by
 * every handler that changes a counted quantity. Home metrics read this row alone. */
export function stats(): ProtocolStats {
  const id = chainId() + '-protocol';
  let row = ProtocolStats.load(id);
  if (row === null) {
    row = new ProtocolStats(id);
    row.chainId = chainIdInt();
    row.verseCount = 0;
    row.deployedVerseCount = 0;
    row.participantCount = 0;
    row.participationTotal = BigInt.fromI32(0);
    row.save();
  }
  return row;
}

/** Add `amount` to the chain-wide participation total and register the distinct participant
 * (idempotent: the same address counts once no matter how many legs it uses). Callers update
 * their verse-specific running totals first; this saves the verse as well. */
export function accumulateParticipation(
  verse: Verse,
  verseId: BigInt,
  account: Bytes,
  amount: BigInt,
): void {
  const markerId = chainId() + '-' + verseId.toString() + '-' + account.toHexString();
  if (VerseParticipant.load(markerId) === null) {
    const marker = new VerseParticipant(markerId);
    marker.chainId = chainIdInt();
    marker.verseId = verseId;
    marker.account = account;
    marker.save();
    verse.participantCount = verse.participantCount + 1;
    const aggregate = stats();
    aggregate.participantCount = aggregate.participantCount + 1;
    aggregate.save();
  }
  const aggregate = stats();
  aggregate.participationTotal = aggregate.participationTotal.plus(amount);
  aggregate.save();
  verse.save();
}

/**
 * Monotonic in-chain event order: blockNumber × 1e6 + logIndex. logIndex is
 * far below 1e6 (one log per call at most), so the pair is strictly increasing
 * and unique per chain. The backend uses one `seq_gt` cursor per feed instead
 * of a (timestamp, id) tie-break, whose order graph-node does not guarantee.
 */
export function eventSeq(event: ethereum.Event): BigInt {
  return event.block.number.times(BigInt.fromI32(1_000_000)).plus(event.logIndex);
}

/** Launcher Stage enum order: 0 Genesis / 1 Refund / 2 Locked / 3 Unlocked (frozen ABI) */
export function stageName(stage: i32): string {
  if (stage == 0) return 'genesis';
  if (stage == 1) return 'refund';
  if (stage == 2) return 'locked';
  return 'unlocked';
}

/** Vault share price at par: an empty vault converts everything at (0+V)/(0+V) = 1. */
export function ratePar(): BigInt {
  return BigInt.fromString('1000000000000000000');
}
