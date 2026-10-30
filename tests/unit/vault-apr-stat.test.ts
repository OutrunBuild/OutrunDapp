// @vitest-environment jsdom
// Staking APR cell: default window, window switch, and the two no-value states (a vault too
// young for any window vs a failed history read) staying visually distinct from a 0% reading.
import { createElement } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import { VaultAprStat } from '../../components/verse/vault-apr-stat';
import type { StakingApr } from '../../lib/data/staking-apr';

afterEach(cleanup);

const apr = (windows: StakingApr['windows'], degraded = false): StakingApr => ({
  windows,
  degraded,
});

describe('VaultAprStat', () => {
  it('defaults to 7D and switches window from the menu', async () => {
    render(
      createElement(VaultAprStat, {
        locale: 'en',
        apr: apr([
          { key: '7d', value: 0.127 },
          { key: '14d', value: 0.108 },
          { key: 'inception', value: 0.15 },
        ]),
      }),
    );
    expect(screen.getByText('Staking APR (7D)')).toBeTruthy();
    expect(screen.getByText('12.7%')).toBeTruthy();

    fireEvent.click(screen.getByRole('button'));
    fireEvent.click(await screen.findByRole('menuitem', { name: '14D' }));

    expect(screen.getByText('Staking APR (14D)')).toBeTruthy();
    expect(screen.getByText('10.8%')).toBeTruthy();
  });

  it('a vault younger than a week falls back to the inception window, with no menu', () => {
    render(
      createElement(VaultAprStat, {
        locale: 'en',
        apr: apr([{ key: 'inception', value: 7.83 }]),
      }),
    );
    expect(screen.getByText('Staking APR (Inception)')).toBeTruthy();
    expect(screen.getByText('783%')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('a zero reading renders 0%, never the missing-data placeholder', () => {
    render(
      createElement(VaultAprStat, {
        locale: 'en',
        apr: apr([{ key: '7d', value: 0 }]),
      }),
    );
    expect(screen.getByText('0%')).toBeTruthy();
  });

  it('an empty (degraded) read renders the bare label and --', () => {
    render(createElement(VaultAprStat, { locale: 'en', apr: apr([], true) }));
    expect(screen.getByText('Staking APR')).toBeTruthy();
    expect(screen.getByText('--')).toBeTruthy();
  });
});
