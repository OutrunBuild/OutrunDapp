// Settled-row v2 anatomy: one row per verse, the drawer sections per landed chain (POL/PT/YT
// are per-chain tokens — quantities never merge across chains, only the ≈$ totals do). The
// compact line carries the omnichain ≈$ total, the cross-chain claim voice, and the chain
// logo row; the unpriced total keeps the "--" null slot with an SR-readable label.
import { createElement } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';

import {
  ParticipationsZone,
  ParticipationRowItem,
} from '../../components/portfolio/participations-zone';
import type { ParticipationRow } from '@/lib/data/site-data';

// harness source keeps the zone on the SSR sample rows (no live scan on the server)
vi.mock('@/components/global/use-account-center', () => ({
  useAccountCenter: () => ({ source: 'harness', connected: false, address: null }),
}));
vi.mock('@/components/global/page-chain-provider', () => ({
  usePageChain: () => ({ pageChainId: 11155111, setPageChain: vi.fn() }),
}));
vi.mock('@/components/global/wallet-provider-reader', () => ({
  useBrowserReader: () => null,
}));
// The zone mounts the claim dialog (closed); its tx-center hooks need a Next router mount,
// which a bare renderToString lacks — the dialog itself is out of scope for these rows.
vi.mock('../../components/portfolio/participation-claim-dialog', () => ({
  ParticipationClaimDialog: () => null,
}));

const PRICES = {
  uAssetUsd: 1,
  memecoinUAsset: 0.42,
  polUAsset: 1.26,
  ptUAsset: 1.0,
  ytUAsset: 0.26,
};

function verse(overrides: Partial<ParticipationRow['verse']> = {}): ParticipationRow['verse'] {
  return {
    id: 'verse-910',
    symbol: 'VOIC',
    name: 'VoiceTest',
    stage: 'locked',
    raiseAsset: 'UUSD',
    endsAt: '2026-06-01T00:00:00Z',
    unlockAt: '2027-06-01T00:00:00Z',
    unlockedAt: null,
    execChain: null,
    ...overrides,
  };
}

function renderZone(rows: ParticipationRow[]): string {
  return renderToString(
    createElement(ParticipationsZone, { locale: 'en', rows, candidates: [] }),
  ).replace(/<!-- -->/g, '');
}

/** Tag-stripped text (formatAmount/ticker spans split the visible strings). */
function textOf(html: string): string {
  return html.replace(/<[^>]+>/g, '');
}

/** Direct row render with defaultExpanded — the drawer is expansion-gated in the zone. */
function renderRow(rows: ParticipationRow[], onClaimTile?: () => void): string {
  return renderToString(
    createElement(ParticipationRowItem, {
      locale: 'en',
      row: rows[0],
      defaultExpanded: true,
      onClaimTile,
    }),
  ).replace(/<!-- -->/g, '');
}

