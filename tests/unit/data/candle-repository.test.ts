import { describe, expect, it } from 'vitest';

import {
  alignBeforeToStep,
  buildCandleQuery,
  CANDLE_STEP_SECONDS,
  isCandleGranularity,
  normalizeCandleLimit,
  parseVolumeToDisplay,
  pickDefaultGranularity,
} from '@/lib/data/candle-repository';

describe('candle-repository helpers', () => {
  it('validates supported granularities', () => {
    for (const tf of ['1m', '5m', '15m', '1h', '4h', '1d', '1w']) {
      expect(isCandleGranularity(tf)).toBe(true);
    }
    expect(isCandleGranularity('2h')).toBe(false);
    expect(isCandleGranularity('')).toBe(false);
  });

  it('picks adaptive default granularity from pool age', () => {
    expect(pickDefaultGranularity(null)).toBe('1h');
    expect(pickDefaultGranularity(0)).toBe('1m');
    expect(pickDefaultGranularity(5 * 3600)).toBe('1m');
    expect(pickDefaultGranularity(6 * 3600)).toBe('15m');
    expect(pickDefaultGranularity(2 * 86_400)).toBe('15m');
    expect(pickDefaultGranularity(3 * 86_400)).toBe('1h');
    expect(pickDefaultGranularity(30 * 86_400)).toBe('1h');
  });

  it('snaps limit onto canonical tiers and floors before onto the granularity step grid', () => {
    expect(normalizeCandleLimit(undefined)).toBe(240);
    expect(normalizeCandleLimit(5)).toBe(60);
    expect(normalizeCandleLimit(120)).toBe(120);
    expect(normalizeCandleLimit(241)).toBe(300);
    expect(normalizeCandleLimit(9999)).toBe(500);

    // Mid-bin timestamp 1700003600 (not divisible by 14400) must floor to 1699992000 for 4h
    expect(alignBeforeToStep(1_700_003_600, '4h')).toBe(
      Math.floor(1_700_003_600 / CANDLE_STEP_SECONDS['4h']) * CANDLE_STEP_SECONDS['4h'],
    );
    expect(alignBeforeToStep(1_700_003_625, '1m')).toBe(1_700_003_580);
    expect(alignBeforeToStep(undefined, '1h')).toBeUndefined();
  });

  it('formats raw uAsset volumes accurately across 6-decimal and 18-decimal tokens', () => {
    expect(parseVolumeToDisplay('1500000', 6)).toBeCloseTo(1.5, 9);
    expect(parseVolumeToDisplay('2500000000000000000', 18)).toBeCloseTo(2.5, 9);
    expect(parseVolumeToDisplay('0', 18)).toBe(0);
    expect(parseVolumeToDisplay('-5', 18)).toBe(0);
    expect(parseVolumeToDisplay('not-a-number', 18)).toBe(0);
  });

  it('builds bounded backward-scan SQL for aggregated bins and direct SQL for 1m/1h', () => {
    const agg = buildCandleQuery({
      chainId: 421614,
      verseId: '42',
      granularity: '15m',
      before: 1_700_003_625,
      limit: 100,
    });
    expect(agg.limit).toBe(120);
    expect(agg.alignedBefore).toBe(1_700_002_800);
    expect(agg.sql).toContain('FROM verse_candle_1m');
    expect(agg.sql).toContain('ORDER BY bucket_start DESC');
    expect(agg.sql).toContain('uasset_decimals');
    // Inner scan bound = (120 + 1) * 15 = 1815 rows max; outer limit = 121
    expect(agg.params).toEqual([421614, '42', 1_700_002_800, 121 * 15, 121]);

    const direct = buildCandleQuery({
      chainId: 84532,
      verseId: '7',
      granularity: '1h',
      limit: 300,
    });
    expect(direct.sql).toContain('FROM verse_candle_1h');
    expect(direct.sql).not.toContain('date_bin');
    expect(direct.params).toEqual([84532, '7', 301]);
  });
});
