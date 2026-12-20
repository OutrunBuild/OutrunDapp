// @vitest-environment jsdom
// Submission-time wallet alignment: probe the live chain first (already-there = no-op
// success), silently switch on mismatch, and propagate the switch's verdict. No switch
// button, no prompt — the caller shows a wrong-network error line on false.
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';

import {
  getActiveEip1193Provider,
  setActiveEip1193Provider,
  type Eip1193ProviderLike,
} from '../../../lib/web3/active-provider';
import { AccountCenterProvider } from '../../../components/global/account-center-provider';
import { AccountCenterBridge } from '../../../components/global/account-center-runtime';
import { useEnsureExecutionChain } from '../../../components/global/use-execution-chain';
import { getVerseSession } from '../../../components/global/write-session';

const wagmiState = vi.hoisted(() => ({
  address: '0x1234abcd5678ef9012345678ef9012345678ef90' as string | undefined,
  chainId: 11155111 as number | undefined,
  isConnected: true,
  switchImpl: vi.fn(async (_args?: { chainId: number }) => true),
}));
const EOA = '0x1234abcd5678ef9012345678ef9012345678ef90';
const providerState = vi.hoisted(() => ({
  liveChainId: 11155111 as number | null,
  probeCalls: 0,
}));

vi.mock('wagmi', () => ({
  useAccount: () => ({
    address: wagmiState.address,
    chainId: wagmiState.chainId,
    connector: undefined,
    isConnected: wagmiState.isConnected,
    status: 'connected',
  }),
  useBytecode: () => ({ data: undefined }),
  useSwitchChain: () => ({
    switchChainAsync: (args: { chainId: number }) => wagmiState.switchImpl(args),
  }),
}));
vi.mock('@privy-io/react-auth', () => ({
  usePrivy: () => ({ authenticated: false, ready: true, error: null }),
}));
vi.mock('@/components/global/wallet-selector-state', () => ({
  openWalletSelector: vi.fn(),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

let latest: { ensureExecutionChain: (chainId: number) => Promise<boolean> } | undefined;
function Capture(): null {
  latest = { ensureExecutionChain: useEnsureExecutionChain() };
  return null;
}

function providerReportingChain(chainId: number | null): Eip1193ProviderLike {
  return {
    request: async ({ method }) => {
      if (method !== 'eth_chainId') throw new Error(`unexpected ${method}`);
      providerState.probeCalls += 1;
      const value = providerState.liveChainId ?? chainId;
      if (value === null) throw new Error('readback refused');
      return `0x${value.toString(16)}`;
    },
  };
}

function withProvider(node: React.ReactElement) {
  return createElement(AccountCenterProvider, {
    initialSessionHint: false,
    children: [createElement(AccountCenterBridge), node],
  });
}

beforeEach(() => {
  wagmiState.switchImpl.mockClear().mockResolvedValue(true);
  providerState.liveChainId = 11155111;
  providerState.probeCalls = 0;
  setActiveEip1193Provider(null);
});

afterEach(() => {
  cleanup();
  setActiveEip1193Provider(null);
});

describe('useEnsureExecutionChain', () => {
  it('is a no-op success when the wallet already sits on the target chain', async () => {
    render(withProvider(createElement(Capture)));
    await act(async () => {});
    // The account-center mount effect clears the registry — inject after it settles.
    setActiveEip1193Provider(providerReportingChain(11155111));
    let outcome: boolean | undefined;
    await act(async () => {
      outcome = await latest!.ensureExecutionChain(11155111);
    });
    expect(outcome).toBe(true);
    expect(wagmiState.switchImpl).not.toHaveBeenCalled();
    expect(providerState.probeCalls).toBe(1);
  });

  it('silently switches on a lagging wallet and reports the switch verdict', async () => {
    // The switch flips the wallet (and with it the probe's answer) — the live-poll
    // confirmation inside switchChainAction then reads the new chain.
    wagmiState.switchImpl.mockImplementation(async (args?: { chainId: number }) => {
      providerState.liveChainId = args?.chainId ?? providerState.liveChainId;
      return true;
    });
    render(withProvider(createElement(Capture)));
    await act(async () => {});
    setActiveEip1193Provider(providerReportingChain(11155111));
    let outcome: boolean | undefined;
    await act(async () => {
      outcome = await latest!.ensureExecutionChain(84532);
    });
    expect(outcome).toBe(true);
    expect(wagmiState.switchImpl).toHaveBeenCalledWith({ chainId: 84532 });
  });

  it('resolves false when the wallet refuses the silent switch', async () => {
    wagmiState.switchImpl.mockResolvedValue(false);
    render(withProvider(createElement(Capture)));
    await act(async () => {});
    setActiveEip1193Provider(providerReportingChain(11155111));
    let outcome: boolean | undefined;
    await act(async () => {
      outcome = await latest!.ensureExecutionChain(84532);
    });
    expect(outcome).toBe(false);
    expect(wagmiState.switchImpl).toHaveBeenCalledTimes(1);
  });

  it('is false without a wallet provider (nothing to align)', async () => {
    setActiveEip1193Provider(null);
    render(withProvider(createElement(Capture)));
    await act(async () => {});
    let outcome: boolean | undefined;
    await act(async () => {
      outcome = await latest!.ensureExecutionChain(84532);
    });
    expect(outcome).toBe(false);
  });

  it('hands the confirmed chain off: the session read right after it does not probe again', async () => {
    render(withProvider(createElement(Capture)));
    await act(async () => {});
    setActiveEip1193Provider(providerReportingChain(11155111));
    await act(async () => {
      await latest!.ensureExecutionChain(11155111);
    });

    const provider = getActiveEip1193Provider()!;
    const token = '0x2222222222222222222222222222222222222222';
    const session = await getVerseSession(
      { provider, chains: [11155111], eoa: EOA, verseId: 771n },
      // Minimal static half: the uAsset decimals read is served from the stub reader.
      async () =>
        ({
          reader: { read: async () => 18n },
          verse: { uAsset: token },
        }) as unknown as Awaited<ReturnType<typeof getVerseSession>>,
    );

    expect(session).toBeDefined();
    // One chain read for the whole click: the alignment's. The session build skipped its own.
    expect(providerState.probeCalls).toBe(1);
  });
});
