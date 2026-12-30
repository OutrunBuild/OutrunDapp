// @vitest-environment jsdom
// Participation receipt legs rendered through the real success dialog. The token unit must
// survive the receipt-echo swap: an echoed row's `value` is replaced by the receipt's bare
// amount, and the logs arrive with the hash on the normal path — so the symbol has to ride its
// own field. Baked into the value string, every decoded participation leg rendered unitless.
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, screen, waitFor } from '@testing-library/react';
import { getAddress, type Hex } from 'viem';

import type { TxSuccessEcho } from '../../components/global/tx-success-dialog';
import { participationReceiptRows } from '../../components/verse/participation-panel';
import { EOA, erc20TransferLog, openReceiptDialog, OTHER } from '../support/receipt-fixture';

const TOKENS: Record<string, Hex> = {
  USDC: getAddress('0x00000000000000000000000000000000000000aa'),
  USDT: getAddress('0x00000000000000000000000000000000000000bb'),
};

const dialog = { title: '参与成功', lead: '参与', accent: '成功' };

const echoOf = (symbol: string): TxSuccessEcho | null => {
  const token = TOKENS[symbol];
  return token ? { eoa: EOA, token, side: 'out', decimals: 6 } : null;
};

describe('participation receipt rows', () => {
  afterEach(cleanup);

  it('keeps the token unit after the receipt echo replaces the quoted amount', async () => {
    const rows = participationReceiptRows(
      [{ label: '支付金额', amountText: '2', asset: 'USDT' }],
      echoOf,
    );
    openReceiptDialog({
      ...dialog,
      rows,
      receiptLogs: [erc20TransferLog(TOKENS.USDT, EOA, OTHER, 1_500_000n)],
    });
    // The real movement (1.5) replaced the quote (2); the unit stays on the row, in the ticker face.
    await waitFor(() => expect(screen.getByText('1.5')).toBeTruthy());
    expect(screen.getByText('USDT').className).toBe('ax-ticker');
  });

  it('tells the two legs of a multi-asset payment apart once decoded', async () => {
    const rows = participationReceiptRows(
      [
        { label: '利息', amountText: '0.5', asset: 'USDC' },
        { label: '预购金额', amountText: '1.2', asset: 'USDT' },
      ],
      echoOf,
    );
    openReceiptDialog({
      ...dialog,
      rows,
      receiptLogs: [
        erc20TransferLog(TOKENS.USDC, EOA, OTHER, 498_765n),
        erc20TransferLog(TOKENS.USDT, EOA, OTHER, 1_200_000n),
      ],
    });
    await waitFor(() => expect(screen.getByText('0.498765')).toBeTruthy());
    expect(screen.getByText('1.2')).toBeTruthy();
    expect(screen.getByText('USDC')).toBeTruthy();
    expect(screen.getByText('USDT')).toBeTruthy();
  });

  it('shows the quote with its unit when no echo stream resolves', () => {
    const rows = participationReceiptRows(
      [{ label: '支付金额', amountText: '2', asset: 'USDT' }],
      () => null,
    );
    openReceiptDialog({ ...dialog, rows, receiptLogs: null });
    expect(screen.getByText('2')).toBeTruthy();
    expect(screen.getByText('USDT')).toBeTruthy();
  });
});
