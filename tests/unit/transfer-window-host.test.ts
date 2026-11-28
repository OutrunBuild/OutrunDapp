// @vitest-environment jsdom
// Which surface the status window shows at a given moment: in-flight routes, recent arrivals,
// or nothing at all.
import { createElement, type ReactElement } from 'react';
import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach } from 'vitest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { formatHex } from '@/components/global/signal-ui';
import { getCopy } from '@/components/global/copy';
import type { BridgeTransferView } from '@/components/global/cross-chain-transfers';
import type { BridgeTransferDraft } from '@/lib/web3/cross-chain-transfer-journal';
import type { Locale } from '@/lib/data/site-data';
import { bridgeRecord, NOW, SRC_TX_HASH } from '../support/bridge-transfer-fixture';

const hub = vi.hoisted(() => ({
  state: { open: false, source: null as 'button' | 'send' | null },
  views: [] as BridgeTransferView[],
  close: vi.fn(),
}));
vi.mock('@/components/global/cross-chain-transfers', () => ({
  useTransferWindow: () => hub.state,
  useBridgeTransfers: () => hub.views,
  closeTransferWindow: () => hub.close(),
}));

import { TransferWindowHost } from '@/components/global/transfer-status-dialog';

const A = getCopy('en').portfolio.assets;
const HASH_B = `0x${'ab'.repeat(32)}` as const;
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
const mount = (state: typeof hub.state, views: BridgeTransferView[]) => {
  hub.state = state;
  hub.views = views;
  return render(createElement(TransferWindowHost, { locale: 'en' as Locale }));
};
const show = (
  rerender: (element: ReactElement) => void,
  state: typeof hub.state,
  views: BridgeTransferView[],
) => {
  hub.state = state;
  hub.views = views;
  rerender(createElement(TransferWindowHost, { locale: 'en' as Locale }));
};

afterEach(() => {
  cleanup();
});

describe('TransferWindowHost', () => {
  beforeEach(() => hub.close.mockClear());

  it('renders nothing while the window is closed', () => {
    const { container } = mount({ open: false, source: null }, [view()]);
    expect(container.querySelector('[role="dialog"]')).toBeNull();
  });
  it('shows every transfer still on its way, newest first, without a hint when opened by hand', () => {
    mount({ open: true, source: 'button' }, [
      view(),
      view('delayed', { srcTxHash: HASH_B, now: NOW + 1000 }),
    ]);
    expect(
      Array.from(document.querySelectorAll('a.tx-hash__value')).map((node) => node.textContent),
    ).toEqual([formatHex(HASH_B), formatHex(SRC_TX_HASH)]);
    expect(document.querySelector('.cc-status__hint')).toBeNull();
  });
  it('adds the closing hint when the window opened by itself after a send', () => {
    mount({ open: true, source: 'send' }, [view()]);
    expect(document.querySelector('.cc-status__hint')!.textContent).toBe(A.transferCloseHint);
  });
  it('keeps the landing in Recently arrived instead of closing', async () => {
    const { rerender } = mount({ open: true, source: 'send' }, [view()]);
    await waitFor(() => expect(document.querySelector('.cc-status__item')).not.toBeNull());
    show(rerender, { open: true, source: 'send' }, [arrived()]);
    await waitFor(() =>
      expect(document.querySelector('.cc-status__group-label')!.textContent).toBe(
        A.transferRecentGroup,
      ),
    );
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    expect(document.querySelectorAll('.cc-history')).toHaveLength(1);
    expect(hub.close).not.toHaveBeenCalled();
  });
  it('opens with history only when the wallet has no transfer in flight', () => {
    mount({ open: true, source: 'button' }, [arrived()]);
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    expect(document.body.textContent).toContain(A.transferRecentGroup);
  });
  it('pops nothing for a landing nobody is watching', () => {
    const { container, rerender } = mount({ open: true, source: 'send' }, [view()]);
    show(rerender, { open: false, source: null }, [arrived()]);
    expect(container.querySelector('[role="dialog"]')).toBeNull();
  });
  it('keeps both groups when one of two transfers lands', async () => {
    const { rerender } = mount({ open: true, source: 'button' }, [
      view(),
      view('delayed', { srcTxHash: HASH_B }),
    ]);
    show(rerender, { open: true, source: 'button' }, [
      arrived(),
      view('delayed', { srcTxHash: HASH_B }),
    ]);
    await waitFor(() => expect(document.querySelectorAll('.cc-history')).toHaveLength(1));
    expect(document.querySelectorAll('.cc-status__item')).toHaveLength(1);
    const labels = Array.from(document.querySelectorAll('.cc-status__group-label')).map(
      (node) => node.textContent,
    );
    expect(labels).toEqual([A.transferInFlightGroup, A.transferRecentGroup]);
  });
  it('closes by itself when its last transfer is gone', async () => {
    const { rerender } = mount({ open: true, source: 'button' }, [view()]);
    show(rerender, { open: true, source: 'button' }, []);
    await waitFor(() => expect(hub.close).toHaveBeenCalledTimes(1));
  });
});
