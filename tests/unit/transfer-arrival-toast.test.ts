// @vitest-environment jsdom
// Arrival notices: a small, dismissible, self-expiring line — the feedback for an event the user
// did not trigger. No dialog, no focus steal.
import { createElement } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { Locale } from '@/lib/data/site-data';
import { getCopy } from '@/components/global/copy';

const hub = vi.hoisted(() => ({
  notices: [] as Array<{
    id: string;
    symbol: string;
    amountLD: string;
    decimals: number;
    dstChainId: number;
    arrivedAt: number;
    deliveredTxHash: string | null;
  }>,
  dismiss: vi.fn(),
}));
vi.mock('@/components/global/cross-chain-transfers', () => ({
  useTransferArrivals: () => hub.notices,
  dismissTransferArrival: (id: string) => hub.dismiss(id),
}));

import { TransferArrivalToast } from '@/components/global/transfer-arrival-toast';

const notice = (over: Partial<(typeof hub.notices)[number]> = {}) => ({
  id: '0x1234'.padEnd(66, '0'),
  symbol: 'UETH',
  amountLD: '1000000000000000000',
  decimals: 18,
  dstChainId: 84532,
  arrivedAt: Date.now(),
  deliveredTxHash: null,
  ...over,
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('TransferArrivalToast', () => {
  it('renders nothing without notices', () => {
    hub.notices = [];
    const { container } = render(createElement(TransferArrivalToast, { locale: 'en' as Locale }));
    expect(container.textContent).toBe('');
  });
  it('states what arrived and where, in a polite live region', () => {
    hub.notices = [notice()];
    const { container } = render(createElement(TransferArrivalToast, { locale: 'en' as Locale }));
    const region = container.querySelector('.cc-toast')!;
    expect(region.getAttribute('aria-live')).toBe('polite');
    expect(region.textContent).toContain('1 UETH');
    expect(region.textContent).toContain('Base Sepolia');
    expect(screen.queryByRole('dialog')).toBeNull();
  });
  it('links the destination delivery transaction when it was read back', () => {
    const deliveredTxHash = `0x${'cd'.repeat(32)}`;
    hub.notices = [notice({ deliveredTxHash })];
    render(createElement(TransferArrivalToast, { locale: 'en' as Locale }));
    const link = screen.getByRole('link');
    expect(link.getAttribute('href')).toContain(`/tx/${deliveredTxHash}`);
    expect(link.getAttribute('href')).toContain('basescan');
    expect(link.getAttribute('aria-label')).toContain(
      getCopy('en').portfolio.assets.transferDestTx,
    );
    expect(link.getAttribute('target')).toBe('_blank');
  });
  it('renders no link when the delivery transaction is unknown', () => {
    hub.notices = [notice()];
    render(createElement(TransferArrivalToast, { locale: 'en' as Locale }));
    expect(screen.queryByRole('link')).toBeNull();
  });
  it('dismisses through its close button', () => {
    hub.notices = [notice()];
    hub.dismiss.mockClear();
    render(createElement(TransferArrivalToast, { locale: 'en' as Locale }));
    fireEvent.click(screen.getByRole('button', { name: getCopy('en').common.close }));
    expect(hub.dismiss).toHaveBeenCalledWith(notice().id);
  });
  it('expires by itself', () => {
    vi.useFakeTimers();
    hub.notices = [notice()];
    hub.dismiss.mockClear();
    render(createElement(TransferArrivalToast, { locale: 'en' as Locale }));
    expect(hub.dismiss).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(8_000));
    expect(hub.dismiss).toHaveBeenCalledWith(notice().id);
  });
  it('lists every queued notice with its own close control', () => {
    hub.notices = [
      notice(),
      notice({ id: '0xabab'.padEnd(66, '0'), symbol: 'UUSD', dstChainId: 421614 }),
    ];
    render(createElement(TransferArrivalToast, { locale: 'en' as Locale }));
    expect(screen.getAllByRole('button', { name: getCopy('en').common.close })).toHaveLength(2);
    expect(document.body.textContent).toContain('UUSD');
  });
});
