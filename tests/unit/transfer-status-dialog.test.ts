// @vitest-environment jsdom
// The cross-chain status window: one block per transfer still on its way — amount and age, the
// route with the asset gliding along it, the two chain names, and the source transaction.
import { createElement } from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { Hex } from 'viem';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { formatCountdown, formatHex } from '@/components/global/signal-ui';
import { getCopy } from '@/components/global/copy';
import { TxHashChip } from '@/components/global/tx-hash-link';
import {
  ArrivedTransferRow,
  inFlightTransfers,
  recentArrivedTransfers,
  transferChainName,
  transferNote,
  TransferRoute,
  TransferStatusDialog,
} from '@/components/global/transfer-status-dialog';
import type { BridgeTransferView } from '@/components/global/cross-chain-transfers';
import type { BridgeTransferDraft } from '@/lib/web3/cross-chain-transfer-journal';
import type { Locale } from '@/lib/data/site-data';
import {
  bridgeRecord,
  DST_CHAIN_ID,
  NOW,
  SRC_CHAIN_ID,
  SRC_TX_HASH,
} from '../support/bridge-transfer-fixture';

const A = getCopy('en').portfolio.assets;
const HASH_B = `0x${'ab'.repeat(32)}` as Hex;
const view = (
  phase: BridgeTransferView['phase'] = 'transit',
  over: Partial<BridgeTransferDraft> = {},
) => ({ ...bridgeRecord(over), phase, sentAgoMs: 65_000 }) as BridgeTransferView;
const arrived = (): BridgeTransferView => ({
  ...bridgeRecord(),
  state: 'arrived',
  arrivedAt: NOW,
  phase: 'arrived',
  sentAgoMs: 1_000,
});
const ELAPSED = formatCountdown(65_000, 'en');

afterEach(() => {
  cleanup();
});

describe('transferChainName', () => {
  it('uses the same chain names as the asset rows', () => {
    expect(transferChainName(SRC_CHAIN_ID)).toBe('Arbitrum Sepolia');
    expect(transferChainName(DST_CHAIN_ID)).toBe('Base Sepolia');
    expect(transferChainName(999_999)).toBe('999999');
  });
});

describe('TxHashChip', () => {
  it('links the shortened hash to the source-chain explorer', () => {
    const { container } = render(
      createElement(TxHashChip, {
        locale: 'en' as Locale,
        txHash: SRC_TX_HASH,
        txChainId: SRC_CHAIN_ID,
      }),
    );
    const link = container.querySelector('a.tx-hash__value')!;
    expect(link.getAttribute('href')).toContain('/tx/' + SRC_TX_HASH);
    expect(link.textContent).toBe(formatHex(SRC_TX_HASH));
  });
  it('renders nothing without a hash', () => {
    const { container } = render(
      createElement(TxHashChip, { locale: 'en' as Locale, txHash: null, txChainId: SRC_CHAIN_ID }),
    );
    expect(container.querySelector('a')).toBeNull();
  });
  it('marks receipts with Fluent "open", whose arrow stays inside its box', () => {
    const { container } = render(
      createElement(TxHashChip, {
        locale: 'en' as Locale,
        txHash: SRC_TX_HASH,
        txChainId: SRC_CHAIN_ID,
      }),
    );
    // Fluent UI System Icons "open" (MIT), verbatim: one filled path — a box with a gap at its
    // top-right corner and a short arrow inside pointing at it.
    const paths = Array.from(container.querySelectorAll('svg path'));
    expect(paths).toHaveLength(1);
    expect(paths[0]!.getAttribute('fill')).toBe('currentColor');
    expect(paths[0]!.getAttribute('d')).toMatch(/^M6\.25 4\.5A1\.75 1\.75 0 0 0 4\.5 6\.25/);
    expect(paths[0]!.getAttribute('d')).toMatch(/a\.75\.75 0 0 1-\.75-\.75$/);
  });
});

describe('inFlightTransfers', () => {
  it('keeps only what is still on its way, newest first', () => {
    const older = view();
    const newer = view('transit', { srcTxHash: HASH_B, now: NOW + 1000 });
    expect(inFlightTransfers([older, arrived(), newer]).map((transfer) => transfer.id)).toEqual([
      HASH_B,
      SRC_TX_HASH.toLowerCase(),
    ]);
  });
});

describe('recentArrivedTransfers', () => {
  it('keeps every arrived record, newest arrival first', () => {
    const landed = Array.from({ length: 7 }, (_, index) => ({
      ...arrived(),
      id: `0x${index.toString(16).padStart(64, '0')}`,
      arrivedAt: NOW + index,
    }));
    const recent = recentArrivedTransfers([view(), ...landed]);
    expect(recent).toHaveLength(7);
    expect(recent[0]!.arrivedAt).toBe(NOW + 6);
    expect(recent[6]!.arrivedAt).toBe(NOW);
  });
});

