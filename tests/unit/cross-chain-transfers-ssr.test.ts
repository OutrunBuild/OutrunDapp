import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { expect, it, vi } from 'vitest';

vi.mock('@/components/global/use-account-center', () => ({
  useAccountCenter: () => ({ address: null }),
}));

it('imports and server-renders the store hooks without a window', async () => {
  const store = await import('@/components/global/cross-chain-transfers');
  const Probe = () => {
    store.useBridgeTransfers();
    store.useTransferWindow();
    store.useTransferArrivals();
    return null;
  };
  expect(() => renderToString(createElement(Probe))).not.toThrow();
});
