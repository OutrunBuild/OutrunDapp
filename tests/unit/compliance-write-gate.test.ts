// @vitest-environment jsdom
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { createElement } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { Hex } from 'viem';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ComplianceGateContextValue } from '@/components/compliance/compliance-gate-provider';
import type { TxConfirmFlow, TxConfirmOptions } from '@/components/global/tx-confirm-dialog';
import type { WriteFlow, WriteOutcome, WriteSpec } from '@/components/global/use-tx-center';
import { getCopy } from '@/components/global/copy';
import type { AirdropEip1193Provider } from '@/lib/airdrop/evm';
import type { AirdropAccount, AirdropConfig, AirdropSolanaAccount } from '@/lib/airdrop/types';
import {
  airdropAccountFixture,
  airdropConfigFixture,
  airdropSolanaAccountFixture,
  jsonResponse,
} from '../support/airdrop-fixtures';

const H = vi.hoisted(() => ({
  EOA: '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266' as Hex,
  TARGET: '0x2222222222222222222222222222222222222222' as Hex,
  KERNEL: '0xd6CEDDe84be40893d153Be9d467CD6aD37875b28' as Hex,
  SOLANA_ADDRESS: 'FAe4sisG95oZ42w7buUn5qEE4TAnfTTFPiguZUHmhiF',
  SIGNATURE: `0x${'ab'.repeat(65)}` as Hex,
  VOUCHER_ID: `0x${'cd'.repeat(32)}` as Hex,
  connected: true,
  address: '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266' as string | null,
  web3Configured: true,
  providerRequest: vi.fn(async ({ method }: { method: string }) => {
    if (method === 'eth_chainId') return '0xaa36a7';
    if (method === 'eth_signTypedData_v4') return `0x${'ab'.repeat(65)}`;
    if (method === 'personal_sign') return `0x${'ab'.repeat(65)}`;
    if (method === 'eth_sendTransaction') return `0x${'ef'.repeat(32)}`;
    return null;
  }),
  executeDirect: vi.fn(async (): Promise<WriteOutcome> => 'confirmed'),
  executeSession: vi.fn(async (): Promise<WriteOutcome> => 'confirmed'),
  runDirect: vi.fn(async (): Promise<WriteOutcome> => 'confirmed'),
  runSession: vi.fn(async (): Promise<WriteOutcome> => 'confirmed'),
  runCalls: vi.fn(async (): Promise<WriteOutcome> => 'confirmed'),
  discoverPhantom: vi.fn(),
  connectPhantom: vi.fn(),
  signPhantom: vi.fn(),
  complianceOverride: null as ComplianceGateContextValue | null,
}));

vi.mock('next/navigation', () => ({
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ refresh: vi.fn() }),
}));

vi.mock('@/components/compliance/compliance-gate-provider', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/components/compliance/compliance-gate-provider')>();
  return {
    ...actual,
    useComplianceGate: () => {
      const real = actual.useComplianceGate();
      return H.complianceOverride ?? real;
    },
  };
});

vi.mock('@/components/global/use-gas-quote', () => ({
  useGasQuote: () => ({ ready: true, failed: false, invalid: false, settled: true }),
  prewarmGasQuote: () => undefined,
  invalidateGasPrewarms: () => undefined,
}));

vi.mock('@/components/global/write-prewarm', () => ({
  invalidateWritePrewarms: () => undefined,
}));

vi.mock('@/components/global/use-account-center', () => ({
  useAccountCenter: () => ({
    connected: H.connected,
    address: H.address,
    dispatchAccount: vi.fn(),
    reportProviderLimitation: vi.fn(),
  }),
}));

vi.mock('@/components/global/page-chain-provider', () => ({
  PageChainProvider: ({ children }: { children: unknown }) => children,
  usePageChain: () => ({ pageChainId: 11155111, setPageChain: vi.fn() }),
}));

vi.mock('@/components/global/use-privy-wallet', () => ({
  WalletRuntimeProvider: ({ children }: { children: unknown }) => children,
  useWalletAuthorization: () => ({ signAuthorization: vi.fn() }),
  useWalletList: () => ({
    wallets: [{ address: H.EOA, walletClientType: 'privy' }],
    ready: true,
  }),
}));

