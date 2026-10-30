// @vitest-environment jsdom
// Spoke chain row: the icons carry the deployment state, and the row only becomes a dialog
// trigger while something is still registering. All-live must fall back to plain text so the
// identity row never advertises a finished deployment as an action.
import { createElement } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ChainInfo, Locale } from '../../lib/data/fixture-repository';

vi.mock('@/lib/data/registration-spread', () => ({
  readRegistrationSpread: (_verseId: string, chainIds: number[]) =>
    Promise.resolve(chainIds.map((chainId) => ({ chainId, registered: false }))),
}));

import { VerseSpokeChains } from '../../components/verse/verse-spoke-chains';

const CHAINS: ChainInfo[] = [
  {
    chainId: 97,
    name: 'BNB Smart Chain Testnet',
    env: 'testnet',
    nativeSymbol: 'BNB',
    sourceRef: 'test',
  },
  { chainId: 84532, name: 'Base Sepolia', env: 'testnet', nativeSymbol: 'ETH', sourceRef: 'test' },
];

function renderRow(spread: { chainId: number; registered: boolean }[] | null) {
  return render(
    createElement(VerseSpokeChains, {
      locale: 'en' as Locale,
      verseId: '7',
      governanceChainId: 97,
      chains: CHAINS,
      spokeChains: [{ chainId: 84532, name: 'Base Sepolia' }],
      initialSpread: spread,
    }),
  );
}

afterEach(cleanup);

describe('VerseSpokeChains', () => {
  it('opens the per-chain dialog from the label while a chain is still registering', () => {
    renderRow([
      { chainId: 97, registered: true },
      { chainId: 84532, registered: false },
    ]);

    fireEvent.click(screen.getByRole('button', { name: 'Spoke chains' }));

    expect(screen.getByText('Chain deployment')).toBeTruthy();
    expect(screen.getByText('Registering')).toBeTruthy();
  });

  it('does not offer the label as a dialog trigger when every chain is live', () => {
    renderRow([
      { chainId: 97, registered: true },
      { chainId: 84532, registered: true },
    ]);

    expect(screen.queryByRole('button', { name: 'Spoke chains' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Base Sepolia' })).toBeTruthy();
  });

  it('renders a plain label when no spread read exists (single chain)', () => {
    renderRow(null);

    expect(screen.queryByRole('button', { name: 'Spoke chains' })).toBeNull();
    expect(screen.getByText('Spoke chains')).toBeTruthy();
  });
});
