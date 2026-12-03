// Privy wallet-state seams: without NEXT_PUBLIC_PRIVY_APP_ID the provider shell never
// mounts PrivyProvider; the SDK's useWallets warns on every call from that tree, and
// useSign7702Authorization reaches the same hook internally. The seams must go empty
// without touching either SDK hook, while configured builds still read the SDK.
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const sdk = vi.hoisted(() => ({ list: 0, authorization: 0 }));

vi.mock('@privy-io/react-auth', () => ({
  useWallets: () => {
    sdk.list += 1;
    return {
      wallets: [
        { address: '0x1111111111111111111111111111111111111111', walletClientType: 'privy' },
      ],
      ready: true,
    };
  },
  useSign7702Authorization: () => {
    sdk.authorization += 1;
    return { signAuthorization: async () => null };
  },
}));

/** The seams pick their implementation at module evaluation, so each case re-imports. */
async function loadSeams(configured: boolean) {
  vi.resetModules();
  vi.doMock('@/lib/web3/active-provider', () => ({ isWeb3Configured: () => configured }));
  return await import('@/components/global/use-privy-wallet');
}

type Seams = Awaited<ReturnType<typeof loadSeams>>;

function probe(seams: Seams): string {
  const Probe = () => {
    const { wallets, ready } = seams.useWalletList();
    const { signAuthorization } = seams.useWalletAuthorization();
    return `${wallets.length}:${ready}:${typeof signAuthorization}`;
  };
  return renderToString(createElement(Probe));
}

beforeEach(() => {
  sdk.list = 0;
  sdk.authorization = 0;
});

describe('Privy wallet-state seams', () => {
  it('unconfigured build answers empty without calling either SDK hook', async () => {
    expect(probe(await loadSeams(false))).toBe('0:false:function');
    expect(sdk).toEqual({ list: 0, authorization: 0 });
  });

  it('configured build still reads the SDK hooks', async () => {
    expect(probe(await loadSeams(true))).toBe('1:true:function');
    expect(sdk).toEqual({ list: 1, authorization: 1 });
  });
});
