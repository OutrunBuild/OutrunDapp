// Switching stage tabs must normalize sort legality — locked↔unlocked
// shared options are kept; cross-genesis (sort-set intersection is only
// createtime) and illegal values fall back to createtime
import { describe, expect, it } from 'vitest';

import { sampleVerse } from '../support/verse';
import {
  SORT_OPTIONS_BY_STAGE,
  legalSortForStage,
  sortVerses,
} from '../../components/discovery/sort-options';

describe('legalSortForStage', () => {
  it('legal for the target stage is kept (locked<->unlocked shared options survive)', () => {
    expect(legalSortForStage('unlocked', 'marketcap')).toBe('marketcap');
    expect(legalSortForStage('unlocked', 'volume')).toBe('volume');
    expect(legalSortForStage('locked', 'treasury')).toBe('treasury');
    expect(legalSortForStage('genesis', 'endtime')).toBe('endtime');
  });

  it('illegal for the target stage falls back to createtime (crossing genesis always downgrades)', () => {
    expect(legalSortForStage('locked', 'endtime')).toBe('createtime');
    expect(legalSortForStage('unlocked', 'progress')).toBe('createtime');
    expect(legalSortForStage('genesis', 'unlocktime')).toBe('createtime');
    expect(legalSortForStage('genesis', 'marketcap')).toBe('createtime');
  });

  it('unknown/empty values fall back to createtime', () => {
    expect(legalSortForStage('locked', 'bogus')).toBe('createtime');
    expect(legalSortForStage('genesis', '')).toBe('createtime');
  });

  it('pre-rename stakingapy links resolve to the stakingapr key', () => {
    expect(legalSortForStage('locked', 'stakingapy')).toBe('stakingapr');
    expect(legalSortForStage('unlocked', 'stakingapy')).toBe('stakingapr');
  });

  it('createtime is the only sort option shared by all three browsing stages', () => {
    const stages = ['genesis', 'locked', 'unlocked'] as const;
    const shared = stages
      .map((stage) => new Set(SORT_OPTIONS_BY_STAGE[stage]))
      .reduce((acc, set) => new Set([...acc].filter((value) => set.has(value))));
    expect([...shared]).toEqual(['createtime']);
  });
});

describe('sortVerses', () => {
  it('nullable numeric keys sink nulls to the end regardless of sort direction', () => {
    const verses = [
      sampleVerse({ id: 'v2', stage: 'locked', volume24h: 500 }),
      sampleVerse({ id: 'v1', stage: 'locked', volume24h: null }),
      sampleVerse({ id: 'v26', stage: 'locked', volume24h: 900 }),
    ];
    expect(sortVerses(verses, 'volume', 'asc').map((verse) => verse.id)).toEqual([
      'v2',
      'v26',
      'v1',
    ]);
    expect(sortVerses(verses, 'volume', 'desc').map((verse) => verse.id)).toEqual([
      'v26',
      'v2',
      'v1',
    ]);
  });

  it('unknown sort name sorts by size (participationSize) asc/desc', () => {
    const verses = [
      sampleVerse({ id: 'v5', participationSize: 182_000 }),
      sampleVerse({ id: 'v21', participationSize: 27_000 }),
      sampleVerse({ id: 'v17', participationSize: 562_000 }),
    ];
    expect(sortVerses(verses, 'bogus', 'asc').map((verse) => verse.id)).toEqual([
      'v21',
      'v5',
      'v17',
    ]);
    expect(sortVerses(verses, 'bogus', 'desc').map((verse) => verse.id)).toEqual([
      'v17',
      'v5',
      'v21',
    ]);
  });

  it('size ranks the USD value, not the raw uAsset sum; a single unpriced row sinks', () => {
    const verses = [
      sampleVerse({
        id: 'usd',
        raiseAsset: 'UUSD',
        participationSize: 100,
        participationSizeUsd: 100,
      }),
      sampleVerse({
        id: 'eth',
        raiseAsset: 'UETH',
        participationSize: 10,
        participationSizeUsd: 20_000,
      }),
      sampleVerse({
        id: 'unpriced',
        raiseAsset: 'UBNB',
        participationSize: 900,
        participationSizeUsd: null,
      }),
    ];
    expect(sortVerses(verses, 'size', 'desc').map((verse) => verse.id)).toEqual([
      'eth',
      'usd',
      'unpriced',
    ]);
    expect(sortVerses(verses, 'size', 'asc').map((verse) => verse.id)).toEqual([
      'usd',
      'eth',
      'unpriced',
    ]);
  });

  it('size with every row unpriced falls back to the raw sum (the order never collapses)', () => {
    const verses = [
      sampleVerse({ id: 'a', participationSize: 182_000, participationSizeUsd: null }),
      sampleVerse({ id: 'b', participationSize: 27_000, participationSizeUsd: null }),
      sampleVerse({ id: 'c', participationSize: 562_000, participationSizeUsd: null }),
      // An uncomputed raw size is unknown, not zero — it sinks like every nullable key.
      sampleVerse({ id: 'x', participationSize: null, participationSizeUsd: null }),
    ];
    expect(sortVerses(verses, 'size', 'desc').map((verse) => verse.id)).toEqual([
      'c',
      'a',
      'b',
      'x',
    ]);
    expect(sortVerses(verses, 'size', 'asc').map((verse) => verse.id)).toEqual([
      'b',
      'a',
      'c',
      'x',
    ]);
  });

  it('progress sorts by the larger of the two thresholds', () => {
    const verses = [
      sampleVerse({ id: 'v1', normalProgress: 82, leverageProgress: 40 }),
      sampleVerse({ id: 'v8', normalProgress: 10, leverageProgress: 106.7 }),
      sampleVerse({ id: 'v22', normalProgress: 80, leverageProgress: 0 }),
    ];
    expect(sortVerses(verses, 'progress', 'desc').map((verse) => verse.id)).toEqual([
      'v8',
      'v1',
      'v22',
    ]);
  });

  it('sorting returns a new array without mutating input order', () => {
    const verses = [
      sampleVerse({ id: 'v5', participationSize: 182_000 }),
      sampleVerse({ id: 'v21', participationSize: 27_000 }),
    ];
    const before = verses.map((verse) => verse.id);
    sortVerses(verses, 'size', 'asc');
    expect(verses.map((verse) => verse.id)).toEqual(before);
  });

  it('an unrepresentable date key sinks to the end instead of poisoning the comparator', () => {
    const target = sampleVerse({ id: 'v1', endsAt: null });
    const verses = [target, sampleVerse({ id: 'v2' }), sampleVerse({ id: 'v3' })];
    expect(sortVerses(verses, 'endtime', 'asc').at(-1)!.id).toBe(target.id);
    expect(sortVerses(verses, 'endtime', 'desc').at(-1)!.id).toBe(target.id);
  });
});
