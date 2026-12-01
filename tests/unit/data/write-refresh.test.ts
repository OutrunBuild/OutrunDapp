// Post-write refresh orchestration: the freshness gate must hold invalidation back until the
// subgraph index passes the write's own block (receipt lookup by hash; safe head as the
// fallback) — invalidating early would let the cold re-fetch re-cache PRE-write aggregates
// under a fresh timestamp and reset the stale value's TTL clock. Past the bounded gate
// deadline the refresh proceeds anyway (best-effort). Stage-only writes (changeStage) gate
// on the SERVED stage instead — a write that moves no subgraph-aggregated value must not
// wait on the graph index, and its graph tier stays untouched when the gate matches.
import { describe, expect, it } from 'vitest';

import {
  orchestrateVerseRefresh,
  type WriteRefreshDeps,
} from '../../../lib/data/write-refresh-core';

type DepState = {
  head: number;
  indexed: Array<number | null>; // per-poll answers (last one repeats); null = meta read failed
  sleeps: number;
  invalidatedVerse: bigint | null;
  invalidatedLists: number | null;
  invalidatedConfig: string | null;
  primed: string | null;
  primeFails: boolean;
  // Stage-only gate: per-poll served stages (last one repeats); unused by the block gate.
  stageHead?: Array<'genesis' | 'refund' | 'locked' | 'unlocked' | null>;
  recomputed?: number;
  invalidatedRanked?: number;
  /** Call order of the derived-index steps, for the post-recompute invalidation contract. */
  order?: string[];
};

const depsOf = (state: DepState): WriteRefreshDeps => ({
  getWriteBlock: async () => state.head,
  getIndexedBlock: async () => {
    const next = state.indexed.length > 1 ? state.indexed.shift() : state.indexed[0];
    return next ?? null;
  },
  getStageHead: async () => {
    const answers = state.stageHead ?? [];
    const next = answers.length > 1 ? (answers.shift() as 'locked') : (answers[0] ?? null);
    return next;
  },
  invalidateVerse: (verseId) => {
    state.invalidatedVerse = verseId;
  },
  invalidateLists: (chainId) => {
    state.invalidatedLists = chainId;
  },
  invalidateVerseConfig: (verseId) => {
    state.invalidatedConfig = verseId;
  },
  primeVerse: async (verseId) => {
    if (state.primeFails) throw new Error('prime rpc down');
    state.primed = verseId;
  },
  recompute: async () => {
    state.recomputed = (state.recomputed ?? 0) + 1;
    state.order?.push('recompute');
    return true;
  },
  invalidateRanked: () => {
    state.invalidatedRanked = (state.invalidatedRanked ?? 0) + 1;
    state.order?.push('invalidateRanked');
  },
  sleep: async () => {
    state.sleeps += 1;
  },
});

