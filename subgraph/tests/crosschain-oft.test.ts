// LayerZero uAsset OFT bridges on the remaining families (Uusd, Ubnb) and the Memecoin OFT
// template — the same writeMessage path the Ueth suite pins. Smoke-level: each send/receive leg
// writes one LayerZeroMessage keyed by its event, carrying its kind, endpoints and amounts with
// the firing contract as the token, under the numeric chainId.
// Assertion style note: single-assert statements (AssemblyScript 0.19 crashes on compound
// boolean expressions mixing loose null comparisons — the cdp suite's conservative shape).
import { assert, newTypedMockEventWithParams, test } from 'matchstick-as/assembly/index';
import { Address, BigInt, Bytes, ethereum } from '@graphprotocol/graph-ts';
import {
  OFTReceived as UAssetOftReceivedUusd,
  OFTSent as UAssetOftSentUusd,
} from '../generated/UAssetUusd/UAssetUusd';
import {
  OFTReceived as UAssetOftReceivedUbnb,
  OFTSent as UAssetOftSentUbnb,
} from '../generated/UAssetUbnb/UAssetUbnb';
import {
  OFTReceived as MemecoinOftReceived,
  OFTSent as MemecoinOftSent,
} from '../generated/templates/Memecoin/Memecoin';
import {
  handleMemecoinOftReceived,
  handleMemecoinOftSent,
  handleUAssetOftReceivedUbnb,
  handleUAssetOftReceivedUusd,
  handleUAssetOftSentUbnb,
  handleUAssetOftSentUusd,
} from '../src/crosschain';
import { CHAIN_ID, begin } from './helpers';

const UASSET_UUSD = Address.fromString('0x0000000000000000000000000000000000000031');
const UASSET_UBNB = Address.fromString('0x0000000000000000000000000000000000000032');
const MEMECOIN = Address.fromString('0x0000000000000000000000000000000000000033');
const ACCOUNT = Address.fromString('0x70997970c51812dc3a010235711629d1188c9218');
const GUID = Bytes.fromHexString('0x2222222222222222222222222222222222222222222222222222222222222222');
const DST_EID = BigInt.fromI32(40232);
const SRC_EID = BigInt.fromI32(40145);
/** 2024-01-01T00:00:00Z — aligned boundaries like the other suites */
const DAY0 = BigInt.fromString('1704067200');
const SENT = BigInt.fromString('1000000000000000000');
const RECEIVED = BigInt.fromString('990000000000000000');

/** {chainId}-lz-{kind}-{txHash}-{logIndex}: the message row id. */
function messageId(kind: string, event: ethereum.Event): string {
  return (
    CHAIN_ID +
    '-lz-' +
    kind +
    '-' +
    event.transaction.hash.toHexString() +
    '-' +
    event.logIndex.toString()
  );
}

function oftSentParams(): ethereum.EventParam[] {
  return [
    new ethereum.EventParam('guid', ethereum.Value.fromFixedBytes(GUID)),
    new ethereum.EventParam('dstEid', ethereum.Value.fromUnsignedBigInt(DST_EID)),
    new ethereum.EventParam('fromAddress', ethereum.Value.fromAddress(ACCOUNT)),
    new ethereum.EventParam('amountSentLD', ethereum.Value.fromUnsignedBigInt(SENT)),
    new ethereum.EventParam('amountReceivedLD', ethereum.Value.fromUnsignedBigInt(RECEIVED)),
  ];
}

function oftReceivedParams(): ethereum.EventParam[] {
  return [
    new ethereum.EventParam('guid', ethereum.Value.fromFixedBytes(GUID)),
    new ethereum.EventParam('srcEid', ethereum.Value.fromUnsignedBigInt(SRC_EID)),
    new ethereum.EventParam('toAddress', ethereum.Value.fromAddress(ACCOUNT)),
    new ethereum.EventParam('amountReceivedLD', ethereum.Value.fromUnsignedBigInt(RECEIVED)),
  ];
}

function oftSentUusd(logIndex: i32): UAssetOftSentUusd {
  const event = newTypedMockEventWithParams<UAssetOftSentUusd>(oftSentParams());
  event.address = UASSET_UUSD;
  event.block.timestamp = DAY0;
  event.logIndex = BigInt.fromI32(logIndex);
  handleUAssetOftSentUusd(event);
  return event;
}

function oftReceivedUusd(logIndex: i32): UAssetOftReceivedUusd {
  const event = newTypedMockEventWithParams<UAssetOftReceivedUusd>(oftReceivedParams());
  event.address = UASSET_UUSD;
  event.block.timestamp = DAY0;
  event.logIndex = BigInt.fromI32(logIndex);
  handleUAssetOftReceivedUusd(event);
  return event;
}

function oftSentUbnb(logIndex: i32): UAssetOftSentUbnb {
  const event = newTypedMockEventWithParams<UAssetOftSentUbnb>(oftSentParams());
  event.address = UASSET_UBNB;
  event.block.timestamp = DAY0;
  event.logIndex = BigInt.fromI32(logIndex);
  handleUAssetOftSentUbnb(event);
  return event;
}

