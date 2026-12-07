// Per-chain StakingPosition delegations on Base Sepolia that the Susds/Ausdc suites do not
// cover: outstake-base.ts serves the chain's own Ausdc / Susds / Ausdc(AaveV3) datasource
// copies (same generated event classes, different nominal handlers). The repo's delegation-pin
// strategy (staking-positions.test.ts) treats every manifest-wired family as its own pin
// target, so each leg fires its handler and asserts the rows it must open or write.
// Assertion style note: single-assert statements (AssemblyScript 0.19 crashes on compound
// boolean expressions mixing loose null comparisons — the cdp suite's conservative shape).
import { assert, newTypedMockEventWithParams, test } from 'matchstick-as/assembly/index';
import { BigInt } from '@graphprotocol/graph-ts';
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
import {
  DAY0,
  SP,
  assertGenesisLegs,
  assertPositionOpened,
  assertRedeemLegs,
  assertStakeLegs,
  genesisParams,
  redeemParams,
  stakeParams,
} from './cdp-family-fixtures';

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
