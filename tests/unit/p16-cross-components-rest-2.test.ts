// @vitest-environment jsdom
// ParticipationClaimDialog must hand TxSuccessDialog the receipt hash/chain captured by
// useTxSuccessGate, not tx.context.* — the gate resets the flow (clearing context to
// INITIAL_TX_CONTEXT with null hash/chain) when it opens the success dialog.
import { cleanup, render, waitFor } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const HASH = '0x' + 'ab'.repeat(32);
const H = vi.hoisted(() => ({
  txHash: ('0x' + 'ab'.repeat(32)) as string | null,
  chainId: 11155111 as number | null,
  successProps: null as null | Record<string, unknown>,
  resetCalls: 0,
}));

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('@privy-io/react-auth', () => ({
  useWallets: () => ({ wallets: [] }),
  useSign7702Authorization: () => ({ signAuthorization: vi.fn() }),
}));
vi.mock('@/lib/web3/active-provider', () => ({
  getActiveEip1193Provider: () => null,
  useActiveEip1193Provider: () => null,
  isWeb3Configured: () => false,
}));
vi.mock('@/components/global/use-account-center', () => ({
  useAccountCenter: () => ({
    source: 'real',
    connected: true,
    address: '0x' + '11'.repeat(20),
    dispatchAccount: vi.fn(),
    reportProviderLimitation: vi.fn(),
  }),
}));
vi.mock('@/components/global/tx-confirm-dialog', () => ({
  TxConfirmDialog: () => null,
  useTxConfirm: () => ({
    request: vi.fn(async () => undefined),
    preparing: false,
    open: false,
    reset: () => undefined,
    prewarm: () => undefined,
  }),
}));
vi.mock('@/components/global/tx-progress-dialog', () => ({ TxProgressDialog: () => null }));
vi.mock('@/components/global/tx-success-dialog', () => ({
  TxSuccessDialog: (props: Record<string, unknown>) => {
    H.successProps = props;
    return null;
  },
}));

vi.mock('@/components/global/use-tx-center', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/global/use-tx-center')>();
  const React = await import('react');
  const INITIAL = {
    state: 'Preparing…',
    review: null,
    chainId: null,
    gasGate: 'ok',
    txHash: null,
    receiptLogs: null,
    crossChain: null,
    errorKind: null,
    submitted: false,
  };
  return {
    useClearOnConfirmed: actual.useClearOnConfirmed,
    useTxCenter: () => {
      const [display, setDisplay] = React.useState('confirmed');
      const [context, setContext] = React.useState({
        ...INITIAL,
        state: 'Confirmed',
        txHash: H.txHash,
        chainId: H.chainId,
      });
      const reset = React.useCallback(() => {
        H.resetCalls += 1;
        setDisplay('idle');
        setContext({ ...INITIAL });
      }, []);
      return {
        display,
        context,
        active: display !== 'idle',
        running: false,
        reset,
        executeDirect: async () => 'confirmed',
        executeSession: async () => 'confirmed',
        walletKind: 'external',
        previewAuthorization: async () => null,
      };
    },
  };
});

import { ParticipationClaimDialog } from '../../components/portfolio/participation-claim-dialog';

beforeEach(() => {
  H.successProps = null;
  H.resetCalls = 0;
});

afterEach(cleanup);

describe('ParticipationClaimDialog success receipt link', () => {
  it('hands TxSuccessDialog the captured receipt hash and chain after the flow reset', async () => {
    render(
      createElement(ParticipationClaimDialog, {
        locale: 'en' as never,
        open: false,
        intent: null,
        onSuccess: () => undefined,
        onDismiss: () => undefined,
      }),
    );
    await waitFor(() => expect(H.resetCalls).toBe(1));
    await waitFor(() => expect(H.successProps).not.toBeNull());
    // Spec: the success dialog renders the receipt link (txHash/txChainId from the captured
    // receipt, like every other TxSuccessDialog caller).
    expect(H.successProps?.txHash).toBe(HASH);
    expect(H.successProps?.txChainId).toBe(11155111);
  });
});
