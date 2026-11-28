// The hero's participation leg: the participations scan fold publishes one USD total per
// account scan. The store's state is process-wide by design (values persist across zone
// unmounts — mobile tab switches), so every test gets a fresh module via vi.resetModules +
// dynamic import (live-presence.test.ts precedent). The account-mismatch gating lives in the
// hook (needs a renderer); the store tests pin the publishing semantics it relies on.
import { beforeEach, describe, expect, it, vi } from 'vitest';

type ParticipationTotalStore = typeof import('../../components/portfolio/participation-total');

let store: ParticipationTotalStore;

beforeEach(async () => {
  vi.resetModules();
  store = await import('../../components/portfolio/participation-total');
});

describe('participation USD total store', () => {
  it('starts null (not landed / SSR accountless semantics)', () => {
    expect(store.getParticipationUsdTotalSnapshot()).toBeNull();
  });

  it('a landed scan overwrites the total with its account (priced or null when nothing priced)', () => {
    store.publishParticipationUsdTotal('0xabc', 1234.5);
    expect(store.getParticipationUsdTotalSnapshot()).toStrictEqual({
      account: '0xabc',
      total: 1234.5,
    });
    store.publishParticipationUsdTotal('0xabc', null);
    expect(store.getParticipationUsdTotalSnapshot()).toStrictEqual({
      account: '0xabc',
      total: null,
    });
  });

  it('notifies on value or account change, stays quiet on exact repeats, unsubscribes cleanly', () => {
    const seen: Array<{ account: string; total: number | null } | null> = [];
    const unsubscribe = store.subscribeParticipationUsdTotal(() => {
      seen.push(store.getParticipationUsdTotalSnapshot());
    });
    store.publishParticipationUsdTotal('0xabc', 10);
    store.publishParticipationUsdTotal('0xabc', 10);
    store.publishParticipationUsdTotal('0xabc', 20);
    // an account switch with an identical total is still a change (the value now belongs
    // to a different account — the hero must re-evaluate)
    store.publishParticipationUsdTotal('0xdef', 20);
    unsubscribe();
    store.publishParticipationUsdTotal('0xdef', 30);
    expect(seen).toStrictEqual([
      { account: '0xabc', total: 10 },
      { account: '0xabc', total: 20 },
      { account: '0xdef', total: 20 },
    ]);
  });
});
