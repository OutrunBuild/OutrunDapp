// @vitest-environment jsdom
// b05-4: payEchoOf resolves receipt-echo tokens only against routeAssets
// (components/verse/participation-panel.tsx:1789-1802). On the leverage "Genesis Credit" route
// routeAssets is [creditAsset] (and on the stake route it is the stake source's assets), while
// one-click preorder pays from preorderAssets ([raiseAsset, ...reserves]). The preorder leg's
// symbol is therefore not found and the row carries no echo, so its success receipt never
// decodes the actual Transfer and keeps the quoted amount — contradicting the echo wiring
// contract (components/design-system/contracts/global.md:91 "已挂 echo：…参与支付腿").
import { createElement } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { encodeAbiParameters, encodeEventTopics, getAddress, parseAbi, type Hex } from 'viem';

import type { Asset, Locale } from '@/lib/data/site-data';
import { ERC20_TRANSFER_EVENT, type ReceiptLogView } from '../../lib/web3/transfer-receipt';

const CLICK_CHAIN = 421614;
const EOA = '0x1111111111111111111111111111111111111111';
const OTHER = '0x2222222222222222222222222222222222222222';
const UASSET = '0x2222222222222222222222222222222222222222';
const CREDIT = '0xc7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7';
const LAUNCHER = '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const ROUTER = '0xcccccccccccccccccccccccccccccccccccccccc';
const POLEND = '0xabababababababababababababababababababab';
const HOOK = '0x9999999999999999999999999999999999999999';
const KERNEL = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const SPLITTER = '0xdddddddddddddddddddddddddddddddddddddddd';
const MEME = '0x3333333333333333333333333333333333333333';
const POL = '0x4444444444444444444444444444444444444444';
const TRANSFER_ABI = parseAbi([ERC20_TRANSFER_EVENT]);

const transferOut = (token: Hex, value: bigint): ReceiptLogView => ({
  address: token,
  topics: encodeEventTopics({
    abi: TRANSFER_ABI,
    eventName: 'Transfer',
    args: { from: getAddress(EOA), to: getAddress(OTHER) },
  }) as [Hex, ...Hex[]],
  data: encodeAbiParameters([{ type: 'uint256' }], [value]),
});

const H = vi.hoisted(() => ({
  logs: [] as ReceiptLogView[],
  spec: null as unknown,
  successOpen: false,
}));

vi.mock('next/navigation', () => ({ useParams: () => ({ verseId: '381' }) }));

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

vi.mock('@/components/global/use-tx-center', () => ({
  useTxCenter: () => ({
    active: false,
    display: 'idle',
    running: false,
    walletKind: 'embedded',
    context: { txHash: null, chainId: null, errorKind: null, submitted: false },
    reset: () => undefined,
  }),
  useClearOnConfirmed: () => undefined,
}));

vi.mock('@/components/global/tx-confirm-dialog', () => ({
  TxConfirmDialog: () => null,
  useTxConfirm: () => ({
    request: async (spec: unknown, options?: { onBeforeExecute?: () => void }) => {
      H.spec = spec;
      H.successOpen = true;
      options?.onBeforeExecute?.();
    },
    preparing: false,
    open: false,
    reset: () => undefined,
    prewarm: () => undefined,
  }),
}));

// Success gate: the homed receipt is already in hand with both legs' Transfer logs.
vi.mock('@/components/global/use-tx-success', () => ({
  useTxSuccessGate: () => ({
    successOpen: H.successOpen,
    setSuccessOpen: () => undefined,
    receipt: { hash: '0x' + '12'.repeat(32), chainId: CLICK_CHAIN, logs: H.logs },
  }),
}));

vi.mock('@/components/global/use-execution-chain', () => ({
  useEnsureExecutionChain: () => async () => true,
}));

vi.mock('@/lib/web3/active-provider', () => ({
  getActiveEip1193Provider: () => ({ request: async () => '0x1' }),
  useActiveEip1193Provider: () => null,
}));

vi.mock('@/lib/web3/browser-rpc', () => ({ getBrowserReadClient: () => null }));

