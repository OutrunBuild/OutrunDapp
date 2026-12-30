// Candle aggregation boundary: buckets are built backwards from the newest candle, so the
// OLDEST bucket carries the remainder (partial) and must still open at its own first candle and
// close at its own last one. candle-order.test.ts only locks the sample time order — this file
// locks the bucket algebra itself (open/close/high/low/volume and the partial head bucket).
import { describe, expect, it } from 'vitest';

import type { Candle } from '@/lib/data/site-data';
import {
  aggregate,
  computeMinMove,
  mergeCandlesAsc,
  resolveTimeRangeX,
} from '../../components/verse/candle-chart';

const candle = (t: string, o: number, h: number, l: number, c: number, v: number): Candle => ({
  t,
  o,
  h,
  l,
  c,
  v,
});

const hour = (n: number) => `2026-09-16T${String(n).padStart(2, '0')}:00:00Z`;

describe('aggregate (bucket open/close, high/low, volume)', () => {
  it('merges a full bucket into one candle: opens first, closes last, extremes kept', () => {
    const source = [
      candle(hour(0), 1, 3, 0.5, 2, 10),
      candle(hour(1), 2, 5, 1.5, 4, 20),
      candle(hour(2), 4, 4.5, 2, 3, 5),
      candle(hour(3), 3, 6, 2.5, 5, 7),
    ];
    expect(aggregate(source, 4)).toEqual([{ t: hour(0), o: 1, h: 6, l: 0.5, c: 5, v: 42 }]);
  });

  it('leaves the OLDEST bucket partial — its own open and close, never borrowed', () => {
    // 5 candles, size 4 → buckets [c0] (partial head) and [c1..c4]
    const source = [
      candle(hour(0), 9, 9.5, 8.8, 9.2, 100),
      candle(hour(1), 1, 3, 0.5, 2, 10),
      candle(hour(2), 2, 5, 1.5, 4, 20),
      candle(hour(3), 4, 4.5, 2, 3, 5),
      candle(hour(4), 3, 6, 2.5, 5, 7),
    ];
    expect(aggregate(source, 4)).toEqual([
      { t: hour(0), o: 9, h: 9.5, l: 8.8, c: 9.2, v: 100 },
      { t: hour(1), o: 1, h: 6, l: 0.5, c: 5, v: 42 },
    ]);
  });

  it('returns an empty list unchanged and a size ≥ length as one bucket', () => {
    expect(aggregate([], 4)).toEqual([]);
    const source = [candle(hour(0), 1, 2, 0.5, 1.5, 3), candle(hour(1), 1.5, 1.8, 1, 1.2, 4)];
    expect(aggregate(source, 10)).toEqual([{ t: hour(0), o: 1, h: 2, l: 0.5, c: 1.2, v: 7 }]);
  });

  it('sums volume across legs and keeps order oldest-first for many buckets', () => {
    const source = [0, 1, 2, 3, 4, 5].map((n) => candle(hour(n), n, n + 1, n - 1, n + 0.5, n + 1));
    const out = aggregate(source, 2);
    expect(out).toHaveLength(3);
    expect(out.map((c) => c.t)).toEqual([hour(0), hour(2), hour(4)]);
    expect(out[0]).toEqual({ t: hour(0), o: 0, h: 2, l: -1, c: 1.5, v: 3 });
  });
});

describe('resolveTimeRangeX (protection window coordinate interpolation)', () => {
  it('interpolates between bracketing bars when neither window edge matches a bar timestamp', () => {
    // Discrete bars at t=1000 (x=100), t=2000 (x=200), t=4000 (x=400), t=5000 (x=500)
    // Protection window [2500, 3500) sits inside the [2000, 4000] gap; timeToCoord returns null for both.
    const coords = new Map<number, number>([
      [1000, 100],
      [2000, 200],
      [4000, 400],
      [5000, 500],
    ]);
    const timestamps = [...coords.keys()];
    const bounds = resolveTimeRangeX(
      timestamps,
      (ts) => coords.get(ts) ?? null,
      2500,
      3500,
      1000,
      5000,
      600,
    );
    expect(bounds).not.toBeNull();
    expect(bounds!.left).toBeCloseTo(250, 6);
    expect(bounds!.right).toBeCloseTo(350, 6);
  });

  it('clamps partially visible windows to chart edges and returns null when offscreen', () => {
    const coords = new Map<number, number>([
      [2000, 100],
      [4000, 300],
    ]);
    const timestamps = [...coords.keys()];
    const clippedLeft = resolveTimeRangeX(
      timestamps,
      (ts) => coords.get(ts) ?? null,
      500,
      3000,
      2000,
      4000,
      500,
    );
    expect(clippedLeft).not.toBeNull();
    expect(clippedLeft!.left).toBe(0);
    expect(clippedLeft!.right).toBeCloseTo(200, 6);

    expect(
      resolveTimeRangeX(timestamps, (ts) => coords.get(ts) ?? null, 100, 500, 2000, 4000, 500),
    ).toBeNull();
  });
});

describe('mergeCandlesAsc & computeMinMove', () => {
  it('deduplicates overlapping timestamps favoring newer data and keeps ascending order', () => {
    const older = [candle(hour(0), 1, 2, 0.5, 1.5, 10), candle(hour(1), 1.5, 2, 1, 1.8, 20)];
    const newer = [candle(hour(1), 1.5, 2.5, 1, 2.2, 35), candle(hour(2), 2.2, 3, 2, 2.8, 15)];
    const merged = mergeCandlesAsc(older, newer);
    expect(merged.map((c) => c.t)).toEqual([hour(0), hour(1), hour(2)]);
    expect(merged[1].c).toBe(2.2);
    expect(merged[1].v).toBe(35);
  });

  it('adapts minMove for ultra-low memecoin prices without collapsing to 0', () => {
    expect(computeMinMove([candle(hour(0), 1e-9, 2e-9, 1e-9, 1.5e-9, 1)])).toBeCloseTo(1e-12, 18);
    expect(computeMinMove([candle(hour(0), 10, 12, 9, 11, 1)])).toBe(0.001);
    expect(computeMinMove([candle(hour(0), 15, 20, 10, 18, 1)])).toBe(0.01);
    expect(computeMinMove([])).toBe(0.000001);
  });
});
