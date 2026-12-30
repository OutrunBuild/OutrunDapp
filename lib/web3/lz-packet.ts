// LayerZero V2 packet primitives: parse PacketSent logs out of a source-chain receipt and
// rebuild the destination endpoint's lzReceive calldata for a redelivery. Pure byte plumbing —
// no RPC, no server: client-side callers compose these with their own clients (the retry
// hook in use-transfer-retry.ts, the transfer journal in cross-chain-transfer-journal.ts).
import { encodeFunctionData, keccak256, padHex, toBytes, toHex, type Hex } from 'viem';

// PacketSent(bytes encodedPayload) — LayerZero V2 endpoint event
export const PACKET_SENT_TOPIC =
  '0x1ab700d4ced0c005b164c0f789fd09fcbb0156d4c2041b8a3bfbcd961cd1567f';

export type LzPacket = {
  nonce: number;
  srcEid: number;
  dstEid: number;
  /** bytes32 source OApp address (left-padded). */
  sender: Hex;
  /** 20-byte destination OApp address. */
  receiver: Hex;
  /** 81-byte packet header, quoted verbatim — ULN verify/commit commit to exactly these bytes. */
  header: Hex;
  guid: Hex;
  message: Hex;
  /** keccak256(guid ++ message): the hash DVN verification commits to. */
  payloadHash: Hex;
};

type RawLog = { topics: readonly unknown[]; data: Hex };

function readUint(bytes: Uint8Array, offset: number, size = 32): number {
  let value = 0n;
  for (let i = 0; i < size; i += 1) value = (value << 8n) | BigInt(bytes[offset + i] ?? 0);
  return Number(value);
}

/**
 * Extract every PacketSent packet from a receipt's logs, in emission order. Header layout
 * (81 bytes): version(1) nonce(8) srcEid(4) sender(32) dstEid(4) receiver(32).
 */
export function parsePacketsFromReceiptLogs(logs: readonly RawLog[]): LzPacket[] {
  const packets: LzPacket[] = [];
  for (const log of logs) {
    if (String(log.topics[0] ?? '').toLowerCase() !== PACKET_SENT_TOPIC) continue;
    const bytes = toBytes(log.data);
    const offset = readUint(bytes, 0);
    const length = readUint(bytes, offset);
    const payload = bytes.subarray(offset + 32, offset + 32 + length);
    const header = payload.subarray(0, 81);
    const guid = payload.subarray(81, 113);
    const message = payload.subarray(113);
    packets.push({
      nonce: readUint(header, 1, 8),
      srcEid: readUint(header, 9, 4),
      dstEid: readUint(header, 45, 4),
      sender: toHex(header.subarray(13, 45)),
      receiver: toHex(header.subarray(61, 81)),
      header: toHex(header),
      guid: toHex(guid),
      message: toHex(message),
      payloadHash: keccak256(toHex(new Uint8Array([...guid, ...message]))),
    });
  }
  return packets;
}

/** Packets emitted on one lane (sender OApp + destination EID), in emission order. */
export function findPacketsByLane(
  logs: readonly RawLog[] | null,
  match: { sender: Hex; dstEid: number },
): LzPacket[] {
  // The packet carries the OApp as bytes32; the record holds the 20-byte address.
  const sender = padHex(match.sender, { size: 32 }).toLowerCase();
  return parsePacketsFromReceiptLogs(logs ?? []).filter(
    (packet) => packet.dstEid === match.dstEid && packet.sender.toLowerCase() === sender,
  );
}

// lzReceive(Origin{srcEid, sender, nonce}, address receiver, bytes32 guid, bytes message,
// bytes extraData) — the EndpointV2 entry a redelivery goes through (EndpointV2.sol:172).
// Selector 0x0c0c389e, pinned by test.
const LZ_RECEIVE_ABI = [
  {
    type: 'function',
    name: 'lzReceive',
    stateMutability: 'payable',
    inputs: [
      {
        name: 'origin',
        type: 'tuple',
        components: [{ type: 'uint32' }, { type: 'bytes32' }, { type: 'uint64' }],
      },
      { name: 'receiver', type: 'address' },
      { name: 'guid', type: 'bytes32' },
      { name: 'message', type: 'bytes' },
      { name: 'extraData', type: 'bytes' },
    ],
    outputs: [],
  },
] as const;

/** Calldata to redeliver a blocked packet through the destination endpoint. */
export function buildLzReceiveCalldata(packet: LzPacket): Hex {
  return encodeFunctionData({
    abi: LZ_RECEIVE_ABI,
    functionName: 'lzReceive',
    args: [
      [packet.srcEid, packet.sender, BigInt(packet.nonce)],
      packet.receiver,
      packet.guid,
      packet.message,
      '0x',
    ],
  });
}
