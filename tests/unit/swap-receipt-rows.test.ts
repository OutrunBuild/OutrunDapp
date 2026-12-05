// @vitest-environment jsdom
// Swap receipt legs rendered through the real success dialog. The token unit must survive the
// receipt-echo swap: an echoed row's `value` is replaced by the receipt's bare amount, and the
// logs arrive with the hash on the normal path — so the symbol has to ride its own field.
import { createElement } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { encodeAbiParameters, encodeEventTopics, getAddress, parseAbi, type Hex } from 'viem';

import { getCopy } from '../../components/global/copy';
import { TxSuccessDialog, type TxSuccessRow } from '../../components/global/tx-success-dialog';
import { swapReceiptRows } from '../../components/verse/swap-panel';
import { ERC20_TRANSFER_EVENT, type ReceiptLogView } from '../../lib/web3/transfer-receipt';

const ABI = parseAbi([ERC20_TRANSFER_EVENT]);
const EOA = getAddress('0x1111111111111111111111111111111111111111');
const OTHER = getAddress('0x2222222222222222222222222222222222222222');
const USDT = getAddress('0x00000000000000000000000000000000000000aa');
const MEME = getAddress('0x00000000000000000000000000000000000000bb');

const transfer = (token: Hex, from: Hex, to: Hex, value: bigint): ReceiptLogView => ({
  address: token,
  topics: encodeEventTopics({
    abi: ABI,
    eventName: 'Transfer',
    args: { from, to },
  }) as [Hex, ...Hex[]],
  data: encodeAbiParameters([{ type: 'uint256' }], [value]),
});

const copy = getCopy('zh').verseDesk;
const labels = { pay: copy.flashYouPay, receive: copy.swapReceived };

// The click-time snapshot as the confirm flow freezes it: quoted amounts, a stream per leg
const snapshot = (echo: boolean) => ({
  pay: {
    amount: '2',
    symbol: 'USDT',
    ...(echo ? { echo: { eoa: EOA, token: USDT, side: 'out' as const, decimals: 6 } } : {}),
  },
  receive: {
    amount: '1.2',
    symbol: 'MEME',
    ...(echo ? { echo: { eoa: EOA, token: MEME, side: 'in' as const, decimals: 18 } } : {}),
  },
  minReceived: { amount: '1.1', symbol: 'MEME' },
  feePercent: '0.3',
});

const openReceipt = (
  rows: readonly TxSuccessRow[],
  receiptLogs: readonly ReceiptLogView[] | null,
) =>
  render(
    createElement(TxSuccessDialog, {
      locale: 'zh',
      open: true,
      onOpenChange: () => undefined,
      title: copy.swapDoneTitle,
      lead: copy.swapDoneLead,
      accent: copy.swapDoneAccent,
      rows,
      receiptLogs,
    }),
  );

describe('swap receipt rows', () => {
  afterEach(cleanup);

  it('keeps both token units after the receipt echo replaces the quoted amounts', async () => {
    openReceipt(swapReceiptRows(snapshot(true), labels), [
      transfer(USDT, EOA, OTHER, 1_500_000n),
      transfer(MEME, OTHER, EOA, 1_234_567_890_000_000_000n),
    ]);
    // The real movements replaced the quotes; each unit stays on its row, in the ticker face.
    await waitFor(() => expect(screen.getByText('1.5')).toBeTruthy());
    expect(screen.getByText('1.23457')).toBeTruthy();
    expect(screen.getByText('USDT').className).toBe('ax-ticker');
    expect(screen.getByText('MEME').className).toBe('ax-ticker');
  });

  it('shows the quoted amounts with their units while no echo stream resolves', () => {
    openReceipt(swapReceiptRows(snapshot(false), labels), null);
    expect(screen.getByText('2')).toBeTruthy();
    expect(screen.getByText('USDT')).toBeTruthy();
    expect(screen.getByText('1.2')).toBeTruthy();
    expect(screen.getByText('MEME')).toBeTruthy();
  });
});
