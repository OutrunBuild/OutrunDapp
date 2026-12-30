// Retry primitives for a cross-chain message that is verified but not executed.
//
// LayerZero V2 stores a verified payload at the destination endpoint until someone executes it.
// Execution (`endpoint.lzReceive`) is permissionless: the caller only has to hand back the exact
// packet the source chain emitted, so a retry rebuilds that packet from the source receipt instead
// of trusting anything stored locally. Nothing here signs, relays or needs a privileged key — the
// user's own wallet pays the destination gas.
import type { Hex } from 'viem';

import { findPacketsByLane, type LzPacket } from './lz-packet';

/** Deployment-table key of the OFT contract that carries a token family on a chain.
 *  Credit rows move GenesisCredit tokens, so they must read and send on the GenesisCredit
 *  contract, not the uAsset one. */
export function oftContractKey(kind: 'uasset' | 'credit', assetSymbol: string): string {
  return `${kind === 'credit' ? 'GenesisCredit' : 'UAsset'}.${assetSymbol}`;
}

/** The packet a stored transfer was sent with, matched the way the record was built.
 *  A record carrying a nonce must match it exactly (a mismatch means the record does not
 *  belong to this receipt); `nonce: null` is the only legacy fallback and takes the first
 *  packet on the lane for records that predate the nonce field. */
export function findRetryPacket(
  logs: readonly { topics: readonly unknown[]; data: Hex }[] | null,
  match: { sender: Hex; dstEid: number; nonce: number | null },
): LzPacket | null {
  const candidates = findPacketsByLane(logs, match);
  if (match.nonce != null) {
    return candidates.find((packet) => packet.nonce === match.nonce) ?? null;
  }
  return candidates[0] ?? null;
}

/** LayerZero's nil sentinel (`bytes32(type(uint256).max)`): non-zero, but the message is
 *  not executable until it is verified again, so a retry would only revert. */
const NIL_PAYLOAD_HASH = `0x${'f'.repeat(64)}`;

/**
 * Whether the destination still holds the message: its slot clears on execution, so a stored hash
 * means "verified, not executed" and a retry is worth sending. A zero hash means it already ran
 * (or the lane never stored it), and a nilified slot is not executable — paying gas for either
 * would only revert.
 */
export function retryStillPending(payloadHash: Hex): boolean {
  const hash = payloadHash.toLowerCase();
  return /^0x0+$/.test(hash) === false && hash !== NIL_PAYLOAD_HASH;
}
