// The Ubnb genesis-credit contract — the same writeCreditClaim path the Ueth/Uusd suite pins.
// Smoke-level: a claim row is keyed by its event, credits the claiming user with the amount and
// keeps its own row through the stored contract address.
// Assertion style note: single-assert statements (AssemblyScript 0.19 crashes on compound
// boolean expressions mixing loose null comparisons — the cdp suite's conservative shape).
import { assert, newTypedMockEventWithParams, test } from 'matchstick-as/assembly/index';
import { Address, BigInt, ethereum } from '@graphprotocol/graph-ts';
import { Claimed as CreditClaimedUbnb } from '../generated/GenesisCreditUbnb/GenesisCreditUbnb';
import { handleGenesisCreditClaimedUbnb } from '../src/genesis-credit';
import { CHAIN_ID, begin } from './helpers';

const CREDIT_UBNB = Address.fromString('0x00000000000000000000000000000000000000e3');
const USER = Address.fromString('0x70997970c51812dc3a010235711629d1188c9218');
/** 2024-01-01T00:00:00Z — aligned boundaries like the other suites */
const DAY0 = BigInt.fromString('1704067200');
const AMOUNT = BigInt.fromString('2500000000000000000');

test('the ubnb credit contract records the claim with the user and the amount', () => {
  begin();
  const event = newTypedMockEventWithParams<CreditClaimedUbnb>([
    new ethereum.EventParam('user', ethereum.Value.fromAddress(USER)),
    new ethereum.EventParam('amount', ethereum.Value.fromUnsignedBigInt(AMOUNT)),
  ]);
  event.address = CREDIT_UBNB;
  event.block.timestamp = DAY0;
  handleGenesisCreditClaimedUbnb(event);
  const id =
    CHAIN_ID +
    '-credit-claim-' +
    event.transaction.hash.toHexString() +
    '-' +
    event.logIndex.toString();
  assert.fieldEquals('GenesisCreditClaim', id, 'chainId', CHAIN_ID);
  assert.fieldEquals('GenesisCreditClaim', id, 'credit', CREDIT_UBNB.toHexString());
  assert.fieldEquals('GenesisCreditClaim', id, 'user', USER.toHexString());
  assert.fieldEquals('GenesisCreditClaim', id, 'amount', AMOUNT.toString());
  assert.fieldEquals('GenesisCreditClaim', id, 'blockTimestamp', DAY0.toString());
  assert.entityCount('GenesisCreditClaim', 1);
});
