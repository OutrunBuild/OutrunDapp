// Current-state CdpPosition mirror (the portfolio's position-discovery index): stake /
// stake-for-genesis open the {chainId}-cdp-{sp}-{positionId} row; Redeem events deliberately do
// NOT touch it — the contract emits Redeem for partial redeems too while only a full redeem
// deletes the on-chain position, and StakeForGenesis carries no amountInSY, so closing on any
// redeem would permanently hide still-open positions from the owner query. The client's RPC
// verify leg (positions(id) owner-filtered) drops deleted ids instead — pinned here so the
// close-on-redeem regression cannot come back. The Susds family handlers pin the shared
// writeStake/writeRedeem path every family routes through; the Slisbnb source pins its
// standalone handler file and the per-SP id spacing (the same numeric id on two SP contracts is
// two rows).
// Assertion style note: single-assert statements with `===`/`!==` null checks — AssemblyScript
// 0.19 crashes on compound boolean expressions mixing loose null comparisons (the vault suite's
// conservative shape is the local precedent).
import { assert, clearStore, dataSourceMock, newTypedMockEventWithParams, test } from 'matchstick-as/assembly/index';
import { Address, BigInt, ethereum } from '@graphprotocol/graph-ts';
import {
  Redeem as RedeemSusds,
  Stake as StakeSusds,
  StakeForGenesis as StakeForGenesisSusds,
} from '../generated/StakingPositionSusds/StakingPositionSusds';
import {
  Redeem as RedeemSlisbnb,
  Stake as StakeSlisbnb,
} from '../generated/StakingPositionSlisbnb/StakingPositionSlisbnb';
import { CdpPosition } from '../generated/schema';
import {
  handleCdpRedeemSusds,
  handleCdpStakeForGenesisSusds,
  handleCdpStakeSusds,
} from '../src/outstake';
import {
  handleCdpRedeemSlisbnb,
  handleCdpStakeSlisbnb,
} from '../src/outstake-slisbnb';

const SP = Address.fromString('0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266');
const SP2 = Address.fromString('0x59b670e9fa9d0a427751af201d676719a970851b');
const OWNER = Address.fromString('0x3c44cdddb6a900fa2b585dd299e03d12fa4293bc');
const POSITION_ID = BigInt.fromI32(7);
/** 2024-01-01T00:00:00Z / +1d — aligned boundaries like the other suites */
const DAY0 = BigInt.fromString('1704067200');
const DAY1 = BigInt.fromString('1704153600');

function rowId(sp: Address, positionId: BigInt): string {
  return '97-cdp-' + sp.toHexString() + '-' + positionId.toString();
}

function beginTest(): void {
  clearStore();
  dataSourceMock.setNetwork('chapel');
}

function stakeSusds(sp: Address, positionId: BigInt, owner: Address, at: BigInt): void {
  const event = newTypedMockEventWithParams<StakeSusds>([
    new ethereum.EventParam('positionId', ethereum.Value.fromUnsignedBigInt(positionId)),
    new ethereum.EventParam('owner', ethereum.Value.fromAddress(owner)),
    new ethereum.EventParam('amountInSY', ethereum.Value.fromUnsignedBigInt(BigInt.fromI32(1000))),
    new ethereum.EventParam('mintedUAsset', ethereum.Value.fromUnsignedBigInt(BigInt.fromI32(900))),
  ]);
  event.address = sp;
  event.block.timestamp = at;
  handleCdpStakeSusds(event);
}

function stakeForGenesisSusds(sp: Address, positionId: BigInt, owner: Address, at: BigInt): void {
  const event = newTypedMockEventWithParams<StakeForGenesisSusds>([
    new ethereum.EventParam('positionId', ethereum.Value.fromUnsignedBigInt(positionId)),
    new ethereum.EventParam('positionOwner', ethereum.Value.fromAddress(owner)),
    new ethereum.EventParam('verseId', ethereum.Value.fromUnsignedBigInt(BigInt.fromI32(42))),
    new ethereum.EventParam('mintedUAsset', ethereum.Value.fromUnsignedBigInt(BigInt.fromI32(500))),
  ]);
  event.address = sp;
  event.block.timestamp = at;
  handleCdpStakeForGenesisSusds(event);
}

function redeemSusds(sp: Address, positionId: BigInt, owner: Address, at: BigInt): void {
  const event = newTypedMockEventWithParams<RedeemSusds>([
    new ethereum.EventParam('positionId', ethereum.Value.fromUnsignedBigInt(positionId)),
    new ethereum.EventParam('owner', ethereum.Value.fromAddress(owner)),
    new ethereum.EventParam('syRedeemed', ethereum.Value.fromUnsignedBigInt(BigInt.fromI32(400))),
    new ethereum.EventParam('principalBurned', ethereum.Value.fromUnsignedBigInt(BigInt.fromI32(360))),
    new ethereum.EventParam('interestPaid', ethereum.Value.fromUnsignedBigInt(BigInt.fromI32(3))),
    new ethereum.EventParam('receiver', ethereum.Value.fromAddress(owner)),
    new ethereum.EventParam('tokenOut', ethereum.Value.fromAddress(owner)),
    new ethereum.EventParam('amountTokenOut', ethereum.Value.fromUnsignedBigInt(BigInt.fromI32(363))),
  ]);
  event.address = sp;
  event.block.timestamp = at;
  handleCdpRedeemSusds(event);
}