describe('orchestrateVerseRefresh', () => {
  it('index already past the head: invalidates and primes with zero waiting', async () => {
    const state: DepState = {
      head: 100,
      indexed: [105],
      sleeps: 0,
      invalidatedVerse: null,
      invalidatedLists: null,
      invalidatedConfig: null,
      primed: null,
      primeFails: false,
    };
    await orchestrateVerseRefresh(depsOf(state), { chainId: 97, verseId: '21' });
    expect(state.sleeps).toBe(0);
    expect(state.invalidatedVerse).toBe(21n);
    expect(state.invalidatedLists).toBe(97);
    expect(state.invalidatedConfig).toBe('21');
    expect(state.primed).toBe('21');
  });

  it('re-drops the ranked pages after a successful recompute lands the derived row', async () => {
    const state: DepState = {
      head: 100,
      indexed: [105],
      sleeps: 0,
      invalidatedVerse: null,
      invalidatedLists: null,
      invalidatedConfig: null,
      primed: null,
      primeFails: false,
      order: [],
    };
    await orchestrateVerseRefresh(depsOf(state), { chainId: 97, verseId: '21' });
    // the first drop happens before the write is materialised; the second one follows it, so
    // a page read between the two cannot pin the pre-recompute row past the invalidation
    expect(state.invalidatedRanked).toBe(1);
    expect(state.order).toEqual(['recompute', 'invalidateRanked']);
  });

  it('leaves the ranked pages alone when the recompute is skipped', async () => {
    const state: DepState = {
      head: 100,
      indexed: [],
      sleeps: 0,
      invalidatedVerse: null,
      invalidatedLists: null,
      invalidatedConfig: null,
      primed: null,
      primeFails: false,
      stageHead: ['locked'],
      recomputed: 0,
      invalidatedRanked: 0,
      order: [],
    };
    await orchestrateVerseRefresh(depsOf(state), {
      chainId: 97,
      verseId: '21',
      stageOnly: 'locked',
    });
    expect(state.recomputed).toBe(0);
    expect(state.invalidatedRanked).toBe(0);
  });

  it('index behind: waits per poll, then invalidates only once the gate passes', async () => {
    const state: DepState = {
      head: 100,
      indexed: [98, 99, 100],
      sleeps: 0,
      invalidatedVerse: null,
      invalidatedLists: null,
      invalidatedConfig: null,
      primed: null,
      primeFails: false,
    };
    await orchestrateVerseRefresh(depsOf(state), { chainId: 97, verseId: '21' });
    expect(state.sleeps).toBe(2);
    // Invalidation must not have landed during the polls (order is the whole point of the gate)
    expect(state.invalidatedVerse).toBe(21n);
    expect(state.primed).toBe('21');
  });

  it('gate deadline: a stuck index still gets the refresh through (bounded 18 attempts)', async () => {
    const state: DepState = {
      head: 100,
      indexed: [50],
      sleeps: 0,
      invalidatedVerse: null,
      invalidatedLists: null,
      invalidatedConfig: null,
      primed: null,
      primeFails: false,
    };
    await orchestrateVerseRefresh(depsOf(state), { chainId: 97, verseId: '21' });
    expect(state.sleeps).toBe(18);
    expect(state.invalidatedVerse).toBe(21n);
    expect(state.primed).toBe('21');
  });

  it('unreadable target block skips the gate entirely (no sleeps)', async () => {
    const state: DepState = {
      head: -1,
      indexed: [0],
      sleeps: 0,
      invalidatedVerse: null,
      invalidatedLists: null,
      invalidatedConfig: null,
      primed: null,
      primeFails: false,
    };
    const deps = { ...depsOf(state), getWriteBlock: async () => null };
    await orchestrateVerseRefresh(deps, { chainId: 97, verseId: '21' });
    expect(state.sleeps).toBe(0);
    expect(state.invalidatedVerse).toBe(21n);
  });

  it('meta read failing (graph tier unreadable): short-circuits after 2 attempts, not 6', async () => {
    // The 84532 live failure mode: `_meta` returns garbage on every poll, so the gate can
    // never confirm — burning the full 9s before every write's refresh made the post-write
    // repaint land mid-next-task. A tier that cannot even serve its index head is not the
    // lagging tier the gate protects against; a short ride-out covers transient blips.
    const state: DepState = {
      head: 100,
      indexed: [null],
      sleeps: 0,
      invalidatedVerse: null,
      invalidatedLists: null,
      invalidatedConfig: null,
      primed: null,
      primeFails: false,
    };
    await orchestrateVerseRefresh(depsOf(state), { chainId: 97, verseId: '21' });
    expect(state.sleeps).toBe(2);
    expect(state.invalidatedVerse).toBe(21n);
    expect(state.primed).toBe('21');
  });

  it('a number arriving after a blip keeps the gate enforcing until the index catches up', async () => {
    const state: DepState = {
      head: 100,
      indexed: [null, 99, 100],
      sleeps: 0,
      invalidatedVerse: null,
      invalidatedLists: null,
      invalidatedConfig: null,
      primed: null,
      primeFails: false,
    };
    await orchestrateVerseRefresh(depsOf(state), { chainId: 97, verseId: '21' });
    // attempt 0: null → sleep; attempt 1: 99 < 100 → sleep; attempt 2: 100 ≥ target → break
    expect(state.sleeps).toBe(2);
    expect(state.invalidatedVerse).toBe(21n);
    expect(state.primed).toBe('21');
  });

  it('a tier that reported once then died keeps the full 6-attempt window (sawIndexed sticky)', async () => {
    const state: DepState = {
      head: 100,
      indexed: [99, null],
      sleeps: 0,
      invalidatedVerse: null,
      invalidatedLists: null,
      invalidatedConfig: null,
      primed: null,
      primeFails: false,
    };
    await orchestrateVerseRefresh(depsOf(state), { chainId: 97, verseId: '21' });
    // It reported an index head, so it is a lagging tier, not an unreadable one — the
    // short-circuit must never fire; the deadline fall-through reclaims the refresh.
    expect(state.sleeps).toBe(18);
    expect(state.invalidatedVerse).toBe(21n);
    expect(state.primed).toBe('21');
  });

  it('the write’s tx hash rides through to the target resolver (receipt-block gate)', async () => {
    const state: DepState = {
      head: 100,
      indexed: [105],
      sleeps: 0,
      invalidatedVerse: null,
      invalidatedLists: null,
      invalidatedConfig: null,
      primed: null,
      primeFails: false,
    };
    const seen: Array<[number, string | null]> = [];
    const deps = {
      ...depsOf(state),
      getWriteBlock: async (chainId: number, txHash: string | null) => {
        seen.push([chainId, txHash]);
        return 100;
      },
    };
    await orchestrateVerseRefresh(deps, { chainId: 97, verseId: '21', txHash: '0xabc' });
    expect(seen).toEqual([[97, '0xabc']]);
    expect(state.sleeps).toBe(0);
    expect(state.primed).toBe('21');
  });

  it('a failing prime never fails the refresh (caches stay cold for the next render)', async () => {
    const state: DepState = {
      head: 100,
      indexed: [105],
      sleeps: 0,
      invalidatedVerse: null,
      invalidatedLists: null,
      invalidatedConfig: null,
      primed: null,
      primeFails: true,
    };
    await expect(
      orchestrateVerseRefresh(depsOf(state), { chainId: 97, verseId: '21' }),
    ).resolves.toBeUndefined();
    expect(state.invalidatedVerse).toBe(21n);
    expect(state.primed).toBeNull();
  });

  it('stage-only, served stage already fresh: zero waits, graph tier untouched', async () => {
    const state: DepState = {
      head: 100,
      indexed: [],
      sleeps: 0,
      invalidatedVerse: null,
      invalidatedLists: null,
      invalidatedConfig: null,
      primed: null,
      primeFails: false,
      stageHead: ['locked'],
      recomputed: 0,
    };
    await orchestrateVerseRefresh(depsOf(state), {
      chainId: 97,
      verseId: '21',
      stageOnly: 'locked',
    });
    expect(state.sleeps).toBe(0);
    // A stage advance moves no graph value — dropping its caches would only reset TTLs on
    // identical rows, and the recompute lanes would read a not-yet-indexed stage.
    expect(state.invalidatedVerse).toBeNull();
    expect(state.invalidatedLists).toBeNull();
    expect(state.recomputed).toBe(0);
    expect(state.invalidatedConfig).toBe('21');
    expect(state.primed).toBe('21');
  });

  it('stage-only, stale served stage: polls until it flips, then skips the graph tier', async () => {
    const state: DepState = {
      head: 100,
      indexed: [],
      sleeps: 0,
      invalidatedVerse: null,
      invalidatedLists: null,
      invalidatedConfig: null,
      primed: null,
      primeFails: false,
      stageHead: ['genesis', 'genesis', 'locked'],
      recomputed: 0,
    };
    await orchestrateVerseRefresh(depsOf(state), {
      chainId: 97,
      verseId: '21',
      stageOnly: 'locked',
    });
    expect(state.sleeps).toBe(2);
    expect(state.invalidatedVerse).toBeNull();
    expect(state.invalidatedLists).toBeNull();
    expect(state.recomputed).toBe(0);
    expect(state.primed).toBe('21');
  });

  it('stage-only, wrong expectation: burns the bounded gate and falls to the full tail', async () => {
    const state: DepState = {
      head: 100,
      indexed: [],
      sleeps: 0,
      invalidatedVerse: null,
      invalidatedLists: null,
      invalidatedConfig: null,
      primed: null,
      primeFails: false,
      stageHead: ['refund'],
    };
    await orchestrateVerseRefresh(depsOf(state), {
      chainId: 97,
      verseId: '21',
      stageOnly: 'locked',
    });
    expect(state.sleeps).toBe(18);
    // Outcome unknown → the graph tier converges via the standard tail (today's semantics).
    expect(state.invalidatedVerse).toBe(21n);
    expect(state.invalidatedLists).toBe(97);
    expect(state.recomputed).toBe(1);
    expect(state.primed).toBe('21');
  });

  it('stage-only, unreadable head read: keeps polling until the bounded fall-through', async () => {
    const state: DepState = {
      head: 100,
      indexed: [],
      sleeps: 0,
      invalidatedVerse: null,
      invalidatedLists: null,
      invalidatedConfig: null,
      primed: null,
      primeFails: false,
      stageHead: [null],
    };
    await orchestrateVerseRefresh(depsOf(state), {
      chainId: 97,
      verseId: '21',
      stageOnly: 'refund',
    });
    expect(state.sleeps).toBe(18);
    expect(state.invalidatedVerse).toBe(21n);
    expect(state.primed).toBe('21');
  });
});
