// Unit tests for amount-input sanitization (keypad row:
// allowlist + multiple decimal-point collapsing)
import { describe, expect, it } from 'vitest';
import {
  amountToInputString,
  derivedAmountToInputString,
  evaluateAmountBalance,
  sanitizeAmount,
  trimFractionZeros,
  typedAmountPositive,
} from '../../components/global/amount-input';
import { toBaseUnits } from '../../lib/web3/base-units';

describe('sanitizeAmount', () => {
  it('strips non-allowlisted characters (pasting 1,000,000 -> 1000000)', () => {
    expect(sanitizeAmount('1,000,000')).toBe('1000000');
  });

  it('collapses multiple decimal points to the first (1.2.3 -> 1.23; 1.2.3.4 -> 1.234)', () => {
    expect(sanitizeAmount('1.2.3')).toBe('1.23');
    expect(sanitizeAmount('1.2.3.4')).toBe('1.234');
  });

  it('keeps a single trailing point after a leading digit (1. -> 1.; 1.2. -> 1.2)', () => {
    expect(sanitizeAmount('1.')).toBe('1.');
    expect(sanitizeAmount('1.2.')).toBe('1.2');
  });

  it('empty string stays empty; letters stripped; lone dot passes through', () => {
    expect(sanitizeAmount('')).toBe('');
    expect(sanitizeAmount('abc')).toBe('');
    expect(sanitizeAmount('.')).toBe('.');
  });

  it('valid input passes through unchanged', () => {
    expect(sanitizeAmount('123')).toBe('123');
    expect(sanitizeAmount('0.5')).toBe('0.5');
  });
});

describe('amountToInputString', () => {
  it('sub-1e-6 values (String() emits scientific notation) return empty — they floor to zero at 6 decimals anyway', () => {
    expect(amountToInputString(1e-7)).toBe('');
    expect(amountToInputString(0.0000005)).toBe('');
  });

  it('floors at 6-decimal precision — never rounds up past the true balance (the Max prefill must not trip its own insufficient-balance gate)', () => {
    // The reported bug class: a 7th-decimal tail that toFixed(6) would carry upward
    expect(amountToInputString(700244913.3205775)).toBe('700244913.320577');
    expect(Number(amountToInputString(700244913.3205775))).toBeLessThanOrEqual(700244913.3205775);
    expect(amountToInputString(12.0000005)).toBe('12');
    expect(amountToInputString(12.0000009)).toBe('12');
    expect(amountToInputString(12.000001)).toBe('12.000001');
  });

  it('trims trailing zeros at 6-decimal precision', () => {
    expect(amountToInputString(1234.5678901)).toBe('1234.56789');
    expect(amountToInputString(1234.5)).toBe('1234.5');
    expect(amountToInputString(5)).toBe('5');
    expect(amountToInputString(0.5)).toBe('0.5');
  });

  it('0/non-finite values return empty string', () => {
    expect(amountToInputString(0)).toBe('');
    expect(amountToInputString(Number.NaN)).toBe('');
    expect(amountToInputString(Number.POSITIVE_INFINITY)).toBe('');
  });
});

describe('derivedAmountToInputString', () => {
  // Ratio linkage (Add Liquidity / Mint POL): the linked side is an editable amount, not a Max
  // prefill, so a value below 1e-6 must still render — the prefill formatter blanks it.
  // Reported case: TEST max 0.033251648277138499 × main-pool price 0.00001532013819402547.
  const lowPrice = 0.00001532013819402547;

  it('renders a linked amount below 1e-6 (String() emits scientific notation there)', () => {
    const linked = 0.033251648277138499 * lowPrice;
    expect(String(linked)).toContain('e');
    expect(amountToInputString(linked)).toBe('');
    expect(derivedAmountToInputString(linked)).toBe('0.000000509419846784');
  });

  it('floors at the derived token decimals — dust below one base unit reads "0", never empty', () => {
    expect(derivedAmountToInputString(1e-18)).toBe('0.000000000000000001');
    expect(derivedAmountToInputString(1e-19)).toBe('0');
    expect(derivedAmountToInputString(0.033251648277138499 * lowPrice, 6)).toBe('0');
  });

  it('expands huge magnitudes out of scientific notation (>1e21 only exists as an exponent)', () => {
    expect(derivedAmountToInputString(1.5e21)).toBe('1500000000000000000000');
    expect(derivedAmountToInputString(1e21)).toBe('1000000000000000000000');
  });

  it('keeps the shortest representation for ordinary values — no binary tail, no rounding up', () => {
    expect(derivedAmountToInputString(1234.5678901)).toBe('1234.5678901');
    expect(derivedAmountToInputString(0.5)).toBe('0.5');
    expect(derivedAmountToInputString(12)).toBe('12');
    expect(derivedAmountToInputString(12.0000005, 6)).toBe('12');
    expect(derivedAmountToInputString(1234.5)).toBe('1234.5');
  });

  it('0/negative/non-finite values return empty string', () => {
    expect(derivedAmountToInputString(0)).toBe('');
    expect(derivedAmountToInputString(-1)).toBe('');
    expect(derivedAmountToInputString(Number.NaN)).toBe('');
    expect(derivedAmountToInputString(Number.POSITIVE_INFINITY)).toBe('');
  });

  it('stays a parseable typed amount: toBaseUnits round-trip and the input cap', () => {
    const linked = derivedAmountToInputString(0.033251648277138499 * lowPrice);
    expect(toBaseUnits(linked, 18)).toBe(509_419_846_784n);
    expect(derivedAmountToInputString(1e-20, 25)).toBe('0.00000000000000000001');
    expect(derivedAmountToInputString(1234.56, 0)).toBe('1234');
    // Beyond the input cap the plain form could never be typed back (maxLength only constrains
    // typing); the linked field keeps its empty state instead of a card-breaking string.
    expect(derivedAmountToInputString(1e40)).toBe('');
    expect(derivedAmountToInputString(1e21)).toBe('1000000000000000000000');
  });
});