describe('ParticipationRow v2 (per-chain sections)', () => {
  it('a locked row renders one chain section with its entitlement rows', () => {
    const html = renderRow([
      {
        verse: verse(),
        genesis: null,
        holdings: null,
        chains: [
          {
            chainId: 11155111,
            stage: 'locked',
            modes: ['standard'],
            holdings: { pol: 388.89, pt: 12.5, yt: 0, claimableYt: 0.5 },
            memecoinBalance: 1_000,
            valueUAsset: 500,
            entitlements: {
              feeUAsset: 12.3,
              feePt: 0.4,
              lpSharesValueUAsset: 310.22,
              lpFeesLegs: [{ unit: 'UUSD', amount: 1.2 }],
              lpFeesValueUAsset: 1.2,
              leveragedPendingYt: null,
              settlementResidualUAsset: null,
              ownAuxLpValueUAsset: null,
              preorder: null,
            },
            prices: PRICES,
          },
        ],
        totalUAsset: 500,
      },
    ]);
    expect(html).toContain('pf-participation-card__chain');
    const text = textOf(html);
    expect(text).toContain('Claimable YT');
    expect(text).toContain('0.50');
    expect(text).toContain('YT');
    expect(text).toContain('Pending fees');
    expect(text).toContain('Aux-pool LP share');
    expect(text).toContain('12.30 UUSD | 0.40 PT | 1.20 UUSD');
    // single-mode chain: the tiles are unambiguous — no repeated mode chip noise
    // (the compact head keeps its mode chip; the drawer must not repeat it)
    const drawer = html.split('pf-participation-card')[1] ?? '';
    expect(drawer).not.toContain('pf-participations__flag');
    // the unpriced YT leg (0 balance, no leg) never renders a zero row
    expect(html).not.toContain('Pending leveraged YT');
  });

  it('the claims sub-line folds cross-chain claimables into one marker set', () => {
    const html = renderZone([
      {
        verse: verse(),
        genesis: null,
        holdings: null,
        chains: [
          {
            chainId: 11155111,
            stage: 'locked',
            modes: ['standard'],
            holdings: { pol: 0, pt: 0, yt: 0, claimableYt: 0.5 },
            memecoinBalance: 0,
            valueUAsset: 0.5,
            entitlements: {
              feeUAsset: null,
              feePt: null,
              lpSharesValueUAsset: null,
              lpFeesLegs: null,
              lpFeesValueUAsset: null,
              leveragedPendingYt: null,
              settlementResidualUAsset: null,
              ownAuxLpValueUAsset: null,
              preorder: null,
            },
            prices: PRICES,
          },
          {
            chainId: 421614,
            stage: 'locked',
            modes: ['leverage'],
            holdings: { pol: 0, pt: 0, yt: 0, claimableYt: null },
            memecoinBalance: 0,
            valueUAsset: 1.2,
            entitlements: {
              feeUAsset: null,
              feePt: null,
              lpSharesValueUAsset: null,
              lpFeesLegs: null,
              lpFeesValueUAsset: null,
              leveragedPendingYt: 0.7,
              settlementResidualUAsset: null,
              ownAuxLpValueUAsset: null,
              preorder: null,
            },
            prices: PRICES,
          },
        ],
        totalUAsset: 1.7,
      },
    ]);
    // both chains' YT claims (0.5 standard + 0.7 leverage) share the single YT marker —
    // the amounts live on the drawer tiles, never on the chips
    const claims =
      html.split('pf-participations__claims"')[1]?.split('pf-participation-row__total')[0] ?? '';
    expect(textOf(claims)).toContain('Claimable YT');
    expect(claims.split('pf-participations__claim"').length - 1).toBe(1);
    // both chain logos render with tooltips
    expect(html.split('pf-participations__chain-logo"').length - 1).toBe(2);
  });

  it('each claimable tile carries its own inline Claim button; the row keeps Manage only', () => {
    const html = renderRow(
      [
        {
          verse: verse(),
          genesis: null,
          holdings: null,
          chains: [
            {
              chainId: 11155111,
              stage: 'locked',
              modes: ['standard'],
              holdings: { pol: 388.89, pt: 0, yt: 0, claimableYt: 0.5 },
              memecoinBalance: 1_000,
              valueUAsset: 500,
              entitlements: {
                feeUAsset: 12.3,
                feePt: 0.4,
                lpSharesValueUAsset: 310.22,
                lpFeesLegs: [{ unit: 'UUSD', amount: 1.2 }],
                lpFeesValueUAsset: 1.2,
                ownAuxLpValueUAsset: null,
                leveragedPendingYt: null,
                settlementResidualUAsset: null,
                preorder: null,
              },
              prices: PRICES,
            },
          ],
          totalUAsset: 500,
        },
      ],
      () => {},
    );
    // two claimable tiles after the merges (YT / fees) each carry their own Claim button
    expect(html.split('pf-participation-card__tile-claim').length - 1).toBe(2);
    // classification invariant: the claimable group holds ONLY rows that carry a Claim
    // button — a display-only tile inside it is the mixing the redesign banned
    const claimableGroup = html.split('pf-participation-card__group-label>Claimable</h4>')[1] ?? '';
    const claimableTiles = claimableGroup.split('pf-participation-card__tile"').slice(1);
    claimableTiles.forEach((tile) => {
      expect(tile).toContain('pf-participation-card__tile-claim');
    });
    // order: position facts first, claimables after; display order main→aux→residual
    expect(html.indexOf('pf-participation-card__group-label">Position info')).toBeLessThan(
      html.indexOf('pf-participation-card__group-label">Claimable'),
    );
    const displayGroup =
      html
        .split('pf-participation-card__group-label">Position info</h4>')[1]
        ?.split('pf-participation-card__group-label">Claimable')[0] ?? '';
    const displayLabels = displayGroup
      .split('pf-participation-card__tile-label">')
      .slice(1)
      .map((chunk) => chunk.split('</span>')[0]);
    // pairwise ranks, tolerant of tiles absent from this fixture (null slots skip)
    const rank = ['Primary-pool LP', 'Aux-pool LP share', 'Est. settlement residual'];
    rank.forEach((label, index) => {
      const at = displayLabels.indexOf(label);
      if (at === -1) return;
      rank.slice(0, index).forEach((before) => {
        const beforeAt = displayLabels.indexOf(before);
        if (beforeAt !== -1) expect(beforeAt).toBeLessThan(at);
      });
    });
    // the compact row keeps a single Manage link — no claim CTA, no claim voice cell
    expect(textOf(html)).not.toContain('Claim →');
    expect(html).not.toContain('pf-participation-row__voice');
  });

  it('an unpriced chain keeps the -- null slot with an SR-readable label', () => {
    const html = renderRow([
      {
        verse: verse(),
        genesis: null,
        holdings: null,
        chains: [
          {
            chainId: 84532,
            stage: 'locked',
            modes: ['standard'],
            holdings: { pol: 96.4, pt: 0, yt: 0, claimableYt: 0.25 },
            memecoinBalance: 0,
            valueUAsset: 410.2,
            entitlements: {
              feeUAsset: null,
              feePt: null,
              lpSharesValueUAsset: null,
              lpFeesLegs: null,
              lpFeesValueUAsset: null,
              leveragedPendingYt: null,
              settlementResidualUAsset: null,
              ownAuxLpValueUAsset: null,
              preorder: null,
            },
            prices: { ...PRICES, uAssetUsd: null },
          },
        ],
        totalUAsset: 410.2,
      },
    ]);
    expect(html).toContain('pf-participation-row__none');
    expect(html).toContain('Total unavailable');
  });

  it('no omnichain allocation bar renders — the chain switcher carries the cross-chain context', () => {
    const multi = renderRow([
      {
        verse: verse(),
        genesis: null,
        holdings: null,
        chains: [
          {
            chainId: 11155111,
            stage: 'locked',
            modes: ['standard'],
            holdings: { pol: 100, pt: 0, yt: 0, claimableYt: null },
            memecoinBalance: 0,
            valueUAsset: 100,
            entitlements: {
              feeUAsset: null,
              feePt: null,
              lpSharesValueUAsset: null,
              lpFeesLegs: null,
              lpFeesValueUAsset: null,
              leveragedPendingYt: null,
              settlementResidualUAsset: null,
              ownAuxLpValueUAsset: null,
              preorder: null,
            },
            prices: PRICES,
          },
          {
            chainId: 421614,
            stage: 'locked',
            modes: ['leverage'],
            holdings: { pol: 0, pt: 0, yt: 0, claimableYt: null },
            memecoinBalance: 0,
            valueUAsset: 300,
            entitlements: {
              feeUAsset: null,
              feePt: null,
              lpSharesValueUAsset: null,
              lpFeesLegs: null,
              lpFeesValueUAsset: null,
              leveragedPendingYt: null,
              settlementResidualUAsset: null,
              ownAuxLpValueUAsset: null,
              preorder: null,
            },
            prices: PRICES,
          },
        ],
        totalUAsset: 400,
      },
    ]);
    expect(multi).not.toContain('pf-participation-card__alloc');
    const single = renderRow([
      {
        verse: verse(),
        genesis: null,
        holdings: null,
        chains: [
          {
            chainId: 11155111,
            stage: 'locked',
            modes: ['standard'],
            holdings: { pol: 100, pt: 0, yt: 0, claimableYt: null },
            memecoinBalance: 0,
            valueUAsset: 100,
            entitlements: {
              feeUAsset: null,
              feePt: null,
              lpSharesValueUAsset: null,
              lpFeesLegs: null,
              lpFeesValueUAsset: null,
              leveragedPendingYt: null,
              settlementResidualUAsset: null,
              ownAuxLpValueUAsset: null,
              preorder: null,
            },
            prices: PRICES,
          },
        ],
        totalUAsset: 100,
      },
    ]);
    expect(single).not.toContain('pf-participation-card__alloc');
  });

  it('a legs-unreadable row keeps the legacy -- anatomy', () => {
    const html = renderZone([
      { verse: verse(), genesis: null, holdings: null, chains: null, totalUAsset: null },
    ]);
    expect(html).toContain('pf-participation-row__none');
  });

  it('a settled row with a preorder entitlement carries the preorder claim chip and the drawer amount', () => {
    const html = renderRow([
      {
        verse: verse(),
        genesis: null,
        holdings: null,
        chains: [
          {
            chainId: 421614,
            stage: 'locked',
            modes: [],
            holdings: { pol: 0, pt: 0, yt: 0, claimableYt: null },
            memecoinBalance: 0,
            valueUAsset: 0,
            entitlements: {
              feeUAsset: null,
              feePt: null,
              lpSharesValueUAsset: null,
              lpFeesLegs: null,
              lpFeesValueUAsset: null,
              ownAuxLpValueUAsset: null,
              leveragedPendingYt: null,
              settlementResidualUAsset: null,
              preorder: { claimableMemecoin: 173466.83 },
            },
            prices: PRICES,
          },
        ],
        totalUAsset: 0,
      },
    ]);
    const text = textOf(html);
    // the preorder marker lives on the claimable chips line, not the capital flags row;
    // the amount rides the drawer's preorder ledger row (claims execute from the drawer)
    expect(html).toContain('pf-participations__claims');
    expect(text).toContain('Preorder unlock');
    expect(text).toContain('173.47 K');
    expect(text).toContain('VOIC');
  });

  it('preorder presence with nothing claimable draws no preorder chip and stays on Manage', () => {
    const html = renderRow([
      {
        verse: verse(),
        genesis: null,
        holdings: null,
        chains: [
          {
            chainId: 421614,
            stage: 'locked',
            modes: [],
            holdings: { pol: 0, pt: 0, yt: 0, claimableYt: null },
            memecoinBalance: 0,
            valueUAsset: 0,
            entitlements: {
              feeUAsset: null,
              feePt: null,
              lpSharesValueUAsset: null,
              lpFeesLegs: null,
              lpFeesValueUAsset: null,
              leveragedPendingYt: null,
              settlementResidualUAsset: null,
              ownAuxLpValueUAsset: null,
              preorder: { claimableMemecoin: 0 },
            },
            prices: PRICES,
          },
        ],
        totalUAsset: 0,
      },
    ]);
    const text = textOf(html);
    expect(text).not.toContain('Preorder unlock');
    expect(text).not.toContain('+');
    // locked rows carry no Manage CTA (user ruling: the symbol link owns navigation)
    expect(text).not.toContain('Manage');
  });

  it('claimable chips line up on their own sub-line apart from the capital flags', () => {
    const html = renderRow([
      {
        verse: verse(),
        genesis: null,
        holdings: null,
        chains: [
          {
            chainId: 421614,
            stage: 'locked',
            modes: ['standard', 'leverage'],
            holdings: { pol: 0, pt: 0, yt: 0, claimableYt: 1.9 },
            memecoinBalance: 0,
            valueUAsset: 0,
            entitlements: {
              feeUAsset: 12.3,
              feePt: null,
              lpSharesValueUAsset: null,
              lpFeesLegs: [{ unit: 'UUSD', amount: 1.2 }],
              lpFeesValueUAsset: 1.2,
              ownAuxLpValueUAsset: null,
              leveragedPendingYt: 0.7,
              settlementResidualUAsset: null,
              preorder: { claimableMemecoin: 173466.83 },
            },
            prices: PRICES,
          },
        ],
        totalUAsset: 0,
      },
    ]);
    // capital composition stays on the identity flags; every claimable kind joins the
    // claims sub-line
    const flags =
      html.split('pf-participations__flags')[1]?.split('pf-participations__claims"')[0] ?? '';
    expect(flags).toContain('Standard Genesis');
    expect(flags).toContain('Leveraged Genesis');
    const claims =
      html.split('pf-participations__claims"')[1]?.split('pf-participation-row__total')[0] ?? '';
    const claimsText = textOf(claims);
    expect(claimsText).toContain('Claimable YT');
    expect(claimsText).toContain('Pending fees');
    expect(claimsText).toContain('Preorder unlock');
    // no claimable marker leaks back into the capital flags
    expect(flags).not.toContain('Preorder');
    expect(flags).not.toContain('Claimable YT');
  });

  it('a refund-stage ledger row renders in its own group with the preorder badge', () => {
    const html = renderZone([
      {
        verse: verse({ stage: 'refund' }),
        genesis: { total: 2000, normal: 0, leverage: 0, preorder: 2000, stakeRoute: false },
        holdings: null,
        chains: null,
      },
    ]);
    const text = textOf(html);
    expect(text).toContain('Refund');
    expect(text).toContain('Preorder');
    expect(text).toContain('2.00 K');
  });

  it('a settled row with a claimable preorder keeps the YT voice and carries the drawer preorder row', () => {
    const html = renderRow([
      {
        verse: verse(),
        genesis: null,
        holdings: null,
        chains: [
          {
            chainId: 421614,
            stage: 'locked',
            modes: ['standard'],
            holdings: { pol: 0, pt: 0, yt: 0, claimableYt: 1.9 },
            memecoinBalance: 0,
            valueUAsset: 0,
            entitlements: {
              feeUAsset: null,
              feePt: null,
              lpSharesValueUAsset: null,
              lpFeesLegs: null,
              lpFeesValueUAsset: null,
              ownAuxLpValueUAsset: null,
              leveragedPendingYt: null,
              settlementResidualUAsset: null,
              preorder: { claimableMemecoin: 173466.83 },
            },
            prices: PRICES,
          },
        ],
        totalUAsset: 0,
      },
    ]);
    const text = textOf(html);
    // the compact voice stays YT-first; the preorder amount lives in the drawer row
    expect(text).toContain('1.90');
    expect(text).toContain('Preorder unlock');
    expect(text).toContain('173.47 K');
    expect(text).toContain('VOIC');
  });

  it('an exhausted preorder draws no drawer preorder row', () => {
    const html = renderRow([
      {
        verse: verse(),
        genesis: null,
        holdings: null,
        chains: [
          {
            chainId: 421614,
            stage: 'locked',
            modes: ['standard'],
            holdings: { pol: 0, pt: 0, yt: 0, claimableYt: 1.9 },
            memecoinBalance: 0,
            valueUAsset: 0,
            entitlements: {
              feeUAsset: null,
              feePt: null,
              lpSharesValueUAsset: null,
              lpFeesLegs: null,
              lpFeesValueUAsset: null,
              ownAuxLpValueUAsset: null,
              leveragedPendingYt: null,
              settlementResidualUAsset: null,
              preorder: { claimableMemecoin: 0 },
            },
            prices: PRICES,
          },
        ],
        totalUAsset: 0,
      },
    ]);
    expect(textOf(html)).not.toContain('Preorder unlock');
  });

  it('a row whose only claimable is preorder counts into the claimable filter', () => {
    const html = renderZone([
      {
        verse: verse(),
        genesis: null,
        holdings: null,
        chains: [
          {
            chainId: 421614,
            stage: 'locked',
            modes: [],
            holdings: { pol: 0, pt: 0, yt: 0, claimableYt: null },
            memecoinBalance: 0,
            valueUAsset: 0,
            entitlements: {
              feeUAsset: null,
              feePt: null,
              lpSharesValueUAsset: null,
              lpFeesLegs: null,
              lpFeesValueUAsset: null,
              leveragedPendingYt: null,
              settlementResidualUAsset: null,
              ownAuxLpValueUAsset: null,
              preorder: { claimableMemecoin: 5 },
            },
            prices: PRICES,
          },
        ],
        totalUAsset: 0,
      },
    ]);
    expect(textOf(html)).toContain('Claimable (1)');
  });
});
