// All-chain merge of the portfolio ledgers (user ruling 2026-11-22: the portfolio page is
// all-chain — what it shows never depends on the chain selector): rows from every landed chain
// concatenate in ascending chain order, to-do and refund rows carry the chain they live on,
// protection reminders sort soonest-deadline first, the KPI counts do not double-count a verse
// claimable on two chains, and the hero's savings leg sums across chains.
import { describe, expect, it } from 'vitest';

import type { PortfolioAction } from '../../lib/data/site-data';
import {
  mergeChainLedgers,
  type PortfolioLedger,
  type RefundHolding,
} from '../../components/portfolio/live-balances';

function ledger(chainId: number, overrides: Partial<PortfolioLedger> = {}): PortfolioLedger {
  return {
    chainId,
    chainName: `chain ${chainId}`,
    assets: [],
    psmBySymbol: {},
    reserveBalances: {},
    uAssetBalances: {},
    savings: [],
    cdpPositions: [],
    vaultRows: [],
    actions: [],
    refunds: [],
    signals: { actionCount: 0, claimableVerses: 0, claimableVerseIds: [] },
    ...overrides,
  };
}

const protectionOn = (chainId: number, verseId: string, remainingMs: number): PortfolioAction => ({
  kind: 'protection',
  verse: { id: verseId, symbol: 'RGAS3', name: 'Remote Gas Verify', raiseAsset: 'UUSD' },
  focusVerseId: verseId,
  count: null,
  deadline: new Date(Date.parse('2026-01-10T00:00:00Z') + remainingMs).toISOString(),
  remainingMs,
  amount: 30_000,
  amountUsd: 30_000,
  bridgeMessageId: null,
});

const refundOn = (chainId: number, verseId: string, amount: number): RefundHolding => ({
  chainId: null,
  verse: { id: verseId, symbol: 'RGAS3', name: 'Remote Gas Verify' },
  raiseAsset: 'UUSD',
  legs: [{ kind: 'normal', amount }],
  amount,
  usdPrice: 1,
});

describe('mergeChainLedgers', () => {
  it('concatenates rows from every chain in ascending chain order, tagging to-do, vault and refund rows', () => {
    const vaultRow = {
      verse: { id: '7', symbol: 'RGAS3', name: 'Remote Gas Verify' },
      shareSymbol: 'vRGAS3',
      myShares: 12,
      apr7d: null,
      waitingTotal: 0,
      readyTotal: 3,
      readyUsd: null,
    };
    const merged = mergeChainLedgers([
      // Passed in descending order on purpose: the merge owns the ordering.
      ledger(421614, {
        actions: [protectionOn(421614, '7', 9 * 3_600_000)],
        refunds: [refundOn(421614, '7', 11_000)],
      }),
      ledger(84532, {
        actions: [protectionOn(84532, '9', 2 * 3_600_000)],
        signals: { actionCount: 1, claimableVerses: 1, claimableVerseIds: ['9'] },
        vaultRows: [vaultRow],
      }),
    ]);
    expect(merged.actions.map((action) => [action.chainId, action.remainingMs])).toEqual([
      [84532, 2 * 3_600_000],
      [421614, 9 * 3_600_000],
    ]);
    expect(merged.refunds.map((holding) => [holding.chainId, holding.amount])).toEqual([
      [421614, 11_000],
    ]);
    expect(merged.vaultRows).toEqual([{ ...vaultRow, chainId: 84532 }]);
    // The to-do count is the zone's row count: two reminders + one refund holding
    expect(merged.signals.actionCount).toBe(3);
    expect(merged.landed).toBe(true);
  });

  it('is pure: the merge orders a copy, the array it was given keeps its order', () => {
    const ledgers = [ledger(421614), ledger(84532), ledger(11155111)];
    mergeChainLedgers(ledgers);
    expect(ledgers.map((entry) => entry.chainId)).toEqual([421614, 84532, 11155111]);
  });

  it('counts a verse claimable on two chains once', () => {
    const claimable = (chainId: number) =>
      ledger(chainId, {
        signals: { actionCount: 0, claimableVerses: 1, claimableVerseIds: ['9'] },
      });
    expect(mergeChainLedgers([claimable(11155111), claimable(421614)]).signals).toEqual({
      actionCount: 0,
      claimableVerses: 1,
    });
  });

  it('sums the savings USD leg across chains and leaves unpriced legs out', () => {
    const row = (id: string, myAssets: number, usdPrice: number | null) => ({
      id,
      shareSymbol: 'sUUSD',
      uAssetSymbol: 'UUSD',
      chainId: 11155111,
      chainName: 'chain',
      rate: 0.05,
      rateActive: true,
      capped: false,
      myShares: myAssets,
      myAssets,
      usdPrice,
      lastSettledAt: '2026-01-01T00:00:00Z',
    });
    const merged = mergeChainLedgers([
      ledger(421614, { savings: [row('a', 100, 1)] }),
      ledger(11155111, { savings: [row('b', 50, 2), row('c', 999, null)] }),
    ]);
    // Numeric chain-id order (the assets section's badge-order convention): 421614 < 11155111
    expect(merged.savings.map((saving) => saving.id)).toEqual(['a', 'b', 'c']);
    expect(merged.savingsUsd).toBe(200);
  });

  it('keeps uAsset balances per chain — a row on another chain never reads the page chain balance', () => {
    const merged = mergeChainLedgers([
      ledger(421614, { uAssetBalances: { UUSD: 11 } }),
      ledger(11155111, { uAssetBalances: { UUSD: 900 } }),
    ]);
    expect(merged.uAssetBalancesByChain).toEqual({ 11155111: { UUSD: 900 }, 421614: { UUSD: 11 } });
  });

  it('an empty set lands nothing (no chains, zero counts)', () => {
    const merged = mergeChainLedgers([]);
    expect(merged.landed).toBe(false);
    expect(merged.signals).toEqual({ actionCount: 0, claimableVerses: 0 });
    expect(merged.actions).toEqual([]);
    expect(merged.refunds).toEqual([]);
  });
});