describe('trimFractionZeros', () => {
  it('trims trailing fraction zeros without touching integers ("1000" stays "1000")', () => {
    expect(trimFractionZeros('1000')).toBe('1000');
    expect(trimFractionZeros('1.500000')).toBe('1.5');
    expect(trimFractionZeros('700244913.320577')).toBe('700244913.320577');
    expect(trimFractionZeros('2.000000')).toBe('2');
  });
});

describe('typedAmountPositive', () => {
  it('dust below one base unit fails once the exact decimals are known (0.0000005 on 6-dec parses to 0n)', () => {
    expect(typedAmountPositive('0.0000005', { decimals: 6 })).toBe(false);
    expect(typedAmountPositive('0.0000009', { decimals: 6 })).toBe(false);
    expect(typedAmountPositive('0.0000005', { decimals: 18 })).toBe(true);
    expect(typedAmountPositive('0.000001', { decimals: 6 })).toBe(true);
  });

  it('float half decides when no exact read exists (probe failed / sample)', () => {
    expect(typedAmountPositive('0.0000005', null)).toBe(true);
    expect(typedAmountPositive('0', null)).toBe(false);
  });

  it('the card passes the deployment decimals when the probe has not landed — sub-unit dust stays invalid', () => {
    // Swap card fallback chain (exact → reserve Asset decimals → protocol 18): the typed amount
    // must still parse to a nonzero base unit, or the quote layer resolves it to no context and
    // the card would sit on its pending spinner forever.
    expect(typedAmountPositive('0.0000000000000000001', { decimals: 18 })).toBe(false);
    expect(typedAmountPositive('0.0000001', { decimals: 6 })).toBe(false);
    expect(typedAmountPositive('0.0000001', { decimals: 18 })).toBe(true);
  });

  it('non-finite / empty / non-positive input fails regardless of decimals', () => {
    expect(typedAmountPositive('abc', { decimals: 6 })).toBe(false);
    expect(typedAmountPositive('', { decimals: 18 })).toBe(false);
    expect(typedAmountPositive('0', { decimals: 6 })).toBe(false);
  });
});

describe('evaluateAmountBalance', () => {
  // Shared by AmountField's error row and the executable CTA gate: the exact read is the
  // authority, the float sample is only the fallback, and an unknown balance blocks submit.
  const exactUsdc = { base: 1_000_000n, decimals: 6 };

  it('exact base-units comparison wins over the float sample', () => {
    expect(evaluateAmountBalance('1.000001', 0.5, exactUsdc)).toEqual({
      overBalance: true,
      balanceUnknown: false,
      blocked: true,
    });
    expect(evaluateAmountBalance('1', 0.5, exactUsdc)).toEqual({
      overBalance: false,
      balanceUnknown: false,
      blocked: false,
    });
    // float64 rounding must not reject the exact Max fill (parsed float equals the read)
    expect(evaluateAmountBalance('1', 1, { base: 1_000_000n, decimals: 6 }).blocked).toBe(false);
  });

  it('float sample is only the fallback when no exact read landed', () => {
    expect(evaluateAmountBalance('1.5', 1, null).overBalance).toBe(true);
    expect(evaluateAmountBalance('1', 1, null).overBalance).toBe(false);
  });

  it('unknown balance blocks submission (live read in flight or failed)', () => {
    expect(evaluateAmountBalance('1', null, null)).toEqual({
      overBalance: false,
      balanceUnknown: true,
      blocked: true,
    });
    expect(evaluateAmountBalance('1', null, exactUsdc).blocked).toBe(false);
  });

  it('empty / non-finite input never reports over-balance (positivity is the caller gate)', () => {
    expect(evaluateAmountBalance('', 0, null)).toEqual({
      overBalance: false,
      balanceUnknown: false,
      blocked: false,
    });
    expect(evaluateAmountBalance('abc', 0, null).blocked).toBe(false);
  });
});
