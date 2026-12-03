// DAO governance and cycle-reward mappings (MemecoinDaoGovernor / GovernanceCycleIncentivizer
// templates, attached to the verse by the proxy deployer). The governance card reads proposal
// and cycle status straight off these rows, and reward/treasury rows find their verse only
// through the incentivizer reverse map the deploy handler writes — so the status transitions and
// that reverse map are what is pinned here.
// Assertion style note: single-assert statements (AssemblyScript 0.19 crashes on compound
// boolean expressions mixing loose null comparisons — the cdp suite's conservative shape).
import { assert, createMockedFunction, newTypedMockEventWithParams, test } from 'matchstick-as/assembly/index';
import { Address, BigInt, Bytes, ethereum } from '@graphprotocol/graph-ts';
import { DeployGovernorAndIncentivizer } from '../generated/ProxyDeployer/ProxyDeployer';
import {
  ProposalCanceled,
  ProposalCreated,
  ProposalExecuted,
  ProposalQueued,
  VoteCast,
} from '../generated/templates/MemecoinDaoGovernor/MemecoinDaoGovernor';
import {
  CycleFinalized,
  CycleStarted,
  RewardClaimed,
  TreasuryIncomeRecorded,
} from '../generated/templates/GovernanceCycleIncentivizer/GovernanceCycleIncentivizer';
import {
  GovernanceCycle,
  GovernanceProposal,
  GovernanceRewardClaim,
  TreasuryActivity,
} from '../generated/schema';
import { handleDeployGovernorAndIncentivizer } from '../src/governance-deploy';
import {
  handleCycleFinalized,
  handleCycleStarted,
  handleProposalCanceled,
  handleProposalCreated,
  handleProposalExecuted,
  handleProposalQueued,
  handleRewardClaimed,
  handleTreasuryIncome,
  handleVoteCast,
} from '../src/governance';
import { CHAIN_ID, VEE_ID, begin, seedVerse } from './helpers';

const DEPLOYER = Address.fromString('0x00000000000000000000000000000000000000d3');
const GOVERNOR = Address.fromString('0x00000000000000000000000000000000000000a1');
const INCENTIVIZER = Address.fromString('0x00000000000000000000000000000000000000a2');
const PROPOSER = Address.fromString('0x70997970c51812dc3a010235711629d1188c9218');
const VOTER = Address.fromString('0x3c44cdddb6a900fa2b585dd299e03d12fa4293bc');
const REWARD_TOKEN = Address.fromString('0x00000000000000000000000000000000000000b1');
const PROPOSAL_ID = BigInt.fromI32(7);
const CYCLE_ID = BigInt.fromI32(3);
/** 2024-01-01T00:00:00Z — aligned boundaries like the other suites */
const DAY0 = BigInt.fromString('1704067200');
const HOUR = BigInt.fromI32(3600);
const ONE_E18 = BigInt.fromString('1000000000000000000');

function verseRowId(): string {
  return CHAIN_ID + '-' + VEE_ID.toString();
}

function proposalRowId(): string {
  return CHAIN_ID + '-' + GOVERNOR.toHexString() + '-' + PROPOSAL_ID.toString();
}

function cycleRowId(): string {
  return CHAIN_ID + '-' + INCENTIVIZER.toHexString() + '-' + CYCLE_ID.toString();
}

/** {chainId}-{scope}-{txHash}-{logIndex}: the id every event-scoped row is keyed by. */
function scoped(scope: string, event: ethereum.Event): string {
  return (
    CHAIN_ID +
    '-' +
    scope +
    '-' +
    event.transaction.hash.toHexString() +
    '-' +
    event.logIndex.toString()
  );
}

function deployGovernance(): void {
  const event = newTypedMockEventWithParams<DeployGovernorAndIncentivizer>([
    new ethereum.EventParam('uniqueId', ethereum.Value.fromUnsignedBigInt(VEE_ID)),
    new ethereum.EventParam('governor', ethereum.Value.fromAddress(GOVERNOR)),
    new ethereum.EventParam('incentivizer', ethereum.Value.fromAddress(INCENTIVIZER)),
  ]);
  event.address = DEPLOYER;
  event.block.timestamp = DAY0;
  handleDeployGovernorAndIncentivizer(event);
}

