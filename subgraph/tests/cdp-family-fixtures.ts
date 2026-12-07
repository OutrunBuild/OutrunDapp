// Shared fixtures/assertions for the per-chain StakingPosition delegation suites (base + hub).
// The two suites differ only in generated event classes and nominal handlers; the row ids,
// amounts and assertions are the same. Assertion style note: single-assert statements
// (AssemblyScript 0.19 crashes on compound boolean expressions mixing loose null comparisons —
// the cdp suite's conservative shape).
import { assert } from 'matchstick-as/assembly/index';
import { Address, BigInt, ethereum } from '@graphprotocol/graph-ts';
import { CdpPosition } from '../generated/schema';
import { CHAIN_ID } from './helpers';

export const SP = Address.fromString('0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266');
export const OWNER = Address.fromString('0x70997970c51812dc3a010235711629d1188c9218');
export const RECEIVER = Address.fromString('0x3c44cdddb6a900fa2b585dd299e03d12fa4293bc');
export const TOKEN_OUT = Address.fromString('0x0000000000000000000000000000000000000045');
export const POSITION_ID = BigInt.fromI32(7);
export const VERSE_ID = BigInt.fromI32(42);
/** 2024-01-01T00:00:00Z — aligned boundaries like the other suites */
export const DAY0 = BigInt.fromString('1704067200');
// distinct amounts so a slot swap between same-typed BigInt legs cannot pass
export const AMOUNT_IN_SY = BigInt.fromI32(1000);
export const MINTED = BigInt.fromI32(900);
export const SY_REDEEMED = BigInt.fromI32(400);
export const PRINCIPAL_BURNED = BigInt.fromI32(360);
export const INTEREST_PAID = BigInt.fromI32(3);
export const AMOUNT_TOKEN_OUT = BigInt.fromI32(363);

export function eventId(leg: string, event: ethereum.Event): string {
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

export function stakeParams(): ethereum.EventParam[] {
  return [
    new ethereum.EventParam('positionId', ethereum.Value.fromUnsignedBigInt(POSITION_ID)),
    new ethereum.EventParam('owner', ethereum.Value.fromAddress(OWNER)),
    new ethereum.EventParam('amountInSY', ethereum.Value.fromUnsignedBigInt(AMOUNT_IN_SY)),
    new ethereum.EventParam('mintedUAsset', ethereum.Value.fromUnsignedBigInt(MINTED)),
  ];
}

export function genesisParams(): ethereum.EventParam[] {
  return [
    new ethereum.EventParam('positionId', ethereum.Value.fromUnsignedBigInt(POSITION_ID)),
    new ethereum.EventParam('positionOwner', ethereum.Value.fromAddress(OWNER)),
    new ethereum.EventParam('verseId', ethereum.Value.fromUnsignedBigInt(VERSE_ID)),
    new ethereum.EventParam('mintedUAsset', ethereum.Value.fromUnsignedBigInt(MINTED)),
  ];
}

export function redeemParams(): ethereum.EventParam[] {
  return [
    new ethereum.EventParam('positionId', ethereum.Value.fromUnsignedBigInt(POSITION_ID)),
    new ethereum.EventParam('owner', ethereum.Value.fromAddress(OWNER)),
    new ethereum.EventParam('syRedeemed', ethereum.Value.fromUnsignedBigInt(SY_REDEEMED)),
    new ethereum.EventParam('principalBurned', ethereum.Value.fromUnsignedBigInt(PRINCIPAL_BURNED)),
    new ethereum.EventParam('interestPaid', ethereum.Value.fromUnsignedBigInt(INTEREST_PAID)),
    new ethereum.EventParam('receiver', ethereum.Value.fromAddress(RECEIVER)),
    new ethereum.EventParam('tokenOut', ethereum.Value.fromAddress(TOKEN_OUT)),
    new ethereum.EventParam('amountTokenOut', ethereum.Value.fromUnsignedBigInt(AMOUNT_TOKEN_OUT)),
  ];
}

export function assertStakeLegs(event: ethereum.Event): void {
  const id = eventId('stake', event);
  assert.fieldEquals('CdpPositionEvent', id, 'kind', 'stake');
  assert.fieldEquals('CdpPositionEvent', id, 'owner', OWNER.toHexString());
  assert.fieldEquals('CdpPositionEvent', id, 'amountInSY', AMOUNT_IN_SY.toString());
  assert.fieldEquals('CdpPositionEvent', id, 'mintedUAsset', MINTED.toString());
}

export function assertGenesisLegs(event: ethereum.Event): void {
  const id = eventId('stake-genesis', event);
  assert.fieldEquals('CdpPositionEvent', id, 'kind', 'stake-for-genesis');
  assert.fieldEquals('CdpPositionEvent', id, 'verseId', VERSE_ID.toString());
  assert.fieldEquals('CdpPositionEvent', id, 'mintedUAsset', MINTED.toString());
}

export function assertRedeemLegs(event: ethereum.Event): void {
  const id = eventId('redeem', event);
  assert.fieldEquals('CdpPositionEvent', id, 'kind', 'redeem');
  assert.fieldEquals('CdpPositionEvent', id, 'syRedeemed', SY_REDEEMED.toString());
  assert.fieldEquals('CdpPositionEvent', id, 'principalBurned', PRINCIPAL_BURNED.toString());
  assert.fieldEquals('CdpPositionEvent', id, 'owner', OWNER.toHexString());
  assert.fieldEquals('CdpPositionEvent', id, 'receiver', RECEIVER.toHexString());
  assert.fieldEquals('CdpPositionEvent', id, 'tokenOut', TOKEN_OUT.toHexString());
  assert.fieldEquals('CdpPositionEvent', id, 'amountTokenOut', AMOUNT_TOKEN_OUT.toString());
}

export function assertPositionOpened(): void {
  const position = CdpPosition.load(
    CHAIN_ID + '-cdp-' + SP.toHexString() + '-' + POSITION_ID.toString(),
  );
  assert.assertTrue(position !== null);
  assert.assertTrue(position!.owner.equals(OWNER));
  assert.assertTrue(position!.openedAt.equals(DAY0));
}
