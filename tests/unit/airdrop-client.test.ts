// @vitest-environment jsdom
import { createElement } from 'react';
import { configure } from '@testing-library/dom';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { encodeAbiParameters, encodeEventTopics, encodeFunctionResult, type Hex } from 'viem';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { GENESIS_CREDIT_DISTRIBUTOR_ABI } from '../../lib/airdrop/evm';
import { getCopy } from '../../components/global/copy';
import { AIRDROP_ERROR_CODES } from '../../lib/airdrop/types';

configure({ asyncUtilTimeout: 5_000 });

const ADDRESS_A = '0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266';
const ADDRESS_B = '0x70997970c51812dc3a010c7d01b50e0d17dc79c8';
const DISTRIBUTOR = `0x${'11'.repeat(20)}`;
const CREDIT = `0x${'22'.repeat(20)}`;
const VOUCHER_ID = `0x${'ab'.repeat(32)}` as Hex;
const TX_HASH = `0x${'cd'.repeat(32)}` as Hex;
const SIGNATURE = `0x${'11'.repeat(65)}` as Hex;
const SOLANA_ADDRESS = 'FAe4sisG95oZ42w7buUn5qEE4TAnfTTFPiguZUHmhiF';
const APP_DOMAIN = 'airdrop-testnet.outrun.local';
const AMOUNT_WEI = '10000000000000000000';
const VOUCHER_WEI = '25000000000000000000';

const state = vi.hoisted(() => ({
  address: null as string | null,
  connected: false,
  provider: null as {
    request: (args: { method: string; params?: unknown }) => Promise<unknown>;
  } | null,
  discover: vi.fn(),
  connect: vi.fn(),
  signPhantom: vi.fn(),
}));

vi.mock('../../components/global/use-account-center', () => ({
  useAccountCenter: () => ({
    address: state.address,
    connected: state.connected,
    connectAction: vi.fn(),
    switchChainAction: vi.fn(async () => true),
  }),
}));
vi.mock('@/lib/web3/active-provider', () => ({
  useActiveEip1193Provider: () => state.provider,
  getActiveEip1193Provider: () => state.provider,
}));
vi.mock('@/lib/airdrop/phantom', () => ({
  discoverPhantomWallet: state.discover,
  connectPhantomWallet: state.connect,
  signPhantomMessage: state.signPhantom,
}));

const { AirdropClient, errorDetail } = await import('../../components/airdrop/airdrop-client');

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function configFixture() {
  return {
    environment: 'testnet',
    appDomain: APP_DOMAIN,
    tokenSymbol: 'crUUSD',
    decimals: 18,
    campaignId: '1',
    campaignStatus: 'active',
    poolId: '1',
    claimChains: [
      {
        key: 'ethereum',
        chainId: 11155111,
        displayName: 'Ethereum Sepolia',
        enabled: true,
        status: 'active',
        distributor: DISTRIBUTOR,
        credit: CREDIT,
        startTime: 0,
        endTime: 0,
        capWei: '160000000000000000000',
      },
      {
        key: 'base',
        chainId: 84532,
        displayName: 'Base Sepolia',
        enabled: true,
        status: 'active',
        distributor: `0x${'33'.repeat(20)}`,
        credit: `0x${'44'.repeat(20)}`,
        startTime: 0,
        endTime: 0,
        capWei: '160000000000000000000',
      },
    ],
    solana: {
      enabled: true,
      wallet: 'phantom',
      status: 'active',
      claimChainId: 11155111,
      poolId: '1',
      capWei: VOUCHER_WEI,
    },
  };
}

function accountFixture(overrides: Record<string, unknown> = {}) {
  return {
    environment: 'testnet',
    campaignId: '1',
    snapshotUtc: '2026-12-27T00:00:00.000Z',
    account: ADDRESS_A,
    eligible: true,
    claimable: true,
    reasonCode: null,
    allocation: {
      amountUsd: '10',
      amountWei: AMOUNT_WEI,
      tier: 'T4',
      primaryChain: 'ethereum',
      protocols: [],
    },
    defaultTargetChainId: 11155111,
    lock: null,
    claimed: { status: 'unclaimed', chainId: null, txHash: null },
    ...overrides,
  };
}

function voucherLookupResponse(
  vouchers: ReturnType<typeof voucherFixture>[],
  account: string = ADDRESS_A,
) {
  return {
    environment: 'testnet',
    poolId: '1',
    account,
    solanaVouchers: vouchers,
  };
}

async function openPrivateVouchers(_account: string = ADDRESS_A) {
  const verifyButton = await waitFor(() => {
    const button = document.querySelector<HTMLButtonElement>(
      '[data-airdrop-action="verify-account-vouchers"]',
    );
    expect(button).toBeTruthy();
    return button!;
  });
  fireEvent.click(verifyButton);
  return waitFor(() => {
    const button = document.querySelector<HTMLButtonElement>(
      '[data-airdrop-action="claim-voucher"]',
    );
    expect(button).toBeTruthy();
    return button!;
  });
}

function merkleReceipt() {
  const topics = encodeEventTopics({
    abi: GENESIS_CREDIT_DISTRIBUTOR_ABI,
    eventName: 'MerkleClaimed',
    args: { campaignId: 1n, credit: CREDIT as Hex, account: ADDRESS_A as Hex },
  });
  const data = encodeAbiParameters(
    [{ type: 'address' }, { type: 'uint256' }],
    [ADDRESS_A as Hex, BigInt(AMOUNT_WEI)],
  );
  return {
    transactionHash: TX_HASH,
    status: '0x1',
    blockNumber: '0x5a',
    logs: [{ address: DISTRIBUTOR, topics, data }],
  };
}

function voucherReceipt() {
  const topics = encodeEventTopics({
    abi: GENESIS_CREDIT_DISTRIBUTOR_ABI,
    eventName: 'VoucherClaimed',
    args: { poolId: 1n, voucherId: VOUCHER_ID, credit: CREDIT as Hex },
  });
  const data = encodeAbiParameters(
    [{ type: 'address' }, { type: 'address' }, { type: 'uint256' }],
    [ADDRESS_A as Hex, ADDRESS_A as Hex, BigInt(VOUCHER_WEI)],
  );
  return {
    transactionHash: TX_HASH,
    status: '0x1',
    blockNumber: '0x5f',
    logs: [{ address: DISTRIBUTOR, topics, data }],
  };
}

function makeProvider(mode: 'merkle' | 'voucher') {
  const counter = { sends: 0, receipts: 0 };
  const request = vi.fn(async (args: { method: string; params?: unknown }) => {
    if (args.method === 'eth_chainId') return '0xaa36a7';
    if (args.method === 'eth_signTypedData_v4' || args.method === 'personal_sign') {
      return SIGNATURE;
    }
    if (args.method === 'eth_sendTransaction') {
      counter.sends += 1;
      return TX_HASH;
    }
    if (args.method === 'eth_getTransactionReceipt') {
      counter.receipts += 1;
      return mode === 'merkle' ? merkleReceipt() : voucherReceipt();
    }
    if (args.method === 'eth_call') {
      return encodeFunctionResult({
        abi: GENESIS_CREDIT_DISTRIBUTOR_ABI,
        functionName: mode === 'merkle' ? 'claimed' : 'usedVoucher',
        result: mode === 'merkle' ? BigInt(AMOUNT_WEI) : true,
      });
    }
    throw new Error(`unexpected provider method ${args.method}`);
  });
  return { provider: { request }, counter };
}

const originalFetch = globalThis.fetch;
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
  state.address = null;
  state.connected = false;
  state.provider = null;
  state.discover.mockReset();
  state.connect.mockReset();
  state.signPhantom.mockReset();
});

async function clickAction(selector: string): Promise<void> {
  const node = await waitFor(() => {
    const el = document.querySelector<HTMLElement>(selector);
    expect(el, selector).toBeTruthy();
    return el as HTMLElement;
  });
  fireEvent.click(node);
}

function setConnected(address: string | null = ADDRESS_A): void {
  state.address = address;
  state.connected = address !== null;
}

function merkleAuthResponse(body: { account: string; targetChainId: number; deadline: number }) {
  return {
    lock: {
      campaignId: '1',
      account: body.account,
      targetChainId: body.targetChainId,
      lockedAt: '2026-12-27T00:00:00.000Z',
    },
    authorization: {
      mode: 'merkle_signer',
      chainId: body.targetChainId,
      campaignId: '1',
      verifyingContract: DISTRIBUTOR,
      credit: CREDIT,
      account: body.account,
      amountUsd: '10',
      amountWei: AMOUNT_WEI,
      merkleProof: [],
      deadline: body.deadline,
      signature: SIGNATURE,
    },
  };
}

