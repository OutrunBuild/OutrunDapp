// Receipt-side ERC20 accounting for success-dialog echo rows: the receipt's Transfer events
// are the only source of what actually moved — click-time quotes drift inside slippage.
// The parser is pure: it consumes the settled receipt's logs, which the write pipeline hands
// up (no fetch here).
import { describe, expect, it } from 'vitest';
import { encodeEventTopics, getAddress, parseAbi, type Hex } from 'viem';

import { erc20ReadAbi } from '../../../lib/web3/abis';
import {
  ERC20_TRANSFER_EVENT,
  parseErc20TransferTotals,
  type ReceiptLogView,
  type TransferLeg,
} from '../../../lib/web3/transfer-receipt';
import { EOA, erc20TransferLog, OTHER } from '../../support/receipt-fixture';

const EVENT_ABI = parseAbi([ERC20_TRANSFER_EVENT]);
const TOKEN_A = getAddress('0x00000000000000000000000000000000000000aa');
const TOKEN_B = getAddress('0x00000000000000000000000000000000000000bb');

describe('parseErc20TransferTotals', () => {
  it('declares the same Transfer signature as the frozen ERC20 ABI', () => {
    // The read filters and decodes on erc20ReadAbi; fixtures here build logs from the readable
    // string. A contract-side ABI change must not leave the fixtures encoding a topic nobody
    // emits — the echo would silently fall back to the quotes forever.
    expect(encodeEventTopics({ abi: EVENT_ABI, eventName: 'Transfer' })).toEqual(
      encodeEventTopics({ abi: erc20ReadAbi, eventName: 'Transfer' }),
    );
  });

  it('sums the in-bound transfers of one token to the eoa', () => {
    const logs = [
      erc20TransferLog(TOKEN_A, OTHER, EOA, 1_000n),
      erc20TransferLog(TOKEN_A, OTHER, EOA, 500n),
    ];
    const legs: TransferLeg[] = [{ token: TOKEN_A, side: 'in' }];
    expect(parseErc20TransferTotals(logs, { eoa: EOA, legs })).toEqual([1_500n]);
  });

  it('sums the out-bound transfers of one token from the eoa', () => {
    const logs = [erc20TransferLog(TOKEN_B, EOA, OTHER, 7n)];
    const legs: TransferLeg[] = [{ token: TOKEN_B, side: 'out' }];
    expect(parseErc20TransferTotals(logs, { eoa: EOA, legs })).toEqual([7n]);
  });

  it('tracks in and out legs of the same token independently', () => {
    const logs = [
      erc20TransferLog(TOKEN_A, EOA, OTHER, 100n),
      erc20TransferLog(TOKEN_A, OTHER, EOA, 30n),
    ];
    const legs: TransferLeg[] = [
      { token: TOKEN_A, side: 'out' },
      { token: TOKEN_A, side: 'in' },
    ];
    expect(parseErc20TransferTotals(logs, { eoa: EOA, legs })).toEqual([100n, 30n]);
  });

  it('skips other tokens, other parties, and undecodable topic matches', () => {
    const logs = [
      erc20TransferLog(TOKEN_B, OTHER, EOA, 9n),
      erc20TransferLog(TOKEN_A, OTHER, OTHER, 9n),
      // A different event from the token address itself: filtered by topic0 before decoding.
      {
        address: TOKEN_A,
        topics: [`0x${'99'.repeat(32)}`],
        data: '0x',
      } as unknown as ReceiptLogView,
      {
        address: TOKEN_A,
        topics: encodeEventTopics({
          abi: EVENT_ABI,
          eventName: 'Transfer',
          args: { from: OTHER, to: EOA },
        }) as [Hex, ...Hex[]],
        data: '0x' as Hex,
      },
      erc20TransferLog(TOKEN_A, OTHER, EOA, 5n),
    ];
    const legs: TransferLeg[] = [{ token: TOKEN_A, side: 'in' }];
    expect(parseErc20TransferTotals(logs, { eoa: EOA, legs })).toEqual([5n]);
  });

  it('matches addresses case-insensitively (checksummed log vs lowercase query)', () => {
    const logs = [erc20TransferLog(TOKEN_A, OTHER, EOA, 11n)];
    const legs: TransferLeg[] = [{ token: TOKEN_A.toLowerCase() as Hex, side: 'in' }];
    expect(parseErc20TransferTotals(logs, { eoa: EOA.toLowerCase(), legs })).toEqual([11n]);
  });

  it('leaves a leg the logs never touched undefined (caller keeps the quote)', () => {
    const logs = [erc20TransferLog(TOKEN_A, OTHER, EOA, 3n)];
    const legs: TransferLeg[] = [
      { token: TOKEN_A, side: 'in' },
      { token: TOKEN_B, side: 'in' },
    ];
    expect(parseErc20TransferTotals(logs, { eoa: EOA, legs })).toEqual([3n, undefined]);
  });
});
