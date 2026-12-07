// Per-chain StakingPosition delegations on the hub that the Susds/Ausdc suites do not cover:
// outstake-eth.ts serves Ethereum Sepolia's own Ausdc / Susds / Uusd datasource copies (same
// generated event classes, different nominal handlers). The repo's delegation-pin strategy
// (staking-positions.test.ts) treats every manifest-wired family as its own pin target, so each
// leg fires its handler and asserts the rows it must open or write.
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
import {
  Redeem as RedeemUusd,
  Stake as StakeUusd,
  StakeForGenesis as StakeForGenesisUusd,
} from '../generated/StakingPositionUusd/StakingPositionUusd';
import {
  handleCdpRedeemAusdc,
  handleCdpRedeemSusds,
  handleCdpRedeemUusd,
  handleCdpStakeAusdc,
  handleCdpStakeForGenesisAusdc,
  handleCdpStakeForGenesisSusds,
  handleCdpStakeForGenesisUusd,
  handleCdpStakeSusds,
  handleCdpStakeUusd,
} from '../src/outstake-eth';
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

test('hub ausdc family: the three legs write their rows', () => {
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

test('hub susds family: the three legs write their rows', () => {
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

test('hub uusd family: the three legs write their rows', () => {
  begin();
  const stake = newTypedMockEventWithParams<StakeUusd>(stakeParams());
  stake.address = SP;
  stake.block.timestamp = DAY0;
  stake.logIndex = BigInt.fromI32(1);
  handleCdpStakeUusd(stake);
  assertStakeLegs(stake);
  const genesis = newTypedMockEventWithParams<StakeForGenesisUusd>(genesisParams());
  genesis.address = SP;
  genesis.block.timestamp = DAY0;
  genesis.logIndex = BigInt.fromI32(2);
  handleCdpStakeForGenesisUusd(genesis);
  assertGenesisLegs(genesis);
  const redeem = newTypedMockEventWithParams<RedeemUusd>(redeemParams());
  redeem.address = SP;
  redeem.block.timestamp = DAY0;
  redeem.logIndex = BigInt.fromI32(3);
  handleCdpRedeemUusd(redeem);
  assertRedeemLegs(redeem);
  assert.entityCount('CdpPositionEvent', 3);
  assertPositionOpened();
  assert.entityCount('CdpPosition', 1);
});
