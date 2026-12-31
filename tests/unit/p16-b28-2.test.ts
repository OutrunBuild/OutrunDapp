// @vitest-environment jsdom
// ParticipationClaimDialog arms confirm.request; onSuccess must fire only after the claim write
// is actually confirmed — not at review staging (embedded request() resolves undefined) and not
// on failed/cancelled/pending outcomes (external request() resolves the WriteOutcome).
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const ADDRESS = '0x' + '11'.repeat(20);

type RequestOptions = { onOutcome?: (outcome: string) => void };

const H = vi.hoisted(() => ({
  request: vi.fn(async (_spec: unknown, _opts?: unknown): Promise<unknown> => undefined),
}));

const INTENT: ParticipationClaimIntent = {
  chainId: 11155111,
  verseId: '341',
  kind: 'initial-yt',
  label: 'Initial YT',
  legs: [{ symbol: 'YT', amount: '1.0' }],
};

const SESSION = {
  chainId: 11155111,
  launcher: '0x' + '22'.repeat(20),
  hook: '0x' + '33'.repeat(20),
  kernel: '0x' + '44'.repeat(20),
  contracts: {
    launcher: '0x' + '22'.repeat(20),
    POLend: '0x' + '55'.repeat(20),
    POLSplitter: '0x' + '33'.repeat(20),
    MemeverseSwapRouter: '0x' + '44'.repeat(20),
  },
  manifestVersion: 'v1-rc5',
  verse: {
    memecoin: '0x' + '66'.repeat(20),
    uAsset: '0x' + '77'.repeat(20),
    pol: '0x' + '88'.repeat(20),
  },
  client: { multicall: vi.fn(), call: vi.fn(async () => ({})) },
  reader: {},
};

vi.mock('@/lib/web3/active-provider', () => ({
  getActiveEip1193Provider: () => ({ request: vi.fn() }),
  useActiveEip1193Provider: () => ({ request: vi.fn() }),
  isWeb3Configured: () => true,
}));
vi.mock('@/components/global/use-account-center', () => ({
  useAccountCenter: () => ({
    source: 'real',
    connected: true,
    address: ADDRESS,
    dispatchAccount: vi.fn(),
    reportProviderLimitation: vi.fn(),
  }),
}));
vi.mock('@/components/global/use-tx-center', () => ({
  useTxCenter: () => ({
    display: 'idle',
    running: false,
    active: false,
    walletKind: 'embedded',
    reset: () => undefined,
    context: { txHash: null, chainId: null, errorKind: null, submitted: false },
  }),
  useClearOnConfirmed: () => undefined,
}));
vi.mock('@/components/global/use-tx-success', () => ({
  useTxSuccessGate: () => ({ successOpen: false, setSuccessOpen: () => undefined, receipt: null }),
}));
vi.mock('@/components/global/tx-confirm-dialog', () => ({
  TxConfirmDialog: () => null,
  useTxConfirm: () => ({
    request: H.request,
    preparing: false,
    open: false,
    reset: () => undefined,
    prewarm: () => undefined,
  }),
}));
vi.mock('@/components/global/tx-progress-dialog', () => ({ TxProgressDialog: () => null }));
vi.mock('@/components/global/tx-success-dialog', () => ({ TxSuccessDialog: () => null }));
vi.mock('@/components/global/write-session', () => ({
  getVerseSession: vi.fn(async () => SESSION),
}));

import {
  ParticipationClaimDialog,
  type ParticipationClaimIntent,
} from '../../components/portfolio/participation-claim-dialog';

beforeEach(() => {
  H.request.mockReset();
});

afterEach(cleanup);

function renderDialog(onSuccess: () => void, intent = INTENT) {
  return render(
    createElement(ParticipationClaimDialog, {
      locale: 'en' as never,
      open: true,
      intent,
      onSuccess,
      onDismiss: () => undefined,
    }),
  );
}

