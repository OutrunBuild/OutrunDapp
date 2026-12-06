// USR vault deposits/withdrawals — the writeUsrVault path the six per-family handlers share.
// Smoke-level: each leg opens one immutable UsrVaultActivity row keyed by its event, carrying
// the kind, the vault address, the owner and both amounts under the numeric chainId. The
// withdraw mock carries a distinct sender/receiver/owner triple so an owner/receiver slot swap
// between same-typed Address params cannot pass.
// Assertion style note: single-assert statements (AssemblyScript 0.19 crashes on compound
// boolean expressions mixing loose null comparisons — the cdp suite's conservative shape).
import { assert, newTypedMockEventWithParams, test } from 'matchstick-as/assembly/index';
import { Address, BigInt, ethereum } from '@graphprotocol/graph-ts';
import {
  Deposit as UsrDepositUeth,
  Withdraw as UsrWithdrawUeth,
} from '../generated/UsrVaultUeth/UsrVaultUeth';
import {
  Deposit as UsrDepositUusd,
  Withdraw as UsrWithdrawUusd,
} from '../generated/UsrVaultUusd/UsrVaultUusd';
import {
  Deposit as UsrDepositUbnb,
  Withdraw as UsrWithdrawUbnb,
} from '../generated/UsrVaultUbnb/UsrVaultUbnb';
import {
  handleUsrDepositUbnb,
  handleUsrDepositUeth,
  handleUsrDepositUusd,
  handleUsrWithdrawUbnb,
  handleUsrWithdrawUeth,
  handleUsrWithdrawUusd,
} from '../src/outstake';
import { CHAIN_ID, begin } from './helpers';

const VAULT_UETH = Address.fromString('0x0000000000000000000000000000000000000051');
const VAULT_UUSD = Address.fromString('0x0000000000000000000000000000000000000052');
const VAULT_UBNB = Address.fromString('0x0000000000000000000000000000000000000053');
const SENDER = Address.fromString('0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266');
const RECEIVER = Address.fromString('0x3c44cdddb6a900fa2b585dd299e03d12fa4293bc');
const OWNER = Address.fromString('0x70997970c51812dc3a010235711629d1188c9218');
/** 2024-01-01T00:00:00Z — aligned boundaries like the other suites */
const DAY0 = BigInt.fromString('1704067200');
// distinct values so an assets/shares slot swap between same-typed BigInts cannot pass
const ASSETS = BigInt.fromString('1000000000000000000');
const SHARES = BigInt.fromString('970000000000000000');

/** {chainId}-usr-{kind}-{txHash}-{logIndex}: the activity row id. */
function rowId(kind: string, event: ethereum.Event): string {
  return (
    CHAIN_ID +
    '-usr-' +
    kind +
    '-' +
    event.transaction.hash.toHexString() +
    '-' +
    event.logIndex.toString()
  );
}

function depositParams(): ethereum.EventParam[] {
  return [
    new ethereum.EventParam('sender', ethereum.Value.fromAddress(SENDER)),
    new ethereum.EventParam('owner', ethereum.Value.fromAddress(OWNER)),
    new ethereum.EventParam('assets', ethereum.Value.fromUnsignedBigInt(ASSETS)),
    new ethereum.EventParam('shares', ethereum.Value.fromUnsignedBigInt(SHARES)),
  ];
}

function withdrawParams(): ethereum.EventParam[] {
  return [
    new ethereum.EventParam('sender', ethereum.Value.fromAddress(SENDER)),
    new ethereum.EventParam('receiver', ethereum.Value.fromAddress(RECEIVER)),
    new ethereum.EventParam('owner', ethereum.Value.fromAddress(OWNER)),
    new ethereum.EventParam('assets', ethereum.Value.fromUnsignedBigInt(ASSETS)),
    new ethereum.EventParam('shares', ethereum.Value.fromUnsignedBigInt(SHARES)),
  ];
}

function depositUeth(logIndex: i32): UsrDepositUeth {
  const event = newTypedMockEventWithParams<UsrDepositUeth>(depositParams());
  event.address = VAULT_UETH;
  event.block.timestamp = DAY0;
  event.logIndex = BigInt.fromI32(logIndex);
  handleUsrDepositUeth(event);
  return event;
}

function withdrawUeth(logIndex: i32): UsrWithdrawUeth {
  const event = newTypedMockEventWithParams<UsrWithdrawUeth>(withdrawParams());
  event.address = VAULT_UETH;
  event.block.timestamp = DAY0;
  event.logIndex = BigInt.fromI32(logIndex);
  handleUsrWithdrawUeth(event);
  return event;
}

function depositUusd(logIndex: i32): UsrDepositUusd {
  const event = newTypedMockEventWithParams<UsrDepositUusd>(depositParams());
  event.address = VAULT_UUSD;
  event.block.timestamp = DAY0;
  event.logIndex = BigInt.fromI32(logIndex);
  handleUsrDepositUusd(event);
  return event;
}

function withdrawUusd(logIndex: i32): UsrWithdrawUusd {
  const event = newTypedMockEventWithParams<UsrWithdrawUusd>(withdrawParams());
  event.address = VAULT_UUSD;
  event.block.timestamp = DAY0;
  event.logIndex = BigInt.fromI32(logIndex);
  handleUsrWithdrawUusd(event);
  return event;
}

