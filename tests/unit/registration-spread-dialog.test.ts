// @vitest-environment jsdom
// The spread dialog pins two behaviors: the stalled explanation row (3 minutes since the
// wallet prompt — no retry entry anywhere, delivery rides official LayerZero DVNs) and the
// jump CTA that unlocks on the first landed chain. Date.now is mocked (the poll's setTimeout
// stays real, so waitFor keeps working).
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';

import { RegistrationSpreadDialog } from '../../components/create/registration-spread-dialog';
import type { ChainInfo } from '@/lib/data/site-data';
import type { HubRegistrationRecord } from '../../lib/data/types';

const mocks = vi.hoisted(() => ({
  readHubSymbolRegistration: vi.fn(async (): Promise<HubRegistrationRecord | null> => null),
  readRegistrationSpread: vi.fn(async (_id: string, chainIds: number[]) =>
    chainIds.map((chainId) => ({ chainId, registered: false })),
  ),
}));

vi.mock('@/lib/data/registration-spread', () => ({
  readHubSymbolRegistration: mocks.readHubSymbolRegistration,
  readRegistrationSpread: mocks.readRegistrationSpread,
}));
// The view CTA renders as a real link (next/link) so ctrl/middle-click open a new tab;
// jsdom has no App Router, so the stub keeps the anchor semantics the test asserts.
vi.mock('next/link', () => ({
  default: (props: Record<string, unknown>) => createElement('a', props),
  // The view CTA (NavCta) reads the link's navigation status; with no router it stays idle.
  useLinkStatus: () => ({ pending: false }),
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

function renderDialog() {
  return render(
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
}

beforeEach(() => {
  // The poll reads accumulate across tests; keep every case's assertions self-contained.
  vi.clearAllMocks();
  vi.spyOn(Date, 'now').mockReturnValue((STARTED_AT + 60) * 1000); // 1 min in: not stalled
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('RegistrationSpreadDialog', () => {
  it('shows no stalled row while the stalled clock has not elapsed', () => {
    renderDialog();
    expect(screen.queryByText(/Cross-chain sync is taking longer than usual/)).toBeNull();
  });

  it('explains the wait once stalled — no retry entry (delivery rides official DVNs)', async () => {
    vi.mocked(Date.now).mockReturnValue((STARTED_AT + 200) * 1000); // 3+ min: stalled
    renderDialog();

    // the stall flag lands after the first async poll tick — wait, do not assert synchronously
    await waitFor(() =>
      expect(screen.getByText(/Cross-chain sync is taking longer than usual/)).toBeTruthy(),
    );
    expect(screen.queryByRole('button', { name: /retry/i })).toBeNull();
  });

  it('renders the view CTA once any chain lands — governance chain pending included', async () => {
    mocks.readHubSymbolRegistration.mockResolvedValue({
      uniqueId: '421075',
      endTime: String(STARTED_AT + 100), // after the prompt → this registration's window
      nonce: '1',
    });
    // Hub-direct shape: the hub chain (84532) lands in the submit tx itself while the
    // governance chain (11155111) is still cross-chain in flight — the jump must not wait.
    mocks.readRegistrationSpread.mockResolvedValue([
      { chainId: 11155111, registered: false },
      { chainId: 84532, registered: true },
    ]);
    renderDialog();
    // A real anchor with href: the browser's ctrl/middle-click new-tab affordance comes from the
    // href itself, and the anchor keeps its native link role because the button primitive drops
    // the role="button" it injects for non-native render targets that carry an href.
    const cta = await screen.findByRole('link', { name: 'View verse' });
    expect(cta.tagName).toBe('A');
    expect(cta.getAttribute('href')).toBe('/memeverse/421075');
  });
});