function proposalCreated(): void {
  const event = newTypedMockEventWithParams<ProposalCreated>([
    new ethereum.EventParam('proposalId', ethereum.Value.fromUnsignedBigInt(PROPOSAL_ID)),
    new ethereum.EventParam('proposer', ethereum.Value.fromAddress(PROPOSER)),
    new ethereum.EventParam('targets', ethereum.Value.fromAddressArray([GOVERNOR])),
    new ethereum.EventParam('values', ethereum.Value.fromUnsignedBigIntArray([BigInt.fromI32(0)])),
    new ethereum.EventParam('signatures', ethereum.Value.fromStringArray(['transfer(address,uint256)'])),
    new ethereum.EventParam('calldatas', ethereum.Value.fromBytesArray([Bytes.fromHexString('0x00')])),
    new ethereum.EventParam('voteStart', ethereum.Value.fromUnsignedBigInt(DAY0)),
    new ethereum.EventParam('voteEnd', ethereum.Value.fromUnsignedBigInt(DAY0.plus(HOUR))),
    new ethereum.EventParam('description', ethereum.Value.fromString('fund the treasury')),
  ]);
  event.address = GOVERNOR;
  event.block.timestamp = DAY0;
  handleProposalCreated(event);
}

function proposalQueued(): void {
  const event = newTypedMockEventWithParams<ProposalQueued>([
    new ethereum.EventParam('proposalId', ethereum.Value.fromUnsignedBigInt(PROPOSAL_ID)),
    new ethereum.EventParam('etaSeconds', ethereum.Value.fromUnsignedBigInt(DAY0.plus(HOUR))),
  ]);
  event.address = GOVERNOR;
  event.block.timestamp = DAY0;
  handleProposalQueued(event);
}

function proposalExecuted(): void {
  const event = newTypedMockEventWithParams<ProposalExecuted>([
    new ethereum.EventParam('proposalId', ethereum.Value.fromUnsignedBigInt(PROPOSAL_ID)),
  ]);
  event.address = GOVERNOR;
  event.block.timestamp = DAY0;
  handleProposalExecuted(event);
}

function proposalCanceled(): void {
  const event = newTypedMockEventWithParams<ProposalCanceled>([
    new ethereum.EventParam('proposalId', ethereum.Value.fromUnsignedBigInt(PROPOSAL_ID)),
  ]);
  event.address = GOVERNOR;
  event.block.timestamp = DAY0;
  handleProposalCanceled(event);
}

function voteCast(): VoteCast {
  const event = newTypedMockEventWithParams<VoteCast>([
    new ethereum.EventParam('voter', ethereum.Value.fromAddress(VOTER)),
    new ethereum.EventParam('proposalId', ethereum.Value.fromUnsignedBigInt(PROPOSAL_ID)),
    new ethereum.EventParam('support', ethereum.Value.fromI32(1)),
    new ethereum.EventParam('weight', ethereum.Value.fromUnsignedBigInt(ONE_E18)),
    new ethereum.EventParam('reason', ethereum.Value.fromString('growth')),
  ]);
  event.address = GOVERNOR;
  event.block.timestamp = DAY0;
  handleVoteCast(event);
  return event;
}

function cycleStarted(): void {
  const event = newTypedMockEventWithParams<CycleStarted>([
    new ethereum.EventParam('cycleId', ethereum.Value.fromUnsignedBigInt(CYCLE_ID)),
    new ethereum.EventParam('startTime', ethereum.Value.fromUnsignedBigInt(DAY0)),
    new ethereum.EventParam('endTime', ethereum.Value.fromUnsignedBigInt(DAY0.plus(HOUR))),
    new ethereum.EventParam('tokens', ethereum.Value.fromAddressArray([REWARD_TOKEN])),
    new ethereum.EventParam('balances', ethereum.Value.fromUnsignedBigIntArray([ONE_E18])),
  ]);
  event.address = INCENTIVIZER;
  event.block.timestamp = DAY0;
  handleCycleStarted(event);
}

function cycleFinalized(): void {
  const event = newTypedMockEventWithParams<CycleFinalized>([
    new ethereum.EventParam('cycleId', ethereum.Value.fromUnsignedBigInt(CYCLE_ID)),
    new ethereum.EventParam('endTime', ethereum.Value.fromUnsignedBigInt(DAY0.plus(HOUR.times(BigInt.fromI32(2))))),
    new ethereum.EventParam('treasuryTokens', ethereum.Value.fromAddressArray([REWARD_TOKEN])),
    new ethereum.EventParam('balances', ethereum.Value.fromUnsignedBigIntArray([ONE_E18])),
    new ethereum.EventParam('rewardTokens', ethereum.Value.fromAddressArray([REWARD_TOKEN])),
    new ethereum.EventParam('rewards', ethereum.Value.fromUnsignedBigIntArray([ONE_E18])),
  ]);
  event.address = INCENTIVIZER;
  event.block.timestamp = DAY0.plus(HOUR);
  handleCycleFinalized(event);
}