function stakeSlisbnb(sp: Address, positionId: BigInt, owner: Address, at: BigInt): void {
  const event = newTypedMockEventWithParams<StakeSlisbnb>([
    new ethereum.EventParam('positionId', ethereum.Value.fromUnsignedBigInt(positionId)),
    new ethereum.EventParam('owner', ethereum.Value.fromAddress(owner)),
    new ethereum.EventParam('amountInSY', ethereum.Value.fromUnsignedBigInt(BigInt.fromI32(1000))),
    new ethereum.EventParam('mintedUAsset', ethereum.Value.fromUnsignedBigInt(BigInt.fromI32(900))),
  ]);
  event.address = sp;
  event.block.timestamp = at;
  handleCdpStakeSlisbnb(event);
}

function redeemSlisbnb(sp: Address, positionId: BigInt, owner: Address, at: BigInt): void {
  const event = newTypedMockEventWithParams<RedeemSlisbnb>([
    new ethereum.EventParam('positionId', ethereum.Value.fromUnsignedBigInt(positionId)),
    new ethereum.EventParam('owner', ethereum.Value.fromAddress(owner)),
    new ethereum.EventParam('syRedeemed', ethereum.Value.fromUnsignedBigInt(BigInt.fromI32(400))),
    new ethereum.EventParam('principalBurned', ethereum.Value.fromUnsignedBigInt(BigInt.fromI32(360))),
    new ethereum.EventParam('interestPaid', ethereum.Value.fromUnsignedBigInt(BigInt.fromI32(3))),
    new ethereum.EventParam('receiver', ethereum.Value.fromAddress(owner)),
    new ethereum.EventParam('tokenOut', ethereum.Value.fromAddress(owner)),
    new ethereum.EventParam('amountTokenOut', ethereum.Value.fromUnsignedBigInt(BigInt.fromI32(363))),
  ]);
  event.address = sp;
  event.block.timestamp = at;
  handleCdpRedeemSlisbnb(event);
}

function loaded(sp: Address, positionId: BigInt): CdpPosition {
  const row = CdpPosition.load(rowId(sp, positionId));
  assert.assertTrue(row !== null);
  return row!;
}

test('stake opens the row keyed {chainId}-cdp-{sp}-{positionId}', () => {
  beginTest();
  stakeSusds(SP, POSITION_ID, OWNER, DAY0);
  const row = loaded(SP, POSITION_ID);
  assert.assertTrue(row.owner.equals(OWNER));
  assert.assertTrue(row.sp.equals(SP));
  assert.assertTrue(row.openedAt.equals(DAY0));
  assert.entityCount('CdpPosition', 1);
});

test('stake-for-genesis opens the same row shape', () => {
  beginTest();
  stakeForGenesisSusds(SP, POSITION_ID, OWNER, DAY0);
  const row = loaded(SP, POSITION_ID);
  assert.assertTrue(row.owner.equals(OWNER));
});

// Regression pin for the partial-redeem semantics: redeem() emits for both the full and the
// partial branch, but only a full redeem deletes the position — the row must survive ANY redeem
// so a partially-redeemed, still-open position stays in the owner-scoped hint query. The
// client's verify leg (positions(id) owner-filtered) drops the fully-redeemed ids.
test('redeem (partial or full) never touches the row — the verify leg owner-filters dead ids', () => {
  beginTest();
  stakeSusds(SP, POSITION_ID, OWNER, DAY0);
  redeemSusds(SP, POSITION_ID, OWNER, DAY1); // partial: syRedeemed 400 < 1000 staked
  const partial = loaded(SP, POSITION_ID);
  assert.assertTrue(partial.owner.equals(OWNER));
  assert.entityCount('CdpPosition', 1);
  redeemSlisbnb(SP, POSITION_ID, OWNER, DAY1); // hypothetical full drain from another family — same row untouched
  const again = loaded(SP, POSITION_ID);
  assert.assertTrue(again.owner.equals(OWNER));
  assert.assertTrue(again.openedAt.equals(DAY0));
});

test('same positionId on another SP is a distinct row', () => {
  beginTest();
  stakeSusds(SP, POSITION_ID, OWNER, DAY0);
  stakeSlisbnb(SP2, POSITION_ID, OWNER, DAY0);
  assert.entityCount('CdpPosition', 2);
  assert.assertTrue(loaded(SP, POSITION_ID).sp.equals(SP));
  assert.assertTrue(loaded(SP2, POSITION_ID).sp.equals(SP2));
});

test('re-stake refreshes the row in place', () => {
  beginTest();
  stakeSusds(SP, POSITION_ID, OWNER, DAY0);
  stakeSusds(SP, POSITION_ID, OWNER, DAY1);
  const row = loaded(SP, POSITION_ID);
  assert.assertTrue(row.openedAt.equals(DAY1));
});
