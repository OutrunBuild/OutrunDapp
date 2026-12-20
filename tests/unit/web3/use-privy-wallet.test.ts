// @vitest-environment jsdom
// Wallet-state seams: the main tree never calls Privy hooks (they warn outside
// PrivyProvider). The lazy island publishes the live wallet list/signer into these
// context seams; without a provider (or before the island loads) they answer the same
// empty list and throwing signer the no-App-ID tree always had.
import { act, cleanup, render } from '@testing-library/react';
import { createElement, useEffect } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  WalletRuntimeProvider,
  usePublishWalletRuntime,
  useWalletAuthorization,
  useWalletList,
  type WalletRuntime,
} from '../../../components/global/use-privy-wallet';

type Sign = WalletRuntime['signAuthorization'];
const WALLET = {
  address: '0x1111111111111111111111111111111111111111',
  walletClientType: 'privy',
} as unknown as WalletRuntime['wallets'][number];

function Probe({ onValue }: { onValue: (value: string) => void }): null {
  const { wallets, ready } = useWalletList();
  const { signAuthorization } = useWalletAuthorization();
  onValue(`${wallets.length}:${wallets[0]?.address ?? '-'}:${ready}:${typeof signAuthorization}`);
  return null;
}

function Publisher({ patch }: { patch: Partial<WalletRuntime> }): null {
  const publish = usePublishWalletRuntime();
  useEffect(() => {
    publish(patch);
  }, [patch, publish]);
  return null;
}

afterEach(cleanup);

describe('wallet-state seams', () => {
  it('answers empty and throwing without a provider (degraded / pre-island tree)', async () => {
    let value = '';
    render(createElement(Probe, { onValue: (next) => (value = next) }));
    expect(value).toBe('0:-:false:function');
    let sign: Sign | undefined;
    function SignProbe(): null {
      sign = useWalletAuthorization().signAuthorization;
      return null;
    }
    render(createElement(SignProbe));
    await expect(sign!({} as never, { address: WALLET.address } as never)).rejects.toThrow(
      /NEXT_PUBLIC_PRIVY_APP_ID/,
    );
  });

  it('exposes the live wallet list and signer published by the island bridge', async () => {
    let value = '';
    const sign = vi.fn(async () => null) as unknown as Sign;
    const { rerender } = render(
      createElement(
        WalletRuntimeProvider,
        null,
        createElement(Publisher, {
          patch: { wallets: [WALLET], ready: true, signAuthorization: sign },
        }),
        createElement(Probe, { onValue: (next) => (value = next) }),
      ),
    );
    await act(async () => {});
    expect(value).toBe(`1:${WALLET.address}:true:function`);

    rerender(
      createElement(
        WalletRuntimeProvider,
        null,
        createElement(Publisher, { patch: { wallets: [], ready: false, signAuthorization: sign } }),
        createElement(Probe, { onValue: (next) => (value = next) }),
      ),
    );
    await act(async () => {});
    expect(value).toBe('0:-:false:function');
  });
});
