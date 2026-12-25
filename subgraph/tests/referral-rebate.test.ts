// Tiered referral registry history (MemeverseReferralRegistryUpgradeable):
// covers binding, first trade, rebate accrual/claim, referee discount, epoch activity,
// tier transitions, and referrer split updates.
// Assertion style note: single-assert statements (AssemblyScript 0.19 crashes on compound
// boolean expressions mixing loose null comparisons — the cdp suite's conservative shape).
import { assert, newTypedMockEventWithParams, test } from 'matchstick-as/assembly/index';
import { Address, BigInt, ethereum } from '@graphprotocol/graph-ts';
import {
  RefereeActive,
  RefereeDiscountApplied,
  RefereeFirstTrade,
  ReferralBound,
  ReferralRebateAccrued,
  ReferralRebateClaimed,
  ReferrerSplitUpdated,
  ReferrerTierChanged,
} from '../generated/ReferralRegistry/ReferralRegistry';
import { ReferralBinding, ReferralRebate } from '../generated/schema';
import {
  handleRefereeActive,
  handleRefereeDiscountApplied,
  handleRefereeFirstTrade,
  handleReferralBound,
  handleReferralRebateAccrued,
  handleReferralRebateClaimed,
  handleReferrerSplitUpdated,
  handleReferrerTierChanged,
} from '../src/referral';
import { CHAIN_ID, begin } from './helpers';

const REGISTRY = Address.fromString('0x00000000000000000000000000000000000000a9');
const REFEREE = Address.fromString('0x15d34aaf54267db7d7c367839aaf71a00a2c6a65');
const REFERRER = Address.fromString('0x70997970c51812dc3a010235711629d1188c9218');
const RECIPIENT = Address.fromString('0x3c44cdddb6a900fa2b585dd299e03d12fa4293bc');
const UASSET = Address.fromString('0x0000000000000000000000000000000000000001');
/** DAY0 — aligned boundaries like the other suites */
const DAY0 = BigInt.fromString('1704067200');
const AMOUNT = BigInt.fromString('500000000000000000');

function scoped(prefix: string, event: ethereum.Event): string {
  return (
    CHAIN_ID +
    '-' +
    prefix +
    '-' +
    event.transaction.hash.toHexString() +
    '-' +
    event.logIndex.toString()
  );
}

function accrue(logIndex: i32): ReferralRebateAccrued {
  const event = newTypedMockEventWithParams<ReferralRebateAccrued>([
    new ethereum.EventParam('referee', ethereum.Value.fromAddress(REFEREE)),
    new ethereum.EventParam('referrer', ethereum.Value.fromAddress(REFERRER)),
    new ethereum.EventParam('currency', ethereum.Value.fromAddress(UASSET)),
    new ethereum.EventParam('amount', ethereum.Value.fromUnsignedBigInt(AMOUNT)),
  ]);
  event.address = REGISTRY;
  event.block.timestamp = DAY0;
  event.logIndex = BigInt.fromI32(logIndex);
  handleReferralRebateAccrued(event);
  return event;
}

function claim(): ReferralRebateClaimed {
  const event = newTypedMockEventWithParams<ReferralRebateClaimed>([
    new ethereum.EventParam('referrer', ethereum.Value.fromAddress(REFERRER)),
    new ethereum.EventParam('currency', ethereum.Value.fromAddress(UASSET)),
    new ethereum.EventParam('recipient', ethereum.Value.fromAddress(RECIPIENT)),
    new ethereum.EventParam('amount', ethereum.Value.fromUnsignedBigInt(AMOUNT)),
  ]);
  event.address = REGISTRY;
  event.block.timestamp = DAY0;
  handleReferralRebateClaimed(event);
  return event;
}

test('an accrued rebate is attributed to the referrer and referee with no recipient', () => {
  begin();
  const event = accrue(1);
  const id = scoped('rebate-accrued', event);
  assert.fieldEquals('ReferralRebate', id, 'kind', 'accrued');
  assert.fieldEquals('ReferralRebate', id, 'referrer', REFERRER.toHexString());
  assert.fieldEquals('ReferralRebate', id, 'referee', REFEREE.toHexString());
  assert.fieldEquals('ReferralRebate', id, 'currency', UASSET.toHexString());
  assert.fieldEquals('ReferralRebate', id, 'amount', AMOUNT.toString());
  assert.fieldEquals('ReferralRebate', id, 'blockTimestamp', DAY0.toString());
  const row = ReferralRebate.load(id);
  assert.assertTrue(row != null);
  assert.assertTrue(row!.recipient === null);
});

test('a claimed rebate names the recipient that received it', () => {
  begin();
  const event = claim();
  const id = scoped('rebate-claimed', event);
  assert.fieldEquals('ReferralRebate', id, 'kind', 'claimed');
  assert.fieldEquals('ReferralRebate', id, 'referrer', REFERRER.toHexString());
  assert.fieldEquals('ReferralRebate', id, 'recipient', RECIPIENT.toHexString());
  assert.fieldEquals('ReferralRebate', id, 'amount', AMOUNT.toString());
});

test('two accruals in one transaction stay separate rows', () => {
  begin();
  accrue(1);
  accrue(2);
  assert.entityCount('ReferralRebate', 2);
});

