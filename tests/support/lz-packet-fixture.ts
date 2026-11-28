// PacketSent log fixture, shared by the LZ packet plumbing tests and the cross-chain transfer
// journal suites. Builds the exact 81-byte header the EndpointV2 emits: version(1) nonce(8)
// srcEid(4) sender(32) dstEid(4) receiver(32) ++ guid(32) ++ message, wrapped in the
// `PacketSent(bytes)` ABI frame. The guid is `word(String(nonce))` — 32 bytes, like the real one.
import type { Hex } from 'viem';

import { PACKET_SENT_TOPIC } from '../../lib/web3/lz-packet';

function word(value: string): string {
  return value.replace(/^0x/, '').padStart(64, '0');
}

export type PacketLogOptions = {
  nonce: number;
  srcEid: number;
  dstEid: number;
  /** Source OApp address (any 20-byte address; the packet carries it left-padded). */
  sender: string;
  /** Destination OApp address. */
  receiver: string;
  message: string;
};

export function buildPacketLog({
  nonce,
  srcEid,
  dstEid,
  sender,
  receiver,
  message,
}: PacketLogOptions) {
  const header =
    '0x' +
    '00' +
    nonce.toString(16).padStart(16, '0') +
    srcEid.toString(16).padStart(8, '0') +
    word(sender) +
    dstEid.toString(16).padStart(8, '0') +
    word(receiver);
  const guid = `0x${word(String(nonce))}` as Hex; // 32 bytes, like the real EndpointV2 guid
  const payload = '0x' + header.slice(2) + guid.slice(2) + message.slice(2);
  const data =
    '0x' + word('0x20') + word(((payload.length - 2) / 2).toString(16)) + payload.slice(2);
  return {
    log: { topics: [PACKET_SENT_TOPIC] as [Hex], data: data as Hex },
    guid,
    header: header as Hex,
  };
}
