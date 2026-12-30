// @vitest-environment jsdom
// RefundSettlement ledger scoping: the live legs are keyed by account/chain/verse and the
// locally retired kinds ride the shared account-keyed registry. A confirmed claim retires
// the legs AND must leave the receipt dialog on screen — the dialog trio has to live
// outside the body's early-return branches (the `--` placeholder, the no-participation
// empty state), or the very commit that retires the legs unmounts the receipt it just
// opened (found on the Anvil fork end to end: both legs landed, no success dialog ever
// painted). Switching wallets, verses or disconnecting must never render the previous
// identity's legs or claim CTA.
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import { RefundSettlement } from '../../components/verse/refund-settlement';
import {
  resetRefundClaimRetirementsForTests,
  retireRefundClaim,
} from '../../components/global/refund-claim-retirement';

const ACCOUNT_A = '0xd769abf765b492c02b0eb633efba5456ba89b429';
const ACCOUNT_B = '0x1111111111111111111111111111111111111111';
const E18 = 10n ** 18n;

type LedgerRecord = {
  normal: bigint;
  normalRefunded: boolean;
  preorder: bigint;
  preorderRefunded: boolean;
  interest: bigint;
};

const harness = vi.hoisted(() => {
  const ledgers = new Map<string, LedgerRecord>();
  const gates = new Map<string, Promise<void>>();
  const failing = new Set<string>();
  const state = {
    source: 'real' as 'real' | 'harness',
    connected: true,
    address: '0xd769abf765b492c02b0eb633efba5456ba89b429' as string | null,
    verseId: '7',
    display: 'idle' as string | null,
    ledgers,
    gates,
    failing,
  };
  // Stable reader shape: the real useBrowserReader memoizes per chain, so an unstable mock
  // object would rerun the ledger effect on every render.
  const reader = {
    addresses: {
      MemeverseLauncher: '0x0000000000000000000000000000000000000001',
      POLend: '0x0000000000000000000000000000000000000002',
    },
    reader: {
      read: async (params: { functionName: string; args?: unknown[] }) => {
        const args = params.args ?? [];
        const verseId = String(args[0] ?? '');
        const account = String(args[1] ?? '').toLowerCase();
        const key = `${verseId}:${account}`;
        const gate = gates.get(key);
        if (gate != null) await gate;
        if (failing.has(key)) throw new Error(`ledger read failed for ${key}`);
        const ledger = ledgers.get(key);
        switch (params.functionName) {
          case 'getMemeverseByVerseId':
            return [
              'Remote Gas Verify',
              'RGAS3',
              'uri',
              'desc',
              '0x0000000000000000000000000000000000000005',
              1,
              true,
              '0x0000000000000000000000000000000000000006',
              '0x0000000000000000000000000000000000000007',
              '0x0000000000000000000000000000000000000008',
              '0x0000000000000000000000000000000000000009',
              0n,
              0n,
              [421614],
            ];
          case 'decimals':
            return 18;
          case 'userGenesisData':
            return [ledger?.normal ?? 0n, ledger?.normalRefunded ?? false, false];
          case 'userPreorderData':
            return [ledger?.preorder ?? 0n, 0n, ledger?.preorderRefunded ?? false];
          case 'totalInterestPaid':
            return ledger?.interest ?? 0n;
          default:
            return undefined;
        }
      },
    },
  };
  return { state, reader };
});

const ledgerKey = (verseId: string, account: string) => `${verseId}:${account.toLowerCase()}`;

vi.mock('@/components/global/use-account-center', () => ({
  useAccountCenter: () => ({
    source: harness.state.source,
    connected: harness.state.connected,
    address: harness.state.address,
    chainId: 421614,
    chainSupported: true,
    connectAction: () => undefined,
    switchChainAction: async () => true,
  }),
}));

// Dialog internals call Privy's useWallets; without a provider the real hook warns on every
// call. Same provider-less shape the other dialog tests use (empty wallet list).
vi.mock('@privy-io/react-auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@privy-io/react-auth')>();
  return { ...actual, useWallets: () => ({ wallets: [] }) };
});

vi.mock('next/navigation', () => ({
  useParams: () => ({ verseId: harness.state.verseId }),
}));