describe('AirdropClient data-state and merkle flow', () => {
  it('renders claimable idle and claimed account states', async () => {
    setConnected();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/airdrop/config') return json(configFixture());
        if (url.startsWith('/api/airdrop/accounts/')) return json(accountFixture());
        throw new Error(url);
      }),
    );
    const view = render(createElement(AirdropClient, { locale: 'en' }));
    await waitFor(() => expect(document.querySelector('[data-airdrop-account]')).toBeTruthy());
    expect(document.querySelector('[data-airdrop-root]')?.getAttribute('data-state')).toBe(
      'state.page.result',
    );
    view.unmount();

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/airdrop/config') return json(configFixture());
        if (url.startsWith('/api/airdrop/accounts/')) {
          return json(
            accountFixture({
              claimable: false,
              reasonCode: 'ALREADY_CLAIMED',
              claimed: { status: 'claimed', chainId: 11155111, txHash: TX_HASH },
            }),
          );
        }
        throw new Error(url);
      }),
    );
    render(createElement(AirdropClient, { locale: 'en' }));
    await waitFor(() => expect(document.querySelector('[data-airdrop-claimed]')).toBeTruthy());
    expect(document.querySelector('[data-airdrop-claimed]')?.getAttribute('data-state')).toBe(
      'state.transaction.succeeded',
    );
    expect(document.querySelector('[data-airdrop-root]')?.getAttribute('data-state')).toBe(
      'state.transaction.succeeded',
    );
    expect(document.querySelector('[role="alert"][data-error-code="ALREADY_CLAIMED"]')).toBeNull();
  });

  it('enters TX_PENDING with txHash link and retry button on 202', async () => {
    setConnected();
    const { provider, counter } = makeProvider('merkle');
    state.provider = provider;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === '/api/airdrop/config') return json(configFixture());
        if (url.startsWith('/api/airdrop/accounts/')) return json(accountFixture());
        if (url === '/api/airdrop/merkle/authorizations') {
          return json(merkleAuthResponse(JSON.parse(String(init?.body))));
        }
        if (url === '/api/airdrop/merkle/claims') {
          return json(
            {
              error: { code: 'TX_PENDING', message: 'pending', details: {} },
              requestId: 'req-202',
            },
            202,
          );
        }
        throw new Error(url);
      }),
    );
    render(createElement(AirdropClient, { locale: 'en' }));
    await waitFor(() => expect(document.querySelector('[data-airdrop-account]')).toBeTruthy());
    await clickAction('[data-airdrop-action="confirm-chain"]');
    await clickAction('[data-airdrop-action="claim-merkle"]');
    await waitFor(() =>
      expect(document.querySelector('[data-airdrop-action="retry-merkle-report"]')).toBeTruthy(),
    );
    expect(document.querySelector('[data-airdrop-root]')?.getAttribute('data-state')).toBe(
      'state.transaction.confirming',
    );
    const pending = document.querySelector('[data-airdrop-pending]');
    expect(pending?.querySelector(`a[href*="/tx/${TX_HASH}"]`)).toBeTruthy();
    expect(document.querySelector('[data-error-code="TX_PENDING"]')).toBeTruthy();
    expect(
      document.querySelector<HTMLButtonElement>('[data-airdrop-action="claim-merkle"]')?.disabled,
    ).toBe(true);
    expect(counter.sends).toBe(1);
  });

  it('retries reconciliation without resending eth_sendTransaction', async () => {
    setConnected();
    const { provider, counter } = makeProvider('merkle');
    state.provider = provider;
    let claimCalls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === '/api/airdrop/config') return json(configFixture());
        if (url.startsWith('/api/airdrop/accounts/')) return json(accountFixture());
        if (url === '/api/airdrop/merkle/authorizations') {
          return json(merkleAuthResponse(JSON.parse(String(init?.body))));
        }
        if (url === '/api/airdrop/merkle/claims') {
          claimCalls += 1;
          if (claimCalls === 1) {
            return json(
              {
                error: { code: 'RPC_UNAVAILABLE', message: 'temporary', details: {} },
                requestId: 'req-1',
              },
              503,
            );
          }
          return json({
            campaignId: '1',
            account: ADDRESS_A,
            chainId: 11155111,
            status: 'claimed',
            txHash: TX_HASH,
            blockNumber: '90',
            amountWei: AMOUNT_WEI,
          });
        }
        throw new Error(url);
      }),
    );
    render(createElement(AirdropClient, { locale: 'en' }));
    await waitFor(() => expect(document.querySelector('[data-airdrop-account]')).toBeTruthy());
    await clickAction('[data-airdrop-action="confirm-chain"]');
    await clickAction('[data-airdrop-action="claim-merkle"]');
    const retry = await waitFor(() => {
      const button = document.querySelector('[data-airdrop-action="retry-merkle-report"]');
      expect(button).toBeTruthy();
      return button as HTMLButtonElement;
    });
    expect(counter.sends).toBe(1);
    fireEvent.click(retry);
    await waitFor(() =>
      expect(document.querySelector('[data-airdrop-root]')?.getAttribute('data-state')).toBe(
        'state.transaction.succeeded',
      ),
    );
    expect(counter.sends).toBe(1);
    expect(claimCalls).toBe(2);
    expect(counter.receipts).toBeGreaterThanOrEqual(2);
    expect(document.querySelector('[data-airdrop-pending]')).toBeNull();
  });
});

describe('AirdropClient account changes, chain lock and Phantom', () => {
  it('does not leak txHash from account A into account B', async () => {
    setConnected(ADDRESS_A);
    const base = makeProvider('merkle');
    let sends = 0;
    let releaseSend: (hash: Hex) => void = () => {};
    const sendGate = new Promise<Hex>((resolve) => {
      releaseSend = resolve;
    });
    state.provider = {
      request: vi.fn(async (args: { method: string; params?: unknown }) => {
        if (args.method === 'eth_sendTransaction') {
          sends += 1;
          return sendGate;
        }
        return base.provider.request(args);
      }),
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === '/api/airdrop/config') return json(configFixture());
        if (url.startsWith('/api/airdrop/accounts/')) {
          const address = decodeURIComponent(url.slice('/api/airdrop/accounts/'.length));
          return json(accountFixture({ account: address }));
        }
        if (url === '/api/airdrop/solana/lookup') {
          return json({
            environment: 'testnet',
            poolId: '1',
            solanaAddress: SOLANA_ADDRESS,
            bound: false,
            binding: null,
            voucher: null,
          });
        }
        if (url === '/api/airdrop/merkle/authorizations') {
          return json(merkleAuthResponse(JSON.parse(String(init?.body))));
        }
        throw new Error(url);
      }),
    );
    const view = render(createElement(AirdropClient, { locale: 'en' }));
    await waitFor(() => expect(document.querySelector('[data-airdrop-account]')).toBeTruthy());
    await clickAction('[data-airdrop-action="confirm-chain"]');
    await clickAction('[data-airdrop-action="claim-merkle"]');
    await waitFor(() => expect(sends).toBe(1));

    setConnected(ADDRESS_B);
    view.rerender(createElement(AirdropClient, { locale: 'en' }));
    await waitFor(() =>
      expect(document.querySelector<HTMLInputElement>('#airdrop-evm-address')?.value).toBe(
        ADDRESS_B,
      ),
    );
    await act(async () => {
      releaseSend(TX_HASH);
      await Promise.resolve();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(document.querySelector('[data-airdrop-pending]')).toBeNull();
    expect(document.body.innerHTML).not.toContain(TX_HASH);
  });

  it('converges the authoritative lock after CHAIN_LOCK_CONFLICT', async () => {
    setConnected(ADDRESS_A);
    const { provider } = makeProvider('merkle');
    state.provider = provider;
    let accountCalls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/airdrop/config') return json(configFixture());
        if (url.startsWith('/api/airdrop/accounts/')) {
          accountCalls += 1;
          if (accountCalls === 1) return json(accountFixture());
          return json(
            accountFixture({
              lock: { targetChainId: 84532, lockedAt: '2026-12-27T00:00:00.000Z' },
            }),
          );
        }
        if (url === '/api/airdrop/merkle/authorizations') {
          return json(
            {
              error: {
                code: 'CHAIN_LOCK_CONFLICT',
                message: 'locked',
                details: { lockedChainId: 84532 },
              },
              requestId: 'req-lock',
            },
            409,
          );
        }
        throw new Error(url);
      }),
    );
    render(createElement(AirdropClient, { locale: 'en' }));
    await waitFor(() => expect(document.querySelector('[data-airdrop-account]')).toBeTruthy());
    await clickAction('[data-airdrop-action="confirm-chain"]');
    await clickAction('[data-airdrop-action="claim-merkle"]');
    const lock = await waitFor(() => {
      const node = document.querySelector('[data-airdrop-lock]');
      expect(node).toBeTruthy();
      return node as HTMLElement;
    });
    expect(lock.getAttribute('data-locked-chain-id')).toBe('84532');
    expect(lock.textContent).toContain('Base Sepolia');
    expect(lock.textContent).toContain('84532');
    expect(document.querySelector<HTMLSelectElement>('#airdrop-chain-select')?.disabled).toBe(true);
    expect(document.querySelector('[data-airdrop-action="confirm-chain"]')).toBeNull();
    expect(document.querySelector('[data-error-code="CHAIN_LOCK_CONFLICT"]')).toBeTruthy();
    expect(accountCalls).toBeGreaterThanOrEqual(2);
  });

  it('shows a rejected Phantom request without the install prompt', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/airdrop/config') return json(configFixture());
        throw new Error(url);
      }),
    );
    state.discover.mockResolvedValue({
      name: 'Phantom',
      chains: ['solana:mainnet'],
      accounts: [],
      features: {},
    });
    state.connect.mockRejectedValue(
      Object.assign(new Error('User rejected the request'), { code: 4001 }),
    );
    render(createElement(AirdropClient, { locale: 'en' }));
    await waitFor(() =>
      expect(document.querySelector('[data-airdrop-action="connect-phantom"]')).toBeTruthy(),
    );
    fireEvent.click(document.querySelector('[data-airdrop-action="connect-phantom"]')!);
    const errorNode = await waitFor(() => {
      const node = document.querySelector('[data-error-code="WALLET_REJECTED"]');
      expect(node).toBeTruthy();
      return node as HTMLElement;
    });
    expect(errorNode.getAttribute('data-state')).toBe('state.transaction.rejected');
    expect(document.body.textContent).not.toContain('Install Phantom');
  });

  it('shows the install prompt only when Phantom is absent', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/airdrop/config') return json(configFixture());
        throw new Error(url);
      }),
    );
    state.discover.mockResolvedValue(null);
    render(createElement(AirdropClient, { locale: 'en' }));
    await waitFor(() =>
      expect(document.querySelector('[data-airdrop-action="connect-phantom"]')).toBeTruthy(),
    );
    fireEvent.click(document.querySelector('[data-airdrop-action="connect-phantom"]')!);
    await waitFor(() => expect(document.body.textContent).toContain('Install Phantom'));
  });
});

