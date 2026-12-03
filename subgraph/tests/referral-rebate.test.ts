// Referral rebate history from the hook: the referral page reads referralRebates by referrer
// (kind, currency, amount, timestamp). An accrual attributes the rebate to the referrer alone; a
// claim names the recipient that actually received it.
// Assertion style note: single-assert statements (AssemblyScript 0.19 crashes on compound
// boolean expressions mixing loose null comparisons — the cdp suite's conservative shape).
import { assert, newTypedMockEventWithParams, test } from 'matchstick-as/assembly/index';
import { Address, BigInt, ethereum } from '@graphprotocol/graph-ts';
import { ReferralRebateAccrued, ReferralRebateClaimed } from '../generated/Hook/Hook';
import { ReferralRebate } from '../generated/schema';
import { handleReferralRebateAccrued, handleReferralRebateClaimed } from '../src/swap';
import { CHAIN_ID, begin } from './helpers';

const HOOK = Address.fromString('0x00000000000000000000000000000000000000a3');
const REFERRER = Address.fromString('0x70997970c51812dc3a010235711629d1188c9218');
const RECIPIENT = Address.fromString('0x3c44cdddb6a900fa2b585dd299e03d12fa4293bc');
const UASSET = Address.fromString('0x0000000000000000000000000000000000000001');
/** 2024-01-01T00:00:00Z — aligned boundaries like the other suites */
const DAY0 = BigInt.fromString('1704067200');
const AMOUNT = BigInt.fromString('500000000000000000');

/** {chainId}-rebate-{kind}-{txHash}-{logIndex}: the rebate row id. */
function rebateId(kind: string, event: ethereum.Event): string {
  return (
    CHAIN_ID +
    '-rebate-' +
    kind +
    '-' +
    event.transaction.hash.toHexString() +
    '-' +
    event.logIndex.toString()
  );
}

function accrue(logIndex: i32): ReferralRebateAccrued {
  const event = newTypedMockEventWithParams<ReferralRebateAccrued>([
    new ethereum.EventParam('referrer', ethereum.Value.fromAddress(REFERRER)),
    new ethereum.EventParam('currency', ethereum.Value.fromAddress(UASSET)),
    new ethereum.EventParam('amount', ethereum.Value.fromUnsignedBigInt(AMOUNT)),
  ]);
  event.address = HOOK;
  event.block.timestamp = DAY0;
  event.logIndex = BigInt.fromI32(logIndex);
  handleReferralRebateAccrued(event);
  return event;
}

function claim(): ReferralRebateClaimed {
  const event = newTypedMockEventWithParams<ReferralRebateClaimed>([
    new ethereum.EventParam('referrer', ethereum.Value.fromAddress(REFERRER)),
    new ethereum.EventParam('recipient', ethereum.Value.fromAddress(RECIPIENT)),
    new ethereum.EventParam('currency', ethereum.Value.fromAddress(UASSET)),
    new ethereum.EventParam('amount', ethereum.Value.fromUnsignedBigInt(AMOUNT)),
  ]);
  event.address = HOOK;
  event.block.timestamp = DAY0;
  handleReferralRebateClaimed(event);
  return event;
}

test('an accrued rebate is attributed to the referrer with no recipient', () => {
  begin();
  const event = accrue(1);
  const id = rebateId('accrued', event);
  assert.fieldEquals('ReferralRebate', id, 'kind', 'accrued');
  assert.fieldEquals('ReferralRebate', id, 'referrer', REFERRER.toHexString());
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
  const id = rebateId('claimed', event);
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