vi.mock('@/lib/web3/active-provider', () => ({
  getActiveEip1193Provider: () => ({ request: H.providerRequest }),
  useActiveEip1193Provider: () => ({ request: H.providerRequest }),
  isWeb3Configured: () => H.web3Configured,
}));

vi.mock('@/lib/web3/tx-executor', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/web3/tx-executor')>();
  return {
    ...actual,
    runDirect: H.runDirect,
    runSession: H.runSession,
    runCalls: H.runCalls,
  };
});

vi.mock('@/lib/airdrop/phantom', () => ({
  discoverPhantomWallet: H.discoverPhantom,
  connectPhantomWallet: H.connectPhantom,
  signPhantomMessage: H.signPhantom,
}));

import {
  ComplianceGateProvider,
  useComplianceGate,
} from '@/components/compliance/compliance-gate-provider';
import { EvmClaimCard } from '@/components/airdrop/evm-claim-card';
import { SolanaBindCard } from '@/components/airdrop/solana-bind-card';
import { VoucherListCard } from '@/components/airdrop/voucher-list-card';
import { useTxConfirm } from '@/components/global/tx-confirm-dialog';
import { useTxCenter } from '@/components/global/use-tx-center';
import { Web3Providers } from '@/components/global/web3-providers';
import {
  resetReferralCodeClientCache,
  useReferralCode,
  type UseReferralCodeResult,
} from '@/components/referral/use-referral-code';
import { INITIAL_TX_CONTEXT } from '@/lib/web3/tx-center';

function makeSpec(overrides: Partial<WriteSpec> = {}): WriteSpec {
  return {
    expectedChainId: 11155111,
    account: H.EOA,
    batchCallData: '0x1234' as Hex,
    kernel: H.KERNEL,
    quoteId: 'compliance-test-quote',
    minOutput: '100',
    slippageBps: 50,
    deadline: Math.floor(Date.now() / 1000) + 3600,
    manifestVersion: 'v1-rc',
    direct: { to: H.TARGET, data: '0x1234' as Hex },
    ...overrides,
  };
}

function makeFakeTxFlow(walletKind: 'embedded' | 'external' = 'embedded'): WriteFlow {
  return {
    walletKind,
    display: 'idle',
    active: false,
    running: false,
    reset: vi.fn(),
    executeDirect: H.executeDirect,
    executeSession: H.executeSession,
    previewAuthorization: vi.fn(async () => null),
    context: { state: 'idle', txHash: null, review: null, chainId: null, errorKind: null } as never,
  };
}

function acceptComplianceDialog(): void {
  const dialog = screen.getByRole('dialog');
  fireEvent.click(within(dialog).getByLabelText(/Terms of Service/i));
  fireEvent.click(within(dialog).getByLabelText(/Risk Disclosure/i));
  fireEvent.click(within(dialog).getByRole('button', { name: 'Agree & Continue' }));
}

function dismissComplianceDialog(): void {
  const dialog = screen.getByRole('dialog');
  fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
}

function makeAirdropConfig(): AirdropConfig {
  return airdropConfigFixture({
    appDomain: 'airdrop-testnet.outrun.local',
    distributor: `0x${'11'.repeat(20)}`,
    credit: `0x${'22'.repeat(20)}`,
    ethereumCapWei: '160000000000000000000',
    baseCapWei: '160000000000000000000',
    solanaCapWei: '25000000000000000000',
  });
}

function makeAirdropAccount(): AirdropAccount {
  return airdropAccountFixture({
    account: H.EOA.toLowerCase(),
    amountWei: '10000000000000000000',
  });
}

function makeAirdropSolanaAccount(): AirdropSolanaAccount {
  return airdropSolanaAccountFixture({
    solanaAddress: H.SOLANA_ADDRESS,
    amountWei: '25000000000000000000',
  });
}

function stripJsComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (match) => match.replace(/[^\n]/g, ' '))
    .replace(/\/\/[^\n]*/g, '');
}

function listSourceFiles(rootDir: string): string[] {
  const results: string[] = [];
  const stack = [rootDir];
  while (stack.length > 0) {
    const dir = stack.pop()!;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const fullPath = join(dir, entry.name);
      if (entry.isDirectory()) {
        stack.push(fullPath);
      } else if (
        entry.isFile() &&
        /\.(ts|tsx|js|jsx|mjs|cjs)$/.test(entry.name) &&
        !entry.name.includes('.test.')
      ) {
        results.push(fullPath);
      }
    }
  }
  return results;
}

