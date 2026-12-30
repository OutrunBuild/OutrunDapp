// @vitest-environment jsdom
// b05-3: a pending LP fee leg whose token decimals read failed is unrepresentable
// (lpProven=false). The empty-proof branch is documented to keep the failed state when any
// gate failed (components/verse/claim-center.tsx:434-451, 414-417), but the pending LP leg
// still constructs `e.lp = { meme: 0, uAsset: 0, ... }` because `lpAnyPending` is true
// (lines 420-433). That non-null e.lp bypasses the `e.lp == null` proof at line 442, so the
// read lands as LANDED with zero rows — no card, no failed copy — silently hiding a real
// pending fee.
import { createElement } from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Locale } from '@/lib/data/site-data';

const CHAIN_ID = 11155111;
const LAUNCHER = '0x00000000000000000000000000000000000000a1';
const EOA = '0x00000000000000000000000000000000000000cc';
const U_ASSET = '0x00000000000000000000000000000000000000b2';
const MEMECOIN = '0x00000000000000000000000000000000000000c3';
const POL = '0x00000000000000000000000000000000000000f6';
const PT = '0x00000000000000000000000000000000000000ee';
const HOOK = '0x00000000000000000000000000000000000000a7';
const ZERO_SLOT = '0x0000000000000000000000000000000000000000000000000000000000000000';
const FAILED_COPY = 'Failed to read claimable items. Switch tabs or refocus to retry.';

vi.mock('@/components/global/use-account-center', () => ({
  useAccountCenter: () => ({
    source: 'real',
    connected: true,
    address: EOA,
    connectAction: () => undefined,
    switchChainAction: async () => true,
    switchChainError: null,
    clearSwitchChainError: () => undefined,
    sessionRestoring: false,
    reportProviderLimitation: () => undefined,
    dispatchAccount: () => undefined,
  }),
}));

vi.mock('@/components/global/page-chain-provider', () => ({
  usePageChain: () => ({ pageChainId: CHAIN_ID, setPageChain: vi.fn() }),
}));

vi.mock('@/components/global/wallet-provider-reader', () => {
  const providerReader = {
    client: {
      multicall: async () => [
        { status: 'success', result: 6n }, // uAsset decimals
        { status: 'success', result: 18n }, // memecoin decimals
        { status: 'success', result: [0n, 0n] }, // userPreorderData
        { status: 'success', result: [0n, false] }, // userGenesisData
        { status: 'success', result: 0n }, // totalNormalFunds
        { status: 'success', result: 0n }, // totalNormalClaimableYT
        { status: 'success', result: true }, // normalYTClaimed
        { status: 'success', result: [0n, 0n] }, // normalFeeStates
        { status: 'success', result: [0n, 0n] }, // userNormalFeeClaims
        { status: 'success', result: [0n, 0n] }, // main previewClaimableFees
        { status: 'success', result: [MEMECOIN, U_ASSET, 3000n, 10n, HOOK] }, // main key
        { status: 'success', result: [0n, 0n] }, // POL/uAsset preview
        { status: 'success', result: [POL, U_ASSET, 3000n, 10n, HOOK] }, // POL/uAsset key
        { status: 'success', result: [0n, 0n] }, // PT/uAsset preview
        { status: 'success', result: [PT, U_ASSET, 3000n, 10n, HOOK] }, // PT/uAsset key
        // PT/POL pool: the PT side (currency0) has a pending maker fee.
        { status: 'success', result: [5n, 0n] }, // PT/POL preview
        { status: 'success', result: [PT, POL, 3000n, 10n, HOOK] }, // PT/POL key
        { status: 'success', result: 18n }, // POL decimals
        { status: 'failure', result: null }, // PT decimals — the failed slot
      ],
      getStorageAt: async () => ZERO_SLOT,
    },
    reader: {
      read: async (params: { functionName: string }) => (params.functionName === 'getPT' ? PT : 0n),
    },
    addresses: {
      MemeverseLauncher: '0x00000000000000000000000000000000000000a1',
      MemeverseSwapRouter: '0x00000000000000000000000000000000000000d4',
      POLSplitter: '0x00000000000000000000000000000000000000e5',
    },
  };
  return {
    useBrowserReader: (chainId: number | null) => (chainId == null ? null : providerReader),
    useWalletProviderReader: () => null,
    browserReaderFor: () => providerReader,
  };
});