function oftReceivedUbnb(logIndex: i32): UAssetOftReceivedUbnb {
  const event = newTypedMockEventWithParams<UAssetOftReceivedUbnb>(oftReceivedParams());
  event.address = UASSET_UBNB;
  event.block.timestamp = DAY0;
  event.logIndex = BigInt.fromI32(logIndex);
  handleUAssetOftReceivedUbnb(event);
  return event;
}

function memecoinOftSent(logIndex: i32): MemecoinOftSent {
  const event = newTypedMockEventWithParams<MemecoinOftSent>(oftSentParams());
  event.address = MEMECOIN;
  event.block.timestamp = DAY0;
  event.logIndex = BigInt.fromI32(logIndex);
  handleMemecoinOftSent(event);
  return event;
}

function memecoinOftReceived(logIndex: i32): MemecoinOftReceived {
  const event = newTypedMockEventWithParams<MemecoinOftReceived>(oftReceivedParams());
  event.address = MEMECOIN;
  event.block.timestamp = DAY0;
  event.logIndex = BigInt.fromI32(logIndex);
  handleMemecoinOftReceived(event);
  return event;
}

test('the uusd OFT legs record their send and receive rows with the uusd token', () => {
  begin();
  const sent = oftSentUusd(1);
  const received = oftReceivedUusd(2);
  assert.fieldEquals('LayerZeroMessage', messageId('oft-sent', sent), 'kind', 'oft-sent');
  assert.fieldEquals('LayerZeroMessage', messageId('oft-sent', sent), 'dstEid', DST_EID.toString());
  assert.fieldEquals('LayerZeroMessage', messageId('oft-sent', sent), 'amountSentLD', SENT.toString());
  assert.fieldEquals('LayerZeroMessage', messageId('oft-sent', sent), 'token', UASSET_UUSD.toHexString());
  assert.fieldEquals('LayerZeroMessage', messageId('oft-received', received), 'kind', 'oft-received');
  assert.fieldEquals('LayerZeroMessage', messageId('oft-received', received), 'srcEid', SRC_EID.toString());
  assert.fieldEquals('LayerZeroMessage', messageId('oft-received', received), 'token', UASSET_UUSD.toHexString());
  assert.entityCount('LayerZeroMessage', 2);
});

test('the ubnb OFT legs record their send and receive rows with the ubnb token', () => {
  begin();
  const sent = oftSentUbnb(1);
  const received = oftReceivedUbnb(2);
  assert.fieldEquals('LayerZeroMessage', messageId('oft-sent', sent), 'dstEid', DST_EID.toString());
  assert.fieldEquals('LayerZeroMessage', messageId('oft-sent', sent), 'token', UASSET_UBNB.toHexString());
  assert.fieldEquals('LayerZeroMessage', messageId('oft-sent', sent), 'account', ACCOUNT.toHexString());
  assert.fieldEquals('LayerZeroMessage', messageId('oft-sent', sent), 'amountSentLD', SENT.toString());
  assert.fieldEquals('LayerZeroMessage', messageId('oft-sent', sent), 'amountReceivedLD', RECEIVED.toString());
  assert.fieldEquals('LayerZeroMessage', messageId('oft-received', received), 'srcEid', SRC_EID.toString());
  assert.fieldEquals('LayerZeroMessage', messageId('oft-received', received), 'token', UASSET_UBNB.toHexString());
  assert.fieldEquals('LayerZeroMessage', messageId('oft-received', received), 'amountReceivedLD', RECEIVED.toString());
  assert.entityCount('LayerZeroMessage', 2);
});

test('the memecoin OFT legs record their rows with the memecoin address as the token', () => {
  begin();
  const sent = memecoinOftSent(1);
  const received = memecoinOftReceived(2);
  assert.fieldEquals('LayerZeroMessage', messageId('oft-sent', sent), 'kind', 'oft-sent');
  assert.fieldEquals('LayerZeroMessage', messageId('oft-sent', sent), 'token', MEMECOIN.toHexString());
  assert.fieldEquals('LayerZeroMessage', messageId('oft-sent', sent), 'amountReceivedLD', RECEIVED.toString());
  assert.fieldEquals('LayerZeroMessage', messageId('oft-received', received), 'kind', 'oft-received');
  assert.fieldEquals('LayerZeroMessage', messageId('oft-received', received), 'token', MEMECOIN.toHexString());
  assert.fieldEquals('LayerZeroMessage', messageId('oft-received', received), 'srcEid', SRC_EID.toString());
  assert.fieldEquals('LayerZeroMessage', messageId('oft-received', received), 'account', ACCOUNT.toHexString());
  assert.fieldEquals('LayerZeroMessage', messageId('oft-received', received), 'amountReceivedLD', RECEIVED.toString());
  assert.entityCount('LayerZeroMessage', 2);
});
