// USR vault deposits/withdrawals — the writeUsrVault path the six per-family handlers share.
// Smoke-level: each leg opens one immutable UsrVaultActivity row keyed by its event, carrying
// the kind, the vault address, the owner and both amounts under the numeric chainId. The
// withdraw mock carries a distinct sender/receiver/owner triple so an owner/receiver slot swap
// between same-typed Address params cannot pass.
// Assertion style note: single-assert statements (AssemblyScript 0.19 crashes on compound
// boolean expressions mixing loose null comparisons — the cdp suite's conservative shape).
import { assert, test } from 'matchstick-as/assembly/index';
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
import { CHAIN_ID, begin, fireTypedEvent, scopedTestId } from './helpers';

const VAULT_UETH = Address.fromString('0x0000000000000000000000000000000000000051');
const VAULT_UUSD = Address.fromString('0x0000000000000000000000000000000000000052');
const VAULT_UBNB = Address.fromString('0x0000000000000000000000000000000000000053');
const SENDER = Address.fromString('0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266');
const RECEIVER = Address.fromString('0x3c44cdddb6a900fa2b585dd299e03d12fa4293bc');
const OWNER = Address.fromString('0x70997970c51812dc3a010235711629d1188c9218');
/** DAY0 — aligned boundaries like the other suites */
const DAY0 = BigInt.fromString('1704067200');
// distinct values so an assets/shares slot swap between same-typed BigInts cannot pass
const ASSETS = BigInt.fromString('1000000000000000000');
const SHARES = BigInt.fromString('970000000000000000');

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

test('a deposit records the owner, the assets and the shares', () => {
  begin();
  const event = fireTypedEvent<UsrDepositUeth>(
    depositParams(),
    VAULT_UETH,
    DAY0,
    1,
    handleUsrDepositUeth,
  );
  const id = scopedTestId('usr-deposit', event);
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
  const event = fireTypedEvent<UsrWithdrawUeth>(
    withdrawParams(),
    VAULT_UETH,
    DAY0,
    1,
    handleUsrWithdrawUeth,
  );
  const id = scopedTestId('usr-withdraw', event);
  assert.fieldEquals('UsrVaultActivity', id, 'kind', 'withdraw');
  assert.fieldEquals('UsrVaultActivity', id, 'vault', VAULT_UETH.toHexString());
  assert.fieldEquals('UsrVaultActivity', id, 'owner', OWNER.toHexString());
  assert.fieldEquals('UsrVaultActivity', id, 'assets', ASSETS.toString());
  assert.fieldEquals('UsrVaultActivity', id, 'shares', SHARES.toString());
  assert.entityCount('UsrVaultActivity', 1);
});

test('the three family sources write their own deposit rows', () => {
  begin();
  const ueth = fireTypedEvent<UsrDepositUeth>(
    depositParams(),
    VAULT_UETH,
    DAY0,
    1,
    handleUsrDepositUeth,
  );
  const uusd = fireTypedEvent<UsrDepositUusd>(
    depositParams(),
    VAULT_UUSD,
    DAY0,
    2,
    handleUsrDepositUusd,
  );
  const ubnb = fireTypedEvent<UsrDepositUbnb>(
    depositParams(),
    VAULT_UBNB,
    DAY0,
    3,
    handleUsrDepositUbnb,
  );
  assert.entityCount('UsrVaultActivity', 3);
  assert.fieldEquals(
    'UsrVaultActivity',
    scopedTestId('usr-deposit', ueth),
    'vault',
    VAULT_UETH.toHexString(),
  );
  assert.fieldEquals(
    'UsrVaultActivity',
    scopedTestId('usr-deposit', uusd),
    'vault',
    VAULT_UUSD.toHexString(),
  );
  assert.fieldEquals(
    'UsrVaultActivity',
    scopedTestId('usr-deposit', ubnb),
    'vault',
    VAULT_UBNB.toHexString(),
  );
  // family rows carry the same legs as the Ueth row so a per-handler argument swap cannot hide
  assert.fieldEquals(
    'UsrVaultActivity',
    scopedTestId('usr-deposit', uusd),
    'owner',
    OWNER.toHexString(),
  );
  assert.fieldEquals(
    'UsrVaultActivity',
    scopedTestId('usr-deposit', uusd),
    'assets',
    ASSETS.toString(),
  );
  assert.fieldEquals(
    'UsrVaultActivity',
    scopedTestId('usr-deposit', uusd),
    'shares',
    SHARES.toString(),
  );
  assert.fieldEquals(
    'UsrVaultActivity',
    scopedTestId('usr-deposit', ubnb),
    'owner',
    OWNER.toHexString(),
  );
  assert.fieldEquals(
    'UsrVaultActivity',
    scopedTestId('usr-deposit', ubnb),
    'assets',
    ASSETS.toString(),
  );
  assert.fieldEquals(
    'UsrVaultActivity',
    scopedTestId('usr-deposit', ubnb),
    'shares',
    SHARES.toString(),
  );
});

test('the three family sources write their own withdraw rows', () => {
  begin();
  const ueth = fireTypedEvent<UsrWithdrawUeth>(
    withdrawParams(),
    VAULT_UETH,
    DAY0,
    1,
    handleUsrWithdrawUeth,
  );
  const uusd = fireTypedEvent<UsrWithdrawUusd>(
    withdrawParams(),
    VAULT_UUSD,
    DAY0,
    2,
    handleUsrWithdrawUusd,
  );
  const ubnb = fireTypedEvent<UsrWithdrawUbnb>(
    withdrawParams(),
    VAULT_UBNB,
    DAY0,
    3,
    handleUsrWithdrawUbnb,
  );
  assert.entityCount('UsrVaultActivity', 3);
  assert.fieldEquals('UsrVaultActivity', scopedTestId('usr-withdraw', ueth), 'kind', 'withdraw');
  assert.fieldEquals('UsrVaultActivity', scopedTestId('usr-withdraw', uusd), 'kind', 'withdraw');
  assert.fieldEquals('UsrVaultActivity', scopedTestId('usr-withdraw', ubnb), 'kind', 'withdraw');
  // the withdraw owner must come off the owner leg, never the receiver leg, on every family
  assert.fieldEquals(
    'UsrVaultActivity',
    scopedTestId('usr-withdraw', uusd),
    'owner',
    OWNER.toHexString(),
  );
  assert.fieldEquals(
    'UsrVaultActivity',
    scopedTestId('usr-withdraw', uusd),
    'assets',
    ASSETS.toString(),
  );
  assert.fieldEquals(
    'UsrVaultActivity',
    scopedTestId('usr-withdraw', uusd),
    'shares',
    SHARES.toString(),
  );
  assert.fieldEquals(
    'UsrVaultActivity',
    scopedTestId('usr-withdraw', ubnb),
    'owner',
    OWNER.toHexString(),
  );
  assert.fieldEquals(
    'UsrVaultActivity',
    scopedTestId('usr-withdraw', ubnb),
    'assets',
    ASSETS.toString(),
  );
  assert.fieldEquals(
    'UsrVaultActivity',
    scopedTestId('usr-withdraw', ubnb),
    'shares',
    SHARES.toString(),
  );
});
