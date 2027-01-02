// @vitest-environment jsdom
// The one-call ProtectionExitDialog settles on the router quotes read at click time: the
// confirm review and the staged end-to-end minimum both come from the same click-time plan,
// never from stale or pre-click display references.
import {
  CLICK,
  VERSE_ADDRESSES,
  accountCenterMock,
  chainConfigMock,
  clickPathChain,
  silentComponentsMock,
  txCenterMock,
  txSuccessGateMock,
} from '../support/click-path';
import { E18, protectionExitRoutes } from '../support/protection-exit';
import { sampleVerse } from '../support/verse';
import { createElement } from 'react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { formatUnits } from 'viem';

import { setActiveEip1193Provider } from '../../lib/web3/active-provider';
import { getCopy } from '../../components/global/copy';
import { ProtectionExitDialog } from '../../components/portfolio/protection-exit-dialog';
import { formatAmount } from '../../components/global/signal-ui';

const H = vi.hoisted(() => ({
  request: vi.fn(async (_spec: unknown) => undefined),
  review: null as unknown,
  reviseLabel: null as string | null,
}));

vi.mock('@/components/global/use-account-center', () => accountCenterMock());
vi.mock('@/components/global/page-chain-provider', () => ({
  usePageChain: () => ({ pageChainId: CLICK.CHAIN, setPageChain: () => undefined }),
}));
vi.mock('@/components/global/use-tx-center', () => txCenterMock());
vi.mock('@/components/global/tx-confirm-dialog', () => ({
  TxConfirmDialog: (props: { review?: unknown; reviseLabel?: string }) => {
    H.review = props.review;
    H.reviseLabel = props.reviseLabel ?? null;
    return null;
  },
  useTxConfirm: () => ({
    request: H.request,
    preparing: false,
    open: false,
    reset: () => undefined,
    prewarm: () => undefined,
  }),
}));
vi.mock('@/components/global/use-tx-success', () => txSuccessGateMock());
vi.mock('@/components/global/tx-progress-dialog', () => silentComponentsMock('TxProgressDialog'));
vi.mock('@/components/global/tx-success-dialog', () => silentComponentsMock('TxSuccessDialog'));
vi.mock('next/navigation', () => ({ useParams: () => ({}) }));
vi.mock('@/lib/web3/chains', () => chainConfigMock(VERSE_ADDRESSES));

beforeEach(() => {
  H.request.mockClear();
  H.review = null;
  H.reviseLabel = null;
});

afterEach(() => {
  cleanup();
  setActiveEip1193Provider(null);
});

describe('ProtectionExitDialog review settles on the click-time plan', () => {
  it('builds both the receive legs and the minimum from the click-time quotes', async () => {
    const chain = clickPathChain(CLICK.CHAIN, protectionExitRoutes());
    setActiveEip1193Provider(chain.provider as never);
    const action = getCopy('en').portfolio.action;

    render(
      createElement(ProtectionExitDialog, {
        locale: 'en',
        triggerLabel: 'Open exit',
        context: {
          verse: sampleVerse({ id: 'verse-77', chainId: CLICK.CHAIN, stage: 'unlocked' }),
          pol: { uAssetPerPol: 1 } as never,
          price: null,
          uAssetUsd: null,
          chainId: CLICK.CHAIN,
        },
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Open exit' }));
    const dialog = await screen.findByRole('dialog');
    await chain.idle();
    fireEvent.click(screen.getByRole('button', { name: action.exitCta }));
    await waitFor(() => expect(H.request).toHaveBeenCalledTimes(1));
    await chain.idle();

    // Default routes: each quote leg returns (2e18, 4e18), previewPTToUAsset returns 5e18,
    // balances are 1e18 per token:
    //   totalPt = 1 + 2 + 2 = 5 → ptUAssetOut = 5
    //   uAssetOut = 4 + 4 + 5 + 4 = 17; memecoinOut = 2
    const uAssetOut = 17n * E18;
    const memecoinOut = 2n * E18;
    const minU = (uAssetOut * 9950n) / 10000n;
    const minM = (memecoinOut * 9950n) / 10000n;
    const fmt = (value: bigint) => formatAmount(Number(formatUnits(value, 18)), 'en');
    const expectedMin = `${fmt(minU)} UUSD + ${fmt(minM)} SMPL`;

    await waitFor(() => {
      const review = H.review as {
        kind?: string;
        legs?: Array<{ symbol?: string; amount?: string }>;
        rows?: Array<{ label?: string; value?: ReactElement<{ children?: string }> }>;
      } | null;
      expect(review?.kind).toBe('ledger');
      expect(review?.legs).toEqual([
        { symbol: 'UUSD', amount: fmt(uAssetOut) },
        { symbol: 'SMPL', amount: fmt(memecoinOut) },
      ]);
      expect(review?.rows?.[0]?.label).toBe(action.exitMinReceived);
      expect(review?.rows?.[0]?.value?.props.children).toBe(expectedMin);
    });
    expect(H.reviseLabel).toBe(getCopy('en').common.back);

    const spec = H.request.mock.calls[0]?.[0] as { minOutput?: string };
    expect(spec.minOutput).toBe(expectedMin);
    expect(dialog).toBeTruthy();
  });
});