vi.mock('@/lib/web3/execution-reads', () => ({
  readStaticCall: (
    reader: { read: (call: unknown) => Promise<unknown> },
    _c: number,
    call: unknown,
  ) => reader.read(call),
  readVerseAddresses: async () => ({
    uAsset: U_ASSET,
    memecoin: MEMECOIN,
    pol: POL,
  }),
  readPoolKey: async () => {
    throw new Error('not exercised');
  },
}));

vi.mock('@/lib/data/verse-reads', () => ({ readVerseLockedAt: async () => null }));

vi.mock('@/lib/web3/chains', () => ({
  verseExecutionChains: () => [CHAIN_ID],
  verseSwitchChainId: () => CHAIN_ID,
  executionChainId: (governanceChain: number) => governanceChain,
  getClientChainConfig: (chainId: number) => ({
    status: 'ok',
    config: {
      viemChain: { id: chainId, name: 'Test Chain' },
      contracts: {
        status: 'deployed',
        abiVersion: 'test',
        addresses: { MemeverseLauncher: LAUNCHER },
      },
    },
  }),
}));

vi.mock('@/lib/web3/active-provider', () => ({
  isWeb3Configured: () => true,
  getActiveEip1193Provider: () => null,
  useActiveEip1193Provider: () => null,
}));

vi.mock('@/components/global/use-tx-center', () => ({
  useTxCenter: () => ({
    active: false,
    display: 'idle',
    running: false,
    walletKind: 'embedded',
    context: { txHash: null, review: null, errorKind: undefined },
    reset: () => undefined,
    executeDirect: vi.fn(),
  }),
  useClearOnConfirmed: () => undefined,
}));

vi.mock('@/components/global/use-tx-success', () => ({
  useTxSuccessGate: () => ({ successOpen: false, setSuccessOpen: () => undefined, receipt: null }),
}));

vi.mock('@/components/global/use-execution-chain', () => ({
  useEnsureExecutionChain: () => async () => true,
}));

vi.mock('@/components/global/write-session', () => ({
  probeVerseChain: async () => CHAIN_ID,
  getVerseSession: async () => ({}),
  getTokenDecimals: async () => 18,
}));

import {
  ClaimCenterPanel,
  ClaimCenterProvider,
  useClaimCenter,
} from '../../components/verse/claim-center';

function RoundProbe() {
  const ctx = useClaimCenter();
  const round =
    ctx == null ? 'NO_CTX' : ctx.liveKnown ? 'LANDED' : ctx.liveFailed ? 'ROUND_FAILED' : 'READING';
  return createElement('div', { 'data-testid': 'round' }, round);
}

function renderCenter() {
  render(
    createElement(ClaimCenterProvider, {
      verseIdParam: '123',
      governanceChain: CHAIN_ID,
      viewChain: CHAIN_ID,
      deployedChainIds: null,
      memecoinSymbol: 'MEME',
      uAssetSymbol: 'UUSD',
      children: createElement('div', {}, [
        createElement(ClaimCenterPanel, {
          locale: 'en' as Locale,
          verseIdParam: '123',
          governanceChain: CHAIN_ID,
          viewChain: CHAIN_ID,
          deployedChainIds: null,
          harness: null,
          prices: null,
          pendingFees: null,
          memecoinSymbol: 'MEME',
          uAssetSymbol: 'UUSD',
        }),
        createElement(RoundProbe),
      ]),
    }),
  );
}

beforeEach(() => {});
afterEach(cleanup);

describe('b05-3: pending LP leg with failed decimals keeps the failed state', () => {
  it('does not land a silently empty read when the only pending leg is unrepresentable', async () => {
    renderCenter();

    await waitFor(() => expect(screen.getByTestId('round').textContent).not.toBe('READING'));
    // lpProven is false (pending PT leg has no decimals) and no leg can be represented:
    // the round is unprovable — it must be the failed state, never LANDED-with-no-card.
    expect(screen.getByTestId('round').textContent).toBe('ROUND_FAILED');
    expect(screen.getByText(FAILED_COPY)).toBeDefined();
  });
});