describe('ParticipationClaimDialog onSuccess timing', () => {
  it('waits for the embedded wallet outcome instead of firing at review staging', async () => {
    // Embedded confirm route: request() stages the spec and returns undefined; the wallet
    // confirmation happens later from execute(), which reports through onOutcome.
    H.request.mockImplementation(async () => undefined);
    const onSuccess = vi.fn();
    renderDialog(onSuccess);
    await waitFor(() => expect(H.request).toHaveBeenCalledTimes(1));
    // Let the post-await continuation run.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(onSuccess).not.toHaveBeenCalled();

    const options = H.request.mock.calls[0]?.[1] as RequestOptions | undefined;
    expect(options?.onOutcome).toBeTypeOf('function');
    act(() => options?.onOutcome?.('confirmed'));
    expect(onSuccess).toHaveBeenCalledTimes(1);
  });

  it('closes a stale one-shot claim after click-time preflight and asks the host to rescan', async () => {
    const onStale = vi.fn();
    const call = vi.fn(async () => {
      throw new Error('already claimed');
    });
    const originalCall = SESSION.client.call;
    SESSION.client.call = call;
    try {
      render(
        createElement(ParticipationClaimDialog, {
          locale: 'en' as never,
          open: true,
          intent: INTENT,
          onSuccess: () => undefined,
          onDismiss: () => undefined,
          onStale,
        }),
      );
      await waitFor(() => expect(onStale).toHaveBeenCalledTimes(1));
      expect(H.request).not.toHaveBeenCalled();
    } finally {
      SESSION.client.call = originalCall;
    }
  });

  it.each(['failed', 'cancelled', 'pending'])(
    'does not call onSuccess when the external claim write settles as %s',
    async (outcome) => {
      H.request.mockImplementation(async (_spec, opts) => {
        (opts as RequestOptions | undefined)?.onOutcome?.(outcome);
        return outcome;
      });
      const onSuccess = vi.fn();
      renderDialog(onSuccess);
      await waitFor(() => expect(H.request).toHaveBeenCalledTimes(1));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(onSuccess).not.toHaveBeenCalled();
    },
  );

  it('calls onSuccess once when the external claim write is confirmed', async () => {
    H.request.mockImplementation(async (_spec, opts) => {
      (opts as RequestOptions | undefined)?.onOutcome?.('confirmed');
      return 'confirmed';
    });
    const onSuccess = vi.fn();
    renderDialog(onSuccess);
    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1));
  });

  it('ignores a late embedded confirmation after the dialog unmounts', async () => {
    H.request.mockImplementation(async () => undefined);
    const onSuccess = vi.fn();
    const { unmount } = renderDialog(onSuccess);
    await waitFor(() => expect(H.request).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 0));
    const options = H.request.mock.calls[0]?.[1] as RequestOptions | undefined;
    unmount();
    act(() => options?.onOutcome?.('confirmed'));
    expect(onSuccess).not.toHaveBeenCalled();
  });

  it('wires onOutcome on the multi-leg kernel branch', async () => {
    H.request.mockImplementation(async () => undefined);
    const onSuccess = vi.fn();
    renderDialog(onSuccess, {
      ...INTENT,
      kind: 'yt',
      label: 'YT + Leveraged YT',
      subkinds: ['initial-yt', 'leveraged-yt'],
      legs: [
        { symbol: 'YT', amount: '1.0' },
        { symbol: 'YT', amount: '2.0' },
      ],
    });
    await waitFor(() => expect(H.request).toHaveBeenCalledTimes(1));
    const spec = H.request.mock.calls[0]?.[0] as { calls?: unknown[] } | undefined;
    expect(Array.isArray(spec?.calls)).toBe(true);
    expect(spec?.calls).toHaveLength(2);
    expect(onSuccess).not.toHaveBeenCalled();
    const options = H.request.mock.calls[0]?.[1] as RequestOptions | undefined;
    expect(options?.onOutcome).toBeTypeOf('function');
    act(() => options?.onOutcome?.('cancelled'));
    expect(onSuccess).not.toHaveBeenCalled();
    act(() => options?.onOutcome?.('confirmed'));
    expect(onSuccess).toHaveBeenCalledTimes(1);
  });
});