function voucherFixture(overrides: Record<string, unknown> = {}) {
  return {
    solanaAddress: SOLANA_ADDRESS,
    voucherId: VOUCHER_ID,
    amountUsd: '25',
    amountWei: VOUCHER_WEI,
    tier: 'T4',
    protocols: [],
    claimChainId: 11155111,
    status: 'unclaimed',
    txHash: null,
    ...overrides,
  };
}

async function flushTimers(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

const POLL_TIMER_SENTINEL = 999001 as unknown as ReturnType<typeof setTimeout>;

function stubPollingTimers() {
  const realSetTimeout = globalThis.setTimeout as unknown as (
    handler: TimerHandler,
    delay?: number,
    ...args: unknown[]
  ) => ReturnType<typeof setTimeout>;
  const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((
    handler: TimerHandler,
    delay?: number,
    ...args: unknown[]
  ) => {
    if (delay === 2000) return POLL_TIMER_SENTINEL;
    return realSetTimeout(handler, delay, ...args);
  }) as unknown as typeof setTimeout);
  const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout');
  return { setTimeoutSpy, clearTimeoutSpy };
}

describe('AirdropClient voucher flow', () => {
  it('treats VOUCHER_ALREADY_USED as read-only, syncs claimed status and clears polling', async () => {
    setConnected(ADDRESS_A);
    const { provider } = makeProvider('voucher');
    state.provider = provider;
    let claimedReady = false;
    const { setTimeoutSpy, clearTimeoutSpy } = stubPollingTimers();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/airdrop/config') return json(configFixture());
        if (url === '/api/airdrop/accounts/vouchers') {
          return json(
            voucherLookupResponse([
              voucherFixture(claimedReady ? { status: 'claimed', txHash: TX_HASH } : {}),
            ]),
          );
        }
        if (url.startsWith('/api/airdrop/accounts/')) {
          return json(accountFixture());
        }
        if (url === '/api/airdrop/vouchers/authorizations') {
          return json(
            {
              error: { code: 'VOUCHER_ALREADY_USED', message: 'used', details: {} },
              requestId: 'req-v',
            },
            409,
          );
        }
        throw new Error(url);
      }),
    );
    render(createElement(AirdropClient, { locale: 'en' }));
    const voucherButton = await openPrivateVouchers();
    fireEvent.click(voucherButton);
    await waitFor(() =>
      expect(document.querySelector('[data-error-code="VOUCHER_ALREADY_USED"]')).toBeTruthy(),
    );
    const item = document.querySelector('[data-airdrop-voucher]') as HTMLElement;
    expect(item.getAttribute('data-state')).toBe('state.transaction.confirming');
    expect(
      document.querySelector<HTMLButtonElement>('[data-airdrop-action="claim-voucher"]')?.disabled,
    ).toBe(true);
    expect(
      document.querySelector('[role="alert"][data-error-code="VOUCHER_ALREADY_USED"]'),
    ).toBeNull();
    expect(item.textContent).toContain('Voucher claimed');

    await waitFor(() =>
      expect(setTimeoutSpy.mock.calls.some((call) => call[1] === 2000)).toBe(true),
    );

    claimedReady = true;
    fireEvent.click(document.querySelector('[data-airdrop-action="verify-account-vouchers"]')!);
    await waitFor(() => {
      const node = document.querySelector('[data-airdrop-voucher]');
      expect(node?.getAttribute('data-voucher-status')).toBe('claimed');
    });
    await flushTimers();
    const claimedItem = document.querySelector('[data-airdrop-voucher]') as HTMLElement;
    expect(claimedItem.getAttribute('data-state')).toBe('state.transaction.succeeded');
    expect(claimedItem.querySelector('[data-error-code]')).toBeNull();
    expect(clearTimeoutSpy).toHaveBeenCalledWith(POLL_TIMER_SENTINEL);
  });

  it('clears the voucher polling timer on unmount', async () => {
    setConnected(ADDRESS_A);
    const { provider } = makeProvider('voucher');
    state.provider = provider;
    const { setTimeoutSpy, clearTimeoutSpy } = stubPollingTimers();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/airdrop/config') return json(configFixture());
        if (url === '/api/airdrop/accounts/vouchers')
          return json(voucherLookupResponse([voucherFixture()]));
        if (url.startsWith('/api/airdrop/accounts/')) return json(accountFixture());
        if (url === '/api/airdrop/vouchers/authorizations') {
          return json(
            {
              error: { code: 'VOUCHER_ALREADY_USED', message: 'used', details: {} },
              requestId: 'req-v',
            },
            409,
          );
        }
        throw new Error(url);
      }),
    );
    const view = render(createElement(AirdropClient, { locale: 'en' }));
    const voucherButton = await openPrivateVouchers();
    fireEvent.click(voucherButton);
    await waitFor(() =>
      expect(document.querySelector('[data-error-code="VOUCHER_ALREADY_USED"]')).toBeTruthy(),
    );
    await waitFor(() =>
      expect(setTimeoutSpy.mock.calls.some((call) => call[1] === 2000)).toBe(true),
    );
    view.unmount();
    expect(clearTimeoutSpy).toHaveBeenCalledWith(POLL_TIMER_SENTINEL);
  });
});

const OTHER_SOLANA = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function solanaAccountFixture(overrides: Record<string, unknown> = {}) {
  return {
    environment: 'testnet',
    poolId: '1',
    solanaAddress: SOLANA_ADDRESS,
    eligible: true,
    allocation: {
      amountUsd: '25',
      amountWei: VOUCHER_WEI,
      tier: 'T4',
      protocols: [],
    },
    ...overrides,
  };
}

function voucherAuthResponse(body: { account: string; deadline: number }) {
  return {
    authorization: {
      mode: 'voucher',
      chainId: 11155111,
      poolId: '1',
      voucherId: VOUCHER_ID,
      verifyingContract: DISTRIBUTOR,
      credit: CREDIT,
      account: body.account,
      amountUsd: '25',
      amountWei: VOUCHER_WEI,
      deadline: body.deadline,
      signature: SIGNATURE,
    },
  };
}

function stubPhantom(address: string = SOLANA_ADDRESS): void {
  state.discover.mockResolvedValue({
    name: 'Phantom',
    chains: ['solana:mainnet'],
    accounts: [],
    features: {},
  });
  state.connect.mockResolvedValue({ address });
  state.signPhantom.mockResolvedValue(`0x${'33'.repeat(64)}`);
}

