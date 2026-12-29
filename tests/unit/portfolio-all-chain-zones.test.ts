// @vitest-environment jsdom
// All-chain portfolio zones (the page's data never depends on the chain
// selector; the to-do zone carries the protection reminder and refund rows, nothing else): rows
// arrive from every landed chain. A chain-bound dialog receives ITS row's chain
// and the uAsset balance of that same chain (never the page chain's); a verse link carries
// `?chain=` so the verse page opens where the funds are; the same verse on two chains renders
// as two rows (the old `key={verse.id}` collapsed them).
import { createElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';

import type { CdpPosition, PortfolioAction, UsrSavings, VaultRow } from '@/lib/data/site-data';
import type { RefundHolding } from '../../components/portfolio/live-balances';
import { ActionZone } from '../../components/portfolio/action-zone';
import { AssetsZone } from '../../components/portfolio/assets-zone';
import { executionChainOf } from '../../components/portfolio/portfolio-dialogs';
import { withInTransit } from '../../components/portfolio/in-transit-total';
import { getCopy } from '../../components/global/copy';
import {
  protectionExitChain,
  protectionExitKey,
} from '../../components/portfolio/protection-exit-key';
import { RefundPanel } from '../../components/portfolio/refund-panel';
import {
  SavingsZone,
  StakedPositionsZone,
  VaultZone,
} from '../../components/portfolio/positions-zone';

// The shared refund claim flow is stubbed: the suite pins WHICH row the zone points it at.
const refundClaim = vi.hoisted(() => ({
  started: [] as Array<{ chainId: number; verseId: string; legs: unknown[] }>,
}));
vi.mock('../../components/verse/refund-claim', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../components/verse/refund-claim')>();
  return {
    ...actual,
    useRefundClaim: () => ({
      busy: false,
      resolveFailed: false,
      startClaim: async (input: { chainId: number; verseId: string; legs: unknown[] }) => {
        refundClaim.started.push(input);
        return 'confirmed';
      },
    }),
    RefundClaimDialogs: () => null,
  };
});
vi.mock('@/components/global/use-account-center', () => ({
  useAccountCenter: () => ({
    source: 'real',
    connected: true,
    address: '0xd769abf765b492c02b0eb633efba5456ba89b429',
    connectAction: () => undefined,
  }),
}));

