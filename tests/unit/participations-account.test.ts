// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createElement, useLayoutEffect } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  getLiveZonePresenceSnapshot,
  publishLiveParticipations,
} from '../../components/global/live-presence';
import { getCopy } from '../../components/global/copy';
import {
  ParticipationsZone,
  type ParticipationCandidate,
} from '../../components/portfolio/participations-zone';
import {
  publishParticipationUsdTotal,
  useParticipationUsdTotal,
} from '../../components/portfolio/participation-total';
import type { ParticipationClaimIntent } from '../../components/portfolio/participation-claim-dialog';

const A = '0x0000000000000000000000000000000000000001';
const B = '0x0000000000000000000000000000000000000002';
const UASSET = '0x0000000000000000000000000000000000000003';
const MEMECOIN = '0x0000000000000000000000000000000000000004';
const POL_TOKEN = '0x0000000000000000000000000000000000000005';
const CHAIN = 11155111;
const wallet = { source: 'real', connected: true, address: A };
const candidates: ParticipationCandidate[] = [
  {
    id: '7',
    symbol: 'VCH',
    name: 'Voucher',
    stage: 'locked',
    raiseAsset: 'UUSD',
    endsAt: null,
    unlockAt: null,
    unlockedAt: null,
    execChain: CHAIN,
  },
];
let gate: Promise<void> | null = null;
const scans = vi.fn();
const scanBatches: string[][] = [];
let failMemeTuple = false;

vi.mock('../../components/global/use-account-center', () => ({ useAccountCenter: () => wallet }));
vi.mock('../../lib/web3/browser-rpc', () => ({ browserReadChainIds: () => [CHAIN] }));
vi.mock('../../components/global/wallet-provider-reader', () => ({
  browserReaderFor: () => ({
    addresses: { MemeverseLauncher: A, POLend: B, POLSplitter: A },
    client: {
      async multicall({ contracts }: { contracts: { functionName: string }[] }) {
        scanBatches.push(contracts.map((contract) => contract.functionName));
        if (contracts.some((c) => c.functionName === 'userGenesisData')) scans();
        if (gate) await gate;
        const values: Record<string, unknown> = {
          userGenesisData: [1n, false, false],
          userPreorderData: [1n, 0n, false],
          getPTAndYTAndPOL: [A, B, A],
          totalNormalFunds: 1n,
          totalNormalClaimableYT: 0n,
          normalYTClaimed: false,
          balanceOf: 10n ** 18n,
        };
        if (!failMemeTuple) {
          const tuple = Array(16).fill(0n);
          tuple[4] = UASSET;
          tuple[5] = 2n;
          tuple[7] = MEMECOIN;
          tuple[8] = POL_TOKEN;
          values.getMemeverseByVerseId = tuple;
        }
        return contracts.map(({ functionName }) =>
          functionName in values
            ? { status: 'success', result: values[functionName] }
            : { status: 'failure' },
        );
      },
      readContract: async ({ account }: { account: string }) =>
        (account === A ? 4n : 9n) * 10n ** 18n,
    },
  }),
}));
vi.mock('../../components/portfolio/participation-claim-dialog', () => ({
  ParticipationClaimDialog: ({ intent }: { intent: ParticipationClaimIntent }) =>
    createElement('div', { role: 'dialog' }, intent.legs[0]?.amount),
}));

const copy = getCopy('en').portfolio.participations;
const zone = () => createElement(ParticipationsZone, { locale: 'en', candidates, rows: [] });

afterEach(() => {
  cleanup();
  wallet.address = A;
  wallet.connected = true;
  gate = null;
  failMemeTuple = false;
  publishLiveParticipations(false);
});

