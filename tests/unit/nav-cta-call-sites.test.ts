// @vitest-environment jsdom
// NavCta call sites that no browser run reaches without a wallet or a real transaction: the
// portfolio empty-state jump (connected wallet, nothing to show), the transaction success
// dialog's follow-up link and the registration spread dialog's jump. Each must take the busy
// face while its navigation is pending, like the home CTA does. tests/unit/nav-cta.test.ts covers
// the component itself; these pin the wiring at the call site (label, destination, busy face).
import { createElement } from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hex } from 'viem';

import { RegistrationSpreadDialog } from '../../components/create/registration-spread-dialog';
import { ExploreCta } from '../../components/global/connect-wallet-cta';
import { getCopy } from '../../components/global/copy';
import { TxSuccessDialog } from '../../components/global/tx-success-dialog';
import type { ChainInfo } from '../../lib/data/site-data';
import type { HubRegistrationRecord } from '../../lib/data/types';

// Link derives its status from the router's optimistic state, which nothing in a unit test can
// arm. The hook is swapped for a mutable value.
const linkStatus = vi.hoisted(() => ({ pending: false }));
vi.mock('next/link', async (importOriginal) => {
  const actual = await importOriginal<typeof import('next/link')>();
  return { ...actual, useLinkStatus: () => linkStatus };
});

// ExploreCta only renders for a connected wallet whose every zone is empty.
vi.mock('@/components/global/use-account-center', () => ({
  useAccountCenter: () => ({ connected: true, connectAction: () => undefined }),
}));
vi.mock('@/components/global/live-presence', () => ({
  useLiveZonePresence: () => false,
}));

// The spread dialog shows its jump only once a chain has landed.
const spread = vi.hoisted(() => ({
  readHubSymbolRegistration: vi.fn(),
  readRegistrationSpread: vi.fn(),
}));
vi.mock('@/lib/data/registration-spread', () => ({
  readHubSymbolRegistration: spread.readHubSymbolRegistration,
  readRegistrationSpread: spread.readRegistrationSpread,
}));

const STARTED_AT = 1_700_000_000;
const CHAINS: ChainInfo[] = [
  {
    chainId: 11155111,
    name: 'Sepolia',
    env: 'testnet',
    nativeSymbol: 'ETH',
    sourceRef: 't',
  },
  { chainId: 84532, name: 'Base Sepolia', env: 'testnet', nativeSymbol: 'ETH', sourceRef: 't' },
];

beforeEach(() => {
  spread.readHubSymbolRegistration.mockResolvedValue({
    uniqueId: '421075',
    endTime: String(STARTED_AT + 100),
    nonce: '1',
  } satisfies HubRegistrationRecord);
  spread.readRegistrationSpread.mockResolvedValue([
    { chainId: 11155111, registered: false },
    { chainId: 84532, registered: true },
  ]);
});

afterEach(() => {
  cleanup();
  linkStatus.pending = false;
});

async function expectBusyFace(label: string, href: string) {
  // Idle first, busy a commit later (the probe reports in an effect), so match either face.
  const link = await screen.findByRole('link', { name: new RegExp(label) });
  await waitFor(() => expect(link.getAttribute('aria-busy')).toBe('true'));
  expect(link.getAttribute('href')).toBe(href);
  expect(link.getAttribute('aria-disabled')).toBe('true');
  expect(link.querySelector('.sr-only')!.textContent).toBe(label);
  expect(link.querySelector('[role="status"]')!.textContent).toBe(getCopy('en').common.loading);
}

describe('NavCta call sites behind a wallet or a transaction', () => {
  it('portfolio empty state: the jump to discovery says it is working', async () => {
    linkStatus.pending = true;
    render(createElement(ExploreCta, { locale: 'en' }));
    await expectBusyFace(getCopy('en').portfolio.exploreCta, '/memeverse/explore');
  });

  it('transaction success dialog: the follow-up link says it is working', async () => {
    linkStatus.pending = true;
    render(
      createElement(TxSuccessDialog, {
        locale: 'en',
        open: true,
        onOpenChange: () => undefined,
        title: 'Swap complete',
        lead: 'Swapped',
        accent: 'success',
        rows: [],
        txHash: `0x${'ab'.repeat(32)}` as Hex,
        txChainId: 421614,
        cta: { label: 'View position', href: '/portfolio' },
      }),
    );
    await expectBusyFace('View position', '/portfolio');
  });

  it('registration spread dialog: the jump to the new verse says it is working', async () => {
    linkStatus.pending = true;
    render(
      createElement(RegistrationSpreadDialog, {
        locale: 'en',
        open: true,
        symbol: 'MOON',
        startedAt: STARTED_AT,
        chainIds: [11155111, 84532],
        governanceChainId: 11155111,
        chains: CHAINS,
        onClose: vi.fn(),
      }),
    );
    await expectBusyFace(getCopy('en').create.registrationSpreadView, '/memeverse/421075');
  });
});
