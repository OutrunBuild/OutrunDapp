// @vitest-environment jsdom
// The two referral history ledgers carry a visually hidden caption that is their accessible name,
// column headers are marked scope="col" and the first cell of every row is a row header — the same
// table grammar the portfolio zones follow. Rendering the panels directly (instead of the whole
// page) is the only way both tables are reachable: ReferralHistory mounts just the active tab's
// panel, so a page-level SSR render can only ever contain the Transactions table.
import { createElement } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';

import type { Referral } from '@/lib/data/site-data';
import { FriendsPanel, TransactionsPanel } from '../../components/referral/referral-page';

const NOW = Date.parse('2026-12-01T00:00:00.000Z');

const referral: Referral = {
  referralCode: null,
  ratePercent: null,
  totalEarnedUsd: null,
  pendingUsd: null,
  friendsCount: 1,
  earned: [],
  pending: [],
  transactions: [
    {
      txId: '0x1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef',
      friendAddress: '0xabcdefabcdefabcdefabcdefabcdefabcdefabcd',
      chainId: 421614,
      chainName: 'Arbitrum Sepolia',
      rebate: { symbol: 'UUSD', amount: 12.5, usd: 12.5 },
      at: '2026-11-30T00:00:00.000Z',
    },
  ],
  friends: [
    {
      address: '0xabcdefabcdefabcdefabcdefabcdefabcdefabcd',
      joinedAt: '2026-11-01T00:00:00.000Z',
      volumeUsd: 1234.5,
      earnedUsd: 12.5,
    },
  ],
};

/** Column headers are native thead cells; scope="col" pins the association explicitly instead of
 *  relying on the HTML default, and the row's first cell is the row header. */
function expectTableGrammar(table: HTMLElement, columns: number): void {
  const headers = within(table).getAllByRole('columnheader');
  expect(headers).toHaveLength(columns);
  expect(headers.every((cell) => cell.getAttribute('scope') === 'col')).toBe(true);
  expect(within(table).getByRole('rowheader').getAttribute('scope')).toBe('row');
}

afterEach(cleanup);

describe('referral history tables', () => {
  it('names the transactions ledger and marks its header cells', () => {
    render(createElement(TransactionsPanel, { locale: 'en', referral, now: NOW }));
    expectTableGrammar(screen.getByRole('table', { name: 'Transactions' }), 5);
  });

  it('names the friends ledger and marks its header cells', () => {
    render(createElement(FriendsPanel, { locale: 'en', referral }));
    expectTableGrammar(screen.getByRole('table', { name: 'Friends' }), 4);
  });
});
