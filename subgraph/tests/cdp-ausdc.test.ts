// The Ausdc StakingPosition family — same writeStake/writeStakeForGenesis/writeRedeem shared
// path as the Susds suite, on its own per-family handlers (the family this file pins is wired on
// its own SP contract, so its events must open the same row shapes). Smoke-level: each handler
// writes its CdpPositionEvent row (kind, owner, the amounts it carries) and the stake legs open
// the {chainId}-cdp-{sp}-{positionId} row while redeem never touches it.
// Assertion style note: single-assert statements (AssemblyScript 0.19 crashes on compound
// boolean expressions mixing loose null comparisons — the cdp suite's conservative shape).
import { assert, newTypedMockEventWithParams, test } from 'matchstick-as/assembly/index';
import { Address, BigInt, ethereum } from '@graphprotocol/graph-ts';
import {
  Redeem as RedeemAusdc,
  Stake as StakeAusdc,
  StakeForGenesis as StakeForGenesisAusdc,
} from '../generated/StakingPositionAusdc/StakingPositionAusdc';
import { CdpPosition, CdpPositionEvent } from '../generated/schema';
import {
  handleCdpRedeemAusdc,
  handleCdpStakeAusdc,
  handleCdpStakeForGenesisAusdc,
} from '../src/outstake';
import { CHAIN_ID, begin } from './helpers';

const SP = Address.fromString('0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266');
const OWNER = Address.fromString('0x70997970c51812dc3a010235711629d1188c9218');
// distinct addresses for the redeem row's three same-typed Address slots — a collapsed mock
// would let an owner/receiver/tokenOut swap pass (the usr suite's distinct-triple shape)
const RECEIVER = Address.fromString('0x3c44cdddb6a900fa2b585dd299e03d12fa4293bc');
const TOKEN_OUT = Address.fromString('0x0000000000000000000000000000000000000045');
const POSITION_ID = BigInt.fromI32(7);
const VERSE_ID = BigInt.fromI32(42);
/** 2024-01-01T00:00:00Z / +1d — aligned boundaries like the other suites */
const DAY0 = BigInt.fromString('1704067200');
const DAY1 = BigInt.fromString('1704153600');
// distinct amounts so a slot swap between same-typed BigInt legs cannot pass
const AMOUNT_IN_SY = BigInt.fromI32(1000);
const MINTED = BigInt.fromI32(900);
const SY_REDEEMED = BigInt.fromI32(400);
const PRINCIPAL_BURNED = BigInt.fromI32(360);
const INTEREST_PAID = BigInt.fromI32(3);
const AMOUNT_TOKEN_OUT = BigInt.fromI32(363);

/** {chainId}-{positionId}-{leg}-{txHash}-{logIndex}: the event row id (utils.scopedId). */
function eventId(leg: string, event: ethereum.Event): string {
  return (
    CHAIN_ID +
    '-' +
    POSITION_ID.toString() +
    '-' +
    leg +
    '-' +
    event.transaction.hash.toHexString() +
    '-' +
    event.logIndex.toString()
  );
}

function stakeAusdc(at: BigInt): ethereum.Event {
  const event = newTypedMockEventWithParams<StakeAusdc>([
    new ethereum.EventParam('positionId', ethereum.Value.fromUnsignedBigInt(POSITION_ID)),
    new ethereum.EventParam('owner', ethereum.Value.fromAddress(OWNER)),
    new ethereum.EventParam('amountInSY', ethereum.Value.fromUnsignedBigInt(AMOUNT_IN_SY)),
    new ethereum.EventParam('mintedUAsset', ethereum.Value.fromUnsignedBigInt(MINTED)),
  ]);
  event.address = SP;
  event.block.timestamp = at;
  handleCdpStakeAusdc(event);
  return event;
}

function stakeForGenesisAusdc(at: BigInt): ethereum.Event {
  const event = newTypedMockEventWithParams<StakeForGenesisAusdc>([
    new ethereum.EventParam('positionId', ethereum.Value.fromUnsignedBigInt(POSITION_ID)),
    new ethereum.EventParam('positionOwner', ethereum.Value.fromAddress(OWNER)),
    new ethereum.EventParam('verseId', ethereum.Value.fromUnsignedBigInt(VERSE_ID)),
    new ethereum.EventParam('mintedUAsset', ethereum.Value.fromUnsignedBigInt(MINTED)),
  ]);
  event.address = SP;
  event.block.timestamp = at;
  handleCdpStakeForGenesisAusdc(event);
  return event;
}