describe('transferNote', () => {
  it('says how long ago it was sent while it is on its way', () => {
    expect(transferNote('en', view())).toBe(A.transitSentAgo.replace('{t}', ELAPSED));
  });
  it('leads with the reason and the time when it is slower than usual or needs attention', () => {
    expect(transferNote('en', view('delayed'))).toBe(`${A.transitSlower} · ${ELAPSED}`);
    expect(transferNote('en', view('stuck'))).toBe(`${A.transitStuck} · ${ELAPSED}`);
  });
  it('says the arrival cannot be tracked', () => {
    expect(transferNote('en', view('untracked', { receiptLogs: null }))).toBe(A.transitUntracked);
  });
  it('says how long ago it arrived in the history', () => {
    const landed = { ...arrived(), arrivedAt: Date.now() - 5_000 };
    expect(transferNote('en', landed)).toBe(
      A.transferArrivedAgo.replace('{t}', formatCountdown(Date.now() - landed.arrivedAt, 'en')),
    );
  });
});

describe('TransferRoute', () => {
  it('shows the amount, the age, the route and the source transaction', () => {
    const { container } = render(
      createElement(TransferRoute, { locale: 'en' as Locale, transfer: view() }),
    );
    const item = container.querySelector('.cc-status__item')!;
    expect(item.getAttribute('data-state')).toBe('transit');
    expect(item.querySelector('.cc-status__amount')!.textContent).toBe('1 UETH');
    expect(item.querySelector('.cc-status__when')!.textContent).toBe(
      A.transitSentAgo.replace('{t}', ELAPSED),
    );
    const logos = item.querySelectorAll('.cc-status__badge img');
    expect(logos[0]!.getAttribute('src')).toContain('arbitrum');
    expect(logos[1]!.getAttribute('src')).toContain('base');
    expect(item.querySelector('.cc-status__mover')).toBeTruthy();
    expect(item.querySelector('.cc-status__trail')).toBeTruthy();
    expect(item.querySelector('a.tx-hash__value')!.getAttribute('href')).toContain(
      '/tx/' + SRC_TX_HASH,
    );
    expect(item.querySelector('.cc-status__lz')).toBeNull();
  });
  it('marks a credit transfer as Credit', () => {
    const { container } = render(
      createElement(TransferRoute, {
        locale: 'en' as Locale,
        transfer: view('transit', { tokenKind: 'credit' }),
      }),
    );
    expect(container.querySelector('.cc-status__amount')!.textContent).toContain(A.creditGroup);
  });
  it('links to LayerZero when it is slower than usual, needs attention or cannot be tracked', () => {
    const linkOf = (
      phase: BridgeTransferView['phase'],
      over: Partial<BridgeTransferDraft> = {},
    ) => {
      const { container, unmount } = render(
        createElement(TransferRoute, { locale: 'en' as Locale, transfer: view(phase, over) }),
      );
      const href = container.querySelector('.cc-status__lz')?.getAttribute('href') ?? null;
      unmount();
      return href;
    };
    expect(linkOf('delayed')).toBe('https://testnet.layerzeroscan.com/tx/' + SRC_TX_HASH);
    expect(linkOf('stuck')).toContain('layerzeroscan.com/tx/');
    expect(linkOf('untracked', { receiptLogs: null })).toContain('layerzeroscan.com/tx/');
  });
  it('draws a compact arrived receipt: amount, time, chain marks and both tx links', () => {
    const { container } = render(
      createElement(ArrivedTransferRow, {
        locale: 'en' as Locale,
        transfer: { ...arrived(), deliveredTxHash: HASH_B },
      }),
    );
    const row = container.querySelector('.cc-history')!;
    expect(row.querySelector('.cc-status__amount')!.textContent).toBe('1 UETH');
    expect(row.querySelector('.cc-history__check')).toBeTruthy();
    expect(row.querySelectorAll('a.tx-hash__value')).toHaveLength(2);
    expect(row.querySelectorAll('a.tx-hash__value')[1]!.getAttribute('href')).toContain(
      '/tx/' + HASH_B,
    );
  });
  it('puts each receipt behind the chain it belongs to', () => {
    const { container } = render(
      createElement(ArrivedTransferRow, {
        locale: 'en' as Locale,
        transfer: { ...arrived(), deliveredTxHash: HASH_B },
      }),
    );
    const legs = Array.from(container.querySelectorAll('.cc-history__leg'));
    expect(legs).toHaveLength(2);
    expect(legs[0]!.querySelector('[aria-label="Arbitrum Sepolia"]')).toBeTruthy();
    expect(legs[0]!.querySelectorAll('a.tx-hash__value')).toHaveLength(1);
    expect(legs[0]!.querySelector('a')!.getAttribute('href')).toContain('/tx/' + SRC_TX_HASH);
    expect(legs[1]!.querySelector('[aria-label="Base Sepolia"]')).toBeTruthy();
    expect(legs[1]!.querySelector('a')!.getAttribute('href')).toContain('/tx/' + HASH_B);
    // Between them sits the arrow that stretches to the leftover width — no text of its own.
    const arrow = legs[0]!.nextElementSibling!;
    expect(arrow.classList.contains('cc-history__arrow')).toBe(true);
    expect(arrow).toBe(legs[1]!.previousElementSibling);
    expect(arrow.textContent).toBe('');
  });
  it('draws the receipt arrow as a stretching hairline that ends in Lucide arrow-right', () => {
    const { container } = render(
      createElement(ArrivedTransferRow, {
        locale: 'en' as Locale,
        transfer: { ...arrived(), deliveredTxHash: HASH_B },
      }),
    );
    const arrow = container.querySelector('.cc-history__arrow')!;
    // The line spans the whole element, so the arrow takes whatever width is left.
    const line = arrow.querySelector('svg.cc-history__arrow-line line')!;
    expect([line.getAttribute('x1'), line.getAttribute('x2')]).toEqual(['0', '100%']);
    // Lucide "arrow-right", verbatim: not a corner bent out of two borders.
    const head = arrow.querySelector('svg.cc-history__arrow-head')!;
    expect(Array.from(head.querySelectorAll('path')).map((path) => path.getAttribute('d'))).toEqual(
      ['M5 12h14', 'm12 5 7 7-7 7'],
    );
  });
  it('keeps the travelling token and its lit line when the transfer is late or stuck', () => {
    for (const phase of ['delayed', 'stuck'] as const) {
      const { container, unmount } = render(
        createElement(TransferRoute, { locale: 'en' as Locale, transfer: view(phase) }),
      );
      const item = container.querySelector('.cc-status__item')!;
      // The state stays on the block for the note's colour; the route is the in-flight one.
      // A token parked mid-route read as a frozen animation (overturned 2026-11-28).
      expect(item.getAttribute('data-state')).toBe(phase);
      expect(item.querySelector('.cc-status__mover')).toBeTruthy();
      expect(item.querySelector('.cc-status__trail')).toBeTruthy();
      unmount();
    }
  });
  it('draws no moving token when the arrival cannot be tracked', () => {
    const { container } = render(
      createElement(TransferRoute, {
        locale: 'en' as Locale,
        transfer: view('untracked', { receiptLogs: null }),
      }),
    );
    expect(container.querySelector('.cc-status__mover')).toBeNull();
    expect(container.querySelector('.cc-status__trail')).toBeNull();
  });
});

