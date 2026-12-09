// Retry primitives for a cross-chain message that is verified but not executed.
//
// LayerZero V2 stores a verified payload at the destination endpoint until someone executes it.
// Execution (`endpoint.lzReceive`) is permissionless: the caller only has to hand back the exact
// packet the source chain emitted, so a retry rebuilds that packet from the source receipt instead
// of trusting anything stored locally. Nothing here signs, relays or needs a privileged key — the
// user's own wallet pays the destination gas.
import { padHex, type Hex } from 'viem';

import { parsePacketsFromReceiptLogs, type LzPacket } from './lz-packet';

/** Deployment-table key of the OFT contract that carries a token family on a chain. */
export function oftContractKey(kind: 'uasset' | 'credit', assetSymbol: string): string {
  return `${kind === 'credit' ? 'GenesisCredit' : 'UAsset'}.${assetSymbol}`;
}

/** The packet a stored transfer was sent with, matched the way the record was built. */
export function findRetryPacket(
  logs: readonly { topics: readonly unknown[]; data: Hex }[] | null,
  match: { sender: Hex; dstEid: number; nonce: number | null },
): LzPacket | null {
  // The packet carries the OApp as bytes32; the record holds the 20-byte address.
  const sender = padHex(match.sender, { size: 32 }).toLowerCase();
  const candidates = parsePacketsFromReceiptLogs(logs ?? []).filter(
    (packet) => packet.dstEid === match.dstEid && packet.sender.toLowerCase() === sender,
  );
  if (match.nonce != null) {
    const exact = candidates.find((packet) => packet.nonce === match.nonce);
    if (exact) return exact;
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
