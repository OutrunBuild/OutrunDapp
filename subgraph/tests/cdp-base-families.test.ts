// Per-chain StakingPosition delegations on Base Sepolia that the Susds/Ausdc suites do not
// cover: outstake-base.ts serves the chain's own Ausdc / Susds / Ausdc(AaveV3) datasource
// copies (same generated event classes, different nominal handlers). The repo's delegation-pin
// strategy (staking-positions.test.ts) treats every manifest-wired family as its own pin
// target, so each leg fires its handler and asserts the rows it must open or write.
// Assertion style note: single-assert statements (AssemblyScript 0.19 crashes on compound
// boolean expressions mixing loose null comparisons — the cdp suite's conservative shape).
import { assert, newTypedMockEventWithParams, test } from 'matchstick-as/assembly/index';
import { Address, BigInt, ethereum } from '@graphprotocol/graph-ts';
import {
  Redeem as RedeemAusdc,
  Stake as StakeAusdc,
  StakeForGenesis as StakeForGenesisAusdc,
} from '../generated/StakingPositionAusdc/StakingPositionAusdc';
import {
  Redeem as RedeemSusds,
  Stake as StakeSusds,
  StakeForGenesis as StakeForGenesisSusds,
} from '../generated/StakingPositionSusds/StakingPositionSusds';
import { StakeForGenesis as StakeForGenesisAusdcaavev3 } from '../generated/StakingPositionAusdcaavev3/StakingPositionAusdcaavev3';
import { CdpPosition, CdpPositionEvent } from '../generated/schema';
import {
  handleCdpRedeemAusdc,
  handleCdpRedeemSusds,
  handleCdpStakeAusdc,
  handleCdpStakeForGenesisAusdc,
  handleCdpStakeForGenesisAusdcaavev3,
  handleCdpStakeForGenesisSusds,
  handleCdpStakeSusds,
} from '../src/outstake-base';
import { CHAIN_ID, begin } from './helpers';

const SP = Address.fromString('0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266');
const OWNER = Address.fromString('0x70997970c51812dc3a010235711629d1188c9218');
const RECEIVER = Address.fromString('0x3c44cdddb6a900fa2b585dd299e03d12fa4293bc');
const TOKEN_OUT = Address.fromString('0x0000000000000000000000000000000000000045');
const POSITION_ID = BigInt.fromI32(7);
const VERSE_ID = BigInt.fromI32(42);
/** 2024-01-01T00:00:00Z — aligned boundaries like the other suites */
const DAY0 = BigInt.fromString('1704067200');
// distinct amounts so a slot swap between same-typed BigInt legs cannot pass
const AMOUNT_IN_SY = BigInt.fromI32(1000);
const MINTED = BigInt.fromI32(900);
const SY_REDEEMED = BigInt.fromI32(400);
const PRINCIPAL_BURNED = BigInt.fromI32(360);
const INTEREST_PAID = BigInt.fromI32(3);
const AMOUNT_TOKEN_OUT = BigInt.fromI32(363);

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

function stakeParams(): ethereum.EventParam[] {
  return [
    new ethereum.EventParam('positionId', ethereum.Value.fromUnsignedBigInt(POSITION_ID)),
    new ethereum.EventParam('owner', ethereum.Value.fromAddress(OWNER)),
    new ethereum.EventParam('amountInSY', ethereum.Value.fromUnsignedBigInt(AMOUNT_IN_SY)),
    new ethereum.EventParam('mintedUAsset', ethereum.Value.fromUnsignedBigInt(MINTED)),
  ];
}

function genesisParams(): ethereum.EventParam[] {
  return [
    new ethereum.EventParam('positionId', ethereum.Value.fromUnsignedBigInt(POSITION_ID)),
    new ethereum.EventParam('positionOwner', ethereum.Value.fromAddress(OWNER)),
    new ethereum.EventParam('verseId', ethereum.Value.fromUnsignedBigInt(VERSE_ID)),
    new ethereum.EventParam('mintedUAsset', ethereum.Value.fromUnsignedBigInt(MINTED)),
  ];
}