describe('TransferStatusDialog', () => {
  it('lists one block per transfer in the order given, without the hint by default', () => {
    const { container } = render(
      createElement(TransferStatusDialog, {
        locale: 'en' as Locale,
        inFlight: [view('transit', { srcTxHash: HASH_B }), view('delayed')],
        recent: [],
        showHint: false,
        onClose: vi.fn(),
      }),
    );
    // Dialog content rides a portal: it lives on document, not in the render container.
    const items = document.querySelectorAll('.cc-status__item');
    expect(container.querySelectorAll('.cc-status__item')).toHaveLength(0);
    expect(items).toHaveLength(2);
    expect(items[0]!.getAttribute('data-state')).toBe('transit');
    expect(items[1]!.getAttribute('data-state')).toBe('delayed');
    expect(within(screen.getByRole('dialog')).getByText(A.transferStatusTitle)).toBeTruthy();
    expect(document.querySelector('.cc-status__hint')).toBeNull();
  });
  it('adds the closing hint only when asked', () => {
    const { rerender } = render(
      createElement(TransferStatusDialog, {
        locale: 'en' as Locale,
        inFlight: [view()],
        recent: [],
        showHint: false,
        onClose: vi.fn(),
      }),
    );
    expect(document.querySelector('.cc-status__hint')).toBeNull();
    rerender(
      createElement(TransferStatusDialog, {
        locale: 'en' as Locale,
        inFlight: [view()],
        recent: [],
        showHint: true,
        onClose: vi.fn(),
      }),
    );
    expect(document.querySelector('.cc-status__hint')!.textContent).toBe(A.transferCloseHint);
  });
  it('renders the in-flight and recent groups when history exists', () => {
    render(
      createElement(TransferStatusDialog, {
        locale: 'en' as Locale,
        inFlight: [view()],
        recent: [arrived()],
        showHint: false,
        onClose: vi.fn(),
      }),
    );
    const labels = Array.from(document.querySelectorAll('.cc-status__group-label')).map(
      (node) => node.textContent,
    );
    expect(labels).toEqual([A.transferInFlightGroup, A.transferRecentGroup]);
    expect(document.querySelectorAll('.cc-status__item')).toHaveLength(1);
    expect(document.querySelectorAll('.cc-history')).toHaveLength(1);
  });
  it('previews five arrivals and expands to the full retained list', () => {
    const landed = Array.from({ length: 7 }, (_, index) => ({
      ...arrived(),
      id: `0x${index.toString(16).padStart(64, '0')}`,
      arrivedAt: NOW + index,
    }));
    render(
      createElement(TransferStatusDialog, {
        locale: 'en' as Locale,
        inFlight: [],
        recent: landed,
        showHint: false,
        onClose: vi.fn(),
      }),
    );
    expect(document.querySelectorAll('.cc-history')).toHaveLength(5);
    const more = screen.getByRole('button', { name: A.transferShowAll.replace('{n}', '7') });
    fireEvent.click(more);
    expect(document.querySelectorAll('.cc-history')).toHaveLength(7);
    expect(screen.getByRole('button', { name: A.transferShowLess })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: A.transferShowLess }));
    expect(document.querySelectorAll('.cc-history')).toHaveLength(5);
  });
  it('closes through the ✕', () => {
    const onClose = vi.fn();
    render(
      createElement(TransferStatusDialog, {
        locale: 'en' as Locale,
        inFlight: [view()],
        recent: [],
        showHint: false,
        onClose,
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: getCopy('en').common.close }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('TransferRoute retry', () => {
  it('offers the retry only on a record whose destination provably still holds the message', () => {
    // Phase alone is not enough: a late transfer the executor will still land keeps no button.
    for (const phase of ['delayed', 'stuck'] as const) {
      const { container, unmount } = render(
        createElement(TransferRoute, {
          locale: 'en' as Locale,
          transfer: view(phase),
          onRetry: () => undefined,
        }),
      );
      expect(container.querySelector('.cc-status__retry')).toBeNull();
      unmount();
    }
    for (const phase of ['delayed', 'stuck'] as const) {
      const { container, unmount } = render(
        createElement(TransferRoute, {
          locale: 'en' as Locale,
          transfer: { ...view(phase), retryReady: true },
          onRetry: () => undefined,
        }),
      );
      expect(container.querySelector('.cc-status__retry')!.textContent).toBe(A.transferRetry);
      unmount();
    }
    // A fresh or already landed crossing never shows one even if a stale flag says otherwise.
    for (const phase of ['transit', 'arrived', 'untracked'] as const) {
      const { container, unmount } = render(
        createElement(TransferRoute, {
          locale: 'en' as Locale,
          transfer: { ...view(phase), retryReady: false },
          onRetry: () => undefined,
        }),
      );
      expect(container.querySelector('.cc-status__retry')).toBeNull();
      unmount();
    }
  });

  it('sends the row’s own transfer, and a busy row takes no second click', () => {
    const retry = vi.fn();
    const late = { ...view('delayed'), retryReady: true } as BridgeTransferView;
    const { container, rerender } = render(
      createElement(TransferRoute, { locale: 'en' as Locale, transfer: late, onRetry: retry }),
    );
    fireEvent.click(container.querySelector('.cc-status__retry')!);
    expect(retry).toHaveBeenCalledTimes(1);
    expect(retry.mock.calls[0]![0].id).toBe(late.id);

    rerender(
      createElement(TransferRoute, {
        locale: 'en' as Locale,
        transfer: late,
        onRetry: retry,
        retryBusy: true,
      }),
    );
    const busy = container.querySelector('.cc-status__retry')!;
    expect(busy.textContent).toBe(A.transferRetryChecking);
    expect(busy.getAttribute('aria-busy')).toBe('true');
    fireEvent.click(busy);
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it('says why a clicked retry did not open a confirmation', () => {
    const cases = [
      ['already', A.transferRetryAlready],
      ['no-packet', A.transferRetryNoPacket],
      ['failed', A.transferRetryFailed],
    ] as const;
    for (const [kind, text] of cases) {
      const { container, unmount } = render(
        createElement(TransferRoute, {
          locale: 'en' as Locale,
          transfer: { ...view('stuck'), retryReady: true },
          onRetry: () => undefined,
          retryOutcome: kind,
        }),
      );
      const note = container.querySelector('.cc-status__retry-note')!;
      expect(note.textContent).toBe(text);
      expect(note.getAttribute('role')).toBe('alert');
      unmount();
    }
  });

  it('hides the retry without a wallet to sign it', () => {
    const { container } = render(
      createElement(TransferRoute, {
        locale: 'en' as Locale,
        transfer: { ...view('delayed'), retryReady: true },
      }),
    );
    expect(container.querySelector('.cc-status__retry')).toBeNull();
  });
});