// next/link is stubbed (unit scope: the href each row carries, not routing).
vi.mock('next/link', () => ({
  default: (props: Record<string, unknown>) => createElement('a', props),
}));
// The assets card's Bridge dialog reads the page-chain pick; the provider lives at the page shell.
vi.mock('@/components/global/page-chain-provider', () => ({
  usePageChain: () => ({ pageChainId: 421614, setPageChain: vi.fn() }),
}));
// The assets card's dialogs sit under the app router in production; unit scope has none.
vi.mock('next/navigation', () => ({
  usePathname: () => '/portfolio',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

type Captured = { kind: string; chainId: number | undefined; uAssetBalance: number | null };
const capture = vi.hoisted(() => {
  const seen: Captured[] = [];
  const record = (kind: string, props: Record<string, unknown>): ReactNode => {
    seen.push({
      kind,
      chainId: typeof props.chainId === 'number' ? props.chainId : undefined,
      uAssetBalance: typeof props.uAssetBalance === 'number' ? props.uAssetBalance : null,
    });
    return createElement('button', { 'data-dialog': kind }, props.triggerLabel as string);
  };
  return { seen, record };
});
vi.mock('../../components/portfolio/portfolio-dialogs', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../components/portfolio/portfolio-dialogs')>();
  return {
    ...actual,
    CdpRedeemDialog: (props: Record<string, unknown>) => capture.record('cdp', props),
    UsrSavingsDialog: (props: Record<string, unknown>) => capture.record('usr', props),
  };
});

const A = 11155111;
const B = 421614;

const savings = (chainId: number): UsrSavings => ({
  id: `usr:${chainId}:UUSD`,
  shareSymbol: 'sUUSD',
  uAssetSymbol: 'UUSD',
  chainId,
  chainName: `chain ${chainId}`,
  rate: 0.05,
  rateActive: true,
  capped: false,
  myShares: 10,
  myAssets: 10,
  usdPrice: 1,
  lastSettledAt: '2026-01-01T00:00:00Z',
});

const position = (chainId: number, positionId: number): CdpPosition => ({
  id: `sp:${chainId}:sUSDS:${positionId}`,
  chainId,
  chainName: `chain ${chainId}`,
  collateralSymbol: 'sUSDS',
  collateralAmount: 100,
  debt: 50,
  uAssetSymbol: 'UUSD',
  yieldSource: 'USDS',
  positionId,
  spAddress: '0x0000000000000000000000000000000000000001',
});

const vaultRow = (chainId: number): VaultRow => ({
  chainId,
  verse: { id: '7', symbol: 'RGAS3', name: 'Remote Gas Verify' },
  shareSymbol: 'vRGAS3',
  myShares: 12,
  apr7d: null,
  waitingTotal: 0,
  readyTotal: 3,
  readyUsd: null,
});

const balancesByChain = { [A]: { UUSD: 900 }, [B]: { UUSD: 11 } };

afterEach(() => {
  cleanup();
  capture.seen.length = 0;
});

describe('executionChainOf', () => {
  it('a chain-bound dialog executes on the row chain, else on the page chain', () => {
    expect(executionChainOf(B, A)).toBe(B);
    expect(executionChainOf(undefined, A)).toBe(A);
    expect(executionChainOf(undefined, null)).toBeNull();
  });
});

describe('protectionExitKey / protectionExitChain', () => {
  it('keys contexts per (verse, chain) so same-verse cards cannot overwrite each other', () => {
    expect(protectionExitKey('7', A)).toBe(`7:${A}`);
    expect(protectionExitKey('7', A)).not.toBe(protectionExitKey('7', B));
    expect(protectionExitKey('7', null)).toBe('7:');
  });

  it('executes on the card chain, falling back to the page chain only when absent', () => {
    expect(protectionExitChain(B, A)).toBe(B);
    expect(protectionExitChain(undefined, A)).toBe(A);
    expect(protectionExitChain(null, null)).toBeNull();
  });
});

describe('all-chain portfolio zones', () => {
  it('a savings card hands its dialog its own chain and that chain’s balance', () => {
    render(
      createElement(SavingsZone, {
        locale: 'en',
        usrSavings: [savings(A), savings(B)],
        uAssetBalances: {},
        uAssetBalancesByChain: balancesByChain,
      }),
    );
    expect(screen.getByRole('region', { name: 'Savings' })).toBeTruthy();
    expect(capture.seen).toEqual([
      { kind: 'usr', chainId: A, uAssetBalance: 900 },
      { kind: 'usr', chainId: A, uAssetBalance: 900 },
      { kind: 'usr', chainId: B, uAssetBalance: 11 },
      { kind: 'usr', chainId: B, uAssetBalance: 11 },
    ]);
  });

  it('a CDP row hands its redeem its own chain and balance; two chains bring the chain filter', () => {
    render(
      createElement(StakedPositionsZone, {
        locale: 'en',
        cdpPositions: [position(A, 1), position(B, 2)],
        uAssetBalances: {},
        uAssetBalancesByChain: balancesByChain,
      }),
    );
    expect(capture.seen).toHaveLength(0);
    const table = screen.getByRole('table');
    for (const button of within(table).getAllByRole('button', { name: /redeem/i })) {
      fireEvent.click(button);
    }
    expect(new Set(capture.seen.map((entry) => `${entry.chainId}:${entry.uAssetBalance}`))).toEqual(
      new Set([`${A}:900`, `${B}:11`]),
    );
    const filter = screen.getByRole('navigation', { name: /filter|chain/i });
    expect(within(filter).getAllByRole('button')).toHaveLength(3);
  });

  it('ranks CDP rows by debt, largest first, from a copy — the prop array keeps its order', () => {
    const C = 84532;
    const cdpPositions = [
      { ...position(A, 1), debt: 50 },
      { ...position(B, 2), debt: 900 },
      { ...position(C, 3), debt: 5 },
    ];
    render(createElement(StakedPositionsZone, { locale: 'en', cdpPositions, uAssetBalances: {} }));
    // The chain mark names each row (its logo is silent), so DOM order is row order
    const rowChains = within(screen.getByRole('table'))
      .getAllByLabelText(/^chain \d+$/)
      .map((mark) => mark.getAttribute('aria-label'));
    expect(rowChains).toEqual([`chain ${B}`, `chain ${A}`, `chain ${C}`]);
    expect(cdpPositions.map((row) => row.debt)).toEqual([50, 900, 5]);
  });

  it('SSR sample rows (no per-chain map) keep reading the flat balance map', () => {
    render(
      createElement(SavingsZone, {
        locale: 'en',
        usrSavings: [savings(A)],
        uAssetBalances: { UUSD: 42 },
      }),
    );
    expect(capture.seen.every((entry) => entry.uAssetBalance === 42)).toBe(true);
  });

  it('the same verse on two chains is two vault rows, each linking to its own chain', () => {
    render(createElement(VaultZone, { locale: 'en', vaultRows: [vaultRow(A), vaultRow(B)] }));
    const hrefs = screen
      .getAllByRole('link')
      .map((link) => link.getAttribute('href') ?? '')
      .filter((href) => href.length > 0);
    expect(hrefs.some((href) => href.includes('chain=11155111'))).toBe(true);
    expect(hrefs.some((href) => href.includes('chain=421614'))).toBe(true);
    expect(screen.getAllByLabelText('Ethereum Sepolia')).toHaveLength(2);
    expect(screen.getAllByLabelText('Arbitrum Sepolia')).toHaveLength(2);
  });

  it('names both portfolio zones and their tables for screen readers', () => {
    render(
      createElement(StakedPositionsZone, {
        locale: 'en',
        cdpPositions: [position(A, 1)],
        uAssetBalances: {},
      }),
    );
    expect(screen.getByRole('region', { name: 'Staked Positions' })).toBeTruthy();
    expect(screen.getByRole('table', { name: 'Staked Positions' })).toBeTruthy();
    cleanup();
    render(createElement(VaultZone, { locale: 'en', vaultRows: [vaultRow(A)] }));
    expect(screen.getByRole('region', { name: 'Yield Vault' })).toBeTruthy();
    expect(screen.getByRole('table', { name: 'Yield Vault' })).toBeTruthy();
  });

  const holding = (chainId: number, verseId: string): RefundHolding => ({
    chainId,
    verse: { id: verseId, symbol: 'RGAS3', name: 'Remote Gas Verify' },
    raiseAsset: 'UUSD',
    legs: [
      { kind: 'normal', amount: 10_000 },
      { kind: 'preorder', amount: 1_000 },
    ],
    amount: 11_000,
    usdPrice: 1,
  });

  it('the refund panel lists every (verse, chain) holding: legs, total, chain mark and claim', () => {
    render(
      createElement(RefundPanel, {
        locale: 'en',
        rows: [holding(A, '7'), holding(B, '8')],
        claimable: true,
        busy: false,
        onClaim: () => undefined,
      }),
    );
    expect(screen.getAllByRole('button', { name: 'Claim' })).toHaveLength(2);
    expect(screen.getAllByText('Standard funds 10,000 · Preorder 1,000')).toHaveLength(2);
    expect(screen.getAllByText('11,000')).toHaveLength(2);
    const hrefs = screen.getAllByRole('link').map((link) => link.getAttribute('href') ?? '');
    expect(hrefs[0]).toContain('chain=11155111');
    expect(hrefs[1]).toContain('chain=421614');
    expect(screen.getByLabelText('Ethereum Sepolia')).toBeTruthy();
    expect(screen.getByLabelText('Arbitrum Sepolia')).toBeTruthy();
  });

  it('no claim without a real wallet, and a click goes nowhere while a claim is running', () => {
    const { rerender } = render(
      createElement(RefundPanel, {
        locale: 'en',
        rows: [holding(B, '7')],
        claimable: false,
        busy: false,
        onClaim: () => undefined,
      }),
    );
    expect(screen.queryByRole('button', { name: 'Claim' })).toBeNull();
    const onClaim = vi.fn(() => undefined);
    rerender(
      createElement(RefundPanel, {
        locale: 'en',
        rows: [holding(B, '7')],
        claimable: true,
        busy: true,
        onClaim,
      }),
    );
    const button = screen.getByRole('button', { name: /^Claim/ }) as HTMLButtonElement;
    // Busy keeps the row's claim lit so the run in flight is visible: the lock is announced
    // (aria-busy / aria-disabled) and enforced in the handler, not by the native attribute.
    expect(button.disabled).toBe(false);
    expect(button.getAttribute('aria-busy')).toBe('true');
    expect(button.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(button);
    expect(onClaim).not.toHaveBeenCalled();
  });

  it('refund rows alone still open the to-do zone: heading, then the ledger, no alert card', () => {
    const { container } = render(
      createElement(ActionZone, { locale: 'en', actions: [], refunds: [holding(B, '7')] }),
    );
    const zone = container.querySelector('#pf-actions') as HTMLElement;
    expect(within(zone).getByText('Needs Attention')).toBeTruthy();
    expect(within(zone).getByText('Genesis Refund Ready')).toBeTruthy();
    expect(within(zone).getByText('11,000')).toBeTruthy();
    expect(zone.querySelector('.pf-action')).toBeNull();
  });

  it('with both kinds the protection card comes first and the refund ledger under it', () => {
    const action: PortfolioAction = {
      kind: 'protection',
      chainId: A,
      verse: { id: '9', symbol: 'E2E7', name: 'Nonce7 E2E Verse', raiseAsset: 'UUSD' },
      deadline: new Date(Date.now() + 3_600_000).toISOString(),
      remainingMs: 3_600_000,
      amount: 1_200,
    };
    const { container } = render(
      createElement(ActionZone, { locale: 'en', actions: [action], refunds: [holding(B, '7')] }),
    );
    const zone = container.querySelector('#pf-actions') as HTMLElement;
    const children = [...zone.children].map((child) => child.className);
    expect(children[0]).toContain('section-heading');
    expect(children[1]).toContain('pf-actions__list');
    expect(children[2]).toContain('pf-actions__panel');
  });

  it('the claim points the shared flow at the clicked row — chain, verse and legs', () => {
    const legs: RefundHolding['legs'] = [{ kind: 'leverage', amount: 500 }];
    render(
      createElement(ActionZone, {
        locale: 'en',
        actions: [],
        refunds: [
          {
            chainId: B,
            verse: { id: '9', symbol: 'OSMK', name: 'Osmium' },
            raiseAsset: 'UUSD',
            legs,
            amount: 500,
            usdPrice: 1,
          },
        ],
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Claim' }));
    expect(refundClaim.started).toEqual([{ chainId: B, verseId: '9', legs }]);
  });

  it('nothing to show = no to-do zone at all', () => {
    const { container } = render(createElement(ActionZone, { locale: 'en', actions: [] }));
    expect(container.querySelector('#pf-actions')).toBeNull();
  });
});

// The card header's right slot: while a transfer is on its way the asset count gives way to the
// cross-chain status button; with nothing on its way neither the count nor the button shows.
describe('AssetsZone header entry', () => {
  const row = {
    assetId: 'live:uasset:UETH',
    symbol: 'UETH',
    kind: 'uasset' as const,
    bridgeable: true,
    usdPrice: 1,
    total: 1,
    psm: null,
    chains: [{ chainId: 84532, chainName: 'Base Sepolia', amount: 1 }],
  };
  const ZONE_PROPS = {
    locale: 'en' as const,
    chains: [],
    psmByChain: {},
    reserveBalancesByChain: {},
    uAssetBalancesByChain: {},
    defaultChainId: 421614,
  };
  const view = () => ({
    version: 1 as const,
    id: '0x1234'.padEnd(66, '0'),
    kind: 'bridge' as const,
    account: '0xabc',
    srcChainId: 421614,
    dstChainId: 84532,
    srcEid: 40231,
    dstEid: 40245,
    token: '0x1',
    symbol: 'UETH',
    tokenKind: 'uasset' as const,
    amountLD: '1000000000000000000',
    decimals: 18,
    broadcastAt: Date.now(),
    confirmedAt: Date.now(),
    nonce: 7,
    guid: null,
    sender: null,
    receiver: null,
    state: 'transit' as const,
    arrivedAt: null,
    deliveredTxHash: null,
    phase: 'transit' as const,
    sentAgoMs: 1_000,
  });

  it('replaces the asset count with the status button while a transfer is on its way', () => {
    const { container } = render(
      createElement(AssetsZone, {
        ...ZONE_PROPS,
        assets: withInTransit([row], [view()], { UETH: 1 }),
        transfers: [view()],
      }),
    );
    const bar = container.querySelector('.pf-assets .pf-panel__bar')!;
    expect(bar.querySelector('.cc-button')).toBeTruthy();
    expect(bar.textContent).toBe(getCopy('en').portfolio.assets.balancesLabel); // 顶栏只剩 BALANCES，没有条数
  });
  it('keeps the button available while recent arrivals are in history', () => {
    const history = {
      ...view(),
      state: 'arrived' as const,
      phase: 'arrived' as const,
      arrivedAt: Date.now(),
    };
    const { container } = render(
      createElement(AssetsZone, {
        ...ZONE_PROPS,
        assets: withInTransit([row], [history], { UETH: 1 }),
        transfers: [history],
      }),
    );
    const bar = container.querySelector('.pf-assets .pf-panel__bar')!;
    const button = bar.querySelector('.cc-button');
    expect(button).toBeTruthy();
    expect(button!.getAttribute('aria-label')).toBe(
      getCopy('en').portfolio.assets.transferButtonHistory,
    );
  });
  it('shows neither the count nor the button when nothing is on its way', () => {
    const { container } = render(
      createElement(AssetsZone, {
        ...ZONE_PROPS,
        assets: withInTransit([row], [], { UETH: 1 }),
        transfers: [],
      }),
    );
    const bar = container.querySelector('.pf-assets .pf-panel__bar')!;
    expect(bar.querySelector('.cc-button')).toBeNull();
    expect(bar.textContent).toBe(getCopy('en').portfolio.assets.balancesLabel);
  });
});
