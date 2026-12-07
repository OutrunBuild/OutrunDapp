// @vitest-environment jsdom
// Click-path budget for the portfolio dialogs (docs/engineering/performance.md · 点击链路 RPC 预算):
// from the click to confirm.request the wallet provider sees exactly one chain probe, and the
// contract reads cost one round per real dependency level — never a serial static read.
import {
  CLICK,
  accountCenterMock,
  chainConfigMock,
  clickPathChain,
  silentComponentsMock,
  snapshotAtRequest,
  txCenterMock,
  txConfirmMock,
  txSuccessGateMock,
  verseRegistryRoute,
  type FakeRoute,
} from '../support/click-path';
import { sampleVerse } from '../support/verse';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { decodeFunctionData } from 'viem';

import { setActiveEip1193Provider } from '../../lib/web3/active-provider';
import { erc20ReadAbi, stakingPositionAbi } from '../../lib/web3/abis';
import { getCopy } from '../../components/global/copy';
import {
  CdpRedeemDialog,
  cdpRedeemApprovalOf,
  UsrSavingsDialog,
} from '../../components/portfolio/portfolio-dialogs';
import { ProtectionExitDialog } from '../../components/portfolio/protection-exit-dialog';

const H = vi.hoisted(() => ({
  request: vi.fn(async (_spec: unknown) => undefined),
  onRequest: null as null | (() => void),
}));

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
vi.mock('@/lib/web3/chains', () =>
  chainConfigMock({
    MemeverseUniswapHook: CLICK.HOOK,
    MemeverseLauncher: CLICK.LAUNCHER,
    MemeverseSwapRouter: CLICK.ROUTER,
    POLSplitter: CLICK.SPLITTER,
    'UAsset.UUSD': CLICK.UASSET,
    // A second family on its own token: the CDP and USR cases must not warm each other's
    // decimals cache (it is keyed on chain + token).
    'UAsset.UETH': CLICK.MEME,
    'OutrunUSRVault.UUSD': CLICK.VAULT,
  }),
);

beforeEach(() => {
  H.request.mockClear();
  H.request.mockImplementation(async () => {
    H.onRequest?.();
  });
});

afterEach(() => {
  cleanup();
  setActiveEip1193Provider(null);
  H.onRequest = null;
});

async function openAndFill(
  element: React.ReactElement,
  trigger: string,
  amount: string,
): Promise<void> {
  render(element);
  fireEvent.click(screen.getByRole('button', { name: trigger }));
  // The field's accessible name carries the token: "Amount (UUSD)".
  fireEvent.change(await screen.findByLabelText(/^Amount/), { target: { value: amount } });
}

