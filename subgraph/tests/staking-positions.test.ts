// Per-chain StakingPosition families: outstake-eth.ts serves the hub, outstake-base.ts Base
// Sepolia. Every family handler delegates to the shared write path in outstake.ts that the Susds
// family pins in cdp-position.test.ts; these cases pin the delegation itself — a family wired into
// a manifest must open the same {chainId}-cdp-{sp}-{positionId} row.
import { assert, newTypedMockEventWithParams, test } from 'matchstick-as/assembly/index';
import { Address, BigInt, ethereum } from '@graphprotocol/graph-ts';
import {
  Redeem as RedeemStakingUeth,
  Stake as StakeStakingUeth,
  StakeForGenesis as StakeForGenesisStakingUeth,
} from '../generated/StakingPositionUeth/StakingPositionUeth';
import {
  Redeem as RedeemStakingAusdcaavev3,
  Stake as StakeStakingAusdcaavev3,
} from '../generated/StakingPositionAusdcaavev3/StakingPositionAusdcaavev3';
import { CdpPosition } from '../generated/schema';
import {
  handleCdpRedeemUeth,
  handleCdpStakeForGenesisUeth,
  handleCdpStakeUeth,
} from '../src/outstake-eth';
import { handleCdpRedeemAusdcaavev3, handleCdpStakeAusdcaavev3 } from '../src/outstake-base';
import { CHAIN_ID, begin } from './helpers';

const SP_HUB = Address.fromString('0x00000000000000000000000000000000000000d1');
const SP_BASE = Address.fromString('0x00000000000000000000000000000000000000d2');
const OWNER = Address.fromString('0x3c44cdddb6a900fa2b585dd299e03d12fa4293bc');
const POSITION_ID = BigInt.fromI32(11);
/** 2024-01-01T00:00:00Z / +1d — aligned boundaries like the other suites */
const DAY0 = BigInt.fromString('1704067200');
const DAY1 = BigInt.fromString('1704153600');

function rowId(sp: Address): string {
  return CHAIN_ID + '-cdp-' + sp.toHexString() + '-' + POSITION_ID.toString();
}

function stakeUeth(): void {
  const event = newTypedMockEventWithParams<StakeStakingUeth>([
    new ethereum.EventParam('positionId', ethereum.Value.fromUnsignedBigInt(POSITION_ID)),
    new ethereum.EventParam('owner', ethereum.Value.fromAddress(OWNER)),
    new ethereum.EventParam('amountInSY', ethereum.Value.fromUnsignedBigInt(BigInt.fromI32(1000))),
    new ethereum.EventParam('mintedUAsset', ethereum.Value.fromUnsignedBigInt(BigInt.fromI32(900))),
  ]);
  event.address = SP_HUB;
  event.block.timestamp = DAY0;
  handleCdpStakeUeth(event);
}

function stakeForGenesisUeth(): void {
  const event = newTypedMockEventWithParams<StakeForGenesisStakingUeth>([
    new ethereum.EventParam('positionId', ethereum.Value.fromUnsignedBigInt(POSITION_ID)),
    new ethereum.EventParam('positionOwner', ethereum.Value.fromAddress(OWNER)),
    new ethereum.EventParam('verseId', ethereum.Value.fromUnsignedBigInt(BigInt.fromI32(42))),
    new ethereum.EventParam('mintedUAsset', ethereum.Value.fromUnsignedBigInt(BigInt.fromI32(500))),
  ]);
  event.address = SP_HUB;
  event.block.timestamp = DAY0;
  handleCdpStakeForGenesisUeth(event);
}

function redeemUeth(): void {
  const event = newTypedMockEventWithParams<RedeemStakingUeth>([
    new ethereum.EventParam('positionId', ethereum.Value.fromUnsignedBigInt(POSITION_ID)),
    new ethereum.EventParam('owner', ethereum.Value.fromAddress(OWNER)),
    new ethereum.EventParam('syRedeemed', ethereum.Value.fromUnsignedBigInt(BigInt.fromI32(400))),
    new ethereum.EventParam('principalBurned', ethereum.Value.fromUnsignedBigInt(BigInt.fromI32(360))),
    new ethereum.EventParam('interestPaid', ethereum.Value.fromUnsignedBigInt(BigInt.fromI32(3))),
    new ethereum.EventParam('receiver', ethereum.Value.fromAddress(OWNER)),
    new ethereum.EventParam('tokenOut', ethereum.Value.fromAddress(OWNER)),
    new ethereum.EventParam('amountTokenOut', ethereum.Value.fromUnsignedBigInt(BigInt.fromI32(363))),
  ]);
  event.address = SP_HUB;
  event.block.timestamp = DAY1;
  handleCdpRedeemUeth(event);
}

