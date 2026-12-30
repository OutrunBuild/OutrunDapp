// @vitest-environment jsdom
// b07-6: with the Claimable filter selected, claiming the last claimable row drops
// claimableCount to 0: filterToggle turned null (the All button vanished) while claimableOnly
// stayed true and `visible` filtered every row out — an empty section with no way back to All.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  ParticipationsZone,
  type ParticipationCandidate,
} from '../../components/portfolio/participations-zone';
import { getCopy } from '../../components/global/copy';

const A = '0x0000000000000000000000000000000000000001';
const UASSET = '0x00000000000000000000000000000000000000b1';
const MEME = '0x00000000000000000000000000000000000000b2';
const POL = '0x00000000000000000000000000000000000000b3';
const PT = '0x00000000000000000000000000000000000000b4';
const YT = '0x00000000000000000000000000000000000000b5';
const CHAIN = 11155111;

const candidate = (id = '8'): ParticipationCandidate => ({
  id,
  symbol: 'CLM',
  name: 'Claimable',
  stage: 'locked',
  raiseAsset: 'UUSD',
  endsAt: null,
  unlockAt: null,
  unlockedAt: null,
  execChain: CHAIN,
});

const H = vi.hoisted(() => ({ claimed: false, scans: 0 }));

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
        if (contracts.some((c) => c.functionName === 'userGenesisData')) H.scans += 1;
        return contracts.map((c) => {
          const ok = (result: unknown) => ({ status: 'success', result });
          const fail = () => ({ status: 'failure' });
          switch (c.functionName) {
            case 'userGenesisData':
              return ok([100n * 10n ** 18n, false, false]);
            case 'userPreorderData':
              return ok([0n, 0n, false]);
            case 'getUserLeveragedDebt':
              return ok(0n);
            case 'getUAssetByVerseId':
              return ok(UASSET);
            case 'decimals':
              return ok(18);
            case 'getMemeverseByVerseId':
              return ok([
                'Verse',
                'CLM',
                'uri',
                'desc',
                UASSET,
                2,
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
              return ok(200n * 10n ** 18n);
            case 'totalNormalClaimableYT':
              return ok(100n * 10n ** 18n);
            case 'normalYTClaimed':
              return ok(H.claimed);
            case 'balanceOf': {
              const addr = c.address.toLowerCase();
              if (addr === PT.toLowerCase()) return ok(10n * 10n ** 18n);
              if (addr === YT.toLowerCase()) return ok(5n * 10n ** 18n);
              if (addr === POL.toLowerCase()) return ok(1n * 10n ** 18n);
              return ok(0n);
            }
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
      async readContract() {
        return 0n;
      },
    },
  }),
}));
vi.mock('../../components/portfolio/participation-claim-dialog', () => ({
  ParticipationClaimDialog: ({
    onSuccess,
    onDismiss,
  }: {
    onSuccess: () => void;
    onDismiss: () => void;
  }) =>
    createElement(
      'div',
      { role: 'dialog' },
      createElement(
        'button',
        {
          type: 'button',
          onClick: () => {
            H.claimed = true;
            onSuccess();
            onDismiss();
          },
        },
        'confirm-claim',
      ),
    ),
}));

afterEach(() => {
  cleanup();
  H.claimed = false;
  H.scans = 0;
});

describe('p11 b07-6: claimable-only filter after the last claimable is claimed', () => {
  it('does not strand the user on an empty filtered section with the All button gone', async () => {
    const copy = getCopy('en').portfolio.participations;
    const view = render(
      createElement(ParticipationsZone, { locale: 'en', candidates: [candidate('801')], rows: [] }),
    );
    const filterBtn = await screen.findByRole('button', {
      name: `${copy.filterClaimable} (1)`,
    });
    fireEvent.click(filterBtn);
    fireEvent.click(screen.getByRole('button', { name: copy.expandEntitlements }));
    fireEvent.click(await screen.findByRole('button', { name: copy.claimTile }));
    fireEvent.click(await screen.findByRole('button', { name: 'confirm-claim' }));
    await waitFor(() => expect(H.scans).toBe(2));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
    expect(H.claimed).toBe(true);
    expect(view.container.querySelector('.pf-participations')).not.toBeNull();
    const allBtn = screen.queryByRole('button', { name: copy.filterAll });
    const rows = view.container.querySelectorAll('.pf-participation-row');
    // With zero claimable rows left the claimable-only filter falls back to All: the row is
    // rendered again (and there is no orphaned filter state with the All control gone).
    expect(allBtn).toBeNull();
    expect(rows).toHaveLength(1);
  });
});
