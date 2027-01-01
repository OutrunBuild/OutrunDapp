// Active-delegate aggregate (DAO overview "Delegates" chip): delegatee addresses with nonzero
// delegated vault shares, self-delegation included. Transfer moves share weight through the
// delegator's current delegatee; DelegateChanged moves the delegator's full balance between
// delegatees; zero balances never count as active.
import { assert, test } from 'matchstick-as/assembly/index';
import { Address, BigInt, Bytes } from '@graphprotocol/graph-ts';
import {
  DAY0,
  HOUR,
  VEE_ID,
  VAULT,
  begin,
  delegateChangedEvent,
  deployVault,
  seedVerse,
  transferEvent,
  vaultIdOf,
} from './helpers';

const ALICE = Address.fromBytes(Bytes.fromHexString('0x00000000000000000000000000000000000000a1'));
const BOB = Address.fromBytes(Bytes.fromHexString('0x00000000000000000000000000000000000000b2'));
const CAROL = Address.fromBytes(Bytes.fromHexString('0x00000000000000000000000000000000000000c3'));
const DAVE = Address.fromBytes(Bytes.fromHexString('0x00000000000000000000000000000000000000d4'));

const statsId = vaultIdOf(VAULT) + '-vote-stats';
const delegationId = (account: Address): string => vaultIdOf(VAULT) + '-' + account.toHexString();
const weightId = (delegatee: Address): string =>
  vaultIdOf(VAULT) + '-' + delegatee.toHexString();

function seed(): void {
  begin();
  seedVerse(VEE_ID);
  deployVault(VEE_ID, VAULT, DAY0);
}

test('deploy seeds a zero active-delegate aggregate row', () => {
  seed();
  assert.fieldEquals('VaultVoteStats', statsId, 'activeDelegateCount', '0');
  assert.entityCount('VaultDelegation', 0);
  assert.entityCount('VaultDelegateWeight', 0);
});

test('mint then delegate activates one delegate; a second delegator to the same delegatee does not double-count', () => {
  seed();
  const t = DAY0.plus(HOUR);
  transferEvent(VAULT, Address.zero(), ALICE, BigInt.fromI32(100), t);
  delegateChangedEvent(VAULT, ALICE, Address.zero(), BOB, t);
  assert.fieldEquals('VaultDelegation', delegationId(ALICE), 'shares', '100');
  assert.fieldEquals('VaultDelegation', delegationId(ALICE), 'delegatee', BOB.toHexString());
  assert.fieldEquals('VaultDelegateWeight', weightId(BOB), 'shares', '100');
  assert.fieldEquals('VaultVoteStats', statsId, 'activeDelegateCount', '1');

  transferEvent(VAULT, Address.zero(), CAROL, BigInt.fromI32(50), t);
  delegateChangedEvent(VAULT, CAROL, Address.zero(), BOB, t);
  assert.fieldEquals('VaultDelegateWeight', weightId(BOB), 'shares', '150');
  assert.fieldEquals('VaultVoteStats', statsId, 'activeDelegateCount', '1');
});

test('burning or transferring out the full balance drops the delegatee to inactive', () => {
  seed();
  const t = DAY0.plus(HOUR);
  transferEvent(VAULT, Address.zero(), ALICE, BigInt.fromI32(100), t);
  delegateChangedEvent(VAULT, ALICE, Address.zero(), BOB, t);
  transferEvent(VAULT, Address.zero(), CAROL, BigInt.fromI32(50), t);
  delegateChangedEvent(VAULT, CAROL, Address.zero(), DAVE, t);
  assert.fieldEquals('VaultVoteStats', statsId, 'activeDelegateCount', '2');

  // Partial burn keeps both delegates active; full burn drops only unless weight hits zero.
  transferEvent(VAULT, ALICE, Address.zero(), BigInt.fromI32(40), t);
  assert.fieldEquals('VaultDelegateWeight', weightId(BOB), 'shares', '60');
  assert.fieldEquals('VaultVoteStats', statsId, 'activeDelegateCount', '2');
  transferEvent(VAULT, ALICE, Address.zero(), BigInt.fromI32(60), t);
  transferEvent(VAULT, CAROL, Address.zero(), BigInt.fromI32(50), t);
  assert.fieldEquals('VaultDelegateWeight', weightId(BOB), 'shares', '0');
  assert.fieldEquals('VaultDelegateWeight', weightId(DAVE), 'shares', '0');
  assert.fieldEquals('VaultVoteStats', statsId, 'activeDelegateCount', '0');
});

test('redelegation moves the delegator full balance between delegatees and self-delegation counts', () => {
  seed();
  const t = DAY0.plus(HOUR);
  transferEvent(VAULT, Address.zero(), ALICE, BigInt.fromI32(80), t);
  delegateChangedEvent(VAULT, ALICE, Address.zero(), ALICE, t);
  assert.fieldEquals('VaultDelegateWeight', weightId(ALICE), 'shares', '80');
  assert.fieldEquals('VaultVoteStats', statsId, 'activeDelegateCount', '1');

  delegateChangedEvent(VAULT, ALICE, ALICE, BOB, t);
  assert.fieldEquals('VaultDelegateWeight', weightId(ALICE), 'shares', '0');
  assert.fieldEquals('VaultDelegateWeight', weightId(BOB), 'shares', '80');
  assert.fieldEquals('VaultVoteStats', statsId, 'activeDelegateCount', '1');

  // Undelegating to the zero address drops the only active delegate.
  delegateChangedEvent(VAULT, ALICE, BOB, Address.zero(), t);
  assert.fieldEquals('VaultDelegateWeight', weightId(BOB), 'shares', '0');
  assert.fieldEquals('VaultVoteStats', statsId, 'activeDelegateCount', '0');
});

test('share transfers between holders update both delegates; delegate-before-mint activates on mint', () => {
  seed();
  const t = DAY0.plus(HOUR);
  delegateChangedEvent(VAULT, ALICE, Address.zero(), BOB, t);
  transferEvent(VAULT, Address.zero(), ALICE, BigInt.fromI32(100), t);
  assert.fieldEquals('VaultDelegateWeight', weightId(BOB), 'shares', '100');
  assert.fieldEquals('VaultVoteStats', statsId, 'activeDelegateCount', '1');

  // CAROL has no delegate: receiving shares adds no weight until she delegates.
  transferEvent(VAULT, ALICE, CAROL, BigInt.fromI32(100), t);
  assert.fieldEquals('VaultDelegation', delegationId(CAROL), 'shares', '100');
  assert.fieldEquals('VaultDelegation', delegationId(CAROL), 'delegatee', Address.zero().toHexString());
  assert.fieldEquals('VaultDelegateWeight', weightId(BOB), 'shares', '0');
  assert.fieldEquals('VaultVoteStats', statsId, 'activeDelegateCount', '0');
  delegateChangedEvent(VAULT, CAROL, Address.zero(), DAVE, t);
  assert.fieldEquals('VaultDelegateWeight', weightId(DAVE), 'shares', '100');
  assert.fieldEquals('VaultVoteStats', statsId, 'activeDelegateCount', '1');
});
