// Shared receipt fixtures: ERC20 Transfer logs encoded through the frozen event signature, and
// the success-dialog open wrapper the receipt-choice suites render through.
import { createElement } from 'react';
import { render } from '@testing-library/react';
import { encodeAbiParameters, encodeEventTopics, getAddress, parseAbi, type Hex } from 'viem';

import { TxSuccessDialog, type TxSuccessRow } from '../../components/global/tx-success-dialog';
import { ERC20_TRANSFER_EVENT, type ReceiptLogView } from '../../lib/web3/transfer-receipt';

const EVENT_ABI = parseAbi([ERC20_TRANSFER_EVENT]);

export const EOA = getAddress('0x1111111111111111111111111111111111111111');
export const OTHER = getAddress('0x2222222222222222222222222222222222222222');

export const erc20TransferLog = (
  token: Hex,
  from: Hex,
  to: Hex,
  value: bigint,
): ReceiptLogView => ({
  address: token,
  topics: encodeEventTopics({
    abi: EVENT_ABI,
    eventName: 'Transfer',
    args: { from, to },
  }) as [Hex, ...Hex[]],
  data: encodeAbiParameters([{ type: 'uint256' }], [value]),
});

export const openReceiptDialog = ({
  rows,
  receiptLogs,
  title,
  lead,
  accent,
}: {
  rows: readonly TxSuccessRow[];
  receiptLogs: readonly ReceiptLogView[] | null;
  title: string;
  lead: string;
  accent: string;
}) =>
  render(
    createElement(TxSuccessDialog, {
      locale: 'zh',
      open: true,
      onOpenChange: () => undefined,
      title,
      lead,
      accent,
      rows,
      receiptLogs,
    }),
  );
