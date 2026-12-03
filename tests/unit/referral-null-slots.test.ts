// ReferralPage view-layer null-slot guards (onchain degradation): the adapter emits
// referralCode/ratePercent null on the onchain build and keeps the three per-referrer KPI
// scalars null until their reads are wired; the page must hide the link panel, an unknown
// stat cell (incl. the whole stats cluster when every cell is unknown), the split bar's
// you/protocol share and the {rate}-bearing step — never a fabricated 0% split, an
// empty-code /ref/ link or a $0 KPI. user-data-gate.test.ts renders this page only with
// sample data (code/rate always present), so these branches had no pin.
import { createElement, type ReactNode } from 'react';
import { renderToPipeableStream } from 'react-dom/server';
import { Writable } from 'node:stream';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// Same as user-data-gate.test: the three header widgets depend on App Router /
// wallet context; stub them out to finish SSR render in a node environment
vi.mock('@/components/global/chain-selector-dialog', () => ({
  ChainSelectorDialog: () => createElement('div', { 'data-testid': 'chain-stub' }),
}));
vi.mock('@/components/global/wallet-control', () => ({
  WalletControl: () => createElement('div', { 'data-testid': 'wallet-stub' }),
}));
vi.mock('@/components/global/locale-menu', () => ({
  LocaleMenu: () => createElement('div', { 'data-testid': 'locale-stub' }),
}));

// Connected: the link panel and stats cluster sit inside UserDataGate — the null-slot
// guards only become observable with the gate open
let mockConnected = false;
vi.mock('@/components/global/use-account-center', () => ({
  useAccountCenter: () => ({ connected: mockConnected }),
}));

// Controllable onchain-empty referral: null (read unknown) vs 0 (owner-legal configuration) —
// the two states the view must never conflate, for the rate and for all three KPI scalars
const referralState = vi.hoisted(() => ({
  ratePercent: null as number | null,
  totalEarnedUsd: null as number | null,
  pendingUsd: null as number | null,
  friendsCount: null as number | null,
}));
vi.mock('@/lib/data/site-data', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/data/site-data')>();
  return {
    ...actual,
    getReferral: async () => ({
      owner: '',
      referralCode: null,
      ratePercent: referralState.ratePercent,
      totalEarnedUsd: referralState.totalEarnedUsd,
      pendingUsd: referralState.pendingUsd,
      friendsCount: referralState.friendsCount,
      earned: [],
      pending: [],
      transactions: [],
      friends: [],
    }),
    getDisplayAccount: async () => ({ address: null }),
  };
});

import { ReferralPage } from '../../components/referral/referral-page';

// Same streaming render as user-data-gate.test: the page tree embeds async children
// (OutrunShell), so legacy renderToString throws on suspension
function renderAsync(node: ReactNode): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    let html = '';
    const sink = new Writable({
      write(chunk, _enc, cb) {
        html += chunk;
        cb();
      },
    });
    const { pipe } = renderToPipeableStream(node, {
      onAllReady() {
        pipe(sink);
        sink.end(() => resolve(html));
      },
      onError(e) {
        reject(e instanceof Error ? e : new Error(String(e)));
      },
    });
  });
}

describe('referral view-layer null-slot guards (onchain degradation)', () => {
  beforeEach(() => {
    referralState.ratePercent = null;
    referralState.totalEarnedUsd = null;
    referralState.pendingUsd = null;
    referralState.friendsCount = null;
  });

  it('unknown rate and KPIs: hides link panel, stats cluster, you/protocol share and the {rate} step', async () => {
    mockConnected = true;
    const html = await renderAsync(await ReferralPage({ locale: 'en', host: 'localhost:3000' }));
    // empty code → the whole link panel stays out (never an empty-code /ref/ link)
    expect(html).not.toContain('ref-link');
    // every cell unknown → the cluster itself drops (no empty panel frame, no $0 KPI)
    expect(html).not.toContain('ref-stats');
    expect(html).not.toContain('Total Earned');
    expect(html).not.toContain('Pending Rebates');
    expect(html).not.toContain('Friends Referred');
    // unknown rate → no "Rebate Rate" cell
    expect(html).not.toContain('Rebate Rate');
    // split degrades to the fixed LP share only — no fabricated you/protocol segments
    expect(html).toContain('aria-label="LP 65%"');
    expect(html).not.toContain('ref-split__seg--protocol');
    expect(html).not.toContain('ref-split__seg--you');
    expect(html).not.toContain('ref-split__dot--protocol');
    expect(html).not.toContain('ref-split__dot--you');
    // the rate-bearing step drops; numbering stays contiguous (01, 02)
    expect(html).not.toContain('You Earn');
    expect(html).toContain('>02<');
    expect(html).not.toContain('>03<');
    // the mechanism intro itself stays
    expect(html).toContain('ref-how');
    expect(html).toContain('ref-split');
    mockConnected = false;
  });

  it('owner-legal 0% renders honestly, never conflated with the null slot', async () => {
    mockConnected = true;
    referralState.ratePercent = 0;
    const html = await renderAsync(await ReferralPage({ locale: 'en', host: 'localhost:3000' }));
    expect(html).toContain('Rebate Rate');
    expect(html).toContain('You Earn 0%');
    expect(html).toContain('aria-label="LP 65% · Protocol 35% · You 0%"');
    // the cluster stays because the rate is readable, but the unwired KPI cells drop
    expect(html).toContain('ref-stats');
    expect(html).not.toContain('Total Earned');
    expect(html).not.toContain('Pending Rebates');
    expect(html).not.toContain('Friends Referred');
    // exactly one cell remains — no placeholder cell is kept for the unknown reads
    expect(html.match(/ref-stats__label/g)?.length).toBe(1);
    // the code has no on-chain source at any rate — the panel stays hidden
    expect(html).not.toContain('ref-link');
    mockConnected = false;
  });

  it('readable zero KPI renders honestly, never conflated with the null slot', async () => {
    mockConnected = true;
    // A wired read can legitimately return 0 (e.g. a fresh referrer): that is a real reading,
    // not an unknown one — the three cells and their $0/0 values must stay
    referralState.totalEarnedUsd = 0;
    referralState.pendingUsd = 0;
    referralState.friendsCount = 0;
    const html = await renderAsync(await ReferralPage({ locale: 'en', host: 'localhost:3000' }));
    expect(html).toContain('ref-stats');
    expect(html).toContain('Total Earned');
    expect(html).toContain('Pending Rebates');
    expect(html).toContain('Friends Referred');
    expect(html).toContain('<strong class="ref-stats__value">0</strong>');
    // three readable cells (the odd count the ≤54rem layout lets span its last row)
    expect(html.match(/ref-stats__label/g)?.length).toBe(3);
    // the rate is still unknown → its cell stays out
    expect(html).not.toContain('Rebate Rate');
    mockConnected = false;
  });
});
