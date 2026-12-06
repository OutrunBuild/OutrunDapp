// @vitest-environment jsdom
// Click-path budget for the shared refund claim (docs/engineering/performance.md · 点击链路 RPC
// 预算), the one write path behind the verse page's refund card and the portfolio's refund zone.
// The hook is the unit: a surface only hands it the clicked row.
import {
  CLICK,
  VERSE_ADDRESSES,
  accountCenterMock,
  chainConfigMock,
  clickPathChain,
  snapshotAtRequest,
  txCenterMock,
  txConfirmMock,
  txSuccessGateMock,
  verseRegistryRoute,
} from '../support/click-path';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { setActiveEip1193Provider } from '../../lib/web3/active-provider';
import { erc20ReadAbi } from '../../lib/web3/abis';
import { useRefundClaim } from '../../components/verse/refund-claim';

const H = vi.hoisted(() => ({
  request: vi.fn(async (_spec: unknown) => undefined),
  onRequest: null as null | (() => void),
  /** POLend: the one target the batch's leverage leg adds to the launcher. */
  polend: `0x${'ab'.repeat(20)}` as `0x${string}`,
}));

vi.mock('@/lib/web3/chains', () => chainConfigMock({ ...VERSE_ADDRESSES, POLend: H.polend }));
vi.mock('@/components/global/use-account-center', () => accountCenterMock());
vi.mock('@/components/global/use-tx-center', () => txCenterMock());
vi.mock('@/components/global/tx-confirm-dialog', () => txConfirmMock(H.request));
vi.mock('@/components/global/use-tx-success', () => txSuccessGateMock());

/** The chain still serves the tuple and the decimals a verse session would read: were the
 *  claim to resolve one again, they would land in the ledger. */
function refundChain() {
  const chain = clickPathChain(CLICK.CHAIN, [
    verseRegistryRoute(),
    { abi: erc20ReadAbi, name: 'decimals', result: 18 },
  ]);
  setActiveEip1193Provider(chain.provider as never);
  const snap = snapshotAtRequest(chain);
  H.onRequest = snap.onRequest;
  return { chain, snap };
}

/** The click: a surface hands the hook the clicked row. */
async function claim(
  hook: ReturnType<typeof useRefundClaim>,
  input: Parameters<typeof hook.startClaim>[0],
) {
  await act(async () => {
    await hook.startClaim(input);
  });
  expect(H.request).toHaveBeenCalledTimes(1);
}

beforeEach(() => {
  H.request.mockClear();
  H.request.mockImplementation(async () => {
    H.onRequest?.();
  });
});

afterEach(() => {
  setActiveEip1193Provider(null);
  H.onRequest = null;
});

describe('useRefundClaim: click → confirm.request', () => {
  it('costs one probe and no read round', async () => {
    const { chain, snap } = refundChain();
    const { result } = renderHook(() => useRefundClaim('en'));
    await chain.idle();

    chain.reset();
    await claim(result.current, {
      chainId: CLICK.CHAIN,
      verseId: '351',
      legs: [{ kind: 'normal', amount: 1 }],
    });

    // probe only: the claim's calldata is assembled from deployment-table addresses (the
    // launcher, POLend, the kernel), so the click reads nothing. A verse session would resolve
    // the tuple and the uAsset decimals first — for a send that uses neither.
    expect(snap.seen[0]).toEqual({ probes: 1, rounds: 1, calls: ['eth_chainId'] });
    const spec = H.request.mock.calls[0]?.[0] as { direct?: { to?: string } };
    expect(spec.direct?.to).toBe(CLICK.LAUNCHER);
  });

  it('a multi-leg claim rides the kernel batch and reads nothing either', async () => {
    const { chain, snap } = refundChain();
    const { result } = renderHook(() => useRefundClaim('en'));
    await chain.idle();

    chain.reset();
    await claim(result.current, {
      chainId: CLICK.CHAIN,
      verseId: '352',
      legs: [
        { kind: 'normal', amount: 1 },
        { kind: 'leverage', amount: 2 },
        { kind: 'preorder', amount: 3 },
      ],
    });

    expect(snap.seen[0]).toEqual({ probes: 1, rounds: 1, calls: ['eth_chainId'] });
    const spec = H.request.mock.calls[0]?.[0] as {
      kernel?: string;
      calls?: { target: string }[];
    };
    expect(spec.kernel).toBe(CLICK.KERNEL);
    // normal → launcher · leverage → POLend · preorder → launcher
    expect(spec.calls?.map((leg) => leg.target)).toEqual([
      CLICK.LAUNCHER,
      H.polend,
      CLICK.LAUNCHER,
    ]);
  });
});
