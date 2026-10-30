// The portfolio page's all-zones-empty gate aggregates two publish sources (participations
// scan + ledger probe). The store's state is process-wide by design (values persist across
// zone unmounts), so every test gets a fresh module via vi.resetModules + dynamic import.
import { beforeEach, describe, expect, it, vi } from 'vitest';

type PresenceStore = typeof import('../../components/global/live-presence');

let store: PresenceStore;

beforeEach(async () => {
  vi.resetModules();
  store = await import('../../components/global/live-presence');
});

describe('live zone presence aggregate', () => {
  it('starts empty (SSR keeps the fixture hasZoneData semantics)', () => {
    expect(store.getLiveZonePresenceSnapshot()).toBe(false);
  });

  it('a ledger landing (wallet rows) alone marks the page not-empty', () => {
    store.publishLiveLedgerZones(true);
    expect(store.getLiveZonePresenceSnapshot()).toBe(true);
  });

  it('participations presence alone marks the page not-empty even with an empty ledger leg', () => {
    store.publishLiveLedgerZones(false);
    store.publishLiveParticipations(true);
    expect(store.getLiveZonePresenceSnapshot()).toBe(true);
  });

  it('the empty state returns only when both sources report empty', () => {
    store.publishLiveParticipations(true);
    store.publishLiveLedgerZones(true);
    store.publishLiveParticipations(false);
    expect(store.getLiveZonePresenceSnapshot()).toBe(true);
    store.publishLiveLedgerZones(false);
    expect(store.getLiveZonePresenceSnapshot()).toBe(false);
  });

  it('notifies subscribers only on aggregate change and unsubscribes cleanly', () => {
    const seen: boolean[] = [];
    const snapshot = () => store.getLiveZonePresenceSnapshot();
    const unsub = store.subscribeLiveZonePresence(() => seen.push(snapshot()));
    store.publishLiveParticipations(true);
    store.publishLiveLedgerZones(true); // aggregate already true — no duplicate notification
    store.publishLiveLedgerZones(false);
    store.publishLiveParticipations(false);
    unsub();
    store.publishLiveParticipations(true); // after unsub — nobody listens
    expect(seen).toEqual([true, false]);
  });
});