vi.mock('@/components/verse/genesis-live', () => ({
  useVerseLive: () => ({
    viewChainId: CLICK_CHAIN,
    dataChainId: CLICK_CHAIN,
    chainRow: null,
    aggregates: null,
    writeNonce: 0,
    afterWrite: () => undefined,
  }),
}));

vi.mock('@/lib/web3/chains', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/web3/chains')>();
  const deployed = {
    status: 'ok',
    config: {
      viemChain: { id: 421614, name: 'Test Chain' },
      kernel7702Implementation: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      contracts: {
        status: 'deployed',
        abiVersion: 'test',
        addresses: {
          MemeverseLauncher: '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
          MemeverseUniswapHook: '0x9999999999999999999999999999999999999999',
          MemeverseSwapRouter: '0xcccccccccccccccccccccccccccccccccccccccc',
          POLSplitter: '0xdddddddddddddddddddddddddddddddddddddddd',
          OutrunRouter: '0xcccccccccccccccccccccccccccccccccccccccc',
          POLend: '0xabababababababababababababababababababab',
          'UAsset.UUSD': '0x2222222222222222222222222222222222222222',
          'GenesisCredit.UUSD': '0xc7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7',
        },
      },
    },
  };
  return {
    ...actual,
    getClientChainConfig: (chainId: number) =>
      chainId === 421614 ? deployed : actual.getClientChainConfig(chainId),
  };
});

vi.mock('@/components/global/write-session', () => ({
  getVerseSession: async () => ({
    chainId: CLICK_CHAIN,
    uAssetDecimals: 18,
    reader: {
      read: async (call: { functionName: string }) =>
        call.functionName === 'getLendMarket' ? [UASSET, OTHER, 1n, 0n, 0n, 0n, 0n, CREDIT] : 0n,
    },
    contracts: {
      MemeverseLauncher: LAUNCHER,
      MemeverseUniswapHook: HOOK,
      MemeverseSwapRouter: ROUTER,
      POLSplitter: SPLITTER,
      OutrunRouter: ROUTER,
      POLend: POLEND,
      'GenesisCredit.UUSD': CREDIT,
    },
    verse: { uAsset: UASSET, memecoin: MEME, pol: POL },
    hook: HOOK,
    launcher: LAUNCHER,
    kernel: KERNEL,
    manifestVersion: 'test',
  }),
  getTokenDecimals: async () => 18,
  prefetchVerseSession: async () => undefined,
  primeTokenDecimals: () => undefined,
  probeVerseChain: async () => CLICK_CHAIN,
  warmVerseSession: async () => undefined,
  VerseChainError: class extends Error {},
}));

import { ParticipationPanel } from '../../components/verse/participation-panel';

const RAISE: Asset = {
  id: 'uasset:UUSD',
  symbol: 'UUSD',
  name: 'Mock UUSD',
  sourceRef: 'test',
  decimals: 18,
};
const CREDIT_ASSET: Asset = {
  id: CREDIT,
  symbol: 'UUSD(Credit)',
  name: 'Genesis Credit',
  sourceRef: 'test',
  decimals: 18,
};
const STAKE = '0x5555555555555555555555555555555555555555';
const SP = '0x6666666666666666666666666666666666666666';
const STAKE_ASSET: Asset = {
  id: STAKE,
  symbol: 'sUUSD',
  name: 'Staked UUSD',
  sourceRef: 'test',
  decimals: 18,
  sp: SP,
};

function renderPanel(
  options: {
    creditAsset?: Asset | null;
    yieldSourceRegistry?: Array<{ id: string; sourceRef: string; name: string; assets: Asset[] }>;
  } = {},
) {
  render(
    createElement(ParticipationPanel, {
      locale: 'en' as Locale,
      viewChain: CLICK_CHAIN,
      raiseAsset: RAISE,
      reserves: [],
      yieldSourceRegistry: options.yieldSourceRegistry ?? [],
      creditAsset: options.creditAsset ?? null,
      normalRaised: 0,
      preorderRaised: 0,
      preorderCapacityRatio: null,
      leverageInterestRate: 0.05,
      leverageDebtCap: 1000,
      leverageInterestRateWad: (5n * 10n ** 16n).toString(),
      preorderCapRatioBps: null,
      preorderRemainingBase: null,
      leverageInterestRaised: 0,
      walletBalances: {},
      sourceRef: 'test',
    }),
  );
}

