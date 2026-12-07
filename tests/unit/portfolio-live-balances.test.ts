// Portfolio live-ledger derivations: the probe's pure row builders — zero balances drop out of
// the asset rows (a zero row is a placeholder, not a holding), credit rows price off the
// same-suffix uAsset table, the CDP sweep stops at the first zero owner (gapless sequential
// ids), savings/CDP rows carry the contract views' unit conversions (usrRate 18-dec point,
// positionDebt base units), and the PSM pair converts tin/tout wads to ratios with a
// floor-clamped headroom.
import { describe, expect, it } from 'vitest';

import {
  adjustActionCount,
  assetRowsFromLegs,
  cdpRowFromLegs,
  ledgerZonesPresent,
  planCdpDiscovery,
  protectionActionsFromLegs,
  psmPairFromLegs,
  refundHoldingsFromLegs,
  refundRowVisible,
  savingsRowFromLegs,
  settledClusterLayout,
  splitRedeemQueue,
  sweepIdWindow,
  VAULT_CLUSTER_CALLS_PER_VERSE,
  vaultRowFromLegs,
  withoutRetiredRefunds,
} from '../../components/portfolio/live-balances';
import type { PortfolioLedger, RefundHolding } from '../../components/portfolio/live-balances';
import { refundClaimKey } from '../../components/global/refund-claim-retirement';

const refundHolding = (chainId: number | null, verseId: string): RefundHolding => ({
  chainId,
  verse: { id: verseId, symbol: 'OSMK', name: 'Outrun Smoke Verse' },
  raiseAsset: 'UUSD',
  legs: [{ kind: 'normal', amount: 30_000 }],
  amount: 30_000,
  usdPrice: 1,
});

// Any live testnet serves as the current chain (the builders pass it through); the name is the
// wallet display name.
const CHAIN = { chainId: 11155111, chainName: 'Ethereum Sepolia' };

describe('assetRowsFromLegs', () => {
  it('drops zero balances and prices credit rows off the same-suffix uAsset table', () => {
    const rows = assetRowsFromLegs(
      [
        { symbol: 'UUSD', kind: 'uasset', amount: 1689081.06 },
        { symbol: 'UETH', kind: 'uasset', amount: 0 },
        { symbol: 'UUSD', kind: 'credit', amount: 9995000 },
        { symbol: 'UETH', kind: 'credit', amount: 0.48 },
      ],
      { UUSD: 1, UETH: 3050.42 },
      CHAIN,
    );
    expect(rows.map((row) => `${row.kind}:${row.symbol}`)).toEqual([
      'uasset:UUSD',
      'credit:UUSD',
      'credit:UETH',
    ]);
    expect(rows[0].usdPrice).toBe(1);
    expect(rows[1].usdPrice).toBe(1);
    expect(rows[2].usdPrice).toBe(3050.42);
    // Current-chain scoped: one chain leg per row, total mirrors the leg
    expect(rows[0].chains).toEqual([{ ...CHAIN, amount: 1689081.06 }]);
    expect(rows[0].total).toBe(1689081.06);
  });

  it('hides the USD conversion when the price table lacks the family', () => {
    const rows = assetRowsFromLegs(
      [{ symbol: 'UBNB', kind: 'uasset', amount: 2.5 }],
      { UUSD: 1 },
      CHAIN,
    );
    expect(rows[0].usdPrice).toBeNull();
  });
});