function stakeAusdcaavev3(): void {
  const event = newTypedMockEventWithParams<StakeStakingAusdcaavev3>([
    new ethereum.EventParam('positionId', ethereum.Value.fromUnsignedBigInt(POSITION_ID)),
    new ethereum.EventParam('owner', ethereum.Value.fromAddress(OWNER)),
    new ethereum.EventParam('amountInSY', ethereum.Value.fromUnsignedBigInt(BigInt.fromI32(1000))),
    new ethereum.EventParam('mintedUAsset', ethereum.Value.fromUnsignedBigInt(BigInt.fromI32(900))),
  ]);
  event.address = SP_BASE;
  event.block.timestamp = DAY0;
  handleCdpStakeAusdcaavev3(event);
}

function redeemAusdcaavev3(): void {
  const event = newTypedMockEventWithParams<RedeemStakingAusdcaavev3>([
    new ethereum.EventParam('positionId', ethereum.Value.fromUnsignedBigInt(POSITION_ID)),
    new ethereum.EventParam('owner', ethereum.Value.fromAddress(OWNER)),
    new ethereum.EventParam('syRedeemed', ethereum.Value.fromUnsignedBigInt(BigInt.fromI32(400))),
    new ethereum.EventParam('principalBurned', ethereum.Value.fromUnsignedBigInt(BigInt.fromI32(360))),
    new ethereum.EventParam('interestPaid', ethereum.Value.fromUnsignedBigInt(BigInt.fromI32(3))),
    new ethereum.EventParam('receiver', ethereum.Value.fromAddress(OWNER)),
    new ethereum.EventParam('tokenOut', ethereum.Value.fromAddress(OWNER)),
    new ethereum.EventParam('amountTokenOut', ethereum.Value.fromUnsignedBigInt(BigInt.fromI32(363))),
  ]);
  event.address = SP_BASE;
  event.block.timestamp = DAY1;
  handleCdpRedeemAusdcaavev3(event);
}

test('a hub-family stake opens the position row through the shared write path', () => {
  begin();
  stakeUeth();
  const id = rowId(SP_HUB);
  assert.fieldEquals('CdpPosition', id, 'owner', OWNER.toHexString());
  assert.fieldEquals('CdpPosition', id, 'sp', SP_HUB.toHexString());
  assert.fieldEquals('CdpPosition', id, 'openedAt', DAY0.toString());
  assert.fieldEquals('CdpPosition', id, 'chainId', CHAIN_ID);
  assert.entityCount('CdpPosition', 1);
});

test('a hub-family stake-for-genesis opens the same row shape', () => {
  begin();
  stakeForGenesisUeth();
  assert.fieldEquals('CdpPosition', rowId(SP_HUB), 'owner', OWNER.toHexString());
});

test('a Base-family stake opens the row, and a redeem in that family never closes it', () => {
  begin();
  stakeAusdcaavev3();
  redeemAusdcaavev3();
  const id = rowId(SP_BASE);
  assert.fieldEquals('CdpPosition', id, 'owner', OWNER.toHexString());
  assert.fieldEquals('CdpPosition', id, 'sp', SP_BASE.toHexString());
  assert.fieldEquals('CdpPosition', id, 'openedAt', DAY0.toString());
  assert.entityCount('CdpPosition', 1);
});

test('a hub-family redeem never closes the row either', () => {
  begin();
  stakeUeth();
  redeemUeth();
  assert.fieldEquals('CdpPosition', rowId(SP_HUB), 'owner', OWNER.toHexString());
  const row = CdpPosition.load(rowId(SP_HUB));
  assert.assertTrue(row != null);
  assert.assertTrue(row!.openedAt.equals(DAY0));
});
