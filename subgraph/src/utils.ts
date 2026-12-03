// Shared mapping helpers. Every entity primary key embeds the chainId ("{chainId}-…"); the chain
// comes from dataSource.network() (graph-node exposes no numeric chainId for studio networks).
import { BigInt, dataSource, ethereum } from '@graphprotocol/graph-ts';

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
