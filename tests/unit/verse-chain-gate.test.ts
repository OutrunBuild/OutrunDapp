// @vitest-environment jsdom
// Verse detail page-level chain gate: the page's data area renders only when the connected
// wallet sits on a chain whose registration actually landed. The landed set (not the
// registration request) is the execution set; the harness build keeps its sample face and an
// unconnected visitor keeps browsing, matching the per-panel gates.
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

import { VerseChainGate } from '../../components/verse/verse-chain-gate';

const center = vi.hoisted(() => ({
  current: {
    source: 'real' as 'real' | 'harness',
    connected: true,
    chainId: 97 as number | null,
    switchChainAction: vi.fn(async () => true),
  },
}));

vi.mock('@/components/global/use-account-center', () => ({
  useAccountCenter: () => center.current,
}));
vi.mock('@/lib/web3/active-provider', () => ({ switchProviderChain: vi.fn() }));

// Governance = BSC testnet (97) landed together with Base Sepolia (84532); chain 1 is a
// network this community never landed on.
const BASE = {
  locale: 'en',
  governanceChain: 97,
  governanceChainName: 'BNB Smart Chain',
  deployedChainIds: [97, 84532],
  children: createElement('p', null, 'verse data'),
} as const;

function renderGate() {
  render(createElement(VerseChainGate, BASE));
}

afterEach(() => {
  cleanup();
  center.current = {
    source: 'real',
    connected: true,
    chainId: 97,
    switchChainAction: vi.fn(async () => true),
  };
});

describe('VerseChainGate', () => {
  it.each([97, 84532])('renders the page on a landed chain (%i)', (chainId) => {
    center.current.chainId = chainId;
    renderGate();
    expect(screen.getByText('verse data')).toBeTruthy();
    expect(screen.queryByText('Not live on this network')).toBeNull();
  });

  it('collapses the data area on a network where the community is not live', () => {
    center.current.chainId = 1;
    renderGate();
    expect(screen.queryByText('verse data')).toBeNull();
    expect(screen.getByText('Not live on this network')).toBeTruthy();
    expect(screen.getByRole('button')).toBeTruthy();
  });

  it('gates while the wallet has not reported a chain yet (matches the panel gates)', () => {
    center.current.chainId = null;
    renderGate();
    expect(screen.queryByText('verse data')).toBeNull();
    expect(screen.getByText('Not live on this network')).toBeTruthy();
  });

  it('leaves the sample face alone on the harness build', () => {
    center.current.source = 'harness';
    center.current.chainId = 1;
    renderGate();
    expect(screen.getByText('verse data')).toBeTruthy();
  });

  it('leaves the page alone for a disconnected visitor', () => {
    center.current.connected = false;
    center.current.chainId = 1;
    renderGate();
    expect(screen.getByText('verse data')).toBeTruthy();
  });
});
