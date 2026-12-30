// Treasury spend / balance-sync on the GovernanceCycleIncentivizer template — the same
// TreasuryActivity row shape the income handler writes (pinned in governance.test.ts), through
// the incentivizer reverse map the deploy handler seeds. Smoke-level: a spend names its
// receiver, a sync carries no counterparty (the ledger amount is the signal, not the custody),
// both under the cycle + token scope.
// Assertion style note: single-assert statements (AssemblyScript 0.19 crashes on compound
// boolean expressions mixing loose null comparisons — the cdp suite's conservative shape).
import { assert, newTypedMockEventWithParams, test } from 'matchstick-as/assembly/index';
import { Address, BigInt, ethereum } from '@graphprotocol/graph-ts';
import {
  TreasuryAssetSpendRecorded,
  TreasuryBalanceSynced,
} from '../generated/templates/GovernanceCycleIncentivizer/GovernanceCycleIncentivizer';
import { TreasuryActivity } from '../generated/schema';
import { handleTreasuryBalanceSynced, handleTreasurySpend } from '../src/governance';
import { VEE_ID, begin, deployGovernance, scopedTestId, seedVerse } from './helpers';

const INCENTIVIZER = Address.fromString('0x00000000000000000000000000000000000000a2');
const REWARD_TOKEN = Address.fromString('0x00000000000000000000000000000000000000b1');
const RECEIVER = Address.fromString('0x70997970c51812dc3a010235711629d1188c9218');
const CYCLE_ID = BigInt.fromI32(3);
/** DAY0 — aligned boundaries like the other suites */
const DAY0 = BigInt.fromString('1704067200');
const AMOUNT = BigInt.fromString('400000000000000000');
const BALANCE = BigInt.fromString('9000000000000000000');

test('a treasury spend names the receiver under the cycle + token scope', () => {
  begin();
  seedVerse(VEE_ID);
  deployGovernance();
  const event = newTypedMockEventWithParams<TreasuryAssetSpendRecorded>([
    new ethereum.EventParam('cycleId', ethereum.Value.fromUnsignedBigInt(CYCLE_ID)),
    new ethereum.EventParam('token', ethereum.Value.fromAddress(REWARD_TOKEN)),
    new ethereum.EventParam('receiver', ethereum.Value.fromAddress(RECEIVER)),
    new ethereum.EventParam('amount', ethereum.Value.fromUnsignedBigInt(AMOUNT)),
  ]);
  event.address = INCENTIVIZER;
  event.block.timestamp = DAY0;
  handleTreasurySpend(event);
  const id = scopedTestId(
    'treasury-spend-' + CYCLE_ID.toString() + '-' + REWARD_TOKEN.toHexString(),
    event,
  );
  assert.fieldEquals('TreasuryActivity', id, 'kind', 'spend');
  assert.fieldEquals('TreasuryActivity', id, 'cycleId', CYCLE_ID.toString());
  assert.fieldEquals('TreasuryActivity', id, 'token', REWARD_TOKEN.toHexString());
  assert.fieldEquals('TreasuryActivity', id, 'counterparty', RECEIVER.toHexString());
  assert.fieldEquals('TreasuryActivity', id, 'amount', AMOUNT.toString());
  assert.fieldEquals('TreasuryActivity', id, 'verseId', VEE_ID.toString());
  assert.entityCount('TreasuryActivity', 1);
});

test('a balance sync carries no counterparty — the amount is the ledger signal', () => {
  begin();
  seedVerse(VEE_ID);
  deployGovernance();
  const event = newTypedMockEventWithParams<TreasuryBalanceSynced>([
    new ethereum.EventParam('cycleId', ethereum.Value.fromUnsignedBigInt(CYCLE_ID)),
    new ethereum.EventParam('token', ethereum.Value.fromAddress(REWARD_TOKEN)),
    new ethereum.EventParam('balance', ethereum.Value.fromUnsignedBigInt(BALANCE)),
  ]);
  event.address = INCENTIVIZER;
  event.block.timestamp = DAY0;
  handleTreasuryBalanceSynced(event);
  const id = scopedTestId(
    'treasury-sync-' + CYCLE_ID.toString() + '-' + REWARD_TOKEN.toHexString(),
    event,
  );
  assert.fieldEquals('TreasuryActivity', id, 'kind', 'sync');
  assert.fieldEquals('TreasuryActivity', id, 'amount', BALANCE.toString());
  assert.fieldEquals('TreasuryActivity', id, 'verseId', VEE_ID.toString());
  const row = TreasuryActivity.load(id);
  assert.assertTrue(row !== null);
  assert.assertTrue(row!.counterparty === null);
  assert.entityCount('TreasuryActivity', 1);
});
