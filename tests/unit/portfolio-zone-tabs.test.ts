// @vitest-environment jsdom
// PortfolioZoneTabs to-do presence: the deck gates the to-do tab + wrap on the LIVE ledger.
// SSR personal data is always empty on onchain builds (getPortfolioActions → []), so a gate
// pinned to the SSR actions never mounts the to-do zone — the probe's refund / vault-ready /
// incentive rows are computed but stranded (the KPI strip's to-do count pointed at a zone
// that was not in the DOM).
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';

import { PortfolioZoneTabs } from '../../components/portfolio/portfolio-zone-tabs';
import type { PortfolioAction } from '../../lib/data/site-data';

type Ledger = {
  landed: boolean;
  actions: PortfolioAction[];
  signals: { actionCount: number; claimableVerses: number };
};
const live: { ledger: Ledger | null } = { ledger: null };
// The real hook never returns null: before any chain lands it hands back the not-landed face.
const NOT_LANDED: Ledger = {
  landed: false,
  actions: [],
  signals: { actionCount: 0, claimableVerses: 0 },
};
vi.mock('../../components/portfolio/live-balances', () => ({
  useAllChainLedger: () => live.ledger ?? NOT_LANDED,
}));

const refundAction: PortfolioAction = {
  kind: 'protection',
  verse: { id: '7', symbol: 'RGAS3', name: 'Remote Gas Verify', raiseAsset: 'UUSD' },
  focusVerseId: '7',
  count: null,
  deadline: null,
  remainingMs: null,
  amount: 11000,
  amountUsd: 11000,
  bridgeMessageId: null,
};
const EMPTY_SIGNALS = { actionCount: 0, claimableVerses: 0 };

function renderDeck(ssrActions: PortfolioAction[] = []) {
  return render(
    createElement(PortfolioZoneTabs, {
      locale: 'en',
      initialZone: ssrActions.length > 0 ? 'action' : 'money',
      ssrActions,
      ssrSignals: EMPTY_SIGNALS,
      usdPrices: { UETH: null, UUSD: 1, UBNB: null },
      verseHeads: [],
      graphEndpoints: {},
      children: {
        action: 'ACTION-ZONE',
        money: 'MONEY-ZONE',
        positions: 'POSITIONS-ZONE',
        participations: 'JOINED-ZONE',
      },
    }),
  );
}

const deckZone = () => document.querySelector('.pf-deck')?.getAttribute('data-zone');

afterEach(() => {
  cleanup();
  live.ledger = null;
});

describe('PortfolioZoneTabs to-do presence', () => {
  it('onchain before the probe lands (SSR actions empty): no to-do tab, the wrap stays mounted', () => {
    live.ledger = null;
    renderDeck([]);
    expect(screen.queryByText('To-do')).toBeNull();
    // The wrap is never unmounted — the zone renders its own empty face, and whatever it owns
    // (a claim flow's receipt) survives the tab coming and going.
    expect(screen.getByText('ACTION-ZONE')).toBeTruthy();
    expect(screen.getByText('MONEY-ZONE')).toBeTruthy();
  });

  it('the ledger landing with a refund row mounts the to-do tab, its badge and the wrap', () => {
    live.ledger = {
      landed: true,
      actions: [refundAction],
      signals: { actionCount: 1, claimableVerses: 0 },
    };
    renderDeck([]);
    const tab = screen.getByText('To-do');
    expect(within(tab).getByText('1')).toBeTruthy();
    expect(screen.getByText('ACTION-ZONE')).toBeTruthy();
  });

  it('a landed ledger with zero to-dos keeps the to-do tab out', () => {
    live.ledger = { landed: true, actions: [], signals: EMPTY_SIGNALS };
    renderDeck([]);
    expect(screen.queryByText('To-do')).toBeNull();
    expect(screen.queryByText('1')).toBeNull();
  });

  it('sample build (SSR actions populated) keeps the to-do tab before any probe', () => {
    live.ledger = null;
    renderDeck([refundAction]);
    expect(screen.getByText('To-do')).toBeTruthy();
    expect(screen.getByText('ACTION-ZONE')).toBeTruthy();
  });

  it('refund rows alone (no protection reminder) still mount the to-do tab and wrap', () => {
    // The tab follows the zone's own row count: reminders + refund holdings.
    live.ledger = { landed: true, actions: [], signals: { actionCount: 1, claimableVerses: 0 } };
    renderDeck([]);
    expect(screen.getByText('To-do')).toBeTruthy();
    expect(within(screen.getByText('To-do')).getByText('1')).toBeTruthy();
    expect(screen.getByText('ACTION-ZONE')).toBeTruthy();
  });

  it('to-dos clearing while the to-do zone is active fall the deck back to Assets', () => {
    live.ledger = {
      landed: true,
      actions: [refundAction],
      signals: { actionCount: 1, claimableVerses: 0 },
    };
    const view = renderDeck([]);
    expect(deckZone()).toBe('money');
    fireEvent.click(screen.getByText('To-do'));
    expect(deckZone()).toBe('action');
    // A confirmed refund claim retires the row and the tab goes with it: the selected zone
    // must not stay on a tab that no longer exists (≤54rem CSS would hide every zone).
    live.ledger = { landed: true, actions: [], signals: EMPTY_SIGNALS };
    view.rerender(
      createElement(PortfolioZoneTabs, {
        locale: 'en',
        initialZone: 'money',
        ssrActions: [],
        ssrSignals: EMPTY_SIGNALS,
        usdPrices: { UETH: null, UUSD: 1, UBNB: null },
        verseHeads: [],
        graphEndpoints: {},
        children: {
          action: 'ACTION-ZONE',
          money: 'MONEY-ZONE',
          positions: 'POSITIONS-ZONE',
          participations: 'JOINED-ZONE',
        },
      }),
    );
    expect(screen.queryByText('To-do')).toBeNull();
    // … while the wrap — and with it the zone's receipt — is still on the page.
    expect(screen.getByText('ACTION-ZONE')).toBeTruthy();
    expect(deckZone()).toBe('money');
  });
});
