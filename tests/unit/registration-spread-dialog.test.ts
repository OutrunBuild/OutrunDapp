// @vitest-environment jsdom
// The spread dialog pins two behaviors: the stalled explanation row (3 minutes since the
// wallet prompt — no retry entry anywhere, delivery rides official LayerZero DVNs) and the
// jump CTA that unlocks on the first landed chain. Date.now is mocked (the poll's setTimeout
// stays real, so waitFor keeps working).
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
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
  vi.useRealTimers();
  vi.restoreAllMocks();
  delete (document as { visibilityState?: unknown }).visibilityState;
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

  it('clears the stalled warning and stops polling once every chain goes live', async () => {
    vi.useFakeTimers();
    vi.setSystemTime((STARTED_AT + 200) * 1000); // 3+ min: stalled
    mocks.readHubSymbolRegistration.mockResolvedValue({
      uniqueId: '421075',
      endTime: String(STARTED_AT + 100),
      nonce: '1',
    });
    mocks.readRegistrationSpread
      .mockResolvedValueOnce([
        { chainId: 11155111, registered: true },
        { chainId: 84532, registered: false },
      ])
      .mockResolvedValue([
        { chainId: 11155111, registered: true },
        { chainId: 84532, registered: true },
      ]);

    renderDialog();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByText(/Cross-chain sync is taking longer than usual/)).toBeTruthy();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(4_000);
    });
    expect(screen.getByText('All chains live')).toBeTruthy();
    expect(screen.queryByText(/Cross-chain sync is taking longer than usual/)).toBeNull();
    expect(mocks.readRegistrationSpread).toHaveBeenCalledTimes(2);

    // Completion is the polling stop condition: no further reads while the dialog stays open.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(12_000);
    });
    expect(mocks.readRegistrationSpread).toHaveBeenCalledTimes(2);
  });

  it('keeps polling after a rejected read instead of halting the status dialog', async () => {
    vi.useFakeTimers();
    vi.setSystemTime((STARTED_AT + 60) * 1000);
    mocks.readHubSymbolRegistration.mockResolvedValue({
      uniqueId: '421075',
      endTime: String(STARTED_AT + 100),
      nonce: '1',
    });
    mocks.readRegistrationSpread
      .mockRejectedValueOnce(new Error('server action transport failed'))
      .mockResolvedValue([
        { chainId: 11155111, registered: true },
        { chainId: 84532, registered: false },
      ]);
    const rejections: unknown[] = [];
    const onRejection = (reason: unknown) => rejections.push(reason);
    process.on('unhandledRejection', onRejection);
    try {
      renderDialog();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(mocks.readRegistrationSpread).toHaveBeenCalledTimes(1);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(4_000);
      });
      expect(mocks.readRegistrationSpread).toHaveBeenCalledTimes(2);
      expect(screen.getByText('Registering all chains…')).toBeTruthy();
      expect(rejections).toEqual([]);
    } finally {
      process.off('unhandledRejection', onRejection);
    }
  });

  it('pauses polling while hidden (0 calls over 1 hour) and resumes promptly when visible', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(STARTED_AT * 1000);
    let visibility: DocumentVisibilityState = 'hidden';
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => visibility,
    });

    renderDialog();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_600_000);
    });
    expect(mocks.readHubSymbolRegistration).toHaveBeenCalledTimes(0);
    expect(mocks.readRegistrationSpread).toHaveBeenCalledTimes(0);

    await act(async () => {
      visibility = 'visible';
      document.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(mocks.readHubSymbolRegistration).toHaveBeenCalledTimes(1);

    await act(async () => {
      visibility = 'hidden';
      document.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(3_600_000);
    });
    expect(mocks.readHubSymbolRegistration).toHaveBeenCalledTimes(1);
  });

  it('preserves 4s cadence for the first 60s and backs off progressively over 1 hour', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(STARTED_AT * 1000);
    mocks.readHubSymbolRegistration.mockResolvedValue({
      uniqueId: '421075',
      endTime: String(STARTED_AT + 100),
      nonce: '1',
    });
    mocks.readRegistrationSpread.mockResolvedValue([
      { chainId: 11155111, registered: true },
      { chainId: 84532, registered: false },
    ]);

    renderDialog();
    // First 60s: 1 immediate tick + 15 ticks at 4s = 16 polls (unchanged from baseline).
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(mocks.readRegistrationSpread).toHaveBeenCalledTimes(16);

    // 60s..180s: 12 polls at 10s cadence (total 28).
    await act(async () => {
      await vi.advanceTimersByTimeAsync(120_000);
    });
    expect(mocks.readRegistrationSpread).toHaveBeenCalledTimes(28);

    // 180s..3600s: 114 polls at 30s cadence (total 142 over 1 hour vs 901 before).
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_420_000);
    });
    expect(mocks.readRegistrationSpread).toHaveBeenCalledTimes(142);
  });

  it('does not resume polling on visibilitychange once all chains have landed', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(STARTED_AT * 1000);
    let visibility: DocumentVisibilityState = 'visible';
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => visibility,
    });
    mocks.readHubSymbolRegistration.mockResolvedValue({
      uniqueId: '421075',
      endTime: String(STARTED_AT + 100),
      nonce: '1',
    });
    mocks.readRegistrationSpread.mockResolvedValue([
      { chainId: 11155111, registered: true },
      { chainId: 84532, registered: true },
    ]);

    renderDialog();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(mocks.readRegistrationSpread).toHaveBeenCalledTimes(1);

    await act(async () => {
      visibility = 'hidden';
      document.dispatchEvent(new Event('visibilitychange'));
      visibility = 'visible';
      document.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(mocks.readRegistrationSpread).toHaveBeenCalledTimes(1);
  });
});