describe('settledClusterLayout', () => {
  it('lays out 11 non-overlapping slots per settled verse with no stride gap between verses', () => {
    // Regression: the consumer once assumed a 10-slot stride while the producer pushed 11 —
    // every settled verse after the first silently lost its rows. The layout is now the single
    // definition both sides share; this test pins it.
    const layout = settledClusterLayout(3);
    expect(VAULT_CLUSTER_CALLS_PER_VERSE).toBe(11);
    expect(layout).toHaveLength(3);
    const all = layout.flatMap((slots) => [
      slots.shares,
      slots.claimable,
      slots.redeemDelay,
      slots.symbol,
      slots.decimals,
      ...slots.queue,
      slots.claimableReward,
    ]);
    expect(new Set(all).size).toBe(all.length);
    expect(all).toHaveLength(3 * VAULT_CLUSTER_CALLS_PER_VERSE);
    expect(Math.min(...all)).toBe(0);
    expect(Math.max(...all)).toBe(3 * VAULT_CLUSTER_CALLS_PER_VERSE - 1);
    // Verse 2 starts where verse 1 ends — the exact off-by-one that must not drop it
    expect(layout[1].shares).toBe(VAULT_CLUSTER_CALLS_PER_VERSE);
  });

  it('returns an empty layout for zero settled verses', () => {
    expect(settledClusterLayout(0)).toEqual([]);
  });
});

