// Per-chain StakingPosition delegations on the hub that the Susds/Ausdc suites do not cover:
// outstake-eth.ts serves Ethereum Sepolia's own Ausdc / Susds / Uusd datasource copies (same
// generated event classes, different nominal handlers). The repo's delegation-pin strategy
// (staking-positions.test.ts) treats every manifest-wired family as its own pin target, so each
// leg fires its handler and asserts the rows it must open or write.
// Assertion style note: single-assert statements (AssemblyScript 0.19 crashes on compound
// boolean expressions mixing loose null comparisons — the cdp suite's conservative shape).
import { assert, test } from 'matchstick-as/assembly/index';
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
import { begin, fireTypedEvent } from './helpers';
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
  const stake = fireTypedEvent<StakeAusdc>(stakeParams(), SP, DAY0, 1, handleCdpStakeAusdc);
  assertStakeLegs(stake);
  const genesis = fireTypedEvent<StakeForGenesisAusdc>(
    genesisParams(),
    SP,
    DAY0,
    2,
    handleCdpStakeForGenesisAusdc,
  );
  assertGenesisLegs(genesis);
  const redeem = fireTypedEvent<RedeemAusdc>(redeemParams(), SP, DAY0, 3, handleCdpRedeemAusdc);
  assertRedeemLegs(redeem);
  assert.entityCount('CdpPositionEvent', 3);
  assertPositionOpened();
  assert.entityCount('CdpPosition', 1);
});

test('hub susds family: the three legs write their rows', () => {
  begin();
  const stake = fireTypedEvent<StakeSusds>(stakeParams(), SP, DAY0, 1, handleCdpStakeSusds);
  assertStakeLegs(stake);
  const genesis = fireTypedEvent<StakeForGenesisSusds>(
    genesisParams(),
    SP,
    DAY0,
    2,
    handleCdpStakeForGenesisSusds,
  );
  assertGenesisLegs(genesis);
  const redeem = fireTypedEvent<RedeemSusds>(redeemParams(), SP, DAY0, 3, handleCdpRedeemSusds);
  assertRedeemLegs(redeem);
  assert.entityCount('CdpPositionEvent', 3);
  assertPositionOpened();
  assert.entityCount('CdpPosition', 1);
});

test('hub uusd family: the three legs write their rows', () => {
  begin();
  const stake = fireTypedEvent<StakeUusd>(stakeParams(), SP, DAY0, 1, handleCdpStakeUusd);
  assertStakeLegs(stake);
  const genesis = fireTypedEvent<StakeForGenesisUusd>(
    genesisParams(),
    SP,
    DAY0,
    2,
    handleCdpStakeForGenesisUusd,
  );
  assertGenesisLegs(genesis);
  const redeem = fireTypedEvent<RedeemUusd>(redeemParams(), SP, DAY0, 3, handleCdpRedeemUusd);
  assertRedeemLegs(redeem);
  assert.entityCount('CdpPositionEvent', 3);
  assertPositionOpened();
  assert.entityCount('CdpPosition', 1);
});