vi.mock('@/components/global/wallet-provider-reader', () => ({
  useBrowserReader: (chainId: number | null) => (chainId == null ? null : harness.reader),
}));

vi.mock('@/components/global/use-execution-chain', () => ({
  useEnsureExecutionChain: () => async () => true,
}));

vi.mock('@/lib/web3/active-provider', () => ({
  isWeb3Configured: () => true,
  getActiveEip1193Provider: () => ({ request: async () => '0x66eee' }),
  useActiveEip1193Provider: () => null,
}));

// The tx machine is driven by the suite: the write itself runs on the executor, not here —
// flipping `display` to the confirmed state is what the receipt landing looks like to the card.
vi.mock('@/components/global/use-tx-center', () => ({
  useTxCenter: () => ({
    running: false,
    active: harness.state.display != null && harness.state.display !== 'idle',
    reviewing: false,
    display: harness.state.display,
    context: { txHash: null, chainId: 421614, errorKind: null, submitted: true, receiptLogs: null },
    reset: () => {
      harness.state.display = null;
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

beforeEach(() => {
  harness.state.source = 'real';
  harness.state.connected = true;
  harness.state.address = ACCOUNT_A;
  harness.state.verseId = '7';
  harness.state.display = 'idle';
  harness.state.ledgers.clear();
  harness.state.gates.clear();
  harness.state.failing.clear();
  harness.state.ledgers.set(ledgerKey('7', ACCOUNT_A), {
    normal: 10_000n * E18,
    normalRefunded: false,
    preorder: 1_000n * E18,
    preorderRefunded: false,
    interest: 0n,
  });
  resetRefundClaimRetirementsForTests();
});

afterEach(() => {
  cleanup();
  harness.state.display = 'idle';
  resetRefundClaimRetirementsForTests();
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
    // Wait for the review itself: a dialog closed before its popup has committed never unmounts
    // (Base UI runs the exit once, finds no element and never retries), and a `confirmed` flip
    // landing in between strands the review's shell in the DOM. The review opening is also the
    // proof the claim assembled its spec: it stages one before the popup and reads nothing for
    // it — every target comes from the deployment table.
    await screen.findByRole('dialog', {}, { timeout: 5_000 });

    act(() => {
      // The shared claim flow's confirmed outcome retires the claimed kinds (refund-claim.tsx
      // onOutcome -> retireRefundClaim) in the same beat the receipt lands.
      retireRefundClaim({
        account: ACCOUNT_A,
        chainId: 421614,
        verseId: '7',
        kinds: ['normal', 'preorder'],
      });
      harness.state.display = 'confirmed';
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

describe('RefundSettlement identity scoping', () => {
  it('drops the prior account legs and claim CTA when the wallet disconnects', async () => {
    const view = render(element());
    const cta = await screen.findByRole(
      'button',
      { name: 'Claim all refunds' },
      { timeout: 5_000 },
    );
    expect(cta.hasAttribute('disabled')).toBe(false);
    expect(screen.getByText('Refund total')).toBeTruthy();

    // Wallet disconnects in place: the effect reruns with no eligible scope. The card must
    // match a fresh disconnected render (no legs, no CTA), never serve A's ledger.
    harness.state.connected = false;
    harness.state.address = null;
    view.rerender(element());

    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Claim all refunds' })).toBeNull();
    });
    expect(screen.queryByText('Refund total')).toBeNull();
    expect(screen.getByText(/No genesis participation of this wallet is recorded/)).toBeTruthy();
  });

  it('hides the prior account legs while the switched-in account read is pending, then shows its own', async () => {
    const view = render(element());
    await screen.findByRole('button', { name: 'Claim all refunds' }, { timeout: 5_000 });
    expect(screen.getByText('Refund total').parentElement?.textContent).toMatch(/11\.00\sK/);

    harness.state.ledgers.set(ledgerKey('7', ACCOUNT_B), {
      normal: 500n * E18,
      normalRefunded: false,
      preorder: 0n,
      preorderRefunded: false,
      interest: 0n,
    });
    const gate = Promise.withResolvers<void>();
    harness.state.gates.set(ledgerKey('7', ACCOUNT_B), gate.promise);
    harness.state.address = ACCOUNT_B;
    view.rerender(element());

    // The new scope's read has not landed: show the in-flight '--' body, never A's legs.
    expect(screen.queryByText('Refund total')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Claim all refunds' })).toBeNull();
    expect(document.querySelector('.refund-settle__empty')?.textContent).toBe('--');

    await act(async () => {
      gate.resolve();
    });
    await waitFor(() => {
      expect(screen.getByText('Refund total').parentElement?.textContent).toMatch(/500\.00/);
    });
    expect(screen.getByText('Refund total').parentElement?.textContent).not.toMatch(/11\.00\sK/);
    expect(screen.getByRole('button', { name: 'Claim all refunds' }).hasAttribute('disabled')).toBe(
      false,
    );
  });

  it('keeps the -- body when the switched-in account read rejects', async () => {
    const view = render(element());
    await screen.findByRole('button', { name: 'Claim all refunds' }, { timeout: 5_000 });

    harness.state.failing.add(ledgerKey('7', ACCOUNT_B));
    harness.state.address = ACCOUNT_B;
    view.rerender(element());

    await waitFor(() => {
      expect(document.querySelector('.refund-settle__empty')?.textContent).toBe('--');
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByText('Refund total')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Claim all refunds' })).toBeNull();
    expect(screen.getByText('--')).toBeTruthy();
  });

  it('a wallet switch does not inherit the previous wallet retired kinds', async () => {
    const view = render(element());
    const cta = await screen.findByRole(
      'button',
      { name: 'Claim all refunds' },
      { timeout: 5_000 },
    );
    // Stage the claim batch (normal + preorder) and confirm it: the shared outcome retires
    // those kinds for A.
    fireEvent.click(cta);
    await screen.findByRole('dialog', {}, { timeout: 5_000 });
    act(() => {
      retireRefundClaim({
        account: ACCOUNT_A,
        chainId: 421614,
        verseId: '7',
        kinds: ['normal', 'preorder'],
      });
      harness.state.display = 'confirmed';
    });
    view.rerender(element());
    await waitFor(() => {
      expect(document.querySelector('.refund-settle__total')).toBeNull();
    });

    // Wallet B has an unrefunded normal leg on the same verse: A's retirement must not hide it.
    harness.state.display = 'idle';
    harness.state.ledgers.set(ledgerKey('7', ACCOUNT_B), {
      normal: 500n * E18,
      normalRefunded: false,
      preorder: 0n,
      preorderRefunded: false,
      interest: 0n,
    });
    harness.state.address = ACCOUNT_B;
    view.rerender(element());

    await waitFor(() => {
      expect(document.querySelector('.refund-settle__total')?.textContent).toMatch(/500\.00/);
    });
    expect(document.querySelector('.refund-settle__total')?.textContent).not.toMatch(/11\.00\sK/);
  });

  it('a verse change does not inherit the previous verse retired kinds', async () => {
    const view = render(element());
    const cta = await screen.findByRole(
      'button',
      { name: 'Claim all refunds' },
      { timeout: 5_000 },
    );
    // Drive the real claim/receipt path so the pre-fix local claimedKinds state is populated.
    fireEvent.click(cta);
    await screen.findByRole('dialog', {}, { timeout: 5_000 });
    act(() => {
      retireRefundClaim({
        account: ACCOUNT_A,
        chainId: 421614,
        verseId: '7',
        kinds: ['normal', 'preorder'],
      });
      harness.state.display = 'confirmed';
    });
    view.rerender(element());
    await waitFor(() => {
      expect(document.querySelector('.refund-settle__total')).toBeNull();
    });

    harness.state.display = 'idle';
    harness.state.ledgers.set(ledgerKey('8', ACCOUNT_A), {
      normal: 300n * E18,
      normalRefunded: false,
      preorder: 0n,
      preorderRefunded: false,
      interest: 0n,
    });
    // Navigate the same wallet to verse 8: verse 7's retired kinds must not hide its leg.
    harness.state.verseId = '8';
    view.rerender(element());

    await waitFor(() => {
      expect(screen.getByText('Refund total').parentElement?.textContent).toMatch(/300\.00/);
    });
  });
});
