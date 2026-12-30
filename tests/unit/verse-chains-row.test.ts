// @vitest-environment jsdom
// Chains identity row: governance badge and spoke icons all carry the deployment state, and a
// landed chain's icon IS the page-chain switch — it writes the global page chain via
// setPageChain (no route push, no wallet call; the wallet follows the pick silently). While
// something is still registering the row keeps the status dialog: unlanded icons and the
// label open it, landed icons switch instead. All-live falls back to a plain label.
import { createElement } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ChainInfo, Locale } from '@/lib/data/site-data';

const pageChain = vi.hoisted(() => ({
  pageChainId: 11155111,
  setPageChain: vi.fn(),
}));

const readSpread = vi.hoisted(() => vi.fn());

vi.mock('@/components/global/page-chain-provider', () => ({
  usePageChain: () => pageChain,
}));

vi.mock('@/lib/data/registration-spread', () => ({
  readRegistrationSpread: (...args: [string, number[]]) => readSpread(...args),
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

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  delete (document as { visibilityState?: unknown }).visibilityState;
});

beforeEach(() => {
  pageChain.pageChainId = 11155111;
  pageChain.setPageChain.mockClear();
  readSpread.mockReset();
  readSpread.mockImplementation(async (_verseId: string, chainIds: number[]) =>
    chainIds.map((chainId) => ({ chainId, registered: false })),
  );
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

describe('VerseChainsRow registration poll', () => {
  it('keeps polling after a rejected read instead of freezing in the registering state', async () => {
    vi.useFakeTimers();
    // Sentinel so the failure is observed as an assertion, not as a test-runner crash.
    const rejections: unknown[] = [];
    const onRejection = (reason: unknown) => rejections.push(reason);
    process.on('unhandledRejection', onRejection);
    try {
      readSpread
        .mockRejectedValueOnce(new Error('server action transport failed'))
        .mockResolvedValue([
          { chainId: 11155111, registered: true },
          { chainId: 84532, registered: false },
        ]);

      renderRow([
        { chainId: 11155111, registered: true },
        { chainId: 84532, registered: false },
      ]);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_000);
      });
      expect(readSpread).toHaveBeenCalledTimes(1);

      // The next 5s window must issue the next poll; a transient failure cannot end polling.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_000);
      });
      expect(readSpread).toHaveBeenCalledTimes(2);
      expect(rejections).toEqual([]);
    } finally {
      process.off('unhandledRejection', onRejection);
    }
  });

  it('stops polling once every chain has landed', async () => {
    vi.useFakeTimers();
    readSpread.mockResolvedValue(ALL_LIVE);

    renderRow([
      { chainId: 11155111, registered: true },
      { chainId: 84532, registered: false },
    ]);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(readSpread).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });
    expect(readSpread).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Spoke chains').tagName).toBe('SPAN');
  });

  it('pauses polling while hidden (0 calls over 1 hour) and resumes promptly when visible', async () => {
    vi.useFakeTimers();
    let visibility: DocumentVisibilityState = 'hidden';
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => visibility,
    });

    renderRow([
      { chainId: 11155111, registered: true },
      { chainId: 84532, registered: false },
    ]);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_600_000);
    });
    expect(readSpread).toHaveBeenCalledTimes(0);

    await act(async () => {
      visibility = 'visible';
      document.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(readSpread).toHaveBeenCalledTimes(1);

    // Hiding again cancels the armed timer and halts all subsequent reads.
    await act(async () => {
      visibility = 'hidden';
      document.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(3_600_000);
    });
    expect(readSpread).toHaveBeenCalledTimes(1);
  });

  it('preserves 5s cadence for the first 60s and backs off progressively over 1 hour', async () => {
    vi.useFakeTimers();
    renderRow([
      { chainId: 11155111, registered: true },
      { chainId: 84532, registered: false },
    ]);

    // First 60s: 12 polls at 5s cadence (unchanged from baseline).
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(readSpread).toHaveBeenCalledTimes(12);

    // 60s..180s: 8 polls at 15s cadence (total 20).
    await act(async () => {
      await vi.advanceTimersByTimeAsync(120_000);
    });
    expect(readSpread).toHaveBeenCalledTimes(20);

    // 180s..600s: 14 polls at 30s cadence (total 34).
    await act(async () => {
      await vi.advanceTimersByTimeAsync(420_000);
    });
    expect(readSpread).toHaveBeenCalledTimes(34);

    // 600s..3600s: 50 polls at 60s cadence (total 84 over 1 hour vs 720 before).
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_000_000);
    });
    expect(readSpread).toHaveBeenCalledTimes(84);
  });

  it('never overlaps slow in-flight registration reads', async () => {
    vi.useFakeTimers();
    let resolveRead!: (value: { chainId: number; registered: boolean }[]) => void;
    readSpread.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveRead = resolve;
        }),
    );

    renderRow([
      { chainId: 11155111, registered: true },
      { chainId: 84532, registered: false },
    ]);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(readSpread).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });
    expect(readSpread).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveRead([
        { chainId: 11155111, registered: true },
        { chainId: 84532, registered: false },
      ]);
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(readSpread).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(readSpread).toHaveBeenCalledTimes(2);
  });
});
