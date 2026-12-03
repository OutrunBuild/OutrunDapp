// GenesisCredit merkle-claim mapping (hub-only sources). Smoke-level: a claim row is keyed by its
// event, carries the numeric chainId and credits the claiming user with the amount; the three
// credit contracts keep separate rows through the stored contract address.
import { assert, newTypedMockEventWithParams, test } from 'matchstick-as/assembly/index';
import { Address, BigInt, ethereum } from '@graphprotocol/graph-ts';
import { Claimed as CreditClaimedUeth } from '../generated/GenesisCreditUeth/GenesisCreditUeth';
import { Claimed as CreditClaimedUusd } from '../generated/GenesisCreditUusd/GenesisCreditUusd';
import {
  handleGenesisCreditClaimedUeth,
  handleGenesisCreditClaimedUusd,
} from '../src/genesis-credit';
import { CHAIN_ID, begin } from './helpers';

const CREDIT_UETH = Address.fromString('0x00000000000000000000000000000000000000e1');
const CREDIT_UUSD = Address.fromString('0x00000000000000000000000000000000000000e2');
const USER = Address.fromString('0x70997970c51812dc3a010235711629d1188c9218');
/** 2024-01-01T00:00:00Z — aligned boundaries like the other suites */
const DAY0 = BigInt.fromString('1704067200');
const AMOUNT = BigInt.fromString('2500000000000000000');

/** {chainId}-credit-claim-{txHash}-{logIndex}: the claim row id. */
function claimId(event: ethereum.Event): string {
  return (
    CHAIN_ID +
    '-credit-claim-' +
    event.transaction.hash.toHexString() +
    '-' +
    event.logIndex.toString()
  );
}

test('a genesis-credit claim records the credit contract, the user and the amount', () => {
  begin();
  const event = newTypedMockEventWithParams<CreditClaimedUeth>([
    new ethereum.EventParam('user', ethereum.Value.fromAddress(USER)),
    new ethereum.EventParam('amount', ethereum.Value.fromUnsignedBigInt(AMOUNT)),
  ]);
  event.address = CREDIT_UETH;
  event.block.timestamp = DAY0;
  handleGenesisCreditClaimedUeth(event);
  const id = claimId(event);
  assert.fieldEquals('GenesisCreditClaim', id, 'chainId', CHAIN_ID);
  assert.fieldEquals('GenesisCreditClaim', id, 'credit', CREDIT_UETH.toHexString());
  assert.fieldEquals('GenesisCreditClaim', id, 'user', USER.toHexString());
  assert.fieldEquals('GenesisCreditClaim', id, 'amount', AMOUNT.toString());
  assert.fieldEquals('GenesisCreditClaim', id, 'blockTimestamp', DAY0.toString());
  assert.entityCount('GenesisCreditClaim', 1);
});

test('each credit contract writes its own row for the same user', () => {
  begin();
  const ueth = newTypedMockEventWithParams<CreditClaimedUeth>([
    new ethereum.EventParam('user', ethereum.Value.fromAddress(USER)),
    new ethereum.EventParam('amount', ethereum.Value.fromUnsignedBigInt(AMOUNT)),
  ]);
  ueth.address = CREDIT_UETH;
  ueth.block.timestamp = DAY0;
  handleGenesisCreditClaimedUeth(ueth);
  const uusd = newTypedMockEventWithParams<CreditClaimedUusd>([
    new ethereum.EventParam('user', ethereum.Value.fromAddress(USER)),
    new ethereum.EventParam('amount', ethereum.Value.fromUnsignedBigInt(AMOUNT)),
  ]);
  uusd.address = CREDIT_UUSD;
  uusd.block.timestamp = DAY0;
  // the mock default logIndex is 1, so the second claim must move off it to keep its own id
  uusd.logIndex = BigInt.fromI32(2);
  handleGenesisCreditClaimedUusd(uusd);
  assert.entityCount('GenesisCreditClaim', 2);
  assert.fieldEquals('GenesisCreditClaim', claimId(uusd), 'credit', CREDIT_UUSD.toHexString());
});
