// Verse external metadata — the SetExternalInfo handler on the launcher source. Smoke-level:
// the handler updates the seeded verse's uri, description and communities in place, and an
// unknown verseId is a silent no-op (the handler returns before touching the store).
// Assertion style note: single-assert statements (AssemblyScript 0.19 crashes on compound
// boolean expressions mixing loose null comparisons — the cdp suite's conservative shape).
import { assert, newTypedMockEventWithParams, test } from 'matchstick-as/assembly/index';
import { BigInt, ethereum } from '@graphprotocol/graph-ts';
import { SetExternalInfo } from '../generated/Launcher/Launcher';
import { Verse } from '../generated/schema';
import { handleSetExternalInfo } from '../src/verse-participation';
import { CHAIN_ID, VEE_ID, VEE2_ID, begin, seedVerse } from './helpers';

const URI = 'https://memeverse.example/verse';
const DESCRIPTION = 'external verse info';
const COMMUNITIES = ['farm', 'memes'];

function setExternalInfo(verseId: BigInt): void {
  const event = newTypedMockEventWithParams<SetExternalInfo>([
    new ethereum.EventParam('verseId', ethereum.Value.fromUnsignedBigInt(verseId)),
    new ethereum.EventParam('uri', ethereum.Value.fromString(URI)),
    new ethereum.EventParam('description', ethereum.Value.fromString(DESCRIPTION)),
    new ethereum.EventParam('community', ethereum.Value.fromStringArray(COMMUNITIES)),
  ]);
  handleSetExternalInfo(event);
}

test('set-external-info updates the verse uri, description and communities in place', () => {
  begin();
  seedVerse(VEE_ID);
  setExternalInfo(VEE_ID);
  const row = Verse.load(CHAIN_ID + '-' + VEE_ID.toString());
  assert.assertTrue(row !== null);
  assert.assertTrue(row!.uri == URI);
  assert.assertTrue(row!.description == DESCRIPTION);
  assert.assertTrue(row!.communities.length == 2);
  assert.assertTrue(row!.communities[0] == 'farm');
  assert.assertTrue(row!.communities[1] == 'memes');
  assert.entityCount('Verse', 1);
});

test('set-external-info on an unknown verse is a no-op', () => {
  begin();
  setExternalInfo(VEE2_ID);
  assert.entityCount('Verse', 0);
});