describe('live participation scope', () => {
  it('switches accounts without committing the prior rows, open claim or presence while waiting', async () => {
    const commits: boolean[] = [];
    function Page() {
      useLayoutEffect(() => {
        commits.push(document.querySelector('#pf-participations') != null);
      });
      return zone();
    }
    const view = render(createElement(Page));
    fireEvent.click(await screen.findByRole('button', { name: copy.expandEntitlements }));
    fireEvent.click(screen.getByRole('button', { name: copy.claimTile }));
    expect(Number(screen.getByRole('dialog').textContent)).toBe(4);
    expect(getLiveZonePresenceSnapshot()).toBe(true);

    const pending = Promise.withResolvers<void>();
    gate = pending.promise;
    wallet.address = B;
    commits.length = 0;
    view.rerender(createElement(Page));
    expect.soft(commits[0]).toBe(false);
    expect.soft(screen.queryByRole('dialog')).toBeNull();
    expect.soft(getLiveZonePresenceSnapshot()).toBe(false);
    await act(async () => pending.resolve());
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: copy.expandEntitlements }));
    fireEvent.click(screen.getByRole('button', { name: copy.claimTile }));
    expect(Number(screen.getByRole('dialog').textContent)).toBe(9);
  });

  it('shares an in-flight scan with equal RSC heads but never across focus, changed heads or a settled read', async () => {
    const pending = Promise.withResolvers<void>();
    gate = pending.promise;
    scans.mockClear();
    const page = (name: string) =>
      createElement(ParticipationsZone, {
        locale: 'en',
        candidates: candidates.map((head) => ({ ...head, name })),
        rows: [],
      });
    const view = render(page('Voucher'));
    view.rerender(page('Voucher'));
    expect.soft(scans).toHaveBeenCalledTimes(1);
    view.rerender(page('Updated'));
    expect.soft(scans).toHaveBeenCalledTimes(2);
    fireEvent.focus(window);
    expect.soft(scans).toHaveBeenCalledTimes(3);
    view.rerender(page('Updated'));
    await act(async () => pending.resolve());
    expect(screen.getByRole('button', { name: copy.expandEntitlements })).toBeTruthy();
    expect.soft(scans).toHaveBeenCalledTimes(3);
    await act(async () => view.rerender(page('Updated')));
    expect(scans).toHaveBeenCalledTimes(4);
  });

  it('throttles rapid focus/visibility rescans to one per 30s without blocking a later refocus', async () => {
    vi.useFakeTimers();
    try {
      scans.mockClear();
      render(zone());
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      const baseline = scans.mock.calls.length;
      fireEvent.focus(window);
      fireEvent.focus(window);
      document.dispatchEvent(new Event('visibilitychange'));
      expect(scans).toHaveBeenCalledTimes(baseline + 1);
      vi.advanceTimersByTime(30_000);
      fireEvent.focus(window);
      expect(scans).toHaveBeenCalledTimes(baseline + 2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('hides the published total when the address is retained but no longer connected', () => {
    function Hero() {
      return createElement('span', null, useParticipationUsdTotal());
    }
    publishParticipationUsdTotal(A, 17);
    const view = render(createElement(Hero));
    expect(view.container.textContent).toBe('17');
    wallet.connected = false;
    view.rerender(createElement(Hero));
    expect(view.container.textContent).toBe('');
  });

  it('reads the launcher stage/token tuple in round 1 and never asks getUAssetByVerseId', async () => {
    scanBatches.length = 0;
    render(zone());
    await screen.findByRole('button', { name: copy.expandEntitlements });
    expect(scanBatches.some((batch) => batch.includes('getUAssetByVerseId'))).toBe(false);
    expect(
      scanBatches.some(
        (batch) => batch.includes('userGenesisData') && batch.includes('getMemeverseByVerseId'),
      ),
    ).toBe(true);
  });

  it('falls back to getUAssetByVerseId when the launcher tuple read fails', async () => {
    failMemeTuple = true;
    scanBatches.length = 0;
    render(zone());
    await screen.findByRole('button', { name: copy.expandEntitlements });
    expect(scanBatches.some((batch) => batch.includes('getUAssetByVerseId'))).toBe(true);
  });

  it('does not leave presence on teardown or let a late scan restore it', async () => {
    const view = render(zone());
    await screen.findByRole('button', { name: copy.expandEntitlements });
    expect(getLiveZonePresenceSnapshot()).toBe(true);
    const pending = Promise.withResolvers<void>();
    gate = pending.promise;
    fireEvent.focus(window);
    view.unmount();
    await act(async () => pending.resolve());
    expect(getLiveZonePresenceSnapshot()).toBe(false);
  });
});