function redeemAusdc(at: BigInt): ethereum.Event {
  const event = newTypedMockEventWithParams<RedeemAusdc>([
    new ethereum.EventParam('positionId', ethereum.Value.fromUnsignedBigInt(POSITION_ID)),
    new ethereum.EventParam('owner', ethereum.Value.fromAddress(OWNER)),
    new ethereum.EventParam('syRedeemed', ethereum.Value.fromUnsignedBigInt(SY_REDEEMED)),
    new ethereum.EventParam('principalBurned', ethereum.Value.fromUnsignedBigInt(PRINCIPAL_BURNED)),
    new ethereum.EventParam('interestPaid', ethereum.Value.fromUnsignedBigInt(INTEREST_PAID)),
    new ethereum.EventParam('receiver', ethereum.Value.fromAddress(RECEIVER)),
    new ethereum.EventParam('tokenOut', ethereum.Value.fromAddress(TOKEN_OUT)),
    new ethereum.EventParam('amountTokenOut', ethereum.Value.fromUnsignedBigInt(AMOUNT_TOKEN_OUT)),
  ]);
  event.address = SP;
  event.block.timestamp = at;
  handleCdpRedeemAusdc(event);
  return event;
}

function positionRowId(): string {
  return CHAIN_ID + '-cdp-' + SP.toHexString() + '-' + POSITION_ID.toString();
}

test('stake opens the position row and records the stake event', () => {
  begin();
  const event = stakeAusdc(DAY0);
  const row = CdpPositionEvent.load(eventId('stake', event));
  assert.assertTrue(row !== null);
  assert.fieldEquals('CdpPositionEvent', eventId('stake', event), 'kind', 'stake');
  assert.fieldEquals('CdpPositionEvent', eventId('stake', event), 'owner', OWNER.toHexString());
  assert.fieldEquals('CdpPositionEvent', eventId('stake', event), 'amountInSY', AMOUNT_IN_SY.toString());
  assert.fieldEquals('CdpPositionEvent', eventId('stake', event), 'mintedUAsset', MINTED.toString());
  assert.fieldEquals('CdpPositionEvent', eventId('stake', event), 'chainId', CHAIN_ID);
  const position = CdpPosition.load(positionRowId());
  assert.assertTrue(position !== null);
  assert.assertTrue(position!.owner.equals(OWNER));
  assert.assertTrue(position!.sp.equals(SP));
  assert.assertTrue(position!.openedAt.equals(DAY0));
  assert.entityCount('CdpPosition', 1);
});

test('stake-for-genesis records the verse binding on the event row', () => {
  begin();
  const event = stakeForGenesisAusdc(DAY0);
  const id = eventId('stake-genesis', event);
  assert.fieldEquals('CdpPositionEvent', id, 'kind', 'stake-for-genesis');
  assert.fieldEquals('CdpPositionEvent', id, 'verseId', VERSE_ID.toString());
  assert.fieldEquals('CdpPositionEvent', id, 'mintedUAsset', MINTED.toString());
  const position = CdpPosition.load(positionRowId());
  assert.assertTrue(position !== null);
});

// The redeem leg mirrors the Susds suite's partial-redeem pin: the event row carries the redeem
// amounts, the position row survives untouched for the owner-scoped verify query.
test('redeem records the legs and leaves the position row in place', () => {
  begin();
  stakeAusdc(DAY0);
  const event = redeemAusdc(DAY1);
  const id = eventId('redeem', event);
  assert.fieldEquals('CdpPositionEvent', id, 'kind', 'redeem');
  assert.fieldEquals('CdpPositionEvent', id, 'syRedeemed', SY_REDEEMED.toString());
  assert.fieldEquals('CdpPositionEvent', id, 'principalBurned', PRINCIPAL_BURNED.toString());
  assert.fieldEquals('CdpPositionEvent', id, 'interestPaid', INTEREST_PAID.toString());
  assert.fieldEquals('CdpPositionEvent', id, 'owner', OWNER.toHexString());
  assert.fieldEquals('CdpPositionEvent', id, 'receiver', RECEIVER.toHexString());
  assert.fieldEquals('CdpPositionEvent', id, 'tokenOut', TOKEN_OUT.toHexString());
  assert.fieldEquals('CdpPositionEvent', id, 'amountTokenOut', AMOUNT_TOKEN_OUT.toString());
  assert.entityCount('CdpPositionEvent', 2);
  const position = CdpPosition.load(positionRowId());
  assert.assertTrue(position !== null);
  assert.assertTrue(position!.openedAt.equals(DAY0));
  assert.entityCount('CdpPosition', 1);
});