describe('CDP redeem: click → confirm.request', () => {
  const routes = (): FakeRoute[] => [
    {
      abi: stakingPositionAbi,
      name: 'positions',
      result: [CLICK.EOA, 10n ** 18n, 500n * 10n ** 6n, 1n * 10n ** 6n, 0n],
    },
    { abi: erc20ReadAbi, name: 'decimals', result: 6 },
    { abi: stakingPositionAbi, name: 'SY', result: CLICK.UASSET },
    {
      abi: stakingPositionAbi,
      name: 'previewRedeem',
      result: [99n * 10n ** 6n, 1n * 10n ** 6n, 100n * 10n ** 6n],
    },
    { abi: erc20ReadAbi, name: 'allowance', result: 0n },
  ];

  it('costs one chain probe and two read rounds: the amount-independent reads run together', async () => {
    const chain = clickPathChain(CLICK.CHAIN, routes());
    setActiveEip1193Provider(chain.provider as never);
    await openAndFill(
      createElement(CdpRedeemDialog, {
        locale: 'en',
        triggerLabel: 'Open repay',
        uAssetSymbol: 'UETH',
        collateralSymbol: 'sUSDC',
        collateralAmount: 1_000,
        debt: 100,
        uAssetBalance: 1_000,
        positionId: 7,
        spAddress: CLICK.SP,
        chainId: CLICK.CHAIN,
      }),
      'Open repay',
      '1',
    );
    await chain.idle();
    chain.reset();

    fireEvent.click(screen.getByRole('button', { name: 'Redeem' }));
    await waitFor(() => expect(H.request).toHaveBeenCalledTimes(1));

    expect(chain.count('eth_chainId')).toBe(1);
    // probe · positions ‖ decimals ‖ SY ‖ allowance · previewRedeem (needs the amount shape)
    expect(chain.state.rounds).toBe(3);
  });

  it('approves the quoted pull plus the accrual margin, and revokes it in the same batch', async () => {
    const chain = clickPathChain(CLICK.CHAIN, routes());
    setActiveEip1193Provider(chain.provider as never);
    await openAndFill(
      createElement(CdpRedeemDialog, {
        locale: 'en',
        triggerLabel: 'Open repay',
        uAssetSymbol: 'UETH',
        collateralSymbol: 'sUSDC',
        collateralAmount: 1_000,
        debt: 100,
        uAssetBalance: 1_000,
        positionId: 7,
        spAddress: CLICK.SP,
        chainId: CLICK.CHAIN,
      }),
      'Open repay',
      '1',
    );
    await chain.idle();
    fireEvent.click(screen.getByRole('button', { name: 'Redeem' }));
    await waitFor(() => expect(H.request).toHaveBeenCalledTimes(1));

    const spec = H.request.mock.calls[0]?.[0] as {
      calls: { target: string; callData: `0x${string}` }[];
    };
    // UETH is the token the UETH-family position debts against (the mock maps it to CLICK.MEME).
    expect(spec.calls.map((call) => call.target)).toEqual([CLICK.MEME, CLICK.SP, CLICK.MEME]);
    const decodeApprove = (index: number): readonly [string, bigint] => {
      const decoded = decodeFunctionData({
        abi: erc20ReadAbi,
        data: spec.calls[index]?.callData ?? '0x',
      });
      expect(decoded.functionName).toBe('approve');
      return decoded.args as readonly [string, bigint];
    };
    const [spender, approved] = decodeApprove(0);
    expect(spender).toBe(CLICK.SP);
    // Quotes: principal 99 + interest 1; the debt base is the position's 500 uAsset principal.
    expect(approved).toBe(
      cdpRedeemApprovalOf({
        pullAmount: 100n * 10n ** 6n,
        principalDebt: 500n * 10n ** 6n,
      }),
    );
    expect(approved).toBeGreaterThan(100n * 10n ** 6n);
    // Approval → redeem → approve(0): the margin is a within-batch cap, nothing outlives the tx.
    expect(decodeApprove(2)).toEqual([CLICK.SP, 0n]);
  });

  it('leaves an allowance that already covers the margin alone — no approve, no revoke', async () => {
    const enough = cdpRedeemApprovalOf({
      pullAmount: 100n * 10n ** 6n,
      principalDebt: 500n * 10n ** 6n,
    });
    const chain = clickPathChain(CLICK.CHAIN, [
      ...routes().filter((route) => route.name !== 'allowance'),
      { abi: erc20ReadAbi, name: 'allowance', result: enough },
    ]);
    setActiveEip1193Provider(chain.provider as never);
    await openAndFill(
      createElement(CdpRedeemDialog, {
        locale: 'en',
        triggerLabel: 'Open repay',
        uAssetSymbol: 'UETH',
        collateralSymbol: 'sUSDC',
        collateralAmount: 1_000,
        debt: 100,
        uAssetBalance: 1_000,
        positionId: 7,
        spAddress: CLICK.SP,
        chainId: CLICK.CHAIN,
      }),
      'Open repay',
      '1',
    );
    await chain.idle();
    fireEvent.click(screen.getByRole('button', { name: 'Redeem' }));
    await waitFor(() => expect(H.request).toHaveBeenCalledTimes(1));

    const spec = H.request.mock.calls[0]?.[0] as {
      calls: { target: string; callData: `0x${string}` }[];
    };
    // A standing allowance we did not create is not ours to clear.
    expect(spec.calls.map((call) => call.target)).toEqual([CLICK.SP]);
  });
});

