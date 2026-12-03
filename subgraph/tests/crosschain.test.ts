// LayerZero cross-chain legs — uAsset OFT bridges (static per-family sources), the interoperation
// staking entry and the staker's compose lifecycle. Smoke-level: each leg writes one
// LayerZeroMessage keyed by its event, carrying its kind, endpoints, token, account and amounts
// under the numeric chainId.
// Assertion style note: single-assert statements (AssemblyScript 0.19 crashes on compound
// boolean expressions mixing loose null comparisons — the cdp suite's conservative shape).
import { assert, newTypedMockEventWithParams, test } from 'matchstick-as/assembly/index';
import { Address, BigInt, Bytes, ethereum } from '@graphprotocol/graph-ts';
import {
  OFTReceived as UAssetOftReceivedUeth,
  OFTSent as UAssetOftSentUeth,
} from '../generated/UAssetUeth/UAssetUeth';
import { OmnichainMemecoinStaking as InteropStaking } from '../generated/Interoperation/Interoperation';
import {
  ComposeRejected,
  OmnichainMemecoinStakingProcessed,
  StakingComposeSettled,
} from '../generated/Staker/Staker';
import { LayerZeroMessage } from '../generated/schema';
import {
  handleComposeRejected,
  handleInteroperationStaking,
  handleStakingComposeSettled,
  handleStakingProcessed,
  handleUAssetOftReceivedUeth,
  handleUAssetOftSentUeth,
} from '../src/crosschain';
import { CHAIN_ID, begin } from './helpers';

const UASSET = Address.fromString('0x0000000000000000000000000000000000000001');
const INTEROP = Address.fromString('0x00000000000000000000000000000000000000c2');
const STAKER = Address.fromString('0x00000000000000000000000000000000000000c3');
const ACCOUNT = Address.fromString('0x70997970c51812dc3a010235711629d1188c9218');
const RECEIVER = Address.fromString('0x3c44cdddb6a900fa2b585dd299e03d12fa4293bc');
const MEMECOIN = Address.fromString('0x0000000000000000000000000000000000000002');
const GUID = Bytes.fromHexString('0x1111111111111111111111111111111111111111111111111111111111111111');
const DST_EID = BigInt.fromI32(40232);
const SRC_EID = BigInt.fromI32(40145);
/** 2024-01-01T00:00:00Z — aligned boundaries like the other suites */
const DAY0 = BigInt.fromString('1704067200');
const SENT = BigInt.fromString('1000000000000000000');
const RECEIVED = BigInt.fromString('990000000000000000');
const AMOUNT = BigInt.fromString('950000000000000000');
const REMAINDER = BigInt.fromString('10000000000000000');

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

function oftSent(): UAssetOftSentUeth {
  const event = newTypedMockEventWithParams<UAssetOftSentUeth>([
    new ethereum.EventParam('guid', ethereum.Value.fromFixedBytes(GUID)),
    new ethereum.EventParam('dstEid', ethereum.Value.fromUnsignedBigInt(DST_EID)),
    new ethereum.EventParam('fromAddress', ethereum.Value.fromAddress(ACCOUNT)),
    new ethereum.EventParam('amountSentLD', ethereum.Value.fromUnsignedBigInt(SENT)),
    new ethereum.EventParam('amountReceivedLD', ethereum.Value.fromUnsignedBigInt(RECEIVED)),
  ]);
  event.address = UASSET;
  event.block.timestamp = DAY0;
  handleUAssetOftSentUeth(event);
  return event;
}

function oftReceived(): UAssetOftReceivedUeth {
  const event = newTypedMockEventWithParams<UAssetOftReceivedUeth>([
    new ethereum.EventParam('guid', ethereum.Value.fromFixedBytes(GUID)),
    new ethereum.EventParam('srcEid', ethereum.Value.fromUnsignedBigInt(SRC_EID)),
    new ethereum.EventParam('toAddress', ethereum.Value.fromAddress(ACCOUNT)),
    new ethereum.EventParam('amountReceivedLD', ethereum.Value.fromUnsignedBigInt(RECEIVED)),
  ]);
  event.address = UASSET;
  event.block.timestamp = DAY0;
  handleUAssetOftReceivedUeth(event);
  return event;
}

function interoperationStaking(): InteropStaking {
  const event = newTypedMockEventWithParams<InteropStaking>([
    new ethereum.EventParam('guid', ethereum.Value.fromFixedBytes(GUID)),
    new ethereum.EventParam('sender', ethereum.Value.fromAddress(ACCOUNT)),
    new ethereum.EventParam('receiver', ethereum.Value.fromAddress(RECEIVER)),
    new ethereum.EventParam('memecoin', ethereum.Value.fromAddress(MEMECOIN)),
    new ethereum.EventParam('amount', ethereum.Value.fromUnsignedBigInt(AMOUNT)),
    new ethereum.EventParam('amountSentLD', ethereum.Value.fromUnsignedBigInt(SENT)),
    new ethereum.EventParam('remainder', ethereum.Value.fromUnsignedBigInt(REMAINDER)),
  ]);
  event.address = INTEROP;
  event.block.timestamp = DAY0;
  handleInteroperationStaking(event);
  return event;
}

