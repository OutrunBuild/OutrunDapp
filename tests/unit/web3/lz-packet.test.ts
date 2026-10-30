// Packet byte-plumbing is the foundation of the stuck-delivery retry: a single wrong offset in
// the PacketSent layout or the lzReceive calldata makes the relay walk (verify → commit →
// lzReceive) fail or — worse — submit a delivery the destination cannot decode. The selectors
// and layout here are pinned against the shell relay that was live-validated on testnet.
import { decodeFunctionData, encodeAbiParameters, keccak256, type Hex } from 'viem';
import { describe, expect, it } from 'vitest';

import {
  buildLzReceiveCalldata,
  decodeRegistrationParam,
  PACKET_SENT_TOPIC,
  parsePacketsFromReceiptLogs,
  type LzPacket,
} from '../../../lib/web3/lz-packet';

const SRC_EID = 40245; // Base Sepolia
const DST_EID = 40231; // Arbitrum Sepolia
const SENDER = '0xE93aaaDE7fA070e87126C2db319C0A20762C9601';
const RECEIVER = '0xA8101c6D52479f9B73A7b806fCeCAD0D07975046';
const NONCE = 7;

const PARAM_TUPLE = [
  {
    type: 'tuple',
    components: [
      { type: 'string' },
      { type: 'string' },
      { type: 'string' },
      { type: 'string' },
      { type: 'string[]' },
      { type: 'uint256' },
      { type: 'uint32[]' },
      { type: 'address' },
      { type: 'bool' },
    ],
  },
] as const;

function word(value: string): string {
  return value.replace(/^0x/, '').padStart(64, '0');
}

function buildMessage() {
  return encodeAbiParameters(PARAM_TUPLE, [
    [
      'Moon Verse',
      'MOON',
      'urn:outrun:verse:MOON',
      'probe',
      [],
      2n,
      [97],
      '0x1D8A1DD4622b63F3A4b28556C4f0d100c6899134',
      true,
    ],
  ]);
}

function buildPacketLog(nonce: number, message: `0x${string}`) {
  const header =
    '0x' +
    '00' +
    nonce.toString(16).padStart(16, '0') +
    SRC_EID.toString(16).padStart(8, '0') +
    word(SENDER) +
    DST_EID.toString(16).padStart(8, '0') +
    word(RECEIVER);
  const guid = word(String(nonce)); // 32 bytes, like the real EndpointV2 guid
  const payload = '0x' + header.slice(2) + guid.slice(2) + message.slice(2);
  const data =
    '0x' + word('0x20') + word(((payload.length - 2) / 2).toString(16)) + payload.slice(2);
  return {
    log: { topics: [PACKET_SENT_TOPIC], data: data as Hex },
    guid: guid as `0x${string}`,
    header: header as `0x${string}`,
  };
}

describe('parsePacketsFromReceiptLogs', () => {
  it('decodes nonce, eids, sender, receiver and the committed payload hash', () => {
    const message = buildMessage();
    const header =
      '0x' +
      '00' +
      NONCE.toString(16).padStart(16, '0') +
      SRC_EID.toString(16).padStart(8, '0') +
      word(SENDER) +
      DST_EID.toString(16).padStart(8, '0') +
      word(RECEIVER);
    const guid = word(String(NONCE)); // 32 bytes, like the real EndpointV2 guid
    const payload = '0x' + header.slice(2) + guid.slice(2) + message.slice(2);
    const data =
      '0x' + word('0x20') + word(((payload.length - 2) / 2).toString(16)) + payload.slice(2);

    const packets = parsePacketsFromReceiptLogs([
      { topics: [PACKET_SENT_TOPIC], data: data as Hex },
      // unrelated log must be ignored
      { topics: ['0x9999'], data: '0x' },
    ]);

    expect(packets).toHaveLength(1);
    const packet: LzPacket = packets[0]!;
    expect(packet.nonce).toBe(NONCE);
    expect(packet.srcEid).toBe(SRC_EID);
    expect(packet.dstEid).toBe(DST_EID);
    // viem toHex emits lowercase; compare case-insensitively against the padded source address
    expect(packet.sender.toLowerCase()).toBe(('0x' + word(SENDER).toLowerCase()) as Hex);
    expect(packet.receiver.toLowerCase()).toBe(RECEIVER.toLowerCase());
    expect(packet.payloadHash).toBe(
      keccak256(('0x' + guid.slice(2) + message.slice(2)) as `0x${string}`),
    );
    // viem toHex emits lowercase hex; the synthetic header was built with a checksummed sender
    expect(packet.header.toLowerCase()).toBe(header.toLowerCase());
  });

  it('returns an empty list when no PacketSent log exists', () => {
    expect(parsePacketsFromReceiptLogs([{ topics: ['0x9999'], data: '0x' }])).toEqual([]);
  });
});

describe('buildLzReceiveCalldata', () => {
  it('targets the EndpointV2 lzReceive selector and carries origin/guid/message verbatim', () => {
    const message = buildMessage();
    const { log } = buildPacketLog(NONCE, message);

    const packet = parsePacketsFromReceiptLogs([log])[0]!;
    const calldata = buildLzReceiveCalldata(packet);

    // lzReceive(Origin,address,bytes32,bytes,bytes) — the same selector the validated shell
    // relay used; structured round-trip beats byte-substring matching.
    expect(calldata.slice(0, 10)).toBe('0x0c0c389e');
    const decoded = decodeFunctionData({
      abi: [
        {
          name: 'lzReceive',
          type: 'function',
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
      ] as const,
      data: calldata,
    });
    const [originTuple, receiver, guidOut, messageOut, extraData] = decoded.args;
    // Unnamed tuple decodes positionally: [srcEid, sender, nonce]
    expect(originTuple[0]).toBe(SRC_EID);
    expect(originTuple[1]).toBe(packet.sender);
    expect(originTuple[2]).toBe(BigInt(NONCE));
    expect(receiver.toLowerCase()).toBe(packet.receiver);
    expect(guidOut).toBe(packet.guid);
    expect(messageOut).toBe(packet.message);
    expect(extraData).toBe('0x');
  });
});

describe('decodeRegistrationParam', () => {
  it('round-trips the hub-side payload fields the drop re-quote needs', () => {
    const message = buildMessage();

    const param = decodeRegistrationParam(message);

    expect(param.name).toBe('Moon Verse');
    expect(param.symbol).toBe('MOON');
    expect(param.omnichainIds).toEqual([97]);
    expect(param.uAsset).toBe('0x1D8A1DD4622b63F3A4b28556C4f0d100c6899134');
    expect(param.flashGenesis).toBe(true);
    expect(param.durationDays).toBe(2n);
  });
});
