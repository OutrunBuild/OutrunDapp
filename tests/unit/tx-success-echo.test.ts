// Echo-row merge: the success dialog replaces quoted values with receipt actuals per row,
// and keeps the click-time quote wherever the receipt has nothing to say.
import { describe, expect, it } from 'vitest';
import { getAddress, type Hex } from 'viem';

import { mergeEchoRows, type TxSuccessRow } from '../../components/global/tx-success-dialog';

const EOA = getAddress('0x1111111111111111111111111111111111111111');
const TOKEN = getAddress('0x00000000000000000000000000000000000000aa') as Hex;

const echoedRow = (value: string): TxSuccessRow => ({
  label: 'Received',
  value,
  symbol: 'MEME',
  echo: { eoa: EOA, token: TOKEN, side: 'in', decimals: 18 },
});

describe('mergeEchoRows', () => {
  it('keeps every quote when the receipt read produced nothing', () => {
    const rows = [echoedRow('1.5'), { label: 'Paid', value: '2 USDC' }];
    expect(mergeEchoRows(rows, null, 'en')).toEqual(rows);
  });

  it('replaces the value of an echoed row whose stream the receipt resolved', () => {
    const rows = [echoedRow('≈ 1.5')];
    const merged = mergeEchoRows(rows, [2_345_000_000_000_000_000n], 'en');
    expect(merged[0]?.value).toBe('2.345');
    expect(merged[0]?.value).not.toBe(rows[0]?.value);
    expect(merged[0]?.symbol).toBe('MEME');
  });

  it('keeps the quote for an echoed row the receipt never touched', () => {
    const rows = [echoedRow('1.5')];
    expect(mergeEchoRows(rows, [undefined], 'en')[0]?.value).toBe('1.5');
  });

  it('leaves rows without an echo stream untouched', () => {
    const rows = [{ label: 'Paid', value: '2 USDC' }];
    expect(mergeEchoRows(rows, [9n], 'en')[0]?.value).toBe('2 USDC');
  });

  it('formats a resolved zero as 0, not as the quote', () => {
    const rows = [echoedRow('1.5')];
    expect(mergeEchoRows(rows, [0n], 'en')[0]?.value).toBe('0');
  });

  it('merges by row index across mixed rows', () => {
    const rows = [echoedRow('≈ 1.5'), { label: 'Paid', value: '2 USDC' }, echoedRow('3')];
    const merged = mergeEchoRows(rows, [1_234_000_000_000_000_000n, 5n], 'en');
    expect(merged[0]?.value).toBe('1.234');
    expect(merged[1]?.value).toBe('2 USDC');
    expect(merged[2]?.value).toBe('3');
  });
});
