// signal-ui formatting pure-function unit tests. Pins the display standards:
// compact amounts always show two decimals (min=max=2), formatHex truncates to
// head-6 + tail-4, formatMarketCap uses fixed B/M/K/T abbreviations and does not
// convert per locale, formatCount keeps counts integral below the K tier,
// formatStamp/formatDay render in UTC+8 (sample timestamps are fixed UTC,
// display converts to UTC+8).
import { describe, expect, it } from 'vitest';

import {
  deadlineTone,
  formatAmount,
  formatCompactAmount,
  formatCount,
  formatCountdown,
  formatDay,
  formatHex,
  formatMarketCap,
  formatPercent,
  formatStamp,
} from '../../components/global/signal-ui';

describe('formatAmount: decimal-place tiers + compact two-decimal discipline', () => {
  it('>=1 at most two decimals, <1 at most six', () => {
    expect(formatAmount(1234.5, 'en')).toBe('1,234.5');
    expect(formatAmount(0.123456789, 'en')).toBe('0.123457');
    expect(formatAmount(42, 'zh')).toBe('42');
  });

  it('compact always shows two decimals (eliminates the mixed 45K/122.83K/2.1K within one column)', () => {
    expect(formatAmount(45_000, 'en', true)).toBe('45.00 K');
    expect(formatAmount(122_830, 'en', true)).toBe('122.83 K');
  });

  it('zh compact stays international K/M/B (no CJK large-number units)', () => {
    expect(formatAmount(45_000, 'zh', true)).toBe('45.00 K');
    expect(formatAmount(520_000_000, 'zh', true)).toBe('520.00 M');
    expect(formatAmount(2_300_000_000_000, 'zh', true)).toBe('2.30 T');
  });
});

describe('formatPercent: one decimal by default, fixed precision on request', () => {
  it('rounds to one decimal', () => {
    expect(formatPercent(12.25, 'en')).toBe('12.3');
    expect(formatPercent(0, 'zh')).toBe('0');
  });

  it('fixed digits pad trailing zeros (price impact shows two decimals)', () => {
    expect(formatPercent(12.2, 'en', 2)).toBe('12.20');
    expect(formatPercent(0.004, 'en', 2)).toBe('0.00');
    expect(formatPercent(0, 'zh', 2)).toBe('0.00');
  });
});

describe('formatHex: address/hash truncation', () => {
  it('head 6 + ellipsis + tail 4', () => {
    expect(formatHex('0x1234567890abcdef')).toBe('0x1234…cdef');
  });
});

describe('formatMarketCap: fixed B/M/K/T abbreviations + two decimals', () => {
  it('not locale-converted to CJK units', () => {
    expect(formatMarketCap(1_234_567_890)).toBe('1.23 B');
    expect(formatMarketCap(45_000_000)).toBe('45.00 M');
    expect(formatMarketCap(122_830)).toBe('122.83 K');
  });

  it('below K shows bare two decimals', () => {
    expect(formatMarketCap(999.5)).toBe('999.50');
    expect(formatMarketCap(0)).toBe('0.00');
  });

  it('promotes instead of printing four integer digits at the tier below', () => {
    expect(formatMarketCap(999_994)).toBe('999.99 K');
    expect(formatMarketCap(999_995)).toBe('1.00 M');
    expect(formatMarketCap(999_999)).toBe('1.00 M');
    expect(formatMarketCap(999_999_999)).toBe('1.00 B');
  });

  it('promotes beyond B to the T tier instead of printing 1000.00 B', () => {
    expect(formatMarketCap(999_999_999_999)).toBe('1.00 T');
    expect(formatMarketCap(1_000_000_000_000)).toBe('1.00 T');
    expect(formatMarketCap(2_300_000_000_000)).toBe('2.30 T');
  });
});

