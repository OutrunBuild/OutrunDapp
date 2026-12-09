// @vitest-environment node
// Retry primitives: rebuild the packet from the source receipt and decide whether the destination
// still holds it. The hook that signs the retry is covered through the dialog tests.
import { describe, expect, it } from 'vitest';

import { findRetryPacket, retryStillPending } from '../../lib/web3/lz-retry';

const PACKET_SENT_TOPIC = '0x1ab700d4ced0c005b164c0f789fd09fcbb0156d4c2041b8a3bfbcd961cd1567f';
const SENDER = '0x2f5aEebaD7A7273d48fC1418bFDf61a3B0966D44' as const;

function word(value: bigint | number, bytes = 32): string {
  return BigInt(value)
    .toString(16)
    .padStart(bytes * 2, '0');
}

/** Encode a PacketSent(bytes encodedPayload) log body: offset, length, then the payload. */
function packetSentLog(options: {
  nonce: number;
  srcEid: number;
  dstEid: number;
  sender: string;
}): {
  topics: string[];
  data: `0x${string}`;
} {
  const header =
    word(1, 1) +
    word(options.nonce, 8) +
    word(options.srcEid, 4) +
    options.sender.slice(2).padStart(64, '0') +
    word(options.dstEid, 4) +
    'c0ffee'.padStart(64, '0');
  const guid = 'ab'.repeat(32);
  const message = 'cd'.repeat(40);
  const payload = header + guid + message;
  const body =
    word(32) + word(payload.length / 2) + payload.padEnd(Math.ceil(payload.length / 64) * 64, '0');
  return { topics: [PACKET_SENT_TOPIC], data: `0x${body}` as `0x${string}` };
}

describe('findRetryPacket', () => {
  it('picks the packet of the record’s lane and nonce', () => {
    const logs = [
      packetSentLog({ nonce: 7, srcEid: 40245, dstEid: 40161, sender: SENDER }),
      packetSentLog({ nonce: 1, srcEid: 40245, dstEid: 40161, sender: SENDER }),
      packetSentLog({ nonce: 1, srcEid: 40245, dstEid: 40231, sender: SENDER }),
    ];
    const packet = findRetryPacket(logs, { sender: SENDER, dstEid: 40161, nonce: 1 });
    expect(packet?.nonce).toBe(1);
    expect(packet?.dstEid).toBe(40161);
  });
  it('falls back to the lane’s first packet when the record predates the nonce field', () => {
    const logs = [packetSentLog({ nonce: 4, srcEid: 40245, dstEid: 40161, sender: SENDER })];
    expect(findRetryPacket(logs, { sender: SENDER, dstEid: 40161, nonce: null })?.nonce).toBe(4);
  });
  it('returns nothing when the receipt carries another sender or destination', () => {
    const logs = [
      packetSentLog({ nonce: 1, srcEid: 40245, dstEid: 40231, sender: SENDER }),
      packetSentLog({ nonce: 1, srcEid: 40245, dstEid: 40161, sender: `0x${'11'.repeat(20)}` }),
    ];
    expect(findRetryPacket(logs, { sender: SENDER, dstEid: 40161, nonce: 1 })).toBeNull();
    expect(findRetryPacket(null, { sender: SENDER, dstEid: 40161, nonce: 1 })).toBeNull();
  });
});

describe('retryStillPending', () => {
  it('treats a stored hash as pending and a cleared slot as executed', () => {
    expect(retryStillPending(`0x${'7c'.repeat(32)}`)).toBe(true);
    expect(retryStillPending(`0x${'0'.repeat(64)}`)).toBe(false);
  });

  it('does not offer a retry for a nilified slot', () => {
    // LayerZero's nil sentinel is non-zero but not executable until re-verified.
    expect(retryStillPending(`0x${'f'.repeat(64)}`)).toBe(false);
  });
});
