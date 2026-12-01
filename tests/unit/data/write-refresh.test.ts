// Post-write refresh orchestration: the freshness gate must hold invalidation back until the
// subgraph index passes the write's own block (receipt lookup by hash; safe head as the
// fallback) — invalidating early would let the cold re-fetch re-cache PRE-write aggregates
// under a fresh timestamp and reset the stale value's TTL clock. Past the bounded gate
// deadline the refresh proceeds anyway (best-effort). Stage-only writes (changeStage) gate
// on the SERVED stage instead — a write that moves no subgraph-aggregated value must not
// wait on the graph index, and its graph tier stays untouched when the gate matches. The one
// derived column it does move (`verse_metrics.stage`, the discovery tab filter) converges on
// the deferred track below.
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
  /** Call order of the derived-index steps, for the invalidation/recompute contract. */
  order?: string[];
  /** Tasks the host would run after the response (server action: `after()`). */
  deferred?: Array<() => Promise<void>>;
  /** Make the worker endpoint answer false (refused/gave up). */
  recomputeFails?: boolean;
  /** Receipt block for the deferred track; undefined = same as `head`, null = unconfirmable. */
  receiptBlock?: number | null;
};

const depsOf = (state: DepState): WriteRefreshDeps => ({
  getWriteBlock: async () => state.head,
  getReceiptBlock: async () => (state.receiptBlock === undefined ? state.head : state.receiptBlock),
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
    state.order?.push('invalidateLists');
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
    return state.recomputeFails !== true;
  },
  invalidateRanked: () => {
    state.invalidatedRanked = (state.invalidatedRanked ?? 0) + 1;
    state.order?.push('invalidateRanked');
  },
  deferAfterResponse: (task) => {
    (state.deferred ??= []).push(task);
  },
  sleep: async () => {
    state.sleeps += 1;
  },
});

