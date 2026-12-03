// @vitest-environment jsdom
// RefundSettlement claim-all flow: a confirmed claim retires the legs AND must leave the
// receipt dialog on screen. The card has early-return branches (the `--` placeholder, the
// no-participation empty state) — the dialog trio has to live outside them, or the very
// commit that retires the legs unmounts the receipt it just opened (found on the Anvil fork
// end to end: both legs landed, no success dialog ever painted).
import { createElement, act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import { RefundSettlement } from '../../components/verse/refund-settlement';
import { getVerseSession } from '../../components/global/write-session';

const LAUNCHER = '0x0000000000000000000000000000000000000001';
const POLEND = '0x0000000000000000000000000000000000000002';
const UASSET = '0x0000000000000000000000000000000000000005';

vi.mock('@/components/global/use-account-center', () => ({
  useAccountCenter: () => ({
    source: 'real',
    connected: true,
    address: '0xd769abf765b492c02b0eb633efba5456ba89b429',
    connectAction: () => undefined,
  }),
}));

// Dialog internals call Privy's useWallets; without a provider the real hook warns on every
// call. Same provider-less shape the other dialog tests use (empty wallet list).
vi.mock('@privy-io/react-auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@privy-io/react-auth')>();
  return { ...actual, useWallets: () => ({ wallets: [] }) };
});

vi.mock('next/navigation', () => ({
  useParams: () => ({ verseId: '7' }),
}));

// Ledger reader: standard 10,000 + preorder 1,000, both unrefunded (the fork's real shape).
vi.mock('@/components/global/wallet-provider-reader', () => ({
  useBrowserReader: () => ({
    addresses: { MemeverseLauncher: LAUNCHER, POLend: POLEND },
    reader: {
      read: async (params: { functionName: string }) => {
        const table: Record<string, unknown> = {
          getMemeverseByVerseId: [
            'Remote Gas Verify',
            'RGAS3',
            'uri',
            'desc',
            UASSET,
            1,
            true,
            '0x0000000000000000000000000000000000000006',
            '0x0000000000000000000000000000000000000007',
            '0x0000000000000000000000000000000000000008',
            '0x0000000000000000000000000000000000000009',
            0n,
            0n,
            [421614],
          ],
          decimals: 18,
          userGenesisData: [10_000n * 10n ** 18n, false, false],
          userPreorderData: [1_000n * 10n ** 18n, 0n, false],
          totalInterestPaid: 0n,
        };
        return table[params.functionName];
      },
    },
  }),
}));

vi.mock('@/components/global/use-execution-chain', () => ({
  useEnsureExecutionChain: () => async () => true,
}));

vi.mock('@/components/global/write-session', () => ({
  getVerseSession: vi.fn(async () => ({
    chainId: 421614,
    verseId: '7',
    launcher: LAUNCHER,
    kernel: '0x000000000000000000000000000000000000000a',
    contracts: { POLend: POLEND },
    manifestVersion: 'v1-rc3',
  })),
}));

vi.mock('@/lib/web3/active-provider', () => ({
  isWeb3Configured: () => true,
  getActiveEip1193Provider: () => ({ request: async () => '0x66eee' }),
  useActiveEip1193Provider: () => null,
}));

// The tx machine is driven by the suite: the write itself runs on the executor, not here —
// flipping `display` to the confirmed state is what the receipt landing looks like to the card.
const tx = vi.hoisted(() => ({ display: 'idle' as string | null }));
vi.mock('@/components/global/use-tx-center', () => ({
  useTxCenter: () => ({
    running: false,
    active: tx.display != null && tx.display !== 'idle',
    reviewing: false,
    display: tx.display,
    context: { txHash: null, chainId: 421614, errorKind: null, submitted: true, receiptLogs: null },
    reset: () => {
      tx.display = null;
    },
  }),
}));

const element = () =>
  createElement(RefundSettlement, {
    locale: 'en',
    raiseAsset: 'UUSD',
    viewChain: 421614,
    harness: [],
  });

afterEach(() => {
  cleanup();
  tx.display = 'idle';
});

describe('RefundSettlement claim-all flow', () => {
  it('a confirmed claim retires the legs and still shows the receipt dialog with the claimed legs', async () => {
    const view = render(element());
    const cta = await screen.findByRole(
      'button',
      { name: 'Claim all refunds' },
      { timeout: 5_000 },
    );
    expect(cta.hasAttribute('disabled')).toBe(false);
    // formatAmount separates the compact suffix with a narrow no-break space
    expect(screen.getByText('Refund total').parentElement?.textContent).toMatch(/11\.00\sK/);

    fireEvent.click(cta);
    // Wait for the review itself, not for the session read that precedes it: a dialog closed before
    // its popup has committed never unmounts (Base UI runs the exit once, finds no element and never
    // retries), and a `confirmed` flip landing in between strands the review's shell in the DOM.
    await screen.findByRole('dialog', {}, { timeout: 5_000 });
    expect(getVerseSession).toHaveBeenCalled();

    act(() => {
      tx.display = 'confirmed';
    });
    view.rerender(element());

    // The card itself is retired …
    expect(
      await screen.findByText(
        /No genesis participation of this wallet is recorded/,
        {},
        { timeout: 5_000 },
      ),
    ).toBeTruthy();
    // The review's Confirm carries the card CTA's label, and a closing dialog shell only unmounts a
    // frame after the commit that closed it: its absence is something to wait for, not to read.
    await waitFor(
      () => expect(screen.queryByRole('button', { name: 'Claim all refunds' })).toBeNull(),
      { timeout: 5_000 },
    );
    // … while the receipt stays on screen with the legs that were just claimed.
    // Closed dialog shells stay in the DOM: anchor on the receipt's own body title.
    const accent = await screen.findByText('Success', {}, { timeout: 5_000 });
    const dialog = accent.closest('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain('Claim Success');
    expect(dialog?.textContent).toContain('Standard funds');
    expect(dialog?.textContent).toContain('Preorder');
    expect(dialog?.textContent).toContain('10,000');
    expect(dialog?.textContent).toContain('1,000');
    // The receipt's two-tone body reads 「领取 + 成功」, never the CTA label glued on.
    expect(accent.parentElement?.textContent).toBe('Claim Success');
  });
});
