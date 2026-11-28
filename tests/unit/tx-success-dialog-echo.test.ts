// @vitest-environment jsdom
// Component-level proof of the receipt-echo path: a row declaring an `echo` stream swaps its
// quoted value for the receipt's real Transfer total once the dialog opens — the same
// pipeline the post-transaction success dialog runs (receipt logs handed up by the write
// pipeline are passed directly; nothing is fetched here).
// The mixed-row case (no-echo rows interleaved with echoed ones) is the regression pin for
// the rows-alignment contract: totals must land on the ROW that declared the stream.
import { createElement } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup } from '@testing-library/react';
import { render, screen, waitFor } from '@testing-library/react';
import { encodeAbiParameters, encodeEventTopics, getAddress, parseAbi, type Hex } from 'viem';

import { TxSuccessDialog } from '../../components/global/tx-success-dialog';
import { ERC20_TRANSFER_EVENT, type ReceiptLogView } from '../../lib/web3/transfer-receipt';

const EVENT_ABI = parseAbi([ERC20_TRANSFER_EVENT]);
const TOKEN_A = getAddress('0x00000000000000000000000000000000000000aa');
const TOKEN_B = getAddress('0x00000000000000000000000000000000000000bb');
const EOA = getAddress('0x1111111111111111111111111111111111111111');
const OTHER = getAddress('0x2222222222222222222222222222222222222222');
const TX_HASH = `0x${'ab'.repeat(32)}` as Hex;

const transferLog = (token: Hex, to: Hex, value: bigint): ReceiptLogView => {
  const topics = encodeEventTopics({
    abi: EVENT_ABI,
    eventName: 'Transfer',
    args: { from: OTHER, to },
  }) as [Hex, ...Hex[]];
  const data = encodeAbiParameters([{ name: 'value', type: 'uint256' }], [value]);
  return { address: token, topics, data };
};

const receiptLogs: ReceiptLogView[] = [
  transferLog(TOKEN_A, EOA, 1_500_000_000_000_000_000n),
  transferLog(TOKEN_B, EOA, 250_000_000_000_000_000n),
];

describe('TxSuccessDialog receipt echo', () => {
  afterEach(cleanup);

  it('replaces the quoted value with the receipt total for an echoed row', async () => {
    render(
      createElement(TxSuccessDialog, {
        locale: 'en',
        open: true,
        onOpenChange: () => undefined,
        title: 'Swap complete',
        lead: 'Swapped',
        accent: 'success',
        rows: [
          {
            label: 'Received',
            value: '≈ 2',
            symbol: 'MEME',
            echo: { eoa: EOA, token: TOKEN_A, side: 'in', decimals: 18 },
          },
        ],
        txHash: TX_HASH,
        txChainId: 421614,
        receiptLogs,
      }),
    );
    // The quote is replaced by the receipt's real movement (1.5 ≠ the stale quote 2).
    await waitFor(() => expect(screen.getByText('1.5')).toBeTruthy());
    expect(screen.queryByText('≈ 2')).toBeNull();
  });

  it('keeps the quote when the row declares no echo stream', async () => {
    render(
      createElement(TxSuccessDialog, {
        locale: 'en',
        open: true,
        onOpenChange: () => undefined,
        title: 'Swap complete',
        lead: 'Swapped',
        accent: 'success',
        rows: [{ label: 'Paid', value: '2 USDC' }],
        txHash: TX_HASH,
        txChainId: 421614,
        receiptLogs,
      }),
    );
    await waitFor(() => expect(screen.getByText('2 USDC')).toBeTruthy());
    expect(screen.queryByText('1.5')).toBeNull();
  });

  it('aligns totals to the declaring row when no-echo rows interleave echoed ones', async () => {
    render(
      createElement(TxSuccessDialog, {
        locale: 'en',
        open: true,
        onOpenChange: () => undefined,
        title: 'Claim complete',
        lead: 'Claimed',
        accent: 'success',
        rows: [
          {
            label: 'Received',
            value: '≈ 9',
            symbol: 'A',
            echo: { eoa: EOA, token: TOKEN_A, side: 'in', decimals: 18 },
          },
          { label: 'Paid', value: '2 USDC' },
          {
            label: 'Received',
            value: '≈ 9',
            symbol: 'B',
            echo: { eoa: EOA, token: TOKEN_B, side: 'in', decimals: 18 },
          },
        ],
        txHash: TX_HASH,
        txChainId: 421614,
        receiptLogs,
      }),
    );
    // Row 0 gets TOKEN_A's movement, the middle row keeps its quote, row 2 gets TOKEN_B's —
    // a filtered-legs misalignment would swap the two tokens' amounts between the rows.
    await waitFor(() => expect(screen.getByText('1.5')).toBeTruthy());
    expect(screen.getByText('0.25')).toBeTruthy();
    expect(screen.getByText('2 USDC')).toBeTruthy();
    expect(screen.queryByText('≈ 9')).toBeNull();
  });

  it('keeps every quote when the receipt logs never arrived (5792 fallback miss)', () => {
    render(
      createElement(TxSuccessDialog, {
        locale: 'en',
        open: true,
        onOpenChange: () => undefined,
        title: 'Swap complete',
        lead: 'Swapped',
        accent: 'success',
        rows: [
          {
            label: 'Received',
            value: '≈ 2',
            symbol: 'MEME',
            echo: { eoa: EOA, token: TOKEN_A, side: 'in', decimals: 18 },
          },
        ],
        txHash: TX_HASH,
        txChainId: 421614,
        receiptLogs: null,
      }),
    );
    expect(screen.getByText('≈ 2')).toBeTruthy();
  });
});