describe('AirdropClient private lookup concurrency', () => {
  it('does not apply a late voucher response after the account switches', async () => {
    setConnected(ADDRESS_A);
    state.provider = makeProvider('voucher').provider;
    const lookupGate = deferred<Response>();
    let lookupStarted = false;
    const accountRequests: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/airdrop/config') return json(configFixture());
        if (url === '/api/airdrop/accounts/vouchers') {
          lookupStarted = true;
          return lookupGate.promise;
        }
        if (url.startsWith('/api/airdrop/accounts/')) {
          const address = decodeURIComponent(url.slice('/api/airdrop/accounts/'.length));
          accountRequests.push(address.toLowerCase());
          return json(accountFixture({ account: address }));
        }
        throw new Error(url);
      }),
    );
    const view = render(createElement(AirdropClient, { locale: 'en' }));
    fireEvent.click(
      await waitFor(() => {
        const button = document.querySelector<HTMLButtonElement>(
          '[data-airdrop-action="verify-account-vouchers"]',
        );
        expect(button).toBeTruthy();
        return button!;
      }),
    );
    await waitFor(() => expect(lookupStarted).toBe(true));

    setConnected(ADDRESS_B);
    view.rerender(createElement(AirdropClient, { locale: 'en' }));
    await waitFor(() => expect(accountRequests).toContain(ADDRESS_B));

    await act(async () => {
      lookupGate.resolve(json(voucherLookupResponse([voucherFixture()], ADDRESS_A)));
      await Promise.resolve();
    });
    await flushTimers();
    expect(document.querySelector('[data-airdrop-voucher]')).toBeNull();
    expect(
      document.querySelector<HTMLButtonElement>('[data-airdrop-action="verify-account-vouchers"]')
        ?.disabled,
    ).toBe(false);
  });

  it('does not apply a late Solana lookup response after the account switches', async () => {
    setConnected(ADDRESS_A);
    stubPhantom(SOLANA_ADDRESS);
    const lookupGate = deferred<Response>();
    let lookupStarted = false;
    const accountRequests: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/airdrop/config') return json(configFixture());
        if (url.startsWith('/api/airdrop/accounts/')) {
          const address = decodeURIComponent(url.slice('/api/airdrop/accounts/'.length));
          accountRequests.push(address.toLowerCase());
          return json(accountFixture({ account: address }));
        }
        if (url === '/api/airdrop/solana/lookup') {
          lookupStarted = true;
          return lookupGate.promise;
        }
        if (url.startsWith('/api/airdrop/solana/')) return json(solanaAccountFixture());
        throw new Error(url);
      }),
    );
    const view = render(createElement(AirdropClient, { locale: 'en' }));
    fireEvent.click(
      await waitFor(() => {
        const button = document.querySelector<HTMLButtonElement>(
          '[data-airdrop-action="connect-phantom"]',
        );
        expect(button).toBeTruthy();
        return button!;
      }),
    );
    fireEvent.click(
      await waitFor(() => {
        const button = document.querySelector<HTMLButtonElement>(
          '[data-airdrop-action="verify-phantom-binding"]',
        );
        expect(button).toBeTruthy();
        return button!;
      }),
    );
    await waitFor(() => expect(lookupStarted).toBe(true));

    setConnected(ADDRESS_B);
    view.rerender(createElement(AirdropClient, { locale: 'en' }));
    await waitFor(() => expect(accountRequests).toContain(ADDRESS_B));

    await act(async () => {
      lookupGate.resolve(
        json({
          environment: 'testnet',
          poolId: '1',
          solanaAddress: SOLANA_ADDRESS,
          bound: true,
          binding: {
            evmAddress: ADDRESS_A,
            claimChainId: 11155111,
            boundAt: '2026-12-27T00:00:00.000Z',
          },
          voucher: null,
        }),
      );
      await Promise.resolve();
    });
    await flushTimers();
    expect(document.querySelector('[data-airdrop-state="bound"]')).toBeNull();
    expect(
      document.querySelector<HTMLButtonElement>('[data-airdrop-action="verify-phantom-binding"]')
        ?.disabled,
    ).toBe(false);
  });
});

describe('AirdropClient error copy mapping', () => {
  it('maps every required error code and keeps SOLANA_BINDING_CONFLICT distinct', () => {
    const enCopy = getCopy('en').airdrop;
    const zhCopy = getCopy('zh').airdrop;
    for (const code of AIRDROP_ERROR_CODES) {
      expect(errorDetail(enCopy, code), code).not.toBe(enCopy.serviceError);
      expect(errorDetail(zhCopy, code), code).not.toBe(zhCopy.serviceError);
    }
    expect(errorDetail(enCopy, 'SOLANA_BINDING_CONFLICT')).toBe(enCopy.solanaBindingConflict);
    expect(errorDetail(enCopy, 'SOLANA_BINDING_CONFLICT')).not.toBe(enCopy.lockedChainNote);
    expect(errorDetail(zhCopy, 'SOLANA_BINDING_CONFLICT')).toBe(zhCopy.solanaBindingConflict);
    expect(errorDetail(zhCopy, 'SOLANA_BINDING_CONFLICT')).not.toBe(zhCopy.lockedChainNote);
    expect(errorDetail(enCopy, 'WALLET_REJECTED')).toBe(enCopy.rejected);
    expect(errorDetail(enCopy, 'NOT_A_REAL_CODE')).toBe(enCopy.serviceError);
  });
});