function rewardClaimed(): void {
  const event = newTypedMockEventWithParams<RewardClaimed>([
    new ethereum.EventParam('user', ethereum.Value.fromAddress(VOTER)),
    new ethereum.EventParam('cycleId', ethereum.Value.fromUnsignedBigInt(CYCLE_ID)),
    new ethereum.EventParam('token', ethereum.Value.fromAddress(REWARD_TOKEN)),
    new ethereum.EventParam('amount', ethereum.Value.fromUnsignedBigInt(ONE_E18)),
  ]);
  event.address = INCENTIVIZER;
  event.block.timestamp = DAY0;
  handleRewardClaimed(event);
}

function treasuryIncome(): TreasuryIncomeRecorded {
  const event = newTypedMockEventWithParams<TreasuryIncomeRecorded>([
    new ethereum.EventParam('cycleId', ethereum.Value.fromUnsignedBigInt(CYCLE_ID)),
    new ethereum.EventParam('token', ethereum.Value.fromAddress(REWARD_TOKEN)),
    new ethereum.EventParam('sender', ethereum.Value.fromAddress(PROPOSER)),
    new ethereum.EventParam('amount', ethereum.Value.fromUnsignedBigInt(ONE_E18)),
  ]);
  event.address = INCENTIVIZER;
  event.block.timestamp = DAY0;
  handleTreasuryIncome(event);
  return event;
}

// --- deploy: the only event that pairs an incentivizer with its verse ------------------------

test('deploying governance attaches governor and incentivizer to the verse and reverse-maps the incentivizer', () => {
  begin();
  seedVerse(VEE_ID);
  deployGovernance();
  assert.fieldEquals('Verse', verseRowId(), 'governor', GOVERNOR.toHexString());
  assert.fieldEquals('Verse', verseRowId(), 'incentivizer', INCENTIVIZER.toHexString());
  assert.fieldEquals('GovernorDeployment', CHAIN_ID + '-' + INCENTIVIZER.toHexString(), 'verseId', VEE_ID.toString());
});

// --- proposal lifecycle: the governance card reads `status` --------------------------------

test('a created proposal starts in the created state with its voting window and no eta', () => {
  begin();
  proposalCreated();
  assert.fieldEquals('GovernanceProposal', proposalRowId(), 'status', 'created');
  assert.fieldEquals('GovernanceProposal', proposalRowId(), 'proposer', PROPOSER.toHexString());
  assert.fieldEquals('GovernanceProposal', proposalRowId(), 'voteStart', DAY0.toString());
  assert.fieldEquals('GovernanceProposal', proposalRowId(), 'voteEnd', DAY0.plus(HOUR).toString());
  assert.fieldEquals('GovernanceProposal', proposalRowId(), 'chainId', CHAIN_ID);
  const row = GovernanceProposal.load(proposalRowId());
  assert.assertTrue(row != null);
  assert.assertTrue(row!.etaSeconds === null);
});

test('a queued proposal records its eta, and executing it clears the eta', () => {
  begin();
  proposalCreated();
  proposalQueued();
  assert.fieldEquals('GovernanceProposal', proposalRowId(), 'status', 'queued');
  assert.fieldEquals('GovernanceProposal', proposalRowId(), 'etaSeconds', DAY0.plus(HOUR).toString());
  proposalExecuted();
  assert.fieldEquals('GovernanceProposal', proposalRowId(), 'status', 'executed');
  const row = GovernanceProposal.load(proposalRowId());
  assert.assertTrue(row != null);
  assert.assertTrue(row!.etaSeconds === null);
});

test('a canceled proposal keeps its canceled state', () => {
  begin();
  proposalCreated();
  proposalCanceled();
  assert.fieldEquals('GovernanceProposal', proposalRowId(), 'status', 'canceled');
});

test('status events for an unknown proposal create no row', () => {
  begin();
  proposalQueued();
  proposalExecuted();
  proposalCanceled();
  assert.entityCount('GovernanceProposal', 0);
});

test('a vote is keyed per voter and proposal with its support, weight and reason', () => {
  begin();
  const event = voteCast();
  const id = proposalRowId() + '-' + VOTER.toHexString();
  assert.fieldEquals('GovernanceVote', id, 'proposalId', PROPOSAL_ID.toString());
  assert.fieldEquals('GovernanceVote', id, 'support', '1');
  assert.fieldEquals('GovernanceVote', id, 'weight', ONE_E18.toString());
  assert.fieldEquals('GovernanceVote', id, 'reason', 'growth');
  assert.fieldEquals('GovernanceVote', id, 'blockTimestamp', event.block.timestamp.toString());
  assert.entityCount('GovernanceVote', 1);
});