describe('req.compliance.write-gate', () => {
  beforeEach(() => {
    window.localStorage.clear();
    resetReferralCodeClientCache();
    H.connected = true;
    H.address = H.EOA;
    H.web3Configured = true;
    H.complianceOverride = null;
    H.providerRequest.mockClear();
    H.executeDirect.mockClear();
    H.executeSession.mockClear();
    H.runDirect.mockClear();
    H.runSession.mockClear();
    H.runCalls.mockClear();
    H.discoverPhantom.mockReset();
    H.connectPhantom.mockReset();
    H.signPhantom.mockReset();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    resetReferralCodeClientCache();
  });

  it('mounts ComplianceGateProvider inside Web3Providers and prompts when unaccepted', async () => {
    H.web3Configured = false;
    let gate!: ComplianceGateContextValue;
    function Probe(): null {
      gate = useComplianceGate();
      return null;
    }

    render(
      createElement(Web3Providers, {
        locale: 'en',
        children: createElement(Probe),
      }),
    );

    expect(gate.status).toBe('unaccepted');
    let pending!: Promise<boolean>;
    act(() => {
      pending = gate.ensureAccepted();
    });

    expect(screen.getByRole('dialog')).toBeTruthy();
    dismissComplianceDialog();
    await expect(pending).resolves.toBe(false);
  });

  describe('useTxConfirm().request() gating', () => {
    function mountConfirm(walletKind: 'embedded' | 'external' = 'embedded') {
      const api: { flow: TxConfirmFlow | null } = { flow: null };
      const tx = makeFakeTxFlow(walletKind);
      function Harness(): null {
        api.flow = useTxConfirm('en', tx);
        return null;
      }
      const view = render(
        createElement(ComplianceGateProvider, {
          locale: 'en',
          children: createElement(Harness),
        }),
      );
      return { api, tx, view };
    }

    it('opens ComplianceAckDialog before staging pendingSpec on embedded wallet and returns cancelled on dismiss', async () => {
      const { api } = mountConfirm('embedded');
      const onBeforeExecute = vi.fn();

      let reqPromise!: Promise<WriteOutcome | undefined>;
      act(() => {
        reqPromise = api.flow!.request(makeSpec(), { onBeforeExecute });
      });

      expect(screen.getByRole('dialog')).toBeTruthy();
      expect(api.flow!.pendingSpec).toBeNull();
      expect(api.flow!.open).toBe(false);
      expect(onBeforeExecute).not.toHaveBeenCalled();
      expect(H.executeSession).not.toHaveBeenCalled();
      expect(H.executeDirect).not.toHaveBeenCalled();

      dismissComplianceDialog();
      await expect(reqPromise).resolves.toBe('cancelled');
      expect(api.flow!.pendingSpec).toBeNull();
      expect(api.flow!.open).toBe(false);
      expect(onBeforeExecute).not.toHaveBeenCalled();
      expect(H.executeSession).not.toHaveBeenCalled();
      expect(H.executeDirect).not.toHaveBeenCalled();
    });

    it('aborts cleanly if spec.deadline expires while waiting for compliance acceptance (embedded and direct)', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2027-01-02T12:00:00.000Z'));

      // 1. Embedded route
      const embedded = mountConfirm('embedded');
      const onBeforeEmbedded = vi.fn();
      const shortDeadline = Math.floor(Date.now() / 1000) + 5;

      let embeddedReq!: Promise<WriteOutcome | undefined>;
      act(() => {
        embeddedReq = embedded.api.flow!.request(makeSpec({ deadline: shortDeadline }), {
          onBeforeExecute: onBeforeEmbedded,
        });
      });
      expect(screen.getByRole('dialog')).toBeTruthy();

      await act(async () => {
        vi.advanceTimersByTime(10_000);
      });
      await act(async () => {
        acceptComplianceDialog();
        await embeddedReq;
      });

      await expect(embeddedReq).resolves.toBeUndefined();
      expect(embedded.api.flow!.pendingSpec).toBeNull();
      expect(embedded.api.flow!.open).toBe(false);
      expect(onBeforeEmbedded).not.toHaveBeenCalled();
      expect(H.executeSession).not.toHaveBeenCalled();
      expect(H.executeDirect).not.toHaveBeenCalled();

      // 2. External ('direct') route
      cleanup();
      window.localStorage.clear();
      const external = mountConfirm('external');
      const onBeforeExternal = vi.fn();
      const shortDeadline2 = Math.floor(Date.now() / 1000) + 5;

      let externalReq!: Promise<WriteOutcome | undefined>;
      act(() => {
        externalReq = external.api.flow!.request(
          makeSpec({ deadline: shortDeadline2, direct: undefined }),
          { onBeforeExecute: onBeforeExternal },
        );
      });
      expect(screen.getByRole('dialog')).toBeTruthy();

      await act(async () => {
        vi.advanceTimersByTime(10_000);
      });
      await act(async () => {
        acceptComplianceDialog();
        await externalReq;
      });

      await expect(externalReq).resolves.toBeUndefined();
      expect(onBeforeExternal).not.toHaveBeenCalled();
      expect(H.executeSession).not.toHaveBeenCalled();
      expect(H.executeDirect).not.toHaveBeenCalled();
    });

    it('aborts cleanly if wallet disconnects while ComplianceAckDialog is open', async () => {
      const { api, view } = mountConfirm('embedded');
      const onBeforeExecute = vi.fn();

      let reqPromise!: Promise<WriteOutcome | undefined>;
      act(() => {
        reqPromise = api.flow!.request(makeSpec(), { onBeforeExecute });
      });
      expect(screen.getByRole('dialog')).toBeTruthy();

      H.connected = false;
      H.address = null;
      view.rerender(
        createElement(ComplianceGateProvider, {
          locale: 'en',
          children: createElement(function Rerendered(): null {
            api.flow = useTxConfirm('en', makeFakeTxFlow('embedded'));
            return null;
          }),
        }),
      );

      await act(async () => {
        acceptComplianceDialog();
        await reqPromise;
      });

      await expect(reqPromise).resolves.toBeUndefined();
      expect(api.flow!.pendingSpec).toBeNull();
      expect(onBeforeExecute).not.toHaveBeenCalled();
    });

    it('gates external (direct) route before execution and proceeds when accepted while valid and connected', async () => {
      const { api } = mountConfirm('external');
      const onBeforeExecute = vi.fn();
      const spec = makeSpec({ direct: undefined });
      const options: TxConfirmOptions = { onBeforeExecute };

      let reqPromise!: Promise<WriteOutcome | undefined>;
      act(() => {
        reqPromise = api.flow!.request(spec, options);
      });

      expect(screen.getByRole('dialog')).toBeTruthy();
      expect(onBeforeExecute).not.toHaveBeenCalled();
      expect(H.executeSession).not.toHaveBeenCalled();

      await act(async () => {
        acceptComplianceDialog();
        await reqPromise;
      });

      await expect(reqPromise).resolves.toBe('confirmed');
      expect(onBeforeExecute).toHaveBeenCalledTimes(1);
      expect(H.executeSession).toHaveBeenCalledTimes(1);
    });
  });

  describe('useTxCenter defense-in-depth gating', () => {
    function mountTxCenter() {
      const api: { flow: WriteFlow | null } = { flow: null };
      function Harness(): null {
        api.flow = useTxCenter();
        return null;
      }
      render(
        createElement(ComplianceGateProvider, {
          locale: 'en',
          children: createElement(Harness),
        }),
      );
      return api;
    }

    it('blocks executeDirect and executeSession on dismiss without touching provider or tx state', async () => {
      const api = mountTxCenter();

      // 1. executeDirect dismissed
      let directPromise!: Promise<WriteOutcome>;
      act(() => {
        directPromise = api.flow!.executeDirect(makeSpec());
      });
      expect(screen.getByRole('dialog')).toBeTruthy();
      dismissComplianceDialog();
      await expect(directPromise).resolves.toBe('cancelled');
      expect(H.runDirect).not.toHaveBeenCalled();
      expect(H.providerRequest).not.toHaveBeenCalled();
      expect(api.flow!.display).toBe('idle');
      expect(api.flow!.context).toEqual(INITIAL_TX_CONTEXT);
      expect(api.flow!.active).toBe(false);

      // 2. executeSession dismissed
      let sessionPromise!: Promise<WriteOutcome>;
      act(() => {
        sessionPromise = api.flow!.executeSession(makeSpec({ direct: undefined }));
      });
      expect(screen.getByRole('dialog')).toBeTruthy();
      dismissComplianceDialog();
      await expect(sessionPromise).resolves.toBe('cancelled');
      expect(H.runSession).not.toHaveBeenCalled();
      expect(H.runCalls).not.toHaveBeenCalled();
      expect(H.providerRequest).not.toHaveBeenCalled();
      expect(api.flow!.display).toBe('idle');
      expect(api.flow!.context).toEqual(INITIAL_TX_CONTEXT);
      expect(api.flow!.active).toBe(false);
    });

    it('prevents concurrent executeSession calls from racing past runningRef while waiting for compliance', async () => {
      const api = mountTxCenter();
      let resolveRun!: (outcome: WriteOutcome) => void;
      H.runSession.mockImplementationOnce(
        () =>
          new Promise<WriteOutcome>((resolve) => {
            resolveRun = resolve;
          }),
      );

      let first!: Promise<WriteOutcome>;
      let second!: Promise<WriteOutcome>;
      act(() => {
        first = api.flow!.executeSession(makeSpec({ direct: undefined }));
        second = api.flow!.executeSession(makeSpec({ direct: undefined }));
      });

      expect(screen.getAllByRole('dialog')).toHaveLength(1);
      await act(async () => {
        acceptComplianceDialog();
        await Promise.resolve();
      });

      await expect(second).resolves.toBe('pending');
      expect(H.runSession).toHaveBeenCalledTimes(1);

      await act(async () => {
        resolveRun('confirmed');
        await first;
      });
      await expect(first).resolves.toBe('confirmed');
    });
  });

  describe('components/airdrop/ signing choke points', () => {
    it('gates EvmClaimCard handleMerkleClaim and prevents signing/tx on dismiss', async () => {
      const fetchMock = vi.fn();
      vi.stubGlobal('fetch', fetchMock);
      const evmProvider: AirdropEip1193Provider = { request: H.providerRequest };
      const onMerkleStateChange = vi.fn();

      render(
        createElement(ComplianceGateProvider, {
          locale: 'en',
          children: createElement(EvmClaimCard, {
            locale: 'en',
            copy: getCopy('en').airdrop,
            config: makeAirdropConfig(),
            account: makeAirdropAccount(),
            accountLoading: false,
            accountError: null,
            connectedAddress: H.EOA.toLowerCase(),
            walletConnected: true,
            onConnectWallet: vi.fn(),
            onSwitchChain: vi.fn(async () => true),
            queryAddress: H.EOA,
            onQueryAddressChange: vi.fn(),
            onQuery: vi.fn(),
            loadAccount: vi.fn(async () => undefined),
            onAccountLockUpdated: vi.fn(),
            resetKey: 'k1',
            provider: () => evmProvider,
            rootState: 'state.data.ready',
            onMerkleStateChange,
          }),
        }),
      );

      fireEvent.click(document.querySelector('[data-airdrop-action="confirm-chain"]')!);
      fireEvent.click(document.querySelector('[data-airdrop-action="claim-merkle"]')!);

      expect(screen.getByRole('dialog')).toBeTruthy();
      dismissComplianceDialog();

      await waitFor(() => {
        expect(screen.queryByRole('dialog')).toBeNull();
      });

      expect(H.providerRequest).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
      const lastState = onMerkleStateChange.mock.calls.at(-1)?.[0] as { phase: string } | undefined;
      expect(lastState?.phase).toBe('idle');
    });

    it('gates VoucherListCard handleLoadVouchers and handleVoucherClaim and prevents signing/tx on dismiss', async () => {
      const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/airdrop/accounts/vouchers') {
          return jsonResponse({
            environment: 'testnet',
            poolId: '1',
            account: H.EOA.toLowerCase(),
            solanaVouchers: [
              {
                voucherId: H.VOUCHER_ID,
                solanaAddress: H.SOLANA_ADDRESS,
                amountUsd: '25',
                amountWei: '25000000000000000000',
                claimChainId: 11155111,
                status: 'unclaimed',
                txHash: null,
              },
            ],
          });
        }
        throw new Error(`unexpected fetch ${url}`);
      });
      vi.stubGlobal('fetch', fetchMock);
      const evmProvider: AirdropEip1193Provider = { request: H.providerRequest };

      const voucherView = render(
        createElement(ComplianceGateProvider, {
          locale: 'en',
          children: createElement(VoucherListCard, {
            locale: 'en',
            copy: getCopy('en').airdrop,
            config: makeAirdropConfig(),
            account: makeAirdropAccount(),
            connectedAddress: H.EOA.toLowerCase(),
            loadAccount: vi.fn(async () => undefined),
            refreshSolanaAccount: vi.fn(async () => undefined),
            provider: () => evmProvider,
            onSwitchChain: vi.fn(async () => true),
            resetKey: 'k1',
          }),
        }),
      );

      // 1. handleLoadVouchers dismissed via real ComplianceAckDialog
      const verifyButton = document.querySelector<HTMLButtonElement>(
        '[data-airdrop-action="verify-account-vouchers"]',
      )!;
      fireEvent.click(verifyButton);
      expect(screen.getByRole('dialog')).toBeTruthy();
      dismissComplianceDialog();
      await waitFor(() => {
        expect(screen.queryByRole('dialog')).toBeNull();
      });
      expect(H.providerRequest).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
      expect(verifyButton.disabled).toBe(false);

      // 2. Accept compliance to load the voucher row, then verify handleVoucherClaim itself gates on ensureAccepted()
      fireEvent.click(verifyButton);
      acceptComplianceDialog();
      const claimVoucherButton = await waitFor(() => {
        const btn = document.querySelector<HTMLButtonElement>(
          '[data-airdrop-action="claim-voucher"]',
        );
        expect(btn).toBeTruthy();
        return btn!;
      });

      H.providerRequest.mockClear();
      fetchMock.mockClear();
      const dismissSpy = vi.fn(async () => false);
      H.complianceOverride = { status: 'unaccepted', ensureAccepted: dismissSpy };
      voucherView.rerender(
        createElement(ComplianceGateProvider, {
          locale: 'en',
          children: createElement(VoucherListCard, {
            locale: 'en',
            copy: getCopy('en').airdrop,
            config: makeAirdropConfig(),
            account: makeAirdropAccount(),
            connectedAddress: H.EOA.toLowerCase(),
            loadAccount: vi.fn(async () => undefined),
            refreshSolanaAccount: vi.fn(async () => undefined),
            provider: () => evmProvider,
            onSwitchChain: vi.fn(async () => true),
            resetKey: 'k1',
          }),
        }),
      );

      fireEvent.click(claimVoucherButton);
      await waitFor(() => {
        expect(dismissSpy).toHaveBeenCalledTimes(1);
      });
      expect(H.providerRequest).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
      expect(claimVoucherButton.disabled).toBe(false);
    });

    it('gates SolanaBindCard handleLookupBinding and handleBindSolana and prevents Phantom/EVM signing on dismiss', async () => {
      const fakePhantomWallet = { name: 'Phantom', features: {} };
      H.discoverPhantom.mockResolvedValue(fakePhantomWallet);
      H.connectPhantom.mockResolvedValue({ address: H.SOLANA_ADDRESS });
      H.signPhantom.mockResolvedValue('phantom-sig-base58');

      const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith('/api/airdrop/solana/')) {
          return jsonResponse(makeAirdropSolanaAccount());
        }
        if (url === '/api/airdrop/solana/lookup') {
          return jsonResponse({
            environment: 'testnet',
            poolId: '1',
            solanaAddress: H.SOLANA_ADDRESS,
            bound: false,
            binding: null,
            voucher: null,
          });
        }
        throw new Error(`unexpected fetch ${url}`);
      });
      vi.stubGlobal('fetch', fetchMock);
      const evmProvider: AirdropEip1193Provider = { request: H.providerRequest };

      const solanaView = render(
        createElement(ComplianceGateProvider, {
          locale: 'en',
          children: createElement(SolanaBindCard, {
            locale: 'en',
            copy: getCopy('en').airdrop,
            config: makeAirdropConfig(),
            connectedAddress: H.EOA.toLowerCase(),
            loadAccount: vi.fn(async () => undefined),
            onRegisterPhantomRefresh: vi.fn(),
            provider: () => evmProvider,
            resetKey: 'k1',
          }),
        }),
      );

      // Connect Phantom (not a signing action — loads Solana eligibility)
      fireEvent.click(document.querySelector('[data-airdrop-action="connect-phantom"]')!);
      const verifyPhantomBtn = await waitFor(() => {
        const btn = document.querySelector<HTMLButtonElement>(
          '[data-airdrop-action="verify-phantom-binding"]',
        );
        expect(btn).toBeTruthy();
        expect(btn!.disabled).toBe(false);
        return btn!;
      });

      // 1. handleLookupBinding dismissed via real ComplianceAckDialog
      fireEvent.click(verifyPhantomBtn);
      expect(screen.getByRole('dialog')).toBeTruthy();
      dismissComplianceDialog();
      await waitFor(() => {
        expect(screen.queryByRole('dialog')).toBeNull();
      });
      expect(H.signPhantom).not.toHaveBeenCalled();
      expect(verifyPhantomBtn.disabled).toBe(false);

      // 2. Accept compliance to run lookup and reveal bind-solana, then verify handleBindSolana itself gates on ensureAccepted()
      fireEvent.click(verifyPhantomBtn);
      acceptComplianceDialog();
      const bindButton = await waitFor(() => {
        const btn = document.querySelector<HTMLButtonElement>(
          '[data-airdrop-action="bind-solana"]',
        );
        expect(btn).toBeTruthy();
        return btn!;
      });

      H.providerRequest.mockClear();
      H.signPhantom.mockClear();
      fetchMock.mockClear();
      const dismissSpy = vi.fn(async () => false);
      H.complianceOverride = { status: 'unaccepted', ensureAccepted: dismissSpy };
      solanaView.rerender(
        createElement(ComplianceGateProvider, {
          locale: 'en',
          children: createElement(SolanaBindCard, {
            locale: 'en',
            copy: getCopy('en').airdrop,
            config: makeAirdropConfig(),
            connectedAddress: H.EOA.toLowerCase(),
            loadAccount: vi.fn(async () => undefined),
            onRegisterPhantomRefresh: vi.fn(),
            provider: () => evmProvider,
            resetKey: 'k1',
          }),
        }),
      );

      fireEvent.click(bindButton);
      await waitFor(() => {
        expect(dismissSpy).toHaveBeenCalledTimes(1);
      });
      expect(H.providerRequest).not.toHaveBeenCalled();
      expect(H.signPhantom).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
      expect(bindButton.disabled).toBe(false);
    });
  });

  describe('components/referral/use-referral-code.ts gating', () => {
    it('prevents eth_signTypedData_v4 and POST /api/referral/code on dismiss, keeps state uncreated, and releases lock for retry', async () => {
      const fetchSpy = vi
        .spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(
          jsonResponse({
            configured: true,
            code: null,
            address: H.EOA,
            createdAt: null,
            appDomain: 'outrun.build',
            allowedChainIds: [11155111],
          }),
        )
        .mockResolvedValueOnce(
          jsonResponse(
            {
              code: 'K9X2M7P4',
              address: H.EOA,
              createdAt: '2027-01-02T00:00:00.000Z',
              created: true,
            },
            201,
          ),
        );

      const api: { result: UseReferralCodeResult | null } = { result: null };
      function Harness(): null {
        api.result = useReferralCode(H.EOA);
        return null;
      }

      render(
        createElement(ComplianceGateProvider, {
          locale: 'en',
          children: createElement(Harness),
        }),
      );

      await waitFor(() => {
        expect(api.result?.state.status).toBe('uncreated');
      });

      // Dismiss compliance: no signing, no POST, state remains uncreated
      let dismissedRun!: Promise<void>;
      act(() => {
        dismissedRun = api.result!.createShortCode();
      });
      expect(screen.getByRole('dialog')).toBeTruthy();
      dismissComplianceDialog();
      await act(async () => {
        await dismissedRun;
      });

      expect(H.providerRequest).not.toHaveBeenCalled();
      expect(fetchSpy).toHaveBeenCalledTimes(1); // GET lookup only, no POST
      expect(api.result?.state.status).toBe('uncreated');

      // Concurrency lock was cleanly released in finally: second attempt + accept succeeds
      let acceptedRun!: Promise<void>;
      act(() => {
        acceptedRun = api.result!.createShortCode();
      });
      expect(screen.getByRole('dialog')).toBeTruthy();
      await act(async () => {
        acceptComplianceDialog();
        await acceptedRun;
      });

      expect(H.providerRequest).toHaveBeenCalledWith(
        expect.objectContaining({ method: 'eth_signTypedData_v4' }),
      );
      expect(fetchSpy).toHaveBeenCalledTimes(2);
      expect(api.result?.state).toEqual({ status: 'ready', code: 'K9X2M7P4' });
    });
  });

  describe('static signing-allowlist contract', () => {
    const ROOT = process.cwd();
    const SIGNING_RPC_LITERALS = [
      'eth_sendTransaction',
      'wallet_sendCalls',
      'eth_signTypedData_v4',
      'personal_sign',
      'solana:signMessage',
    ] as const;

    const ALLOWED_RPC_MODULES = new Set([
      'lib/web3/tx-executor.ts',
      'lib/web3/eip5792.ts',
      'lib/airdrop/evm.ts',
      'lib/airdrop/phantom.ts',
      'lib/referral/typed-data.ts',
    ]);

    const SIGNING_HELPER_SYMBOLS = [
      'runDirect',
      'runSession',
      'runCalls',
      'signTypedDataWithProvider',
      'personalSignWithProvider',
      'sendProviderTransaction',
      'signPhantomMessage',
      'signCreateReferralCode',
    ] as const;

    it('restricts literal signing/tx RPC methods in components/ and lib/ to the explicit allowlist', () => {
      const files = [
        ...listSourceFiles(join(ROOT, 'components')),
        ...listSourceFiles(join(ROOT, 'lib')),
      ];

      const matchingFiles = new Set<string>();
      const rpcPattern = new RegExp(
        `['"\`](${SIGNING_RPC_LITERALS.map((m) => m.replace(':', '\\:')).join('|')})['"\`]`,
      );

      for (const filePath of files) {
        const rel = relative(ROOT, filePath).replaceAll('\\', '/');
        const code = stripJsComments(readFileSync(filePath, 'utf8'));
        if (rpcPattern.test(code)) {
          matchingFiles.add(rel);
        }
      }

      // Every matched file must be in the explicit allowlist (zero unapproved signing RPC sites).
      for (const file of matchingFiles) {
        expect(ALLOWED_RPC_MODULES.has(file), `Unlisted signing RPC module: ${file}`).toBe(true);
      }
      // Sanity check that the scanner actually found the active RPC modules.
      expect(matchingFiles.has('lib/web3/tx-executor.ts')).toBe(true);
      expect(matchingFiles.has('lib/airdrop/evm.ts')).toBe(true);
      expect(matchingFiles.has('lib/airdrop/phantom.ts')).toBe(true);
      expect(matchingFiles.has('lib/referral/typed-data.ts')).toBe(true);
    });

    it('verifies every UI/hook caller of signing helpers imports useComplianceGate, and tx-confirm-dialog & web3-providers are wired', () => {
      const files = [
        ...listSourceFiles(join(ROOT, 'components')),
        ...listSourceFiles(join(ROOT, 'lib')),
      ];

      const helperCallPattern = new RegExp(`\\b(${SIGNING_HELPER_SYMBOLS.join('|')})\\s*\\(`);
      const callers: string[] = [];

      for (const filePath of files) {
        const rel = relative(ROOT, filePath).replaceAll('\\', '/');
        if (ALLOWED_RPC_MODULES.has(rel)) continue;
        const code = stripJsComments(readFileSync(filePath, 'utf8'));
        if (helperCallPattern.test(code)) {
          callers.push(rel);
          expect(
            code,
            `Caller ${rel} invokes a signing/tx helper without importing useComplianceGate`,
          ).toMatch(
            /import\s+\{[^}]*\buseComplianceGate\b[^}]*\}\s+from\s+['"]@\/components\/compliance\/compliance-gate-provider['"]/,
          );
        }
      }

      expect(callers.sort()).toEqual([
        'components/airdrop/evm-claim-card.tsx',
        'components/airdrop/solana-bind-card.tsx',
        'components/airdrop/voucher-list-card.tsx',
        'components/global/use-tx-center.ts',
        'components/referral/use-referral-code.ts',
      ]);

      const confirmSource = stripJsComments(
        readFileSync(join(ROOT, 'components/global/tx-confirm-dialog.tsx'), 'utf8'),
      );
      expect(confirmSource).toMatch(
        /import\s+\{[^}]*\buseComplianceGate\b[^}]*\}\s+from\s+['"]@\/components\/compliance\/compliance-gate-provider['"]/,
      );

      const providersSource = stripJsComments(
        readFileSync(join(ROOT, 'components/global/web3-providers.tsx'), 'utf8'),
      );
      expect(providersSource).toMatch(/<ComplianceGateProvider\b/);
    });
  });
});