describe('formatCompactAmount: three-decimal tiers with the same carry promotion', () => {
  it('below K keeps the standard amount path', () => {
    expect(formatCompactAmount(17.33, 'en')).toBe('17.33');
    expect(formatCompactAmount(999.4, 'en')).toBe('999.4');
  });

  it('promotes a quotient that would round to 1000 at its own tier', () => {
    expect(formatCompactAmount(999_999.4, 'en')).toBe('999.999 K');
    expect(formatCompactAmount(999_999.6, 'en')).toBe('1.000 M');
  });

  it('promotes beyond B to the T tier as well', () => {
    expect(formatCompactAmount(999_999_999_999, 'en')).toBe('1.000 T');
    expect(formatCompactAmount(1_000_000_000_000, 'en')).toBe('1.000 T');
  });
});

describe('formatCount: participant-style counts stay integral below the unit tier', () => {
  it('below K renders a bare integer (never a money-style decimal)', () => {
    expect(formatCount(0)).toBe('0');
    expect(formatCount(2)).toBe('2');
    expect(formatCount(999)).toBe('999');
  });

  it('at tier delegates to formatMarketCap and keeps the K/M/B/T unit language', () => {
    expect(formatCount(1_000)).toBe('1.00 K');
    expect(formatCount(2_004)).toBe('2.00 K');
  });
});

describe('formatStamp: compact timestamp in UTC+8', () => {
  it('YYYY-MM-DD HH:mm, +8 shift including day rollover', () => {
    expect(formatStamp('2026-10-01T00:00:00Z')).toBe('2026-10-01 08:00');
    expect(formatStamp('2026-09-30T18:00:00Z')).toBe('2026-10-01 02:00');
  });
});

describe('formatDay: date only (Dec 25, 2024 form)', () => {
  it('takes the day after +8 shift (day boundary 18:00Z rolls to next day)', () => {
    expect(formatDay('2026-10-01T00:00:00Z', 'en')).toBe('Oct 1, 2026');
    expect(formatDay('2026-09-30T18:00:00Z', 'en')).toBe('Oct 1, 2026');
    expect(formatDay('2026-10-01T00:00:00Z', 'zh')).toBe('2026年10月1日');
  });
});

describe('formatCountdown: genesis deadline spans', () => {
  it('day spans use day/hour words per locale', () => {
    expect(formatCountdown(2 * 86_400_000 + 4 * 3_600_000, 'en')).toBe('2d 4h');
    expect(formatCountdown(2 * 86_400_000 + 4 * 3_600_000, 'zh')).toBe('2 天 4 小时');
  });

  it('hour spans use hour/minute words per locale', () => {
    expect(formatCountdown(5 * 3_600_000 + 30 * 60_000, 'en')).toBe('5h 30m');
    expect(formatCountdown(5 * 3_600_000 + 30 * 60_000, 'zh')).toBe('5 小时 30 分');
  });

  it('sub-hour spans show whole minutes, never a seconds readout or a pending zero', () => {
    expect(formatCountdown(90_000, 'en')).toBe('1m');
    expect(formatCountdown(90_000, 'zh')).toBe('1 分钟');
    expect(formatCountdown(45 * 60_000, 'en')).toBe('45m');
    expect(formatCountdown(10_000, 'en')).toBe('1m');
    expect(formatCountdown(-1_000, 'en')).toBe('0m');
  });
});

describe('deadlineTone: shared urgency bands', () => {
  it('null and far deadlines are normal', () => {
    expect(deadlineTone(null)).toBe('normal');
    expect(deadlineTone(72 * 3_600_000)).toBe('normal');
    expect(deadlineTone(-1_000)).toBe('danger');
  });

  it('under 72h is warning and under 24h is danger', () => {
    expect(deadlineTone(72 * 3_600_000 - 1)).toBe('warning');
    expect(deadlineTone(24 * 3_600_000)).toBe('warning');
    expect(deadlineTone(24 * 3_600_000 - 1)).toBe('danger');
    expect(deadlineTone(0)).toBe('danger');
  });
});
