// @vitest-environment jsdom
// b05-1: formatCompactAmount emits K/M/B tiers as "1.500\u2009K" (thin space before the
// suffix, components/global/signal-ui.tsx:67-76), but amountParts' regex allows only digits
// immediately followed by [KMB] (components/verse/claim-center.tsx:675-680). Every >= 1000
// amount falls into the fallback: frac/tier stay null and the confirm ledger's dot/tier spans
// (styled in app/globals.css:4755-4765) never render.
import { createElement } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Locale } from '@/lib/data/site-data';

const CHAIN_ID = 11155111;
const LAUNCHER = '0x00000000000000000000000000000000000000a1';
const EOA = '0x00000000000000000000000000000000000000cc';
const U_ASSET = '0x00000000000000000000000000000000000000b2';
const MEMECOIN = '0x00000000000000000000000000000000000000c3';
const ZERO_SLOT = '0x0000000000000000000000000000000000000000000000000000000000000000';

const state = vi.hoisted(() => ({
  scopedPreview: '1500000000000000000000', // 1500 whole memecoin
  reader: null as unknown,
}));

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

vi.mock('@/components/global/wallet-provider-reader', () => ({
  useBrowserReader: (chainId: number | null) =>
    chainId == null
      ? null
      : {
          client: {
            multicall: async () => [
              { status: 'success', result: 6n }, // uAsset decimals
              { status: 'success', result: 18n }, // memecoin decimals
              { status: 'success', result: [0n, 0n] }, // userPreorderData
              { status: 'success', result: [1000n, false] }, // userGenesisData
              { status: 'success', result: 10000n }, // totalNormalFunds
              { status: 'success', result: 0n }, // totalNormalClaimableYT
              { status: 'success', result: true }, // normalYTClaimed
              { status: 'success', result: [0n, 0n] }, // normalFeeStates
              { status: 'success', result: [0n, 0n] }, // userNormalFeeClaims
            ],
            getStorageAt: async () => ZERO_SLOT,
          },
          reader: {
            read: async (params: { functionName: string }) =>
              params.functionName === 'claimablePreorderMemecoin' ? state.scopedPreview : 0n,
          },
          addresses: { MemeverseLauncher: LAUNCHER },
        },
}));

vi.mock('@/lib/web3/execution-reads', () => ({
  readStaticCall: (
    reader: { read: (call: unknown) => Promise<unknown> },
    _c: number,
    call: unknown,
  ) => reader.read(call),
  readVerseAddresses: async () => ({ uAsset: U_ASSET, memecoin: MEMECOIN }),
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
    reviewing: false,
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

// The confirm dialog shell is irrelevant here: render the review legs it is handed so the
// claim-center's own amount node is observable in the DOM.
vi.mock('@/components/global/tx-confirm-dialog', async () => {
  const { createElement } = await import('react');
  return {
    TxConfirmDialog: (props: {
      review?: { kind?: string; legs?: Array<{ symbol?: string; amount?: unknown }> };
    }) => {
      const review = props.review;
      if (review?.kind !== 'ledger' || !Array.isArray(review.legs)) return null;
      return createElement(
        'div',
        { 'data-testid': 'captured-ledger' },
        review.legs.map((leg, index) =>
          createElement('div', { className: 'captured-leg', key: index }, leg.amount as never),
        ),
      );
    },
    useTxConfirm: () => ({
      request: async () => undefined,
      preparing: false,
      open: false,
      reset: () => undefined,
      prewarm: () => undefined,
    }),
  };
});

import { ClaimCenterPanel, ClaimCenterProvider } from '../../components/verse/claim-center';

function renderCenter(locale: Locale = 'en') {
  const panelProps = {
    locale,
    verseIdParam: '123',
    governanceChain: CHAIN_ID,
    viewChain: CHAIN_ID,
    deployedChainIds: null,
    harness: null,
    prices: null,
    pendingFees: null,
    memecoinSymbol: 'MEME',
    uAssetSymbol: 'UUSD',
  };
  render(
    createElement(ClaimCenterProvider, {
      verseIdParam: '123',
      governanceChain: CHAIN_ID,
      viewChain: CHAIN_ID,
      deployedChainIds: null,
      memecoinSymbol: 'MEME',
      uAssetSymbol: 'UUSD',
      children: createElement(ClaimCenterPanel, panelProps),
    }),
  );
}

beforeEach(() => {
  state.scopedPreview = '1500000000000000000000';
});

afterEach(cleanup);

const amountCases: Array<{
  amount: number | string;
  base?: string;
  locale: Locale;
  parts: string[];
  text: string;
}> = [
  { amount: 999, locale: 'en' as Locale, parts: ['999'], text: '999' },
  { amount: 1500, locale: 'en' as Locale, parts: ['1', '.', '500', 'K'], text: '1.500K' },
  { amount: 1_000_000, locale: 'en' as Locale, parts: ['1', '.', '000', 'M'], text: '1.000M' },
  { amount: 1_000_000_000, locale: 'en' as Locale, parts: ['1', '.', '000', 'B'], text: '1.000B' },
  {
    amount: 1_000_000_000_000,
    locale: 'en' as Locale,
    parts: ['1', '.', '000', 'T'],
    text: '1.000T',
  },
  {
    amount: '999999.5',
    base: '999999500000000000000000',
    locale: 'en' as Locale,
    parts: ['1', '.', '000', 'M'],
    text: '1.000M',
  },
  {
    amount: '999999.5',
    base: '999999500000000000000000',
    locale: 'zh' as Locale,
    parts: ['1', '.', '000', 'M'],
    text: '1.000M',
  },
];

describe('b05-1: compact-tier amount parts in the claim confirm ledger', () => {
  it.each(amountCases)(
    'splits $amount ($locale) into int / dot+frac / tier spans',
    async ({ amount, base, locale, parts, text }) => {
      state.scopedPreview = base ?? (BigInt(amount as number) * 10n ** 18n).toString();
      renderCenter(locale);
      const claim = await screen.findByRole('button', {
        name: locale === 'zh' ? '领取' : 'Claim',
      });
      fireEvent.click(claim);

      const leg = await waitFor(() => {
        const node = document.querySelector('.captured-leg');
        expect(node).not.toBeNull();
        return node as HTMLElement;
      });

      expect(Array.from(leg.children).map((child) => child.textContent)).toEqual(parts);
      // Whether the fix keeps the thin space as text or lets the tier span carry the gap,
      // the figure still reads as the compact form with the right fraction and tier.
      expect(leg.textContent?.replace(/\u2009/g, '')).toBe(text);
    },
  );
});
