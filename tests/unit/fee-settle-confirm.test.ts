// @vitest-environment jsdom
// Fee-settlement confirm body: ONE ROW PER FLOW —
// reading order amount → token symbol → destination, and a token that feeds two
// destinations gets one row each (never two destinations in one row). Columns are a fixed
// grid so amounts, symbols and destinations line up across rows; each row carries the
// animated direction wire.
import { createElement } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

import type { Locale } from '@/lib/data/site-data';
import type { PendingProtocolFees } from '@/lib/data/site-data';
import { FeeSettleConfirmBody } from '../../components/verse/claim-center';

afterEach(cleanup);

const destinations: PendingProtocolFees['destinations'] = {
  vaultMeme: 19.48,
  treasuryUAsset: 40.12,
  treasuryPt: null,
  participantsUAsset: 16.69,
  participantsPt: 3.4,
  burnPol: 0.073,
  splitUnknown: false,
};

const renderBody = (overrides: Partial<Parameters<typeof FeeSettleConfirmBody>[0]> = {}) =>
  render(
    createElement(FeeSettleConfirmBody, {
      locale: 'en' as Locale,
      executorRewardUAsset: 1.394,
      memecoinSymbol: 'RGAS3',
      uAssetSymbol: 'UUSD',
      destinations,
      ...overrides,
    }),
  );

describe('FeeSettleConfirmBody', () => {
  it('renders one row per flow: amount, symbol, then destination', () => {
    renderBody();

    expect(screen.getByText('This settlement distributes the pool fees to:')).toBeDefined();
    const rows = Array.from(document.querySelectorAll('.fee-settle-confirm__flow')).map((row) => ({
      amount: row.querySelector('.fee-settle-confirm__amount')?.textContent,
      symbol: row.querySelector('.fee-settle-confirm__symbol')?.textContent,
      dest: row.querySelector('.fee-settle-confirm__dest')?.textContent,
    }));
    // uAsset feeds BOTH treasury and participants → two separate rows (never one row with
    // two destinations). PT mirrors the same split; memecoin and POL each have one lane.
    expect(rows).toEqual([
      { amount: '19.48', symbol: 'RGAS3', dest: 'Yield vault' },
      { amount: '40.12', symbol: 'UUSD', dest: 'Treasury' },
      { amount: '16.69', symbol: 'UUSD', dest: 'Genesis participants' },
      { amount: '3.4', symbol: 'PT-RGAS3', dest: 'Genesis participants' },
      { amount: '0.073', symbol: 'POL-RGAS3', dest: 'Burned' },
    ]);
    // Every row carries the animated direction wire.
    expect(document.querySelectorAll('.fee-settle-confirm__wire')).toHaveLength(5);
    // Participants rows carry the one-line ⊙ explanation (split rule + where to claim).
    expect(screen.getAllByLabelText(/Split by genesis contribution/)).toHaveLength(2);
  });

  it('carries the ticker treatment on the reward value', () => {
    renderBody();

    const reward = screen.getByText('You receive (executor reward)').closest('p')!;
    expect(reward.textContent).toContain('1.39');
    expect(reward.querySelector('.ax-ticker')?.textContent).toBe('UUSD');
  });

  it('zh copy mirrors the flow rows and drops zero-amount flows', () => {
    renderBody({
      locale: 'zh' as Locale,
      executorRewardUAsset: 0,
      destinations: { ...destinations, vaultMeme: 0, burnPol: 0 },
    });

    expect(screen.getByText('本次结算将池内费用分配至：')).toBeDefined();
    const rows = Array.from(document.querySelectorAll('.fee-settle-confirm__flow')).map(
      (row) => row.textContent,
    );
    // Zero-amount flows drop their row (no fee pending = not a flow) — 收益库 and 销毁
    // disappear when their pools have nothing pending.
    expect(rows).toEqual(['40.12UUSD国库', '16.69UUSD创世参与者', '3.4PT-RGAS3创世参与者']);
  });

  it('keeps destination names without amounts when the whole read failed', () => {
    renderBody({ executorRewardUAsset: null, destinations: null });

    expect(screen.getByText('Yield vault')).toBeDefined();
    expect(screen.getByText('Treasury & genesis participants')).toBeDefined();
    expect(screen.getByText('Burned')).toBeDefined();
    expect(document.querySelector('.fee-settle-confirm__wire')).toBeNull();
    expect(screen.queryByText('You receive (executor reward)')).toBeNull();
  });

  it('labels the merged splitUnknown treasury slot as treasury & genesis participants', () => {
    renderBody({
      executorRewardUAsset: null,
      destinations: {
        vaultMeme: 0,
        // splitUnknown: this slot holds main gov + ALL aux uAsset (treasury + participants merged)
        treasuryUAsset: 55,
        treasuryPt: null,
        participantsUAsset: null,
        participantsPt: null,
        burnPol: 0,
        splitUnknown: true,
      },
    });

    const rows = Array.from(document.querySelectorAll('.fee-settle-confirm__flow')).map((row) => ({
      amount: row.querySelector('.fee-settle-confirm__amount')?.textContent,
      symbol: row.querySelector('.fee-settle-confirm__symbol')?.textContent,
      dest: row.querySelector('.fee-settle-confirm__dest')?.textContent,
    }));
    expect(rows).toEqual([
      { amount: '55', symbol: 'UUSD', dest: 'Treasury & genesis participants' },
    ]);
  });

  it('merges a positive splitUnknown treasury PT slot without the participants tip', () => {
    renderBody({
      executorRewardUAsset: null,
      destinations: {
        vaultMeme: 0,
        treasuryUAsset: 55,
        treasuryPt: 3.4,
        participantsUAsset: null,
        participantsPt: null,
        burnPol: 0,
        splitUnknown: true,
      },
    });

    const rows = Array.from(document.querySelectorAll('.fee-settle-confirm__flow')).map((row) => ({
      amount: row.querySelector('.fee-settle-confirm__amount')?.textContent,
      symbol: row.querySelector('.fee-settle-confirm__symbol')?.textContent,
      dest: row.querySelector('.fee-settle-confirm__dest')?.textContent,
    }));
    expect(rows).toEqual([
      { amount: '55', symbol: 'UUSD', dest: 'Treasury & genesis participants' },
      { amount: '3.4', symbol: 'PT-RGAS3', dest: 'Treasury & genesis participants' },
    ]);
    // The merged slot is not a participants-only flow: no split tooltip is attached.
    expect(screen.queryByLabelText(/Split by genesis contribution/)).toBeNull();
  });
});