/** Run the tasks the host defers past the response — the write's own round trip never does. */
const runDeferred = async (state: DepState): Promise<void> => {
  for (const task of state.deferred ?? []) await task();
};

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
    expect(state.order).toEqual(['invalidateLists', 'recompute', 'invalidateRanked']);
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

  it('meta read failing (graph tier unreadable): short-circuits after 2 attempts, not 18', async () => {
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

  it('a tier that reported once then died keeps the full 18-attempt window (sawIndexed sticky)', async () => {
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
      indexed: [105],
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
    expect(state.sleeps).toBe(0);
    // A stage advance moves no graph-AGGREGATED value — dropping those caches would only reset
    // TTLs on identical rows, and the recompute would read a not-yet-indexed stage.
    expect(state.invalidatedVerse).toBeNull();
    expect(state.invalidatedLists).toBeNull();
    expect(state.recomputed).toBe(0);
    expect(state.invalidatedConfig).toBe('21');
    expect(state.primed).toBe('21');
    // The derived `stage` column did move, though — the deferred track owns it, not this trip.
    expect(state.deferred).toHaveLength(1);
  });

  it('stage-only, stale served stage: polls until it flips, then skips the graph tier', async () => {
    const state: DepState = {
      head: 100,
      indexed: [105],
      sleeps: 0,
      invalidatedVerse: null,
      invalidatedLists: null,
      invalidatedConfig: null,
      primed: null,
      primeFails: false,
      stageHead: ['genesis', 'genesis', 'locked'],
      recomputed: 0,
      invalidatedRanked: 0,
      order: [],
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
    expect(state.deferred).toHaveLength(1);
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

  it('stage-only, deferred convergence lands the derived row once the index passes', async () => {
    const state: DepState = {
      head: 100,
      indexed: [105],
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
    // Nothing of the derived track may land inside the caller's own round trip.
    expect(state.invalidatedLists).toBeNull();
    await runDeferred(state);
    // `stage` is the discovery tab's filter key: once the index has the write, the list caches
    // drop and the worker materialises the row — then the pages drop again behind it.
    expect(state.invalidatedLists).toBe(97);
    expect(state.recomputed).toBe(1);
    expect(state.invalidatedRanked).toBe(1);
    expect(state.order).toEqual(['invalidateLists', 'recompute', 'invalidateRanked']);
    // The graph aggregate tier is still untouched: no verse-scoped drop.
    expect(state.invalidatedVerse).toBeNull();
  });

  it('stage-only, deferred convergence waits for the index before dropping anything', async () => {
    const state: DepState = {
      head: 100,
      indexed: [90, 95, 105],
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
    expect(state.invalidatedLists).toBeNull();
    await runDeferred(state);
    // Dropping before the index catches up would re-pin the pre-write row under a fresh TTL.
    expect(state.sleeps).toBe(2);
    expect(state.invalidatedLists).toBe(97);
    expect(state.recomputed).toBe(1);
  });

  it('stage-only, an index that never catches up leaves the row to the lane', async () => {
    const state: DepState = {
      head: 100,
      indexed: [90],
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
    await runDeferred(state);
    // Bounded, and wider than the inline deadline — the deferred track is off the round trip but
    // still gives the structure lane's own cadence the last word.
    expect(state.sleeps).toBeGreaterThan(18);
    expect(state.invalidatedLists).toBeNull();
    expect(state.recomputed).toBe(0);
  });

  it('stage-only, worker endpoint down: the derived read caches drop anyway', async () => {
    const state: DepState = {
      head: 100,
      indexed: [105],
      sleeps: 0,
      invalidatedVerse: null,
      invalidatedLists: null,
      invalidatedConfig: null,
      primed: null,
      primeFails: false,
      stageHead: ['locked'],
      recomputeFails: true,
      recomputed: 0,
      invalidatedRanked: 0,
      order: [],
    };
    await orchestrateVerseRefresh(depsOf(state), {
      chainId: 97,
      verseId: '21',
      stageOnly: 'locked',
    });
    await runDeferred(state);
    // A refused endpoint is routine: the 10s page / 60s stage-probe caches must not keep the
    // old tab alive on their own.
    expect(state.invalidatedLists).toBe(97);
    expect(state.recomputed).toBe(1);
    // Nothing was materialised, so there is no second page drop to make.
    expect(state.invalidatedRanked).toBe(0);
  });

  it('stage-only, no receipt block: the deferred track gives up instead of guessing', async () => {
    const state: DepState = {
      head: 100,
      indexed: [105],
      sleeps: 0,
      invalidatedVerse: null,
      invalidatedLists: null,
      invalidatedConfig: null,
      primed: null,
      primeFails: false,
      stageHead: ['locked'],
      receiptBlock: null,
      recomputed: 0,
      invalidatedRanked: 0,
      order: [],
    };
    await orchestrateVerseRefresh(depsOf(state), {
      chainId: 97,
      verseId: '21',
      stageOnly: 'locked',
    });
    await runDeferred(state);
    // `getWriteBlock`'s safe-head fallback can sit BEFORE a just-mined write, so the deferred
    // gate takes the receipt block or gives up — the lane's cadence owns the row otherwise.
    expect(state.sleeps).toBe(0);
    expect(state.invalidatedLists).toBeNull();
    expect(state.recomputed).toBe(0);
  });

  it('stage-only, gate timed out: the deferred track still converges once the index passes', async () => {
    const state: DepState = {
      head: 100,
      indexed: [105],
      sleeps: 0,
      invalidatedVerse: null,
      invalidatedLists: null,
      invalidatedConfig: null,
      primed: null,
      primeFails: false,
      stageHead: ['refund'],
      recomputed: 0,
      invalidatedRanked: 0,
      order: [],
    };
    await orchestrateVerseRefresh(depsOf(state), {
      chainId: 97,
      verseId: '21',
      stageOnly: 'locked',
    });
    // The tail had to invalidate on an outcome it could not confirm; nothing is deferred yet.
    expect(state.recomputed).toBe(1);
    expect(state.deferred).toHaveLength(1);
    await runDeferred(state);
    // The deferred pass retries that convergence once the index really serves the write. Its
    // drop is the one that matters here: the inline pair ran while the index still trailed.
    expect(state.recomputed).toBe(2);
    expect(state.invalidatedLists).toBe(97);
    expect(state.invalidatedRanked).toBe(2);
  });
});
