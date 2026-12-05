// @vitest-environment jsdom
// Participation receipt legs rendered through the real success dialog. The token unit must
// survive the receipt-echo swap: an echoed row's `value` is replaced by the receipt's bare
// amount, and the logs arrive with the hash on the normal path — so the symbol has to ride its
// own field. Baked into the value string, every decoded participation leg rendered unitless.
import { createElement } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { encodeAbiParameters, encodeEventTopics, getAddress, parseAbi, type Hex } from 'viem';

import {
  TxSuccessDialog,
  type TxSuccessEcho,
  type TxSuccessRow,
} from '../../components/global/tx-success-dialog';
import { participationReceiptRows } from '../../components/verse/participation-panel';
import { ERC20_TRANSFER_EVENT, type ReceiptLogView } from '../../lib/web3/transfer-receipt';

const EVENT_ABI = parseAbi([ERC20_TRANSFER_EVENT]);
const EOA = getAddress('0x1111111111111111111111111111111111111111');
const OTHER = getAddress('0x2222222222222222222222222222222222222222');
const TOKENS: Record<string, Hex> = {
  USDC: getAddress('0x00000000000000000000000000000000000000aa'),
  USDT: getAddress('0x00000000000000000000000000000000000000bb'),
};

const transferOut = (token: Hex, value: bigint): ReceiptLogView => ({
  address: token,
  topics: encodeEventTopics({
    abi: EVENT_ABI,
    eventName: 'Transfer',
    args: { from: EOA, to: OTHER },
  }) as [Hex, ...Hex[]],
  data: encodeAbiParameters([{ type: 'uint256' }], [value]),
});

const echoOf = (symbol: string): TxSuccessEcho | null => {
  const token = TOKENS[symbol];
  return token ? { eoa: EOA, token, side: 'out', decimals: 6 } : null;
};

const openReceipt = (
  rows: readonly TxSuccessRow[],
  receiptLogs: readonly ReceiptLogView[] | null,
) =>
  render(
    createElement(TxSuccessDialog, {
      locale: 'zh',
      open: true,
      onOpenChange: () => undefined,
      title: '参与成功',
      lead: '参与',
      accent: '成功',
      rows,
      receiptLogs,
    }),
  );

describe('participation receipt rows', () => {
  afterEach(cleanup);

  it('keeps the token unit after the receipt echo replaces the quoted amount', async () => {
    const rows = participationReceiptRows(
      [{ label: '支付金额', amountText: '2', asset: 'USDT' }],
      echoOf,
    );
    openReceipt(rows, [transferOut(TOKENS.USDT, 1_500_000n)]);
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
    openReceipt(rows, [transferOut(TOKENS.USDC, 498_765n), transferOut(TOKENS.USDT, 1_200_000n)]);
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
    openReceipt(rows, null);
    expect(screen.getByText('2')).toBeTruthy();
    expect(screen.getByText('USDT')).toBeTruthy();
  });
});