function redeemParams(): ethereum.EventParam[] {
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

function assertStakeLegs(event: ethereum.Event): void {
  const id = eventId('stake', event);
  assert.fieldEquals('CdpPositionEvent', id, 'kind', 'stake');
  assert.fieldEquals('CdpPositionEvent', id, 'owner', OWNER.toHexString());
  assert.fieldEquals('CdpPositionEvent', id, 'amountInSY', AMOUNT_IN_SY.toString());
  assert.fieldEquals('CdpPositionEvent', id, 'mintedUAsset', MINTED.toString());
}

function assertGenesisLegs(event: ethereum.Event): void {
  const id = eventId('stake-genesis', event);
  assert.fieldEquals('CdpPositionEvent', id, 'kind', 'stake-for-genesis');
  assert.fieldEquals('CdpPositionEvent', id, 'verseId', VERSE_ID.toString());
  assert.fieldEquals('CdpPositionEvent', id, 'mintedUAsset', MINTED.toString());
}

function assertRedeemLegs(event: ethereum.Event): void {
  const id = eventId('redeem', event);
  assert.fieldEquals('CdpPositionEvent', id, 'kind', 'redeem');
  assert.fieldEquals('CdpPositionEvent', id, 'syRedeemed', SY_REDEEMED.toString());
  assert.fieldEquals('CdpPositionEvent', id, 'principalBurned', PRINCIPAL_BURNED.toString());
  assert.fieldEquals('CdpPositionEvent', id, 'owner', OWNER.toHexString());
  assert.fieldEquals('CdpPositionEvent', id, 'receiver', RECEIVER.toHexString());
  assert.fieldEquals('CdpPositionEvent', id, 'tokenOut', TOKEN_OUT.toHexString());
  assert.fieldEquals('CdpPositionEvent', id, 'amountTokenOut', AMOUNT_TOKEN_OUT.toString());
}

function assertPositionOpened(): void {
  const position = CdpPosition.load(
    CHAIN_ID + '-cdp-' + SP.toHexString() + '-' + POSITION_ID.toString(),
  );
  assert.assertTrue(position !== null);
  assert.assertTrue(position!.owner.equals(OWNER));
  assert.assertTrue(position!.openedAt.equals(DAY0));
}

test('base ausdc family: the three legs write their rows', () => {
  begin();
  const stake = newTypedMockEventWithParams<StakeAusdc>(stakeParams());
  stake.address = SP;
  stake.block.timestamp = DAY0;
  stake.logIndex = BigInt.fromI32(1);
  handleCdpStakeAusdc(stake);
  assertStakeLegs(stake);
  const genesis = newTypedMockEventWithParams<StakeForGenesisAusdc>(genesisParams());
  genesis.address = SP;
  genesis.block.timestamp = DAY0;
  genesis.logIndex = BigInt.fromI32(2);
  handleCdpStakeForGenesisAusdc(genesis);
  assertGenesisLegs(genesis);
  const redeem = newTypedMockEventWithParams<RedeemAusdc>(redeemParams());
  redeem.address = SP;
  redeem.block.timestamp = DAY0;
  redeem.logIndex = BigInt.fromI32(3);
  handleCdpRedeemAusdc(redeem);
  assertRedeemLegs(redeem);
  assert.entityCount('CdpPositionEvent', 3);
  assertPositionOpened();
  assert.entityCount('CdpPosition', 1);
});

test('base susds family: the three legs write their rows', () => {
  begin();
  const stake = newTypedMockEventWithParams<StakeSusds>(stakeParams());
  stake.address = SP;
  stake.block.timestamp = DAY0;
  stake.logIndex = BigInt.fromI32(1);
  handleCdpStakeSusds(stake);
  assertStakeLegs(stake);
  const genesis = newTypedMockEventWithParams<StakeForGenesisSusds>(genesisParams());
  genesis.address = SP;
  genesis.block.timestamp = DAY0;
  genesis.logIndex = BigInt.fromI32(2);
  handleCdpStakeForGenesisSusds(genesis);
  assertGenesisLegs(genesis);
  const redeem = newTypedMockEventWithParams<RedeemSusds>(redeemParams());
  redeem.address = SP;
  redeem.block.timestamp = DAY0;
  redeem.logIndex = BigInt.fromI32(3);
  handleCdpRedeemSusds(redeem);
  assertRedeemLegs(redeem);
  assert.entityCount('CdpPositionEvent', 3);
  assertPositionOpened();
  assert.entityCount('CdpPosition', 1);
});

test('base ausdc-aavev3 family: stake-for-genesis opens the position and binds the verse', () => {
  begin();
  const genesis = newTypedMockEventWithParams<StakeForGenesisAusdcaavev3>(genesisParams());
  genesis.address = SP;
  genesis.block.timestamp = DAY0;
  handleCdpStakeForGenesisAusdcaavev3(genesis);
  assertGenesisLegs(genesis);
  assertPositionOpened();
  assert.entityCount('CdpPosition', 1);
});