describe('AirdropClient epoch guards and chain recheck', () => {
  it('cancels a pending Merkle authorization when the account switches', async () => {
    setConnected(ADDRESS_A);
    const signGate = deferred<Hex>();
    let signStarted = false;
    let authorizationPosts = 0;
    let sends = 0;
    state.provider = {
      request: vi.fn(async (args: { method: string; params?: unknown }) => {
        if (args.method === 'eth_chainId') return '0xaa36a7';
        if (args.method === 'eth_signTypedData_v4') {
          signStarted = true;
          return signGate.promise;
        }
        if (args.method === 'eth_sendTransaction') {
          sends += 1;
          return TX_HASH;
        }
        throw new Error(`unexpected ${args.method}`);
      }),
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === '/api/airdrop/config') return json(configFixture());
        if (url.startsWith('/api/airdrop/accounts/')) {
          const address = decodeURIComponent(url.slice('/api/airdrop/accounts/'.length));
          return json(accountFixture({ account: address }));
        }
        if (url === '/api/airdrop/merkle/authorizations') {
          authorizationPosts += 1;
          return json(merkleAuthResponse(JSON.parse(String(init?.body))));
        }
        throw new Error(url);
      }),
    );
    const view = render(createElement(AirdropClient, { locale: 'en' }));
    await waitFor(() => expect(document.querySelector('[data-airdrop-account]')).toBeTruthy());
    await clickAction('[data-airdrop-action="confirm-chain"]');
    await clickAction('[data-airdrop-action="claim-merkle"]');
    await waitFor(() => expect(signStarted).toBe(true));

    setConnected(ADDRESS_B);
    view.rerender(createElement(AirdropClient, { locale: 'en' }));
    await waitFor(() =>
      expect(document.querySelector<HTMLInputElement>('#airdrop-evm-address')?.value).toBe(
        ADDRESS_B,
      ),
    );
    await act(async () => {
      signGate.resolve(SIGNATURE);
      await Promise.resolve();
    });
    await flushTimers();
    expect(authorizationPosts).toBe(0);
    expect(sends).toBe(0);
  });

  it('cancels a pending Voucher authorization on unmount', async () => {
    setConnected(ADDRESS_A);
    const signGate = deferred<Hex>();
    let signStarted = false;
    let typedDataCalls = 0;
    let authorizationPosts = 0;
    let sends = 0;
    state.provider = {
      request: vi.fn(async (args: { method: string; params?: unknown }) => {
        if (args.method === 'eth_chainId') return '0xaa36a7';
        if (args.method === 'eth_signTypedData_v4') {
          typedDataCalls += 1;
          if (typedDataCalls === 1) return SIGNATURE;
          signStarted = true;
          return signGate.promise;
        }
        if (args.method === 'eth_sendTransaction') {
          sends += 1;
          return TX_HASH;
        }
        throw new Error(`unexpected ${args.method}`);
      }),
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === '/api/airdrop/config') return json(configFixture());
        if (url === '/api/airdrop/accounts/vouchers')
          return json(voucherLookupResponse([voucherFixture()]));
        if (url.startsWith('/api/airdrop/accounts/')) return json(accountFixture());
        if (url === '/api/airdrop/vouchers/authorizations') {
          authorizationPosts += 1;
          return json(voucherAuthResponse(JSON.parse(String(init?.body))));
        }
        throw new Error(url);
      }),
    );
    const view = render(createElement(AirdropClient, { locale: 'en' }));
    const voucherButton = await openPrivateVouchers();
    fireEvent.click(voucherButton);
    await waitFor(() => expect(signStarted).toBe(true));
    view.unmount();
    signGate.resolve(SIGNATURE);
    await flushTimers();
    expect(authorizationPosts).toBe(0);
    expect(sends).toBe(0);
  });

  it('cancels a pending Solana binding when the account switches', async () => {
    setConnected(ADDRESS_A);
    stubPhantom(SOLANA_ADDRESS);
    const signGate = deferred<Hex>();
    let signStarted = false;
    let bindingPosts = 0;
    state.provider = {
      request: vi.fn(async (args: { method: string }) => {
        if (args.method === 'personal_sign') {
          signStarted = true;
          return signGate.promise;
        }
        throw new Error(`unexpected ${args.method}`);
      }),
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/airdrop/config') return json(configFixture());
        if (url.startsWith('/api/airdrop/accounts/')) {
          const address = decodeURIComponent(url.slice('/api/airdrop/accounts/'.length));
          return json(accountFixture({ account: address }));
        }
        if (url === '/api/airdrop/solana/lookup') {
          return json({
            environment: 'testnet',
            poolId: '1',
            solanaAddress: SOLANA_ADDRESS,
            bound: false,
            binding: null,
            voucher: null,
          });
        }
        if (url.startsWith('/api/airdrop/solana/')) {
          return json(solanaAccountFixture());
        }
        if (url === '/api/airdrop/solana/bindings') {
          bindingPosts += 1;
          return json({ binding: {} });
        }
        throw new Error(url);
      }),
    );
    const view = render(createElement(AirdropClient, { locale: 'en' }));
    await waitFor(() => expect(document.querySelector('[data-airdrop-account]')).toBeTruthy());
    fireEvent.click(document.querySelector('[data-airdrop-action="connect-phantom"]')!);
    fireEvent.click(
      await waitFor(() => {
        const button = document.querySelector<HTMLButtonElement>(
          '[data-airdrop-action="verify-phantom-binding"]',
        );
        expect(button).toBeTruthy();
        return button!;
      }),
    );
    const bindButton = await waitFor(() => {
      const button = document.querySelector<HTMLButtonElement>(
        '[data-airdrop-action="bind-solana"]',
      );
      expect(button).toBeTruthy();
      expect(button!.disabled).toBe(false);
      return button!;
    });
    fireEvent.click(bindButton);
    await waitFor(() => expect(signStarted).toBe(true));
    setConnected(ADDRESS_B);
    view.rerender(createElement(AirdropClient, { locale: 'en' }));
    await act(async () => {
      signGate.resolve(SIGNATURE);
      await Promise.resolve();
    });
    await flushTimers();
    expect(bindingPosts).toBe(0);
    expect(state.signPhantom).toHaveBeenCalledTimes(1);
  });

  it('disables chain controls while a Merkle authorization is in flight and ignores late callbacks', async () => {
    setConnected(ADDRESS_A);
    const authGate = deferred<Response>();
    let authStarted = false;
    let sends = 0;
    state.provider = {
      request: vi.fn(async (args: { method: string; params?: unknown }) => {
        if (args.method === 'eth_chainId') return '0xaa36a7';
        if (args.method === 'eth_signTypedData_v4') return SIGNATURE;
        if (args.method === 'eth_sendTransaction') {
          sends += 1;
          return TX_HASH;
        }
        throw new Error(`unexpected ${args.method}`);
      }),
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === '/api/airdrop/config') return json(configFixture());
        if (url.startsWith('/api/airdrop/accounts/')) {
          const address = decodeURIComponent(url.slice('/api/airdrop/accounts/'.length));
          return json(accountFixture({ account: address }));
        }
        if (url === '/api/airdrop/merkle/authorizations') {
          authStarted = true;
          const body = JSON.parse(String(init?.body));
          await authGate.promise;
          return json(merkleAuthResponse(body));
        }
        throw new Error(url);
      }),
    );
    const view = render(createElement(AirdropClient, { locale: 'en' }));
    await waitFor(() => expect(document.querySelector('[data-airdrop-account]')).toBeTruthy());
    await clickAction('[data-airdrop-action="confirm-chain"]');
    await clickAction('[data-airdrop-action="claim-merkle"]');
    await waitFor(() => expect(authStarted).toBe(true));
    expect(document.querySelector<HTMLSelectElement>('#airdrop-chain-select')?.disabled).toBe(true);
    expect(
      document.querySelector<HTMLButtonElement>('[data-airdrop-action="confirm-chain"]')?.disabled,
    ).toBe(true);

    setConnected(ADDRESS_B);
    view.rerender(createElement(AirdropClient, { locale: 'en' }));
    await waitFor(() =>
      expect(document.querySelector<HTMLInputElement>('#airdrop-evm-address')?.value).toBe(
        ADDRESS_B,
      ),
    );
    await act(async () => {
      authGate.resolve(
        json(merkleAuthResponse({ account: ADDRESS_A, targetChainId: 11155111, deadline: 0 })),
      );
      await Promise.resolve();
    });
    await flushTimers();
    expect(sends).toBe(0);
    expect(document.querySelector('[data-airdrop-pending]')).toBeNull();
  });

  it('blocks Merkle broadcast when the wallet chain changes after authorization', async () => {
    setConnected(ADDRESS_A);
    let chainReads = 0;
    let sends = 0;
    state.provider = {
      request: vi.fn(async (args: { method: string; params?: unknown }) => {
        if (args.method === 'eth_chainId') {
          chainReads += 1;
          return chainReads === 1 ? '0xaa36a7' : '0x14a34';
        }
        if (args.method === 'eth_signTypedData_v4') return SIGNATURE;
        if (args.method === 'eth_sendTransaction') {
          sends += 1;
          return TX_HASH;
        }
        throw new Error(`unexpected ${args.method}`);
      }),
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === '/api/airdrop/config') return json(configFixture());
        if (url.startsWith('/api/airdrop/accounts/')) return json(accountFixture());
        if (url === '/api/airdrop/merkle/authorizations') {
          return json(merkleAuthResponse(JSON.parse(String(init?.body))));
        }
        throw new Error(url);
      }),
    );
    render(createElement(AirdropClient, { locale: 'en' }));
    await waitFor(() => expect(document.querySelector('[data-airdrop-account]')).toBeTruthy());
    await clickAction('[data-airdrop-action="confirm-chain"]');
    await clickAction('[data-airdrop-action="claim-merkle"]');
    await waitFor(() =>
      expect(document.querySelector('[data-airdrop-root]')?.getAttribute('data-state')).toBe(
        'state.wallet.wrong-network',
      ),
    );
    expect(sends).toBe(0);
    expect(chainReads).toBeGreaterThanOrEqual(2);
  });

  it('blocks Voucher broadcast when the wallet chain changes after authorization', async () => {
    setConnected(ADDRESS_A);
    let chainReads = 0;
    let sends = 0;
    state.provider = {
      request: vi.fn(async (args: { method: string; params?: unknown }) => {
        if (args.method === 'eth_chainId') {
          chainReads += 1;
          return chainReads === 1 ? '0xaa36a7' : '0x14a34';
        }
        if (args.method === 'eth_signTypedData_v4') return SIGNATURE;
        if (args.method === 'eth_sendTransaction') {
          sends += 1;
          return TX_HASH;
        }
        throw new Error(`unexpected ${args.method}`);
      }),
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === '/api/airdrop/config') return json(configFixture());
        if (url === '/api/airdrop/accounts/vouchers')
          return json(voucherLookupResponse([voucherFixture()]));
        if (url.startsWith('/api/airdrop/accounts/')) return json(accountFixture());
        if (url === '/api/airdrop/vouchers/authorizations') {
          return json(voucherAuthResponse(JSON.parse(String(init?.body))));
        }
        throw new Error(url);
      }),
    );
    render(createElement(AirdropClient, { locale: 'en' }));
    const voucherButton = await openPrivateVouchers();
    fireEvent.click(voucherButton);
    await waitFor(() =>
      expect(
        document.querySelector('[data-airdrop-voucher]')?.getAttribute('data-error-code'),
      ).toBe('WRONG_NETWORK'),
    );
    expect(sends).toBe(0);
    expect(chainReads).toBeGreaterThanOrEqual(2);
  });
});