beforeEach(() => {
  H.logs = [
    // Credit (interest) leg: quoted 1, actual 0.4
    transferOut(CREDIT, 4n * 10n ** 17n),
    // uAsset preorder leg: quoted 1, actual 0.5
    transferOut(UASSET, 5n * 10n ** 17n),
  ];
  H.spec = null;
  H.successOpen = false;
});

afterEach(cleanup);

describe('b05-4: preorder receipt echo on the credit route', () => {
  it('decodes the preorder leg Transfer so its receipt shows the actual amount', async () => {
    renderPanel({ creditAsset: CREDIT_ASSET });

    // Leverage mode → Genesis Credit route.
    fireEvent.click(screen.getByRole('button', { name: 'Leverage' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Genesis Credit' }));

    const amountInput = document.querySelector<HTMLInputElement>('#participation-amount');
    expect(amountInput).not.toBeNull();
    fireEvent.change(amountInput!, { target: { value: '1' } });

    fireEvent.click(screen.getByRole('button', { name: 'One-Click Preorder' }));
    const preorderInput = document.querySelector<HTMLInputElement>('#preorder-amount');
    expect(preorderInput).not.toBeNull();
    fireEvent.change(preorderInput!, { target: { value: '1' } });

    const review = await waitFor(() => {
      const btn = screen.getByRole('button', {
        name: 'Confirm Participation',
      }) as HTMLButtonElement;
      if (btn.hasAttribute('disabled')) throw new Error('Review disabled');
      return btn;
    });
    fireEvent.click(review);
    await waitFor(() => expect(H.spec).not.toBeNull());

    // Both receipt rows echo their actual Transfer: 0.4 credit and 0.5 uAsset.
    await waitFor(() => {
      const rows = Array.from(document.querySelectorAll('.tx-success__row')).map(
        (row) => row.textContent ?? '',
      );
      expect(rows).toHaveLength(2);
      expect(rows[0]).toContain('0.4');
      // The preorder row still shows the quoted 1 instead of the Transfer's 0.5.
      expect(rows[1]).toContain('0.5');
    });
  });

  it('decodes the preorder leg Transfer on the stake route with one-click preorder', async () => {
    H.logs = [
      // Stake (main) leg: quoted 1, actual 0.7
      transferOut(STAKE, 7n * 10n ** 17n),
      // uAsset preorder leg: quoted 1, actual 0.5
      transferOut(UASSET, 5n * 10n ** 17n),
    ];
    renderPanel({
      creditAsset: null,
      yieldSourceRegistry: [
        { id: 'ysrc:1', sourceRef: 'test', name: 'Stake Source', assets: [STAKE_ASSET] },
      ],
    });

    fireEvent.click(screen.getByRole('button', { name: 'Stake' }));

    const amountInput = document.querySelector<HTMLInputElement>('#participation-amount');
    expect(amountInput).not.toBeNull();
    fireEvent.change(amountInput!, { target: { value: '1' } });

    fireEvent.click(screen.getByRole('button', { name: 'One-Click Preorder' }));
    const preorderInput = document.querySelector<HTMLInputElement>('#preorder-amount');
    expect(preorderInput).not.toBeNull();
    fireEvent.change(preorderInput!, { target: { value: '1' } });

    const review = await waitFor(() => {
      const btn = screen.getByRole('button', {
        name: 'Confirm Participation',
      }) as HTMLButtonElement;
      if (btn.hasAttribute('disabled')) throw new Error('Review disabled');
      return btn;
    });
    fireEvent.click(review);
    await waitFor(() => expect(H.spec).not.toBeNull());

    await waitFor(() => {
      const rows = Array.from(document.querySelectorAll('.tx-success__row')).map(
        (row) => row.textContent ?? '',
      );
      expect(rows).toHaveLength(2);
      expect(rows[0]).toContain('0.7');
      expect(rows[1]).toContain('0.5');
    });
  });
});