test('binding and first trade populate a single ReferralBinding row', () => {
  begin();
  const bound = newTypedMockEventWithParams<ReferralBound>([
    new ethereum.EventParam('referee', ethereum.Value.fromAddress(REFEREE)),
    new ethereum.EventParam('referrer', ethereum.Value.fromAddress(REFERRER)),
    new ethereum.EventParam('boundAt', ethereum.Value.fromUnsignedBigInt(DAY0)),
  ]);
  bound.address = REGISTRY;
  bound.block.timestamp = DAY0;
  handleReferralBound(bound);

  const id = CHAIN_ID + '-' + REFEREE.toHexString();
  assert.fieldEquals('ReferralBinding', id, 'referrer', REFERRER.toHexString());
  assert.fieldEquals('ReferralBinding', id, 'boundAt', DAY0.toString());
  const before = ReferralBinding.load(id);
  assert.assertTrue(before != null);
  assert.assertTrue(before!.firstTradeAt === null);

  const firstAt = DAY0.plus(BigInt.fromI32(600));
  const first = newTypedMockEventWithParams<RefereeFirstTrade>([
    new ethereum.EventParam('referee', ethereum.Value.fromAddress(REFEREE)),
    new ethereum.EventParam('referrer', ethereum.Value.fromAddress(REFERRER)),
    new ethereum.EventParam('firstTradeAt', ethereum.Value.fromUnsignedBigInt(firstAt)),
  ]);
  first.address = REGISTRY;
  first.block.timestamp = firstAt;
  handleRefereeFirstTrade(first);
  assert.fieldEquals('ReferralBinding', id, 'firstTradeAt', firstAt.toString());
});

test('discount, activity, tier change, and split update events are indexed', () => {
  begin();
  const discount = newTypedMockEventWithParams<RefereeDiscountApplied>([
    new ethereum.EventParam('referee', ethereum.Value.fromAddress(REFEREE)),
    new ethereum.EventParam('referrer', ethereum.Value.fromAddress(REFERRER)),
    new ethereum.EventParam('currency', ethereum.Value.fromAddress(UASSET)),
    new ethereum.EventParam('amount', ethereum.Value.fromUnsignedBigInt(AMOUNT)),
    new ethereum.EventParam('tier', ethereum.Value.fromI32(2)),
  ]);
  discount.address = REGISTRY;
  discount.block.timestamp = DAY0;
  discount.logIndex = BigInt.fromI32(10);
  handleRefereeDiscountApplied(discount);
  assert.fieldEquals('ReferralDiscount', scoped('discount', discount), 'tier', '2');

  const active = newTypedMockEventWithParams<RefereeActive>([
    new ethereum.EventParam('referee', ethereum.Value.fromAddress(REFEREE)),
    new ethereum.EventParam('referrer', ethereum.Value.fromAddress(REFERRER)),
    new ethereum.EventParam('epoch', ethereum.Value.fromUnsignedBigInt(BigInt.fromI32(3))),
  ]);
  active.address = REGISTRY;
  active.block.timestamp = DAY0;
  handleRefereeActive(active);
  assert.fieldEquals(
    'ReferralActivity',
    CHAIN_ID + '-active-3-' + REFEREE.toHexString(),
    'epoch',
    '3',
  );

  const tier = newTypedMockEventWithParams<ReferrerTierChanged>([
    new ethereum.EventParam('referrer', ethereum.Value.fromAddress(REFERRER)),
    new ethereum.EventParam('oldTier', ethereum.Value.fromI32(1)),
    new ethereum.EventParam('newTier', ethereum.Value.fromI32(2)),
    new ethereum.EventParam('epoch', ethereum.Value.fromUnsignedBigInt(BigInt.fromI32(3))),
  ]);
  tier.address = REGISTRY;
  tier.block.timestamp = DAY0;
  tier.logIndex = BigInt.fromI32(11);
  handleReferrerTierChanged(tier);
  assert.fieldEquals('ReferralTierChange', scoped('tier', tier), 'newTier', '2');

  const split = newTypedMockEventWithParams<ReferrerSplitUpdated>([
    new ethereum.EventParam('referrer', ethereum.Value.fromAddress(REFERRER)),
    new ethereum.EventParam('oldDiscountBps', ethereum.Value.fromI32(0)),
    new ethereum.EventParam('newDiscountBps', ethereum.Value.fromI32(250)),
  ]);
  split.address = REGISTRY;
  split.block.timestamp = DAY0;
  split.logIndex = BigInt.fromI32(12);
  handleReferrerSplitUpdated(split);
  assert.fieldEquals('ReferralSplitUpdate', scoped('split', split), 'newDiscountBps', '250');
});

test('first trade without a referrer does not create a zero-address ReferralBinding', () => {
  begin();
  const firstTrade = newTypedMockEventWithParams<RefereeFirstTrade>([
    new ethereum.EventParam('referee', ethereum.Value.fromAddress(REFEREE)),
    new ethereum.EventParam('referrer', ethereum.Value.fromAddress(Address.zero())),
    new ethereum.EventParam('firstTradeAt', ethereum.Value.fromUnsignedBigInt(DAY0)),
  ]);
  firstTrade.address = REGISTRY;
  firstTrade.block.timestamp = DAY0;
  handleRefereeFirstTrade(firstTrade);

  const binding = ReferralBinding.load(CHAIN_ID + '-' + REFEREE.toHexString());
  assert.assertNull(binding);
});