function stakingProcessed(): OmnichainMemecoinStakingProcessed {
  const event = newTypedMockEventWithParams<OmnichainMemecoinStakingProcessed>([
    new ethereum.EventParam('guid', ethereum.Value.fromFixedBytes(GUID)),
    new ethereum.EventParam('memecoin', ethereum.Value.fromAddress(MEMECOIN)),
    new ethereum.EventParam('yieldVault', ethereum.Value.fromAddress(RECEIVER)),
    new ethereum.EventParam('receiver', ethereum.Value.fromAddress(RECEIVER)),
    new ethereum.EventParam('amount', ethereum.Value.fromUnsignedBigInt(AMOUNT)),
  ]);
  event.address = STAKER;
  event.block.timestamp = DAY0;
  handleStakingProcessed(event);
  return event;
}

function composeSettled(): StakingComposeSettled {
  const event = newTypedMockEventWithParams<StakingComposeSettled>([
    new ethereum.EventParam('guid', ethereum.Value.fromFixedBytes(GUID)),
    new ethereum.EventParam('memecoin', ethereum.Value.fromAddress(MEMECOIN)),
    new ethereum.EventParam('receiver', ethereum.Value.fromAddress(RECEIVER)),
    new ethereum.EventParam('amount', ethereum.Value.fromUnsignedBigInt(AMOUNT)),
  ]);
  event.address = STAKER;
  event.block.timestamp = DAY0;
  handleStakingComposeSettled(event);
  return event;
}

function composeRejected(): ComposeRejected {
  const event = newTypedMockEventWithParams<ComposeRejected>([
    new ethereum.EventParam('guid', ethereum.Value.fromFixedBytes(GUID)),
    new ethereum.EventParam('token', ethereum.Value.fromAddress(MEMECOIN)),
    new ethereum.EventParam('amount', ethereum.Value.fromUnsignedBigInt(AMOUNT)),
  ]);
  event.address = STAKER;
  event.block.timestamp = DAY0;
  handleComposeRejected(event);
  return event;
}

test('a uAsset OFT send records the guid, the destination endpoint and both amounts', () => {
  begin();
  const event = oftSent();
  const id = messageId('oft-sent', event);
  assert.fieldEquals('LayerZeroMessage', id, 'kind', 'oft-sent');
  assert.fieldEquals('LayerZeroMessage', id, 'guid', GUID.toHexString());
  assert.fieldEquals('LayerZeroMessage', id, 'dstEid', DST_EID.toString());
  assert.fieldEquals('LayerZeroMessage', id, 'token', UASSET.toHexString());
  assert.fieldEquals('LayerZeroMessage', id, 'account', ACCOUNT.toHexString());
  assert.fieldEquals('LayerZeroMessage', id, 'amountSentLD', SENT.toString());
  assert.fieldEquals('LayerZeroMessage', id, 'amountReceivedLD', RECEIVED.toString());
  assert.fieldEquals('LayerZeroMessage', id, 'chainId', CHAIN_ID);
});

test('a uAsset OFT receive records the source endpoint and the received amount only', () => {
  begin();
  const event = oftReceived();
  const id = messageId('oft-received', event);
  assert.fieldEquals('LayerZeroMessage', id, 'kind', 'oft-received');
  assert.fieldEquals('LayerZeroMessage', id, 'srcEid', SRC_EID.toString());
  assert.fieldEquals('LayerZeroMessage', id, 'account', ACCOUNT.toHexString());
  assert.fieldEquals('LayerZeroMessage', id, 'amountReceivedLD', RECEIVED.toString());
  const row = LayerZeroMessage.load(id);
  assert.assertTrue(row != null);
  assert.assertTrue(row!.amountSentLD === null);
  assert.assertTrue(row!.dstEid === null);
});

test('an interoperation staking entry records the memecoin, the sender and the amounts', () => {
  begin();
  const event = interoperationStaking();
  const id = messageId('interoperation', event);
  assert.fieldEquals('LayerZeroMessage', id, 'kind', 'interoperation');
  assert.fieldEquals('LayerZeroMessage', id, 'token', MEMECOIN.toHexString());
  assert.fieldEquals('LayerZeroMessage', id, 'account', ACCOUNT.toHexString());
  assert.fieldEquals('LayerZeroMessage', id, 'amountSentLD', SENT.toString());
  assert.fieldEquals('LayerZeroMessage', id, 'amount', AMOUNT.toString());
  assert.fieldEquals('LayerZeroMessage', id, 'remainder', REMAINDER.toString());
});

test('a processed or settled staking compose credits the receiver', () => {
  begin();
  const processed = stakingProcessed();
  const settled = composeSettled();
  assert.fieldEquals('LayerZeroMessage', messageId('staking-processed', processed), 'kind', 'staking-processed');
  assert.fieldEquals('LayerZeroMessage', messageId('staking-processed', processed), 'account', RECEIVER.toHexString());
  assert.fieldEquals('LayerZeroMessage', messageId('staking-processed', processed), 'amount', AMOUNT.toString());
  assert.fieldEquals('LayerZeroMessage', messageId('compose-settled', settled), 'kind', 'compose-settled');
  assert.fieldEquals('LayerZeroMessage', messageId('compose-settled', settled), 'account', RECEIVER.toHexString());
  assert.entityCount('LayerZeroMessage', 2);
});

test('a rejected compose records the token and amount with no account', () => {
  begin();
  const event = composeRejected();
  const id = messageId('compose-rejected', event);
  assert.fieldEquals('LayerZeroMessage', id, 'kind', 'compose-rejected');
  assert.fieldEquals('LayerZeroMessage', id, 'token', MEMECOIN.toHexString());
  assert.fieldEquals('LayerZeroMessage', id, 'amount', AMOUNT.toString());
  const row = LayerZeroMessage.load(id);
  assert.assertTrue(row != null);
  assert.assertTrue(row!.account === null);
});
