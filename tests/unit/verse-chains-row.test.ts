// @vitest-environment jsdom
// Chains identity row: governance badge and spoke icons all carry the deployment state, and a
// landed chain's icon IS the page-chain switch — it writes the global page chain via
// setPageChain (no route push, no wallet call; the wallet follows the pick silently). While
// something is still registering the row keeps the status dialog: unlanded icons and the
// label open it, landed icons switch instead. All-live falls back to a plain label.
import { createElement } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ChainInfo, Locale } from '@/lib/data/site-data';

const pageChain = vi.hoisted(() => ({
  pageChainId: 11155111,
  setPageChain: vi.fn(),
}));

vi.mock('@/components/global/page-chain-provider', () => ({
  usePageChain: () => pageChain,
}));

vi.mock('@/lib/data/registration-spread', () => ({
  readRegistrationSpread: (_verseId: string, chainIds: number[]) =>
    Promise.resolve(chainIds.map((chainId) => ({ chainId, registered: false }))),
}));

import { VerseChainsRow } from '../../components/verse/verse-chains-row';

const CHAINS: ChainInfo[] = [
  {
    chainId: 11155111,
    name: 'Ethereum Sepolia',
    env: 'testnet',
    nativeSymbol: 'ETH',
    sourceRef: 'test',
  },
  { chainId: 84532, name: 'Base Sepolia', env: 'testnet', nativeSymbol: 'ETH', sourceRef: 'test' },
];

function renderRow(
  spread: { chainId: number; registered: boolean }[] | null,
  currentChainId = 11155111,
) {
  return render(
    createElement(VerseChainsRow, {
      locale: 'en' as Locale,
      verseId: '7',
      governanceChainId: 11155111,
      governanceChainName: 'Ethereum Sepolia',
      chains: CHAINS,
      spokeChains: [{ chainId: 84532, name: 'Base Sepolia' }],
      initialSpread: spread,
      currentChainId,
    }),
  );
}

afterEach(cleanup);

beforeEach(() => {
  pageChain.pageChainId = 11155111;
  pageChain.setPageChain.mockClear();
});

const ALL_LIVE = [
  { chainId: 11155111, registered: true },
  { chainId: 84532, registered: true },
];

describe('VerseChainsRow', () => {
  it('opens the per-chain dialog from the label while a chain is still registering', () => {
    renderRow([
      { chainId: 11155111, registered: true },
      { chainId: 84532, registered: false },
    ]);

    fireEvent.click(screen.getByRole('button', { name: 'Spoke chains' }));

    expect(screen.getByText('Chain Deployment')).toBeTruthy();
    expect(screen.getByText('Registering')).toBeTruthy();
    expect(pageChain.setPageChain).not.toHaveBeenCalled();
  });

  it('carries the landing state on the governance badge and lets it open the dialog', () => {
    // Hub-direct shape: the hub spoke is live while the governance chain is still in flight —
    // its badge must read as landing, not as a settled deployment.
    renderRow([
      { chainId: 11155111, registered: false },
      { chainId: 84532, registered: true },
    ]);

    const badge = screen.getByRole('button', { name: 'Ethereum Sepolia' });
    expect(badge.querySelector('.verse-identity__chain-pulse')).toBeTruthy();

    fireEvent.click(badge);
    expect(screen.getByText('Chain Deployment')).toBeTruthy();
    expect(screen.getByText('Registering')).toBeTruthy();
    expect(pageChain.setPageChain).not.toHaveBeenCalled();
  });

  it('does not offer the label as a dialog trigger when every chain is live', () => {
    renderRow(ALL_LIVE);

    expect(screen.queryByRole('button', { name: 'Spoke chains' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Base Sepolia' })).toBeTruthy();
    expect(document.querySelector('.verse-identity__chain-pulse')).toBeNull();
  });

  it('renders a plain label when no spread read exists (single chain)', () => {
    renderRow(null);

    expect(screen.queryByRole('button', { name: 'Spoke chains' })).toBeNull();
    expect(screen.getByText('Spoke chains')).toBeTruthy();
    expect(document.querySelector('.verse-identity__chain-pulse')).toBeNull();
  });

  it('a landed spoke click re-picks the page chain — no route, no wallet', () => {
    renderRow(ALL_LIVE, 11155111);

    const icon = screen.getByRole('button', { name: 'Base Sepolia' });
    expect(icon.getAttribute('data-switch')).toBe('ready');
    fireEvent.click(icon);

    expect(pageChain.setPageChain).toHaveBeenCalledTimes(1);
    expect(pageChain.setPageChain).toHaveBeenCalledWith(84532);
  });

  it('a landed governance click moves a spoke-pinned view back to governance', () => {
    renderRow(ALL_LIVE, 84532);

    fireEvent.click(screen.getByRole('button', { name: 'Ethereum Sepolia' }));

    expect(pageChain.setPageChain).toHaveBeenCalledWith(11155111);
  });

  it('marks the rendered chain and makes its own icon inert', () => {
    renderRow(ALL_LIVE, 84532);

    const current = screen.getByRole('button', { name: 'Base Sepolia' });
    expect(current.getAttribute('aria-current')).toBe('true');
    expect(current.getAttribute('data-switch')).toBeNull();

    fireEvent.click(current);
    expect(pageChain.setPageChain).not.toHaveBeenCalled();

    // The chain the view is not on keeps the current marker off.
    expect(
      screen.getByRole('button', { name: 'Ethereum Sepolia' }).getAttribute('aria-current'),
    ).toBeNull();
  });

  it('keeps an unlanded icon on the status dialog instead of switching', () => {
    renderRow([
      { chainId: 11155111, registered: true },
      { chainId: 84532, registered: false },
    ]);

    fireEvent.click(screen.getByRole('button', { name: 'Base Sepolia' }));

    expect(pageChain.setPageChain).not.toHaveBeenCalled();
    expect(screen.getByText('Chain Deployment')).toBeTruthy();
  });
});
