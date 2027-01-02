// @vitest-environment jsdom
// Repro (add-10): the exit stages WriteSpec.deadline with a hardcoded now + 3600s while the
// on-chain exitProtection call carries deadlineText (default 10 minutes). The confirm window
// expires on spec.deadline (tx-confirm-dialog.tsx:245-259), so with the default settings the
// review outlives the on-chain deadline and can submit an already-expired call.
import {
  CLICK,
  VERSE_ADDRESSES,
  accountCenterMock,
  chainConfigMock,
  clickPathChain,
  silentComponentsMock,
  txCenterMock,
  txConfirmMock,
  txSuccessGateMock,
} from '../support/click-path';
import { protectionExitRoutes } from '../support/protection-exit';
import { sampleVerse } from '../support/verse';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { decodeFunctionData, type Hex } from 'viem';

import { setActiveEip1193Provider } from '../../lib/web3/active-provider';
import { exitHelperAbi } from '../../lib/web3/abis';
import { getCopy } from '../../components/global/copy';
import { ProtectionExitDialog } from '../../components/portfolio/protection-exit-dialog';

const H = vi.hoisted(() => ({ request: vi.fn(async (_spec: unknown) => undefined) }));

vi.mock('@/components/global/use-account-center', () => accountCenterMock());
vi.mock('@/components/global/page-chain-provider', () => ({
  usePageChain: () => ({ pageChainId: CLICK.CHAIN, setPageChain: () => undefined }),
}));
vi.mock('@/components/global/use-tx-center', () => txCenterMock());
vi.mock('@/components/global/tx-confirm-dialog', () => txConfirmMock(H.request));
vi.mock('@/components/global/use-tx-success', () => txSuccessGateMock());
vi.mock('@/components/global/tx-progress-dialog', () => silentComponentsMock('TxProgressDialog'));
vi.mock('@/components/global/tx-success-dialog', () => silentComponentsMock('TxSuccessDialog'));
vi.mock('next/navigation', () => ({ useParams: () => ({}) }));
vi.mock('@/lib/web3/chains', () => chainConfigMock(VERSE_ADDRESSES));

beforeEach(() => H.request.mockClear());
afterEach(() => {
  cleanup();
  setActiveEip1193Provider(null);
});

function exitDeadlineFromCalldata(callData: Hex): bigint {
  const decoded = decodeFunctionData({ abi: exitHelperAbi, data: callData });
  const limits = (decoded.args as readonly unknown[] | undefined)?.[2] as
    { deadline?: bigint } | undefined;
  if (typeof limits?.deadline !== 'bigint') throw new Error('exitProtection deadline missing');
  return limits.deadline;
}

describe('add-10: exit confirm deadline matches the on-chain deadline', () => {
  it('stages WriteSpec.deadline from deadlineText (10 min default), not now + 3600', async () => {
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
    const before = Math.floor(Date.now() / 1000);
    fireEvent.click(screen.getByRole('button', { name: action.exitCta }));
    await waitFor(() => expect(H.request).toHaveBeenCalledTimes(1));
    const after = Math.floor(Date.now() / 1000);

    const spec = H.request.mock.calls[0]?.[0] as {
      deadline: number;
      calls: { target: string; callData: Hex }[];
    };
    const helperCall = spec.calls.find(
      (call) => call.target.toLowerCase() === CLICK.HELPER.toLowerCase(),
    );
    expect(helperCall).toBeDefined();
    const chainDeadline = Number(exitDeadlineFromCalldata(helperCall!.callData));

    // The contract deadline follows the default 10-minute setting.
    expect(chainDeadline).toBeGreaterThanOrEqual(before + 600);
    expect(chainDeadline).toBeLessThanOrEqual(after + 600);

    // The staged spec must expire with the call it carries (tx-confirm-dialog closes the
    // window on spec.deadline), otherwise the window outlives the on-chain deadline.
    expect(spec.deadline).toBe(chainDeadline);
    expect(spec.deadline).toBeLessThanOrEqual(after + 600);
    expect(dialog).toBeTruthy();
  });
});