// --- cycles, rewards and treasury activity ---------------------------------------------------

test('a cycle starts in the started state and finalizes with its reward table', () => {
  begin();
  cycleStarted();
  assert.fieldEquals('GovernanceCycle', cycleRowId(), 'status', 'started');
  assert.fieldEquals('GovernanceCycle', cycleRowId(), 'startTime', DAY0.toString());
  assert.fieldEquals('GovernanceCycle', cycleRowId(), 'endTime', DAY0.plus(HOUR).toString());
  cycleFinalized();
  assert.fieldEquals('GovernanceCycle', cycleRowId(), 'status', 'finalized');
  // CycleFinalized carries no startTime: the window opener written by CycleStarted survives it.
  assert.fieldEquals('GovernanceCycle', cycleRowId(), 'startTime', DAY0.toString());
  assert.fieldEquals('GovernanceCycle', cycleRowId(), 'endTime', DAY0.plus(HOUR.times(BigInt.fromI32(2))).toString());
  assert.entityCount('GovernanceCycle', 1);
  const row = GovernanceCycle.load(cycleRowId());
  assert.assertTrue(row != null);
  assert.assertTrue(row!.rewards.length == 1);
  assert.assertTrue(row!.rewards[0].equals(ONE_E18));
  assert.assertTrue(row!.rewardTokens[0].equals(REWARD_TOKEN));
});

// Cycle 1 is started inside the proxy deployer's initialize(), before the incentivizer template
// exists, so its CycleStarted is never indexed: the row is born at CycleFinalized and the window
// opener has to come from the contract's own view.
test('a cycle finalized without an indexed CycleStarted takes its start time from the contract', () => {
  begin();
  // cycleInfo has five outputs, so the mock speaks the generated (positional) signature and
  // answers with the five top-level values in ABI order — startTime first
  createMockedFunction(
    INCENTIVIZER,
    'cycleInfo',
    'cycleInfo(uint128):(uint128,uint128,uint256,address[],address[])',
  )
    .withArgs([ethereum.Value.fromUnsignedBigInt(CYCLE_ID)])
    .returns([
      ethereum.Value.fromUnsignedBigInt(DAY0.minus(HOUR)),
      ethereum.Value.fromUnsignedBigInt(DAY0),
      ethereum.Value.fromUnsignedBigInt(ONE_E18),
      ethereum.Value.fromAddressArray([]),
      ethereum.Value.fromAddressArray([]),
    ]);
  cycleFinalized();
  assert.entityCount('GovernanceCycle', 1);
  assert.fieldEquals('GovernanceCycle', cycleRowId(), 'status', 'finalized');
  assert.fieldEquals('GovernanceCycle', cycleRowId(), 'startTime', DAY0.minus(HOUR).toString());
  assert.fieldEquals('GovernanceCycle', cycleRowId(), 'endTime', DAY0.plus(HOUR.times(BigInt.fromI32(2))).toString());
  assert.fieldEquals('GovernanceCycle', cycleRowId(), 'chainId', CHAIN_ID);
});

test('a reward claim resolves its verse through the incentivizer reverse map', () => {
  begin();
  seedVerse(VEE_ID);
  deployGovernance();
  rewardClaimed();
  const id = cycleRowId() + '-' + VOTER.toHexString() + '-' + REWARD_TOKEN.toHexString();
  assert.fieldEquals('GovernanceRewardClaim', id, 'verseId', VEE_ID.toString());
  assert.fieldEquals('GovernanceRewardClaim', id, 'user', VOTER.toHexString());
  assert.fieldEquals('GovernanceRewardClaim', id, 'amount', ONE_E18.toString());
});

test('treasury income records the kind, counterparty and amount under the cycle', () => {
  begin();
  seedVerse(VEE_ID);
  deployGovernance();
  const event = treasuryIncome();
  const id = scoped('treasury-income-' + CYCLE_ID.toString() + '-' + REWARD_TOKEN.toHexString(), event);
  assert.fieldEquals('TreasuryActivity', id, 'kind', 'income');
  assert.fieldEquals('TreasuryActivity', id, 'verseId', VEE_ID.toString());
  assert.fieldEquals('TreasuryActivity', id, 'counterparty', PROPOSER.toHexString());
  assert.fieldEquals('TreasuryActivity', id, 'amount', ONE_E18.toString());
});
