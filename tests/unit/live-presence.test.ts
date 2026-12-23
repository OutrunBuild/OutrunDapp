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
  it('starts empty (SSR keeps the hasZoneData semantics)', () => {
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

  it('only three confirmed empty probes and no in-flight transfer allow the empty face, in every arrival order', () => {
    const phases = ['empty', 'error', 'present'] as const;
    for (const ledger of phases)
      for (const cross of phases)
        for (const joined of phases) {
          for (const first of [0, 1, 2])
            for (const second of [0, 1, 2]) {
              if (second === first) continue;
              const page = store.createLivePresence();
              const report = [
                () => page.publishLiveLedgerZones(ledger),
                () => page.publishLiveCrossChainAssets(cross),
                () => page.publishLiveParticipations(joined),
              ];
              expect(page.snapshot()).toBe('pending');
              report[first]!();
              expect(page.snapshot()).not.toBe('empty');
              report[second]!();
              expect(page.snapshot()).not.toBe('empty');
              report[3 - first - second]!();
              const states = [ledger, cross, joined];
              const expected = states.includes('present')
                ? 'present'
                : states.includes('error')
                  ? 'error'
                  : 'empty';
              expect(page.snapshot()).toBe(expected);
              page.publishLiveTransfers(true);
              expect(page.snapshot()).toBe('present');
              page.publishLiveTransfers(false);
              expect(page.snapshot()).toBe(expected);
              expect(store.getLiveZonePresenceSnapshot()).toBe(false);
            }
        }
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
