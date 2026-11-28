// In-transit amounts in the totals: the money has moved to another chain but has not landed, so
// the row total keeps counting it — without the row printing anything about the transfer.
import { describe, expect, it } from 'vitest';

import type { BridgeTransferView } from '@/components/global/cross-chain-transfers';
import type { BridgeTransferDraft } from '@/lib/web3/cross-chain-transfer-journal';
import type { AssetRowView } from '@/components/portfolio/assets-zone';
import { inTransitUsd, withInTransit } from '@/components/portfolio/in-transit-total';
import { bridgeRecord, DST_CHAIN_ID, NOW, SRC_TX_HASH } from '../support/bridge-transfer-fixture';

const HASH_B = `0x${'ab'.repeat(32)}` as const;
const PRICES = { UETH: 1 };
const view = (
  phase: BridgeTransferView['phase'] = 'transit',
  over: Partial<BridgeTransferDraft> = {},
) => ({ ...bridgeRecord(over), phase, sentAgoMs: 65_000 }) as BridgeTransferView;
const arrived = (): BridgeTransferView => ({
  ...bridgeRecord(),
  state: 'arrived',
  arrivedAt: NOW,
  phase: 'arrived',
  sentAgoMs: 1_000,
});
const rowOf = (
  symbol: string,
  amount: number,
  kind: 'uasset' | 'credit' = 'uasset',
): AssetRowView => ({
  assetId: `live:${kind}:${symbol}`,
  symbol,
  kind,
  bridgeable: true,
  usdPrice: 1,
  total: amount,
  psm: null,
  chains: [{ chainId: DST_CHAIN_ID, chainName: 'Base Sepolia', amount }],
});

describe('withInTransit', () => {
  it('adds what is on its way to the row total and leaves the on-chain legs alone', () => {
    const [row] = withInTransit([rowOf('UETH', 2.5)], [view()], PRICES);
    expect(row.total).toBe(3.5);
    expect(row.inTransit).toHaveLength(1);
    expect(row.chains).toEqual(rowOf('UETH', 2.5).chains);
  });
  it('counts two transfers of one asset separately and sums both into the total', () => {
    const second = view('transit', { srcTxHash: HASH_B, dstChainId: 11155111 });
    const [row] = withInTransit([rowOf('UETH', 1)], [view(), second], PRICES);
    expect(row.inTransit.map((item) => item.id)).toEqual([SRC_TX_HASH.toLowerCase(), HASH_B]);
    expect(row.total).toBe(3);
  });
  it('keeps a row that has nothing on-chain yet but a transfer on its way', () => {
    const [row] = withInTransit([], [view('transit', { tokenKind: 'credit' })], PRICES);
    expect(row).toMatchObject({
      assetId: 'live:credit:UETH',
      kind: 'credit',
      chains: [],
      total: 1,
      usdPrice: 1,
      bridgeable: true,
      psm: null,
    });
    expect(row.inTransit).toHaveLength(1);
  });
  it('matches transfers to the row by token kind as well as symbol', () => {
    const [uasset, credit] = withInTransit(
      [rowOf('UETH', 5), rowOf('UETH', 7, 'credit')],
      [view('transit', { tokenKind: 'credit' })],
      PRICES,
    );
    expect(uasset.inTransit).toEqual([]);
    expect(uasset.total).toBe(5);
    expect(credit.inTransit).toHaveLength(1);
    expect(credit.total).toBe(8);
  });
  it('does not count an arrived transfer twice', () => {
    const [row] = withInTransit([rowOf('UETH', 5)], [arrived()], PRICES);
    expect(row.total).toBe(5);
    expect(row.inTransit).toEqual([]);
  });
  it('leaves totals and legs untouched when nothing is on its way', () => {
    expect(withInTransit([rowOf('UETH', 5)], [], PRICES)).toEqual([
      { ...rowOf('UETH', 5), inTransit: [] },
    ]);
  });
});

describe('inTransitUsd', () => {
  it('prices what is on its way off the price table and skips transfers without a price', () => {
    expect(inTransitUsd([view(), view('delayed', { srcTxHash: HASH_B })], { UETH: 2 })).toBe(4);
    expect(inTransitUsd([view()], { UETH: null })).toBe(0);
    expect(inTransitUsd([arrived()], { UETH: 2 })).toBe(0);
  });
});