function depositUbnb(logIndex: i32): UsrDepositUbnb {
  const event = newTypedMockEventWithParams<UsrDepositUbnb>(depositParams());
  event.address = VAULT_UBNB;
  event.block.timestamp = DAY0;
  event.logIndex = BigInt.fromI32(logIndex);
  handleUsrDepositUbnb(event);
  return event;
}

function withdrawUbnb(logIndex: i32): UsrWithdrawUbnb {
  const event = newTypedMockEventWithParams<UsrWithdrawUbnb>(withdrawParams());
  event.address = VAULT_UBNB;
  event.block.timestamp = DAY0;
  event.logIndex = BigInt.fromI32(logIndex);
  handleUsrWithdrawUbnb(event);
  return event;
}

test('a deposit records the owner, the assets and the shares', () => {
  begin();
  const event = depositUeth(1);
  const id = rowId('deposit', event);
  assert.fieldEquals('UsrVaultActivity', id, 'kind', 'deposit');
  assert.fieldEquals('UsrVaultActivity', id, 'vault', VAULT_UETH.toHexString());
  assert.fieldEquals('UsrVaultActivity', id, 'owner', OWNER.toHexString());
  assert.fieldEquals('UsrVaultActivity', id, 'assets', ASSETS.toString());
  assert.fieldEquals('UsrVaultActivity', id, 'shares', SHARES.toString());
  assert.fieldEquals('UsrVaultActivity', id, 'chainId', CHAIN_ID);
  assert.fieldEquals('UsrVaultActivity', id, 'blockTimestamp', DAY0.toString());
  assert.entityCount('UsrVaultActivity', 1);
});

test('a withdraw keeps the owner off the receiver leg', () => {
  begin();
  const event = withdrawUeth(1);
  const id = rowId('withdraw', event);
  assert.fieldEquals('UsrVaultActivity', id, 'kind', 'withdraw');
  assert.fieldEquals('UsrVaultActivity', id, 'vault', VAULT_UETH.toHexString());
  assert.fieldEquals('UsrVaultActivity', id, 'owner', OWNER.toHexString());
  assert.fieldEquals('UsrVaultActivity', id, 'assets', ASSETS.toString());
  assert.fieldEquals('UsrVaultActivity', id, 'shares', SHARES.toString());
  assert.entityCount('UsrVaultActivity', 1);
});

test('the three family sources write their own deposit rows', () => {
  begin();
  const ueth = depositUeth(1);
  const uusd = depositUusd(2);
  const ubnb = depositUbnb(3);
  assert.entityCount('UsrVaultActivity', 3);
  assert.fieldEquals('UsrVaultActivity', rowId('deposit', ueth), 'vault', VAULT_UETH.toHexString());
  assert.fieldEquals('UsrVaultActivity', rowId('deposit', uusd), 'vault', VAULT_UUSD.toHexString());
  assert.fieldEquals('UsrVaultActivity', rowId('deposit', ubnb), 'vault', VAULT_UBNB.toHexString());
  // family rows carry the same legs as the Ueth row so a per-handler argument swap cannot hide
  assert.fieldEquals('UsrVaultActivity', rowId('deposit', uusd), 'owner', OWNER.toHexString());
  assert.fieldEquals('UsrVaultActivity', rowId('deposit', uusd), 'assets', ASSETS.toString());
  assert.fieldEquals('UsrVaultActivity', rowId('deposit', uusd), 'shares', SHARES.toString());
  assert.fieldEquals('UsrVaultActivity', rowId('deposit', ubnb), 'owner', OWNER.toHexString());
  assert.fieldEquals('UsrVaultActivity', rowId('deposit', ubnb), 'assets', ASSETS.toString());
  assert.fieldEquals('UsrVaultActivity', rowId('deposit', ubnb), 'shares', SHARES.toString());
});

test('the three family sources write their own withdraw rows', () => {
  begin();
  const ueth = withdrawUeth(1);
  const uusd = withdrawUusd(2);
  const ubnb = withdrawUbnb(3);
  assert.entityCount('UsrVaultActivity', 3);
  assert.fieldEquals('UsrVaultActivity', rowId('withdraw', ueth), 'kind', 'withdraw');
  assert.fieldEquals('UsrVaultActivity', rowId('withdraw', uusd), 'kind', 'withdraw');
  assert.fieldEquals('UsrVaultActivity', rowId('withdraw', ubnb), 'kind', 'withdraw');
  // the withdraw owner must come off the owner leg, never the receiver leg, on every family
  assert.fieldEquals('UsrVaultActivity', rowId('withdraw', uusd), 'owner', OWNER.toHexString());
  assert.fieldEquals('UsrVaultActivity', rowId('withdraw', uusd), 'assets', ASSETS.toString());
  assert.fieldEquals('UsrVaultActivity', rowId('withdraw', uusd), 'shares', SHARES.toString());
  assert.fieldEquals('UsrVaultActivity', rowId('withdraw', ubnb), 'owner', OWNER.toHexString());
  assert.fieldEquals('UsrVaultActivity', rowId('withdraw', ubnb), 'assets', ASSETS.toString());
  assert.fieldEquals('UsrVaultActivity', rowId('withdraw', ubnb), 'shares', SHARES.toString());
});