describe('AirdropClient refresh, Solana ordering and voucher guards', () => {
  it('preserves selected and confirmed chain across same-address refresh', async () => {
    setConnected(ADDRESS_A);
    let accountCalls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/airdrop/config') return json(configFixture());
        if (url.startsWith('/api/airdrop/accounts/')) {
          accountCalls += 1;
          return json(accountFixture());
        }
        throw new Error(url);
      }),
    );
    render(createElement(AirdropClient, { locale: 'en' }));
    const select = await waitFor(() => {
      const node = document.querySelector<HTMLSelectElement>('#airdrop-chain-select');
      expect(node).toBeTruthy();
      return node!;
    });
    fireEvent.change(select, { target: { value: '84532' } });
    await clickAction('[data-airdrop-action="confirm-chain"]');
    await waitFor(() =>
      expect(
        document.querySelector('[data-airdrop-action="confirm-chain"]')?.textContent,
      ).toContain('Claim chain confirmed'),
    );
    expect(select.value).toBe('84532');

    fireEvent.click(document.querySelector('[data-airdrop-action="query-evm"]')!);
    await waitFor(() => expect(accountCalls).toBeGreaterThanOrEqual(2));
    await flushTimers();
    expect(document.querySelector<HTMLSelectElement>('#airdrop-chain-select')?.value).toBe('84532');
    expect(document.querySelector('[data-airdrop-action="confirm-chain"]')?.textContent).toContain(
      'Claim chain confirmed',
    );
  });

  it('keeps pending txHash and retry button when same-address refresh fails', async () => {
    setConnected(ADDRESS_A);
    const { provider, counter } = makeProvider('merkle');
    state.provider = provider;
    let failAccount = false;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === '/api/airdrop/config') return json(configFixture());
        if (url.startsWith('/api/airdrop/accounts/')) {
          if (failAccount) {
            return json(
              {
                error: { code: 'RPC_UNAVAILABLE', message: 'down', details: {} },
                requestId: 'req-refresh',
              },
              503,
            );
          }
          return json(accountFixture());
        }
        if (url === '/api/airdrop/merkle/authorizations') {
          return json(merkleAuthResponse(JSON.parse(String(init?.body))));
        }
        if (url === '/api/airdrop/merkle/claims') {
          return json(
            {
              error: { code: 'TX_PENDING', message: 'pending', details: {} },
              requestId: 'req-202',
            },
            202,
          );
        }
        throw new Error(url);
      }),
    );
    render(createElement(AirdropClient, { locale: 'en' }));
    await waitFor(() => expect(document.querySelector('[data-airdrop-account]')).toBeTruthy());
    await clickAction('[data-airdrop-action="confirm-chain"]');
    await clickAction('[data-airdrop-action="claim-merkle"]');
    await waitFor(() =>
      expect(document.querySelector('[data-airdrop-action="retry-merkle-report"]')).toBeTruthy(),
    );
    failAccount = true;
    fireEvent.click(document.querySelector('[data-airdrop-action="query-evm"]')!);
    await waitFor(() =>
      expect(document.querySelector('[data-error-code="RPC_UNAVAILABLE"]')).toBeTruthy(),
    );
    expect(document.querySelector('[data-airdrop-pending]')).toBeTruthy();
    expect(document.querySelector(`[data-airdrop-pending] a[href*="/tx/${TX_HASH}"]`)).toBeTruthy();
    expect(document.querySelector('[data-airdrop-action="retry-merkle-report"]')).toBeTruthy();
    expect(counter.sends).toBe(1);
  });

  it('ignores a stale Solana query response that resolves after the newer query', async () => {
    const addressAGate = deferred<Response>();
    const addressBGate = deferred<Response>();
    setConnected(ADDRESS_A);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/airdrop/config') return json(configFixture());
        if (url.startsWith('/api/airdrop/accounts/')) return json(accountFixture());
        if (url === `/api/airdrop/solana/${OTHER_SOLANA}`) {
          return addressAGate.promise;
        }
        if (url === `/api/airdrop/solana/${SOLANA_ADDRESS}`) {
          return addressBGate.promise;
        }
        throw new Error(url);
      }),
    );
    stubPhantom(SOLANA_ADDRESS);
    render(createElement(AirdropClient, { locale: 'en' }));
    await waitFor(() => expect(document.querySelector('[data-airdrop-account]')).toBeTruthy());
    const input = document.querySelector<HTMLInputElement>('#airdrop-solana-address')!;
    fireEvent.change(input, { target: { value: OTHER_SOLANA } });
    fireEvent.click(document.querySelector('[data-airdrop-action="query-solana"]')!);
    fireEvent.click(document.querySelector('[data-airdrop-action="connect-phantom"]')!);
    await waitFor(() => expect(state.connect).toHaveBeenCalled());
    await act(async () => {
      addressBGate.resolve(
        json(
          solanaAccountFixture({
            solanaAddress: SOLANA_ADDRESS,
            allocation: {
              amountUsd: '77',
              amountWei: VOUCHER_WEI,
              tier: 'T4',
              protocols: [],
            },
          }),
        ),
      );
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(document.querySelector('[data-airdrop-action="verify-phantom-binding"]')).toBeTruthy(),
    );
    await act(async () => {
      addressAGate.resolve(
        json(
          solanaAccountFixture({
            solanaAddress: OTHER_SOLANA,
            allocation: {
              amountUsd: '66',
              amountWei: VOUCHER_WEI,
              tier: 'T4',
              protocols: [],
            },
          }),
        ),
      );
      await Promise.resolve();
    });
    await flushTimers();
    const card = document.querySelector('[data-airdrop-solana-account]');
    expect(card?.textContent).toContain('77');
    expect(card?.textContent).not.toContain('66');
  });

  it('disables Solana binding and shows a hint when Phantom differs from the queried address', async () => {
    setConnected(ADDRESS_A);
    stubPhantom(SOLANA_ADDRESS);
    let bindingPosts = 0;
    state.provider = {
      request: vi.fn(async (args: { method: string }) => {
        throw new Error(`unexpected ${args.method}`);
      }),
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/airdrop/config') return json(configFixture());
        if (url.startsWith('/api/airdrop/accounts/')) {
          const address = decodeURIComponent(url.slice('/api/airdrop/accounts/'.length));
          return json(accountFixture({ account: address }));
        }
        if (url === `/api/airdrop/solana/${SOLANA_ADDRESS}`) {
          return json(solanaAccountFixture());
        }
        if (url === `/api/airdrop/solana/${OTHER_SOLANA}`) {
          return json(solanaAccountFixture({ solanaAddress: OTHER_SOLANA }));
        }
        if (url === '/api/airdrop/solana/bindings') {
          bindingPosts += 1;
          return json({ binding: {} });
        }
        throw new Error(url);
      }),
    );
    render(createElement(AirdropClient, { locale: 'en' }));
    await waitFor(() => expect(document.querySelector('[data-airdrop-account]')).toBeTruthy());
    fireEvent.click(document.querySelector('[data-airdrop-action="connect-phantom"]')!);
    await waitFor(() =>
      expect(document.querySelector('[data-airdrop-action="verify-phantom-binding"]')).toBeTruthy(),
    );
    await waitFor(() =>
      expect(
        document.querySelector<HTMLButtonElement>('[data-airdrop-action="query-solana"]')?.disabled,
      ).toBe(false),
    );
    const input = document.querySelector<HTMLInputElement>('#airdrop-solana-address')!;
    fireEvent.change(input, { target: { value: OTHER_SOLANA } });
    fireEvent.click(document.querySelector('[data-airdrop-action="query-solana"]')!);
    await waitFor(() => {
      const hint = document.querySelector(
        '[data-airdrop-binding] [data-error-code="ACCOUNT_MISMATCH"]',
      );
      expect(hint).toBeTruthy();
    });
    const verifyButton = document.querySelector<HTMLButtonElement>(
      '[data-airdrop-action="verify-phantom-binding"]',
    );
    expect(verifyButton?.disabled).toBe(true);
    expect(document.querySelector('[data-airdrop-binding]')?.textContent).toContain(
      getCopy('en').airdrop.phantomMismatch,
    );
    expect(bindingPosts).toBe(0);
    expect(state.signPhantom).not.toHaveBeenCalled();
  });

  it('disables voucher claim and shows a mismatch hint for another address', async () => {
    setConnected(ADDRESS_A);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/airdrop/config') return json(configFixture());
        if (url.startsWith('/api/airdrop/accounts/')) {
          const address = decodeURIComponent(url.slice('/api/airdrop/accounts/'.length));
          if (address.toLowerCase() === ADDRESS_B.toLowerCase()) {
            return json(accountFixture({ account: ADDRESS_B }));
          }
          return json(accountFixture());
        }
        throw new Error(url);
      }),
    );
    render(createElement(AirdropClient, { locale: 'en' }));
    await waitFor(() => expect(document.querySelector('[data-airdrop-account]')).toBeTruthy());
    const input = document.querySelector<HTMLInputElement>('#airdrop-evm-address')!;
    fireEvent.change(input, { target: { value: ADDRESS_B } });
    fireEvent.click(document.querySelector('[data-airdrop-action="query-evm"]')!);
    await waitFor(() =>
      expect(
        document.querySelector('[data-airdrop-action="verify-account-vouchers"]'),
      ).toBeTruthy(),
    );
    const button = document.querySelector<HTMLButtonElement>(
      '[data-airdrop-action="verify-account-vouchers"]',
    );
    expect(button?.disabled).toBe(true);
    const hint = document.querySelector(
      '[data-airdrop-vouchers] [data-error-code="ACCOUNT_MISMATCH"]',
    );
    expect(hint).toBeTruthy();
    expect(hint?.textContent).toContain(getCopy('en').airdrop.readOnlyMismatch);
  });

  it('keeps Solana binding and voucher writes disabled when Solana is disabled in config', async () => {
    setConnected(ADDRESS_A);
    stubPhantom(SOLANA_ADDRESS);
    const providerRequest = vi.fn(async (args: { method: string }) => {
      if (args.method === 'eth_signTypedData_v4') return SIGNATURE;
      throw new Error(`unexpected ${args.method}`);
    });
    state.provider = { request: providerRequest };
    let writePosts = 0;
    const disabledConfig = {
      ...configFixture(),
      solana: {
        ...configFixture().solana,
        enabled: false,
        claimChainId: null,
      },
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/airdrop/config') return json(disabledConfig);
        if (url === '/api/airdrop/accounts/vouchers')
          return json(voucherLookupResponse([voucherFixture()]));
        if (url.startsWith('/api/airdrop/accounts/')) {
          const address = decodeURIComponent(url.slice('/api/airdrop/accounts/'.length));
          return json(accountFixture({ account: address }));
        }
        if (url === `/api/airdrop/solana/${SOLANA_ADDRESS}`) {
          return json(solanaAccountFixture());
        }
        if (url === `/api/airdrop/solana/${OTHER_SOLANA}`) {
          return json(
            solanaAccountFixture({
              solanaAddress: OTHER_SOLANA,
            }),
          );
        }
        if (
          url === '/api/airdrop/solana/bindings' ||
          url === '/api/airdrop/vouchers/authorizations'
        ) {
          writePosts += 1;
          return json({});
        }
        throw new Error(url);
      }),
    );
    render(createElement(AirdropClient, { locale: 'en' }));
    await waitFor(() => expect(document.querySelector('[data-airdrop-account]')).toBeTruthy());
    fireEvent.click(document.querySelector('[data-airdrop-action="connect-phantom"]')!);
    await waitFor(() =>
      expect(document.querySelector('[data-airdrop-action="verify-phantom-binding"]')).toBeTruthy(),
    );
    expect(document.querySelector('[data-airdrop-action="bind-solana"]')).toBeNull();

    const claimButton = await openPrivateVouchers();
    expect(claimButton.disabled).toBe(true);
    fireEvent.click(claimButton);

    const copy = getCopy('en').airdrop;
    const solanaSection = document.querySelector(`section[aria-label="${copy.solanaTitle}"]`);
    expect(solanaSection?.textContent).toContain(copy.statusUnavailableNote);
    expect(document.querySelector('[data-airdrop-vouchers]')?.textContent).toContain(VOUCHER_ID);

    await waitFor(() =>
      expect(
        document.querySelector<HTMLButtonElement>('[data-airdrop-action="query-solana"]')?.disabled,
      ).toBe(false),
    );
    const input = document.querySelector<HTMLInputElement>('#airdrop-solana-address')!;
    fireEvent.change(input, { target: { value: OTHER_SOLANA } });
    fireEvent.click(document.querySelector('[data-airdrop-action="query-solana"]')!);
    await waitFor(() => expect(document.querySelector('[data-airdrop-binding]')).toBeTruthy());
    expect(state.signPhantom).not.toHaveBeenCalled();
    expect(writePosts).toBe(0);
  });

  it('renders the Solana account voucher details and hides them when absent', async () => {
    setConnected(ADDRESS_A);
    stubPhantom(SOLANA_ADDRESS);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/airdrop/config') return json(configFixture());
        if (url.startsWith('/api/airdrop/accounts/')) return json(accountFixture());
        if (url === '/api/airdrop/solana/lookup') {
          return json({
            environment: 'testnet',
            poolId: '1',
            solanaAddress: SOLANA_ADDRESS,
            bound: true,
            binding: {
              evmAddress: ADDRESS_A,
              claimChainId: 11155111,
              boundAt: '2026-12-27T00:00:00.000Z',
            },
            voucher: {
              voucherId: VOUCHER_ID,
              claimChainId: 11155111,
              status: 'claimed',
              txHash: TX_HASH,
            },
          });
        }
        if (url === `/api/airdrop/solana/${SOLANA_ADDRESS}`) {
          return json(solanaAccountFixture());
        }
        if (url === `/api/airdrop/solana/${OTHER_SOLANA}`) {
          return json(
            solanaAccountFixture({
              solanaAddress: OTHER_SOLANA,
              allocation: {
                amountUsd: '26',
                amountWei: VOUCHER_WEI,
                tier: 'T4',
                protocols: [],
              },
            }),
          );
        }
        throw new Error(url);
      }),
    );
    render(createElement(AirdropClient, { locale: 'en' }));
    await waitFor(() =>
      expect(document.querySelector('[data-airdrop-action="query-solana"]')).toBeTruthy(),
    );
    const input = document.querySelector<HTMLInputElement>('#airdrop-solana-address')!;
    fireEvent.change(input, { target: { value: SOLANA_ADDRESS } });
    fireEvent.click(document.querySelector('[data-airdrop-action="query-solana"]')!);
    fireEvent.click(
      await waitFor(() => {
        const button = document.querySelector<HTMLButtonElement>(
          '[data-airdrop-action="connect-phantom"]',
        );
        expect(button).toBeTruthy();
        return button!;
      }),
    );
    const verifyButton = await waitFor(() => {
      const button = document.querySelector<HTMLButtonElement>(
        '[data-airdrop-action="verify-phantom-binding"]',
      );
      expect(button).toBeTruthy();
      return button!;
    });
    fireEvent.click(verifyButton);
    const voucherCard = await waitFor(() => {
      const node = document.querySelector('[data-airdrop-solana-voucher]');
      expect(node).toBeTruthy();
      return node!;
    });
    expect(voucherCard.textContent).toContain(VOUCHER_ID);
    expect(voucherCard.textContent).toContain('11155111');
    expect(voucherCard.textContent).toContain('Voucher claimed');
    expect(voucherCard.querySelector(`a[href*="/tx/${TX_HASH}"]`)).toBeTruthy();

    await waitFor(() =>
      expect(
        document.querySelector<HTMLButtonElement>('[data-airdrop-action="query-solana"]')?.disabled,
      ).toBe(false),
    );
    fireEvent.change(input, { target: { value: OTHER_SOLANA } });
    fireEvent.click(document.querySelector('[data-airdrop-action="query-solana"]')!);
    await waitFor(() =>
      expect(document.querySelector('[data-airdrop-solana-account]')?.textContent).toContain('26'),
    );
    expect(document.querySelector('[data-airdrop-solana-voucher]')).toBeNull();
  });
});

