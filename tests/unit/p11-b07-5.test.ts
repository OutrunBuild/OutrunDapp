// @vitest-environment jsdom
// b07-5: failed POL/PT/YT balance legs and a failed memecoin balanceOf read were fabricated as
// zero: participationHoldings returned null (unknown), the position build filled `?? 0`, and
// participationValueUAsset pushed priced zero legs so the row rendered ≈$0.00 / `0 SYMBOL`
// instead of a null slot/row (AGENTS.md §4; portfolio.md:12 "任一余额腿读取失败=整行不渲染").
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  ParticipationsZone,
  type ParticipationCandidate,
} from '../../components/portfolio/participations-zone';
import { getCopy } from '../../components/global/copy';

const A = '0x0000000000000000000000000000000000000001';
const UASSET = '0x00000000000000000000000000000000000000a1';
const MEME = '0x00000000000000000000000000000000000000a2';
const POL = '0x00000000000000000000000000000000000000a3';
const PT = '0x00000000000000000000000000000000000000a4';
const YT = '0x00000000000000000000000000000000000000a5';
const CHAIN = 11155111;

const candidate = (id = '7'): ParticipationCandidate => ({
  id,
  symbol: 'VCH',
  name: 'Voucher',
  stage: 'locked',
  raiseAsset: 'UUSD',
  endsAt: null,
  unlockAt: null,
  unlockedAt: null,
  execChain: CHAIN,
});

type Scenario = {
  userFund: bigint;
  pol?: bigint;
  pt?: bigint;
  yt?: bigint;
  failBalances?: boolean;
  memecoin?: bigint;
  failMemecoin?: boolean;
  failFeeState?: boolean;
};

const H = vi.hoisted(() => ({ scenario: null as Scenario | null, scans: 0 }));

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
        contracts: Array<{ address: string; functionName: string; args?: unknown[] }>;
      }) {
        const s = H.scenario as Scenario;
        if (contracts.some((c) => c.functionName === 'userGenesisData')) H.scans += 1;
        return contracts.map((c) => {
          const ok = (result: unknown) => ({ status: 'success', result });
          const fail = () => ({ status: 'failure' });
          switch (c.functionName) {
            case 'userGenesisData':
              return ok([s.userFund, false, false]);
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
                'VCH',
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
              return ok(1000n * 10n ** 18n);
            case 'totalNormalClaimableYT':
              return ok(0n);
            case 'normalYTClaimed':
              return ok(true);
            case 'balanceOf': {
              const addr = c.address.toLowerCase();
              if (addr === MEME.toLowerCase()) {
                return s.failMemecoin ? fail() : ok(s.memecoin ?? 0n);
              }
              if (s.failBalances) return fail();
              if (addr === PT.toLowerCase()) return ok(s.pt ?? 0n);
              if (addr === YT.toLowerCase()) return ok(s.yt ?? 0n);
              if (addr === POL.toLowerCase()) return ok(s.pol ?? 0n);
              return fail();
            }
            case 'normalFeeStates':
              return s.failFeeState ? fail() : ok([0n, 0n]);
            case 'userNormalFeeClaims':
              return s.failFeeState ? fail() : ok([0n, 0n]);
            case 'getLendMarket':
              return fail();
            case 'totalInterestPaid':
              return ok(0n);
            case 'getTotalLeveragedInterest':
              return fail();
            case 'getTotalLeveragedDebt':
              return ok(0n);
            case 'auxiliaryLiquidities':
              return ok([0n, 0n, 0n]);
            case 'quoteExactAmountsForLiquidity': {
              return ok([10n ** 18n, 10n ** 18n]);
            }
            case 'previewClaimableFees':
              return ok([0n, 0n]);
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
  ParticipationClaimDialog: () => null,
}));

afterEach(() => {
  cleanup();
  H.scenario = null;
  H.scans = 0;
});

const zone = (candidates: ParticipationCandidate[]) =>
  createElement(ParticipationsZone, { locale: 'en', candidates, rows: [] });

describe('p11 b07-5: failed balance reads are never fabricated as zero', () => {
  it('a locked row with failed POL/PT/YT balance legs is not valued as ≈$0', async () => {
    H.scenario = {
      userFund: 10n ** 18n,
      failBalances: true,
      failMemecoin: true,
      failFeeState: true,
    };
    const view = render(zone([candidate('701')]));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    const row = view.container.querySelector('.pf-participation-row');
    // portfolio.md:12: any failed balance leg omits the whole row instead of rendering ≈$0.
    expect(row).toBeNull();
    expect(view.container.textContent ?? '').not.toMatch(/≈\s*\$0(\.0+)?/);
  });

  it('a failed memecoin balanceOf is not rendered as 0 VCH in the holdings row', async () => {
    H.scenario = {
      userFund: 10n ** 18n,
      pol: 1n * 10n ** 18n,
      pt: 0n,
      yt: 0n,
      memecoin: 0n,
      failMemecoin: true,
      failFeeState: true,
    };
    const copy = getCopy('en').portfolio.participations;
    const view = render(zone([candidate('702')]));
    const expand = await screen.findByRole('button', { name: copy.expandEntitlements });
    fireEvent.click(expand);
    const rowText = view.container.textContent ?? '';
    expect(rowText).not.toMatch(/0(\.0+)?\s*VCH/);
  });
});