describe('sweepIdWindow', () => {
  it('covers 1..idCounter in size-bounded windows, clamped at the counter', () => {
    expect(sweepIdWindow(9, 1, 16)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(sweepIdWindow(40, 17, 16)).toEqual([
      17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32,
    ]);
    expect(sweepIdWindow(40, 33, 16)).toEqual([33, 34, 35, 36, 37, 38, 39, 40]);
  });

  it('returns nothing once the window passes the counter (deleted ids beyond it do not extend the sweep)', () => {
    expect(sweepIdWindow(9, 10, 16)).toEqual([]);
    expect(sweepIdWindow(0, 1, 16)).toEqual([]);
  });
});

describe('psmPairFromLegs', () => {
  it('converts 18-dec fee points to ratios and floors the headroom at zero', () => {
    const pair = psmPairFromLegs({
      chainId: 11155111,
      reserveSymbol: 'USDC',
      tin: 3n * 10n ** 15n,
      tout: 3n * 10n ** 15n,
      stockCap: 2n * 10n ** 24n,
      netUAssetMinted: 5n * 10n ** 23n,
      reserveAvailable: 1234.5,
    });
    expect(pair).toEqual({
      chainId: 11155111,
      reserveSymbol: 'USDC',
      feeIn: 0.003,
      feeOut: 0.003,
      headroom: 1_500_000,
      reserveAvailable: 1234.5,
    });

    const overMinted = psmPairFromLegs({
      chainId: 11155111,
      reserveSymbol: 'USDC',
      tin: 0n,
      tout: 0n,
      stockCap: 1n,
      netUAssetMinted: 2n,
      reserveAvailable: 0,
    });
    expect(overMinted.headroom).toBe(0);
  });
});

describe('savingsRowFromLegs', () => {
  it('derives the rate two-state from usrRate and converts shares/assets through the vault decimals', () => {
    const row = savingsRowFromLegs({
      chain: CHAIN,
      uAssetSymbol: 'UUSD',
      shareSymbol: 'suUSD',
      usrRate: 2n * 10n ** 16n,
      mySharesBase: 15n * 10n ** 17n,
      shareDecimals: 18,
      myAssetsBase: 1503n * 10n ** 15n,
      assetDecimals: 18,
      lastSettledAtMs: 1_790_000_000_000,
      usdPrice: 1,
    });
    expect(row.rate).toBe(0.02);
    expect(row.rateActive).toBe(true);
    expect(row.myShares).toBe(1.5);
    expect(row.myAssets).toBeCloseTo(1.503, 10);
    expect(row.usdPrice).toBe(1);
    expect(row.lastSettledAt).toBe('2026-09-21T14:13:20.000Z');
  });

  it('marks a zero usrRate inactive without dropping the card', () => {
    const row = savingsRowFromLegs({
      chain: CHAIN,
      uAssetSymbol: 'UETH',
      shareSymbol: 'suETH',
      usrRate: 0n,
      mySharesBase: 10n ** 18n,
      shareDecimals: 18,
      myAssetsBase: 10n ** 18n,
      assetDecimals: 18,
      lastSettledAtMs: 0,
      usdPrice: null,
    });
    expect(row.rateActive).toBe(false);
    expect(row.rate).toBe(0);
    expect(row.usdPrice).toBeNull();
  });
});

describe('cdpRowFromLegs', () => {
  it('carries the redemption plumbing (positionId + staking-position contract) with unit conversions', () => {
    const row = cdpRowFromLegs({
      chain: CHAIN,
      positionId: 2,
      spAddress: '0x31b30ded9562b245b6b282b739c1834ba0afc0d7',
      collateralSymbol: 'sUSDS',
      syStaked: 10n ** 21n,
      syDecimals: 18,
      debt: 10n ** 21n,
      debtDecimals: 18,
      uAssetSymbol: 'UUSD',
    });
    expect(row.collateralAmount).toBe(1000);
    expect(row.debt).toBe(1000);
    expect(row.uAssetSymbol).toBe('UUSD');
    // Deployment-key suffix doubles as the yield-source label (no chain-side brand name)
    expect(row.yieldSource).toBe('sUSDS');
    expect(row.positionId).toBe(2);
    expect(row.spAddress).toBe('0x31b30ded9562b245b6b282b739c1834ba0afc0d7');
  });
});

describe('splitRedeemQueue', () => {
  const DAY = 24 * 3_600_000;
  const now = 1_793_300_000_000;

  it('counts only entries still inside the REDEEM_DELAY window as waiting', () => {
    const { waitingBase } = splitRedeemQueue(
      [
        // requested today: inside the 1-day window → waiting
        { lockedAssets: 7n * 10n ** 26n, requestTimeMs: now - 2 * 3_600_000 },
        // requested 2 days ago: matured → not waiting
        { lockedAssets: 5n * 10n ** 26n, requestTimeMs: now - 2 * DAY },
        // idle slot decodes as null → skipped
        null,
        // zero entry (queue tail) → skipped
        { lockedAssets: 0n, requestTimeMs: now },
      ],
      DAY,
      now,
    );
    expect(waitingBase).toBe(7n * 10n ** 26n);
  });

  it('treats a request exactly one delay old as matured (>= comparison)', () => {
    const { waitingBase } = splitRedeemQueue(
      [{ lockedAssets: 1n, requestTimeMs: now - DAY }],
      DAY,
      now,
    );
    expect(waitingBase).toBe(0n);
  });
});

describe('vaultRowFromLegs', () => {
  it('carries shares/waiting/ready with apr7d and readyUsd as null slots', () => {
    const row = vaultRowFromLegs({
      verse: {
        id: '52837714424155436352242994144496188832833587031649586216523996295503828439311',
        symbol: 'OSMK',
        name: 'Outrun Smoke Verse',
        stage: 'unlocked',
        raiseAsset: 'UUSD',
        endsAt: null,
        unlockAt: null,
        unlockedAt: null,
        execChain: 11155111,
      },
      shareSymbol: 'stOSMK',
      mySharesBase: 10n ** 26n,
      shareDecimals: 18,
      waitingBase: 7n * 10n ** 26n,
      readyAssetsBase: 0n,
      assetDecimals: 18,
    });
    expect(row.verse.symbol).toBe('OSMK');
    expect(row.myShares).toBe(100_000_000);
    expect(row.waitingTotal).toBe(700_000_000);
    expect(row.readyTotal).toBe(0);
    expect(row.apr7d).toBeNull();
    expect(row.readyUsd).toBeNull();
  });
});

describe('refundHoldingsFromLegs', () => {
  const verse = {
    id: '1',
    symbol: 'OSMK',
    name: 'Outrun Smoke Verse',
    stage: 'refund' as const,
    raiseAsset: 'UUSD',
    endsAt: null,
    unlockAt: null,
    unlockedAt: null,
    execChain: 11155111,
  };
  const E = 10n ** 18n;
  const leg = (overrides: Record<string, unknown> = {}) => ({
    verse,
    raiseAsset: 'UUSD',
    decimals: 18,
    genesis: [30_000n * E, false, false] as [bigint, boolean, boolean],
    preorder: [1_000n * E, 0n, false] as [bigint, bigint, boolean],
    interest: 0n,
    interestClaimed: null,
    ...overrides,
  });
  const kinds = (entry: ReturnType<typeof leg>) =>
    refundHoldingsFromLegs(
      [entry as Parameters<typeof refundHoldingsFromLegs>[0][number]],
      {},
    )[0]?.legs.map((refundLeg) => refundLeg.kind);

  it('lists the unrefunded launcher legs in claim order and sums them', () => {
    expect(
      refundHoldingsFromLegs([leg() as Parameters<typeof refundHoldingsFromLegs>[0][number]], {
        UUSD: 1,
      })[0],
    ).toMatchObject({
      chainId: null,
      raiseAsset: 'UUSD',
      legs: [
        { kind: 'normal', amount: 30_000 },
        { kind: 'preorder', amount: 1_000 },
      ],
      amount: 31_000,
      usdPrice: 1,
    });
  });

  it('drops a launcher leg once its one-shot refund flag flipped', () => {
    expect(kinds(leg({ genesis: [30_000n * E, true, false] }))).toEqual(['preorder']);
    expect(kinds(leg({ preorder: [1_000n * E, 0n, true] }))).toEqual(['normal']);
  });

  it('arms the leverage-interest leg only on a confirmed not-yet-claimed log read', () => {
    const interest = 500n * E;
    expect(kinds(leg({ interest, interestClaimed: false }))).toEqual([
      'normal',
      'leverage',
      'preorder',
    ]);
    expect(kinds(leg({ interest, interestClaimed: true }))).toEqual(['normal', 'preorder']);
    // Unreadable logs: the leg stays out rather than risking a batch that reverts one-shot
    expect(kinds(leg({ interest, interestClaimed: null }))).toEqual(['normal', 'preorder']);
  });

  it('a leverage-only wallet still sees its refund (no launcher legs at all)', () => {
    const [holding] = refundHoldingsFromLegs(
      [
        leg({
          genesis: [0n, false, false],
          preorder: [0n, 0n, false],
          interest: 500n * E,
          interestClaimed: false,
        }) as Parameters<typeof refundHoldingsFromLegs>[0][number],
      ],
      {},
    );
    expect(holding?.legs).toEqual([{ kind: 'leverage', amount: 500 }]);
    expect(holding?.amount).toBe(500);
  });

  it('nothing left to claim = no holding', () => {
    expect(
      refundHoldingsFromLegs(
        [
          leg({
            genesis: [30_000n * E, true, false],
            preorder: [1_000n * E, 0n, true],
          }) as Parameters<typeof refundHoldingsFromLegs>[0][number],
        ],
        {},
      ),
    ).toEqual([]);
  });
});

describe('protectionActionsFromLegs', () => {
  const verse = {
    id: '1',
    symbol: 'OSMK',
    name: 'Outrun Smoke Verse',
    stage: 'unlocked' as const,
    raiseAsset: 'UUSD',
    endsAt: null,
    unlockAt: null,
    unlockedAt: null,
    execChain: 11155111,
  };
  const E = 10n ** 18n;
  const NOW = Date.parse('2026-01-10T12:00:00Z');
  const HOUR = 3_600_000;
  const leg = (overrides: Record<string, unknown> = {}) => ({
    verse,
    raiseAsset: 'UUSD',
    decimals: 18,
    genesis: [30_000n * E, false, false] as [bigint, boolean, boolean],
    preorder: [0n, 0n, false] as [bigint, bigint, boolean],
    // The window opened three hours ago
    unlockedAt: (NOW - 3 * HOUR) / 1000,
    ...overrides,
  });
  type Leg = Parameters<typeof protectionActionsFromLegs>[0][number];
  const derive = (
    entry: ReturnType<typeof leg>,
    usdPrices: Record<string, number | null> = { UUSD: 1 },
  ) => protectionActionsFromLegs([entry as Leg], { nowMs: NOW, usdPrices });

  it('reminds an unclaimed standard Genesis participant while the window is open', () => {
    expect(derive(leg())[0]).toMatchObject({
      kind: 'protection',
      verse: { id: '1', symbol: 'OSMK', name: 'Outrun Smoke Verse', raiseAsset: 'UUSD' },
      focusVerseId: '1',
      count: null,
      amount: 30_000,
      amountUsd: 30_000,
      remainingMs: 21 * HOUR,
      deadline: new Date(NOW + 21 * HOUR).toISOString(),
      bridgeMessageId: null,
    });
  });

  it('the window ends 24 hours after the actual transition — at that instant the reminder is gone', () => {
    expect(derive(leg({ unlockedAt: (NOW - 24 * HOUR) / 1000 + 1 }))).toHaveLength(1);
    expect(derive(leg({ unlockedAt: (NOW - 24 * HOUR) / 1000 }))).toEqual([]);
    expect(derive(leg({ unlockedAt: (NOW - 24 * HOUR) / 1000 - 7 * 24 * HOUR }))).toEqual([]);
  });

  it('a wallet that already claimed at unlock (isRedeemed) gets no reminder', () => {
    expect(derive(leg({ genesis: [30_000n * E, false, true] }))).toEqual([]);
  });

  it('no standard Genesis principal = no reminder', () => {
    expect(derive(leg({ genesis: [0n, false, false] }))).toEqual([]);
    expect(derive(leg({ genesis: null }))).toEqual([]);
  });

  it('no transition on record (unreadable log) = no reminder', () => {
    expect(derive(leg({ unlockedAt: null }))).toEqual([]);
  });

  it('an unpriced raise asset leaves the USD slot null, never zero', () => {
    expect(derive(leg(), {})[0]).toMatchObject({ amount: 30_000, amountUsd: null });
  });
});

// The page-level all-zones-empty gate (live-presence.ts) decides "not empty" off the landed
// ledger's five zone row arrays; zero rows are filtered at the row builders, so counts are the
// whole predicate — the cast rows below only carry a length.
describe('withoutRetiredRefunds', () => {
  const rows = [refundHolding(11155111, '7'), refundHolding(421614, '7')];
  const retired = new Map([[refundClaimKey('0xABC', 11155111, '7'), new Set(['normal'] as const)]]);

  it('drops a fully claimed row and leaves the other chain alone', () => {
    expect(withoutRetiredRefunds(rows, '0xabc', retired)).toEqual([rows[1]]);
  });

  it('keeps a row whose other leg is still unclaimed', () => {
    const partial = {
      ...refundHolding(11155111, '7'),
      legs: [
        { kind: 'normal' as const, amount: 10_000 },
        { kind: 'preorder' as const, amount: 1_000 },
      ],
      amount: 11_000,
    };
    const [row] = withoutRetiredRefunds([partial], '0xabc', retired);
    expect(row.legs).toEqual([{ kind: 'preorder', amount: 1_000 }]);
    expect(row.amount).toBe(1_000);
    expect(refundRowVisible(partial, 11155111, '0xabc', retired)).toBe(true);
    expect(refundRowVisible(rows[0], 11155111, '0xabc', retired)).toBe(false);
  });

  it('is account-scoped and inert without a wallet', () => {
    expect(withoutRetiredRefunds(rows, '0xdef', retired)).toEqual(rows);
    expect(withoutRetiredRefunds(rows, null, retired)).toEqual(rows);
  });

  it('is a no-op for an empty retirement map', () => {
    expect(withoutRetiredRefunds(rows, '0xabc', new Map())).toEqual(rows);
  });
});

describe('ledgerZonesPresent', () => {
  const emptyLedger = {
    chainId: CHAIN.chainId,
    chainName: CHAIN.chainName,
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
  };

  it('every zone empty = absent, any zone row = present (mirrors the SSR hasZoneData face)', () => {
    expect(ledgerZonesPresent(emptyLedger)).toBe(false);
    const oneRow = {} as unknown;
    for (const zone of [
      'assets',
      'savings',
      'cdpPositions',
      'vaultRows',
      'actions',
      'refunds',
    ] as const) {
      expect(ledgerZonesPresent({ ...emptyLedger, [zone]: [oneRow] })).toBe(true);
    }
  });

  it('a retired refund row keeps the page present only while a leg remains', () => {
    const ledger = {
      ...emptyLedger,
      refunds: [
        {
          ...refundHolding(null, '7'),
          legs: [
            { kind: 'normal' as const, amount: 10_000 },
            { kind: 'preorder' as const, amount: 1_000 },
          ],
          amount: 11_000,
        },
      ],
    } satisfies PortfolioLedger;
    const normalOnly = new Map([
      [refundClaimKey('0xabc', CHAIN.chainId, '7'), new Set(['normal'] as const)],
    ]);
    expect(ledgerZonesPresent(ledger, { account: '0xabc', claims: normalOnly })).toBe(true);
    const both = new Map([
      [refundClaimKey('0xabc', CHAIN.chainId, '7'), new Set(['normal', 'preorder'] as const)],
    ]);
    expect(ledgerZonesPresent(ledger, { account: '0xabc', claims: both })).toBe(false);
    // Another wallet has not claimed: the same row must stay present.
    expect(ledgerZonesPresent(ledger, { account: '0xdef', claims: both })).toBe(true);
    // The one-argument form keeps the raw face (tests / callers without a retirement set).
    expect(ledgerZonesPresent(ledger)).toBe(true);
  });
});

describe('adjustActionCount', () => {
  it('subtracts only fully retired refund rows from the to-do count', () => {
    const signals = { actionCount: 3, claimableVerses: 2 };
    expect(adjustActionCount(signals, 2, 2)).toEqual(signals);
    expect(adjustActionCount(signals, 2, 1)).toEqual({ actionCount: 2, claimableVerses: 2 });
    expect(adjustActionCount(signals, 2, 0)).toEqual({ actionCount: 1, claimableVerses: 2 });
    // A probe that already dropped the row is not subtracted twice.
    expect(adjustActionCount({ actionCount: 1, claimableVerses: 2 }, 0, 0)).toEqual({
      actionCount: 1,
      claimableVerses: 2,
    });
  });
});

// The CDP discovery routing: hint list → verify layout (lowercase SP join, hint order kept) or
// full-table sweep fallback. Sweep triggers: no list (endpoint missing / query failed) and the
// all-hints-miss-known-SPs drift guard; an empty list is a real "no positions" answer.
describe('planCdpDiscovery', () => {
  const SPS = [
    '0xAbC0000000000000000000000000000000000002',
    '0xAbC0000000000000000000000000000000000003',
  ];

  it('no hint list (endpoint missing / query failed) falls back to the sweep', () => {
    expect(planCdpDiscovery(null, SPS)).toEqual({ mode: 'sweep' });
  });

  it('an empty list is a real empty answer — verify with no calls, never a sweep', () => {
    expect(planCdpDiscovery([], SPS)).toEqual({ mode: 'verify', layout: [] });
  });

  it('keeps only hints on known SPs, lowercased, in hint order', () => {
    const plan = planCdpDiscovery(
      [
        { sp: '0xabc0000000000000000000000000000000000003', positionId: 2 },
        { sp: '0xddd0000000000000000000000000000000000009', positionId: 5 },
        { sp: '0xABC0000000000000000000000000000000000002', positionId: 1 },
      ],
      SPS,
    );
    expect(plan).toEqual({
      mode: 'verify',
      layout: [
        { sp: '0xabc0000000000000000000000000000000000003', positionId: 2 },
        { sp: '0xabc0000000000000000000000000000000000002', positionId: 1 },
      ],
    });
  });

  it('hints that all miss the deployed SPs mean drift — sweep defensively', () => {
    expect(
      planCdpDiscovery([{ sp: '0xddd0000000000000000000000000000000000009', positionId: 5 }], SPS),
    ).toEqual({ mode: 'sweep' });
  });
});
