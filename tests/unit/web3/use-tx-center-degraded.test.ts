// @vitest-environment jsdom
// Degraded build (no NEXT_PUBLIC_PRIVY_APP_ID): the provider shell mounts no PrivyProvider,
// so every Privy hook this tree calls would warn. useTxCenter must render through the
// wallet-state seams and stay silent — a direct Privy hook re-import fails here (the real
// SDK is loaded, not mocked).
import { render } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useTxCenter } from '../../../components/global/use-tx-center';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

vi.mock('../../../lib/web3/active-provider', () => ({
  getActiveEip1193Provider: () => null,
  useActiveEip1193Provider: () => null,
  isWeb3Configured: () => false,
}));

vi.mock('../../../components/global/use-account-center', () => ({
  useAccountCenter: () => ({
    address: null,
    dispatchAccount: vi.fn(),
    reportProviderLimitation: vi.fn(),
  }),
}));

vi.mock('../../../components/global/page-chain-provider', () => ({
  usePageChain: () => ({ pageChainId: 11155111, setPageChain: vi.fn() }),
}));

function Probe(): string {
  return useTxCenter().walletKind;
}

describe('useTxCenter on a degraded build', () => {
  let warn: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    warn.mockRestore();
  });

  it('renders without a Privy provider warning', () => {
    const { container } = render(createElement(Probe));
    expect(container.textContent).toBe('unknown');
    const privyWarns = warn.mock.calls.filter((call: unknown[]) =>
      String(call[0]).includes('PrivyProvider'),
    );
    expect(privyWarns).toEqual([]);
  });
});