describe('USR deposit: click → confirm.request', () => {
  const routes = (): FakeRoute[] => [
    // One selector serves both the uAsset and the vault share decimals().
    { abi: erc20ReadAbi, name: 'decimals', result: 6 },
    { abi: erc20ReadAbi, name: 'allowance', result: 0n },
  ];
  const deposit = () =>
    createElement(UsrSavingsDialog, {
      locale: 'en',
      triggerLabel: 'Open savings',
      mode: 'deposit',
      vault: {
        shareSymbol: 'sUUSD',
        uAssetSymbol: 'UUSD',
        rate: 0.05,
        rateActive: true,
        myShares: 500,
        myAssets: 500,
      },
      uAssetBalance: 1_000,
      chainId: CLICK.CHAIN,
    });

  it('reads the decimals once per chain: a second click costs one probe and one read round', async () => {
    const chain = clickPathChain(CLICK.CHAIN, routes());
    setActiveEip1193Provider(chain.provider as never);
    await openAndFill(deposit(), 'Open savings', '1');

    fireEvent.click(screen.getByRole('button', { name: 'Deposit' }));
    await waitFor(() => expect(H.request).toHaveBeenCalledTimes(1));
    // First click: probe · decimals ‖ allowance — the allowance never waits on the decimals.
    expect(chain.count('call:decimals')).toBeGreaterThan(0);
    expect(chain.state.rounds).toBe(2);
    await chain.idle();
    chain.reset();

    fireEvent.click(screen.getByRole('button', { name: 'Deposit' }));
    await waitFor(() => expect(H.request).toHaveBeenCalledTimes(2));

    expect(chain.count('call:decimals')).toBe(0);
    expect(chain.count('eth_chainId')).toBe(1);
    // probe · allowance (the only read left that can change between clicks)
    expect(chain.state.rounds).toBe(2);
  });
});

describe('Protection-window Exit (LP mode): click → confirm.request', () => {
  it('costs one probe and one read round: decimals ‖ allowance', async () => {
    const chain = clickPathChain(CLICK.CHAIN, [
      verseRegistryRoute(),
      { abi: erc20ReadAbi, name: 'decimals', result: 18 },
      { abi: erc20ReadAbi, name: 'allowance', result: 0n },
    ]);
    setActiveEip1193Provider(chain.provider as never);
    const snap = snapshotAtRequest(chain);
    H.onRequest = snap.onRequest;
    const action = getCopy('en').portfolio.action;

    render(
      createElement(ProtectionExitDialog, {
        locale: 'en',
        triggerLabel: 'Open exit',
        context: {
          // The verse-NNN row id doubles as the verse id on /portfolio (no route segment there).
          verse: sampleVerse({ id: 'verse-77', chainId: CLICK.CHAIN, stage: 'unlocked' }),
          pol: { myPol: 100, uAssetPerPol: 1 } as never,
          price: null,
          uAssetUsd: null,
          chainId: CLICK.CHAIN,
        },
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Open exit' }));
    fireEvent.change(await screen.findByLabelText(`${action.exitTitle} POL-SMPL`), {
      target: { value: '1' },
    });
    await screen.findByRole('dialog');
    await chain.idle();
    chain.reset();

    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: action.exitCta }),
    );
    await waitFor(() => expect(H.request).toHaveBeenCalledTimes(1));

    // probe · decimals ‖ allowance: the only reads the LP exit needs before its spec.
    expect(snap.seen[0]).toMatchObject({ probes: 1, rounds: 2 });
  });
});
