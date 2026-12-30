// The Ausdc StakingPosition family — same writeStake/writeStakeForGenesis/writeRedeem shared
// path as the Susds suite, on its own per-family handlers (the family this file pins is wired on
// its own SP contract, so its events must open the same row shapes). Smoke-level: each handler
// writes its CdpPositionEvent row (kind, owner, the amounts it carries) and the stake legs open
// the {chainId}-cdp-{sp}-{positionId} row while redeem never touches it.
// Assertion style note: single-assert statements (AssemblyScript 0.19 crashes on compound
// boolean expressions mixing loose null comparisons — the cdp suite's conservative shape).
import { assert, newTypedMockEventWithParams, test } from 'matchstick-as/assembly/index';
import { BigInt, ethereum } from '@graphprotocol/graph-ts';
import {
  Redeem as RedeemAusdc,
  Stake as StakeAusdc,
  StakeForGenesis as StakeForGenesisAusdc,
} from '../generated/StakingPositionAusdc/StakingPositionAusdc';
import { CdpPosition, CdpPositionEvent } from '../generated/schema';
import {
  handleCdpRedeemAusdc,
  handleCdpStakeAusdc,
  handleCdpStakeForGenesisAusdc,
} from '../src/outstake';
import { CHAIN_ID, begin } from './helpers';
import {
  AMOUNT_IN_SY,
  AMOUNT_TOKEN_OUT,
  DAY0,
  INTEREST_PAID,
  MINTED,
  OWNER,
  POSITION_ID,
  PRINCIPAL_BURNED,
  RECEIVER,
  SP,
  SY_REDEEMED,
  TOKEN_OUT,
  VERSE_ID,
  assertGenesisLegs,
  assertRedeemLegs,
  assertStakeLegs,
  eventId,
  genesisParams,
  redeemParams,
  stakeParams,
} from './cdp-family-fixtures';

/** DAY1 — one day after DAY0 */
const DAY1 = BigInt.fromString('1704153600');

function stakeAusdc(at: BigInt): ethereum.Event {
  const event = newTypedMockEventWithParams<StakeAusdc>(stakeParams());
  event.address = SP;
  event.block.timestamp = at;
  handleCdpStakeAusdc(event);
  return event;
}

function stakeForGenesisAusdc(at: BigInt): ethereum.Event {
  const event = newTypedMockEventWithParams<StakeForGenesisAusdc>(genesisParams());
  event.address = SP;
  event.block.timestamp = at;
  handleCdpStakeForGenesisAusdc(event);
  return event;
}

function redeemAusdc(at: BigInt): ethereum.Event {
  const event = newTypedMockEventWithParams<RedeemAusdc>(redeemParams());
  event.address = SP;
  event.block.timestamp = at;
  handleCdpRedeemAusdc(event);
  return event;
}

function positionRowId(): string {
  return CHAIN_ID + '-cdp-' + SP.toHexString() + '-' + POSITION_ID.toString();
}

test('stake opens the position row and records the stake event', () => {
  begin();
  const event = stakeAusdc(DAY0);
  const row = CdpPositionEvent.load(eventId('stake', event));
  assert.assertTrue(row !== null);
  assertStakeLegs(event);
  assert.fieldEquals('CdpPositionEvent', eventId('stake', event), 'chainId', CHAIN_ID);
  const position = CdpPosition.load(positionRowId());
  assert.assertTrue(position !== null);
  assert.assertTrue(position!.owner.equals(OWNER));
  assert.assertTrue(position!.sp.equals(SP));
  assert.assertTrue(position!.openedAt.equals(DAY0));
  assert.entityCount('CdpPosition', 1);
});

test('stake-for-genesis records the verse binding on the event row', () => {
  begin();
  const event = stakeForGenesisAusdc(DAY0);
  assertGenesisLegs(event);
  const position = CdpPosition.load(positionRowId());
  assert.assertTrue(position !== null);
});

// The redeem leg mirrors the Susds suite's partial-redeem pin: the event row carries the redeem
// amounts, the position row survives untouched for the owner-scoped verify query.
test('redeem records the legs and leaves the position row in place', () => {
  begin();
  stakeAusdc(DAY0);
  const event = redeemAusdc(DAY1);
  assertRedeemLegs(event);
  assert.fieldEquals(
    'CdpPositionEvent',
    eventId('redeem', event),
    'interestPaid',
    INTEREST_PAID.toString(),
  );
  assert.entityCount('CdpPositionEvent', 2);
  const position = CdpPosition.load(positionRowId());
  assert.assertTrue(position !== null);
  assert.assertTrue(position!.openedAt.equals(DAY0));
  assert.entityCount('CdpPosition', 1);
});