describe('AirdropClient Solana binding and voucher main flows', () => {
  it('completes the Solana binding flow', async () => {
    setConnected(ADDRESS_A);
    stubPhantom(SOLANA_ADDRESS);
    let bindingPosts = 0;
    let postedBody: Record<string, unknown> = {};
    state.provider = {
      request: vi.fn(async (args: { method: string }) => {
        if (args.method === 'personal_sign') return SIGNATURE;
        throw new Error(`unexpected ${args.method}`);
      }),
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === '/api/airdrop/config') return json(configFixture());
        if (url.startsWith('/api/airdrop/accounts/')) {
          const address = decodeURIComponent(url.slice('/api/airdrop/accounts/'.length));
          return json(accountFixture({ account: address }));
        }
        if (url === '/api/airdrop/solana/lookup') {
          return json({
            environment: 'testnet',
            poolId: '1',
            solanaAddress: SOLANA_ADDRESS,
            bound: false,
            binding: null,
            voucher: null,
          });
        }
        if (url === '/api/airdrop/solana/bindings') {
          bindingPosts += 1;
          postedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
          return json({
            binding: {
              poolId: '1',
              solanaAddress: SOLANA_ADDRESS,
              evmAddress: ADDRESS_A,
              claimChainId: 11155111,
              voucherId: VOUCHER_ID,
              amountUsd: '25',
              amountWei: VOUCHER_WEI,
              boundAt: '2026-12-27T00:00:00.000Z',
            },
          });
        }
        if (url.startsWith('/api/airdrop/solana/')) return json(solanaAccountFixture());
        throw new Error(url);
      }),
    );
    render(createElement(AirdropClient, { locale: 'en' }));
    await waitFor(() => expect(document.querySelector('[data-airdrop-account]')).toBeTruthy());
    fireEvent.click(document.querySelector('[data-airdrop-action="connect-phantom"]')!);
    fireEvent.click(
      await waitFor(() => {
        const button = document.querySelector<HTMLButtonElement>(
          '[data-airdrop-action="verify-phantom-binding"]',
        );
        expect(button).toBeTruthy();
        return button!;
      }),
    );
    const bindButton = await waitFor(() => {
      const button = document.querySelector<HTMLButtonElement>(
        '[data-airdrop-action="bind-solana"]',
      );
      expect(button).toBeTruthy();
      expect(button!.disabled).toBe(false);
      return button!;
    });
    fireEvent.click(bindButton);
    await waitFor(() => expect(bindingPosts).toBe(1));
    await waitFor(() =>
      expect(
        document.querySelector('[data-airdrop-binding]')?.getAttribute('data-airdrop-state'),
      ).toBe('bound'),
    );
    expect(postedBody).toMatchObject({
      poolId: '1',
      solanaAddress: SOLANA_ADDRESS,
      evmAddress: ADDRESS_A,
      targetChainId: 11155111,
      evmSignature: SIGNATURE,
    });
    expect(String(postedBody.solanaSignature)).toMatch(/^0x[0-9a-f]{128}$/);
    expect(state.signPhantom).toHaveBeenCalledTimes(2);
    const bindState = document.querySelector(
      '[aria-live="assertive"][data-state="state.transaction.succeeded"]',
    );
    expect(bindState?.textContent).toContain('Bound');
  });

  it('surfaces wallet rejection in the Solana binding flow without posting', async () => {
    setConnected(ADDRESS_A);
    stubPhantom(SOLANA_ADDRESS);
    let bindingPosts = 0;
    state.provider = {
      request: vi.fn(async () => {
        throw Object.assign(new Error('User rejected the request'), { code: 4001 });
      }),
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/airdrop/config') return json(configFixture());
        if (url.startsWith('/api/airdrop/accounts/')) return json(accountFixture());
        if (url === '/api/airdrop/solana/lookup') {
          return json({
            environment: 'testnet',
            poolId: '1',
            solanaAddress: SOLANA_ADDRESS,
            bound: false,
            binding: null,
            voucher: null,
          });
        }
        if (url.startsWith('/api/airdrop/solana/')) return json(solanaAccountFixture());
        if (url === '/api/airdrop/solana/bindings') {
          bindingPosts += 1;
          return json({ binding: {} });
        }
        throw new Error(url);
      }),
    );
    render(createElement(AirdropClient, { locale: 'en' }));
    await waitFor(() => expect(document.querySelector('[data-airdrop-account]')).toBeTruthy());
    fireEvent.click(document.querySelector('[data-airdrop-action="connect-phantom"]')!);
    fireEvent.click(
      await waitFor(() => {
        const button = document.querySelector<HTMLButtonElement>(
          '[data-airdrop-action="verify-phantom-binding"]',
        );
        expect(button).toBeTruthy();
        return button!;
      }),
    );
    const bindButton = await waitFor(() => {
      const button = document.querySelector<HTMLButtonElement>(
        '[data-airdrop-action="bind-solana"]',
      );
      expect(button).toBeTruthy();
      return button!;
    });
    fireEvent.click(bindButton);
    await waitFor(() =>
      expect(document.querySelector('[data-error-code="WALLET_REJECTED"]')).toBeTruthy(),
    );
    expect(bindingPosts).toBe(0);
    expect(state.signPhantom).toHaveBeenCalledTimes(1);
  });

  it('maps SOLANA_BINDING_CONFLICT to its dedicated copy', async () => {
    setConnected(ADDRESS_A);
    stubPhantom(SOLANA_ADDRESS);
    let bindingPosts = 0;
    state.provider = {
      request: vi.fn(async (args: { method: string }) => {
        if (args.method === 'personal_sign') return SIGNATURE;
        throw new Error(`unexpected ${args.method}`);
      }),
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/airdrop/config') return json(configFixture());
        if (url.startsWith('/api/airdrop/accounts/')) return json(accountFixture());
        if (url === '/api/airdrop/solana/lookup') {
          return json({
            environment: 'testnet',
            poolId: '1',
            solanaAddress: SOLANA_ADDRESS,
            bound: false,
            binding: null,
            voucher: null,
          });
        }
        if (url === '/api/airdrop/solana/bindings') {
          bindingPosts += 1;
          return json(
            {
              error: { code: 'SOLANA_BINDING_CONFLICT', message: 'conflict', details: {} },
              requestId: 'req-bind-conflict',
            },
            409,
          );
        }
        if (url.startsWith('/api/airdrop/solana/')) return json(solanaAccountFixture());
        throw new Error(url);
      }),
    );
    render(createElement(AirdropClient, { locale: 'en' }));
    await waitFor(() => expect(document.querySelector('[data-airdrop-account]')).toBeTruthy());
    fireEvent.click(document.querySelector('[data-airdrop-action="connect-phantom"]')!);
    fireEvent.click(
      await waitFor(() => {
        const button = document.querySelector<HTMLButtonElement>(
          '[data-airdrop-action="verify-phantom-binding"]',
        );
        expect(button).toBeTruthy();
        return button!;
      }),
    );
    const bindButton = await waitFor(() => {
      const button = document.querySelector<HTMLButtonElement>(
        '[data-airdrop-action="bind-solana"]',
      );
      expect(button).toBeTruthy();
      return button!;
    });
    fireEvent.click(bindButton);
    await waitFor(() =>
      expect(document.querySelector('[data-error-code="SOLANA_BINDING_CONFLICT"]')).toBeTruthy(),
    );
    const copy = getCopy('en').airdrop;
    const errorNode = document.querySelector('[data-error-code="SOLANA_BINDING_CONFLICT"]');
    expect(errorNode?.textContent).toContain(copy.solanaBindingConflict);
    expect(errorNode?.textContent).not.toContain(copy.lockedChainNote);
    expect(bindingPosts).toBe(1);
  });

  it('completes the voucher claim flow end to end', async () => {
    setConnected(ADDRESS_A);
    const { provider, counter } = makeProvider('voucher');
    state.provider = provider;
    let claimed = false;
    let claimPosts = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === '/api/airdrop/config') return json(configFixture());
        if (url === '/api/airdrop/accounts/vouchers') {
          return json(
            voucherLookupResponse([
              voucherFixture(claimed ? { status: 'claimed', txHash: TX_HASH } : {}),
            ]),
          );
        }
        if (url.startsWith('/api/airdrop/accounts/')) return json(accountFixture());
        if (url === '/api/airdrop/vouchers/authorizations') {
          return json(voucherAuthResponse(JSON.parse(String(init?.body))));
        }
        if (url === '/api/airdrop/vouchers/claims') {
          claimPosts += 1;
          claimed = true;
          return json({
            poolId: '1',
            voucherId: VOUCHER_ID,
            account: ADDRESS_A,
            chainId: 11155111,
            status: 'claimed',
            txHash: TX_HASH,
            blockNumber: '91',
            amountWei: VOUCHER_WEI,
          });
        }
        throw new Error(url);
      }),
    );
    render(createElement(AirdropClient, { locale: 'en' }));
    const voucherButton = await openPrivateVouchers();
    fireEvent.click(voucherButton);
    await waitFor(() =>
      expect(
        document.querySelector('[data-airdrop-voucher]')?.getAttribute('data-voucher-status'),
      ).toBe('claimed'),
    );
    const item = document.querySelector('[data-airdrop-voucher]') as HTMLElement;
    expect(item.getAttribute('data-state')).toBe('state.transaction.succeeded');
    expect(item.textContent).toContain('Voucher claimed');
    expect(counter.sends).toBe(1);
    expect(claimPosts).toBe(1);
  });

  it('retries a voucher claim report without resending the transaction', async () => {
    setConnected(ADDRESS_A);
    const { provider, counter } = makeProvider('voucher');
    state.provider = provider;
    let claimCalls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === '/api/airdrop/config') return json(configFixture());
        if (url === '/api/airdrop/accounts/vouchers')
          return json(voucherLookupResponse([voucherFixture()]));
        if (url.startsWith('/api/airdrop/accounts/')) return json(accountFixture());
        if (url === '/api/airdrop/vouchers/authorizations') {
          return json(voucherAuthResponse(JSON.parse(String(init?.body))));
        }
        if (url === '/api/airdrop/vouchers/claims') {
          claimCalls += 1;
          if (claimCalls === 1) {
            return json(
              {
                error: { code: 'RPC_UNAVAILABLE', message: 'temporary', details: {} },
                requestId: 'req-voucher-retry',
              },
              503,
            );
          }
          return json({
            poolId: '1',
            voucherId: VOUCHER_ID,
            account: ADDRESS_A,
            chainId: 11155111,
            status: 'claimed',
            txHash: TX_HASH,
            blockNumber: '91',
            amountWei: VOUCHER_WEI,
          });
        }
        throw new Error(url);
      }),
    );
    render(createElement(AirdropClient, { locale: 'en' }));
    const voucherButton = await openPrivateVouchers();
    fireEvent.click(voucherButton);
    const retry = await waitFor(() => {
      const button = document.querySelector<HTMLButtonElement>(
        '[data-airdrop-action="report-voucher-claim"]',
      );
      expect(button).toBeTruthy();
      return button!;
    });
    expect(counter.sends).toBe(1);
    fireEvent.click(retry);
    await waitFor(() =>
      expect(document.querySelector('[data-airdrop-voucher]')?.getAttribute('data-state')).toBe(
        'state.transaction.succeeded',
      ),
    );
    expect(counter.sends).toBe(1);
    expect(claimCalls).toBe(2);
  });
});
