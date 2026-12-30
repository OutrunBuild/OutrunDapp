// @vitest-environment jsdom
// add-01: a wallet with only a preorder position (userPreorderData funds/claimed > 0, no
// genesis/leverage, zero POL/PT/YT balances) was dropped from the participations fold because
// the position row required holdings || position while piece.preorder never counted.
// portfolio.md:12: "userPreorderData（funds/claimed 任一>0=有仓位）... CTA 与可领筛选计数纳入".
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  ParticipationsZone,
  type ParticipationCandidate,
} from '../../components/portfolio/participations-zone';
import { getCopy } from '../../components/global/copy';

const A = '0x0000000000000000000000000000000000000001';
const UASSET = '0x00000000000000000000000000000000000000c1';
const MEME = '0x00000000000000000000000000000000000000c2';
const POL = '0x00000000000000000000000000000000000000c3';
const PT = '0x00000000000000000000000000000000000000c4';
const YT = '0x00000000000000000000000000000000000000c5';
const CHAIN = 11155111;

const candidate: ParticipationCandidate = {
  id: '901',
  symbol: 'PRE',
  name: 'PreorderOnly',
  stage: 'locked',
  raiseAsset: 'UUSD',
  endsAt: null,
  unlockAt: null,
  unlockedAt: null,
  execChain: CHAIN,
};

const H = vi.hoisted(() => ({
  preorderReads: 0,
  stage: 2,
  claimable: 50n * 10n ** 18n,
  failClaimable: false,
}));

vi.mock('../../components/global/use-account-center', () => ({
  useAccountCenter: () => ({ source: 'real', connected: true, address: A }),
}));
vi.mock('../../lib/web3/browser-rpc', () => ({ browserReadChainIds: () => [CHAIN] }));
vi.mock('../../components/global/wallet-provider-reader', () => ({
  browserReaderFor: () => ({
    addresses: { MemeverseLauncher: A, POLend: A, POLSplitter: A, MemeverseSwapRouter: A },
    client: {
      async multicall({
        contracts,
      }: {
        contracts: Array<{ address: string; functionName: string }>;
      }) {
        return contracts.map((c) => {
          const ok = (result: unknown) => ({ status: 'success', result });
          const fail = () => ({ status: 'failure' });
          switch (c.functionName) {
            case 'userGenesisData':
              return ok([0n, false, false]);
            case 'userPreorderData':
              return ok([500n * 10n ** 18n, 0n, false]); // standalone preorder, no genesis
            case 'getUserLeveragedDebt':
              return ok(0n);
            case 'getUAssetByVerseId':
              return ok(UASSET);
            case 'decimals':
              return ok(18);
            case 'getMemeverseByVerseId':
              return ok([
                'Verse',
                'PRE',
                'uri',
                'desc',
                UASSET,
                H.stage,
                false,
                MEME,
                POL,
                A,
                A,
                0n,
                0n,
                [],
              ]);
            case 'getPTAndYTAndPOL':
              return ok([PT, YT, POL]);
            case 'totalNormalFunds':
              return ok(1000n * 10n ** 18n);
            case 'totalNormalClaimableYT':
              return ok(0n);
            case 'normalYTClaimed':
              return ok(false);
            case 'balanceOf':
              return ok(0n); // empty voucher balances
            case 'normalFeeStates':
            case 'userNormalFeeClaims':
            case 'getLendMarket':
            case 'getTotalLeveragedInterest':
              return fail();
            case 'totalInterestPaid':
            case 'getTotalLeveragedDebt':
              return ok(0n);
            case 'auxiliaryLiquidities':
              return ok([0n, 0n, 0n]);
            default:
              return fail();
          }
        });
      },
      async getLogs() {
        return [];
      },
      async readContract({ functionName }: { functionName: string }) {
        if (functionName === 'claimablePreorderMemecoin') {
          H.preorderReads += 1;
          if (H.failClaimable) throw new Error('rpc failed');
          return H.claimable;
        }
        return 0n;
      },
    },
  }),
}));
vi.mock('../../components/portfolio/participation-claim-dialog', () => ({
  ParticipationClaimDialog: () => null,
}));

afterEach(() => {
  cleanup();
  H.preorderReads = 0;
  H.stage = 2;
  H.claimable = 50n * 10n ** 18n;
  H.failClaimable = false;
});

describe('p11 add-01: preorder-only locked participant', () => {
  it('keeps a standalone preorder row and its claimable memecoin entitlement', async () => {
    const copy = getCopy('en').portfolio.participations;
    const view = render(
      createElement(ParticipationsZone, { locale: 'en', candidates: [candidate], rows: [] }),
    );
    // The scan reached the preorder entitlement read (claimablePreorderMemecoin) — the piece
    // carries `preorder` and is dropped only by the holdings/position fold filter.
    await waitFor(() => expect(H.preorderReads).toBeGreaterThanOrEqual(1));
    // Expected: the locked row exists (preorder funds > 0 = a position).
    const expand = await screen.findByRole('button', { name: copy.expandEntitlements });
    const row = view.container.querySelector('.pf-participation-row');
    expect(row).not.toBeNull();
    // Row claim marker carries the preorder entitlement.
    expect(row?.textContent).toContain(copy.pendingPreorder);
    // Drawer tile shows the claimable memecoin amount (50 PRE).
    fireEvent.click(expand);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(view.container.textContent).toContain('50');
    expect(view.container.textContent).toContain('PRE');
    // Claimable filter count includes the preorder claimable.
    expect(screen.getByRole('button', { name: `${copy.filterClaimable} (1)` })).toBeTruthy();
  });

  it('keeps an unlocked preorder-only row with its claimable entitlement', async () => {
    H.stage = 3; // Unlocked
    const copy = getCopy('en').portfolio.participations;
    const view = render(
      createElement(ParticipationsZone, { locale: 'en', candidates: [candidate], rows: [] }),
    );
    await waitFor(() => expect(H.preorderReads).toBeGreaterThanOrEqual(1));
    const row = await waitFor(() => {
      const found = view.container.querySelector('.pf-participation-row');
      if (found == null) throw new Error('row not rendered');
      return found;
    });
    expect(row.textContent).toContain(copy.pendingPreorder);
    expect(screen.getByRole('button', { name: `${copy.filterClaimable} (1)` })).toBeTruthy();
  });

  it('keeps the row with a badge and a null claimable voice when the claimable read fails', async () => {
    H.failClaimable = true;
    const copy = getCopy('en').portfolio.participations;
    const view = render(
      createElement(ParticipationsZone, { locale: 'en', candidates: [candidate], rows: [] }),
    );
    await waitFor(() => expect(H.preorderReads).toBeGreaterThanOrEqual(1));
    const row = await waitFor(() => {
      const found = view.container.querySelector('.pf-participation-row');
      if (found == null) throw new Error('row not rendered');
      return found;
    });
    // Badge stays; the amount voice slot is null and no claimable count is fabricated.
    expect(row.textContent).toContain(copy.pendingPreorder);
    expect(row.textContent).not.toContain('50 PRE');
    expect(screen.queryByRole('button', { name: `${copy.filterClaimable} (1)` })).toBeNull();
  });
});
