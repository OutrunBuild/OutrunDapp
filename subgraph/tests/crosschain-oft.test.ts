// LayerZero uAsset OFT bridges on the remaining families (Uusd, Ubnb) and the Memecoin OFT
// template — the same writeMessage path the Ueth suite pins. Smoke-level: each send/receive leg
// writes one LayerZeroMessage keyed by its event, carrying its kind, endpoints and amounts with
// the firing contract as the token, under the numeric chainId.
// Assertion style note: single-assert statements (AssemblyScript 0.19 crashes on compound
// boolean expressions mixing loose null comparisons — the cdp suite's conservative shape).
import { assert, test } from 'matchstick-as/assembly/index';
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
import { begin, fireTypedEvent, scopedTestId } from './helpers';

const UASSET_UUSD = Address.fromString('0x0000000000000000000000000000000000000031');
const UASSET_UBNB = Address.fromString('0x0000000000000000000000000000000000000032');
const MEMECOIN = Address.fromString('0x0000000000000000000000000000000000000033');
const ACCOUNT = Address.fromString('0x70997970c51812dc3a010235711629d1188c9218');
const GUID = Bytes.fromHexString(
  '0x2222222222222222222222222222222222222222222222222222222222222222',
);
const DST_EID = BigInt.fromI32(40232);
const SRC_EID = BigInt.fromI32(40145);
/** DAY0 — aligned boundaries like the other suites */
const DAY0 = BigInt.fromString('1704067200');
const SENT = BigInt.fromString('1000000000000000000');
const RECEIVED = BigInt.fromString('990000000000000000');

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

test('the uusd OFT legs record their send and receive rows with the uusd token', () => {
  begin();
  const sent = fireTypedEvent<UAssetOftSentUusd>(
    oftSentParams(),
    UASSET_UUSD,
    DAY0,
    1,
    handleUAssetOftSentUusd,
  );
  const received = fireTypedEvent<UAssetOftReceivedUusd>(
    oftReceivedParams(),
    UASSET_UUSD,
    DAY0,
    2,
    handleUAssetOftReceivedUusd,
  );
  assert.fieldEquals('LayerZeroMessage', scopedTestId('lz-oft-sent', sent), 'kind', 'oft-sent');
  assert.fieldEquals(
    'LayerZeroMessage',
    scopedTestId('lz-oft-sent', sent),
    'dstEid',
    DST_EID.toString(),
  );
  assert.fieldEquals(
    'LayerZeroMessage',
    scopedTestId('lz-oft-sent', sent),
    'amountSentLD',
    SENT.toString(),
  );
  assert.fieldEquals(
    'LayerZeroMessage',
    scopedTestId('lz-oft-sent', sent),
    'token',
    UASSET_UUSD.toHexString(),
  );
  assert.fieldEquals(
    'LayerZeroMessage',
    scopedTestId('lz-oft-received', received),
    'kind',
    'oft-received',
  );
  assert.fieldEquals(
    'LayerZeroMessage',
    scopedTestId('lz-oft-received', received),
    'srcEid',
    SRC_EID.toString(),
  );
  assert.fieldEquals(
    'LayerZeroMessage',
    scopedTestId('lz-oft-received', received),
    'token',
    UASSET_UUSD.toHexString(),
  );
  assert.entityCount('LayerZeroMessage', 2);
});

test('the ubnb OFT legs record their send and receive rows with the ubnb token', () => {
  begin();
  const sent = fireTypedEvent<UAssetOftSentUbnb>(
    oftSentParams(),
    UASSET_UBNB,
    DAY0,
    1,
    handleUAssetOftSentUbnb,
  );
  const received = fireTypedEvent<UAssetOftReceivedUbnb>(
    oftReceivedParams(),
    UASSET_UBNB,
    DAY0,
    2,
    handleUAssetOftReceivedUbnb,
  );
  assert.fieldEquals(
    'LayerZeroMessage',
    scopedTestId('lz-oft-sent', sent),
    'dstEid',
    DST_EID.toString(),
  );
  assert.fieldEquals(
    'LayerZeroMessage',
    scopedTestId('lz-oft-sent', sent),
    'token',
    UASSET_UBNB.toHexString(),
  );
  assert.fieldEquals(
    'LayerZeroMessage',
    scopedTestId('lz-oft-sent', sent),
    'account',
    ACCOUNT.toHexString(),
  );
  assert.fieldEquals(
    'LayerZeroMessage',
    scopedTestId('lz-oft-sent', sent),
    'amountSentLD',
    SENT.toString(),
  );
  assert.fieldEquals(
    'LayerZeroMessage',
    scopedTestId('lz-oft-sent', sent),
    'amountReceivedLD',
    RECEIVED.toString(),
  );
  assert.fieldEquals(
    'LayerZeroMessage',
    scopedTestId('lz-oft-received', received),
    'srcEid',
    SRC_EID.toString(),
  );
  assert.fieldEquals(
    'LayerZeroMessage',
    scopedTestId('lz-oft-received', received),
    'token',
    UASSET_UBNB.toHexString(),
  );
  assert.fieldEquals(
    'LayerZeroMessage',
    scopedTestId('lz-oft-received', received),
    'amountReceivedLD',
    RECEIVED.toString(),
  );
  assert.entityCount('LayerZeroMessage', 2);
});

test('the memecoin OFT legs record their rows with the memecoin address as the token', () => {
  begin();
  const sent = fireTypedEvent<MemecoinOftSent>(
    oftSentParams(),
    MEMECOIN,
    DAY0,
    1,
    handleMemecoinOftSent,
  );
  const received = fireTypedEvent<MemecoinOftReceived>(
    oftReceivedParams(),
    MEMECOIN,
    DAY0,
    2,
    handleMemecoinOftReceived,
  );
  assert.fieldEquals('LayerZeroMessage', scopedTestId('lz-oft-sent', sent), 'kind', 'oft-sent');
  assert.fieldEquals(
    'LayerZeroMessage',
    scopedTestId('lz-oft-sent', sent),
    'token',
    MEMECOIN.toHexString(),
  );
  assert.fieldEquals(
    'LayerZeroMessage',
    scopedTestId('lz-oft-sent', sent),
    'amountReceivedLD',
    RECEIVED.toString(),
  );
  assert.fieldEquals(
    'LayerZeroMessage',
    scopedTestId('lz-oft-received', received),
    'kind',
    'oft-received',
  );
  assert.fieldEquals(
    'LayerZeroMessage',
    scopedTestId('lz-oft-received', received),
    'token',
    MEMECOIN.toHexString(),
  );
  assert.fieldEquals(
    'LayerZeroMessage',
    scopedTestId('lz-oft-received', received),
    'srcEid',
    SRC_EID.toString(),
  );
  assert.fieldEquals(
    'LayerZeroMessage',
    scopedTestId('lz-oft-received', received),
    'account',
    ACCOUNT.toHexString(),
  );
  assert.fieldEquals(
    'LayerZeroMessage',
    scopedTestId('lz-oft-received', received),
    'amountReceivedLD',
    RECEIVED.toString(),
  );
  assert.entityCount('LayerZeroMessage', 2);
});
