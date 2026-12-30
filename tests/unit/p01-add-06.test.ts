// @vitest-environment jsdom
// add-06: handleBindSolana sets bindPhase 'succeeded' and then awaits the account refresh;
// loadSolanaAccount synchronously clears privateLookup, so during the refresh the bound card
// is replaced by the unverified 'unknown' binding panel with an enabled verify button.
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';

const ADDRESS_A = '0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266';
const DISTRIBUTOR = `0x${'11'.repeat(20)}`;
const CREDIT = `0x${'22'.repeat(20)}`;
const VOUCHER_ID = `0x${'ab'.repeat(32)}`;
const SIGNATURE = `0x${'11'.repeat(65)}`;
const SOLANA_ADDRESS = 'FAe4sisG95oZ42w7buUn5qEE4TAnfTTFPiguZUHmhiF';
const APP_DOMAIN = 'airdrop-testnet.outrun.local';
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

const { AirdropClient } = await import('../../components/airdrop/airdrop-client');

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

function accountFixture() {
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
      amountWei: '10000000000000000000',
      tier: 'T4',
      primaryChain: 'ethereum',
      protocols: [],
    },
    defaultTargetChainId: 11155111,
    lock: null,
    claimed: { status: 'unclaimed', chainId: null, txHash: null },
  };
}

function solanaAccountFixture() {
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
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function setConnected(): void {
  state.address = ADDRESS_A;
  state.connected = true;
}

describe('add-06 post-bind refresh keeps bound lookup state', () => {
  afterEach(() => {
    cleanup();
    state.address = null;
    state.connected = false;
    state.provider = null;
    state.discover.mockReset();
    state.connect.mockReset();
    state.signPhantom.mockReset();
  });

  it('keeps the bound view instead of re-exposing the verify panel during the refresh', async () => {
    setConnected();
    state.discover.mockResolvedValue({
      name: 'Phantom',
      chains: ['solana:mainnet'],
      accounts: [],
      features: {},
    });
    state.connect.mockResolvedValue({ address: SOLANA_ADDRESS });
    state.signPhantom.mockResolvedValue(`0x${'33'.repeat(64)}`);
    state.provider = {
      request: vi.fn(async (args: { method: string }) => {
        if (args.method === 'personal_sign') return SIGNATURE;
        throw new Error(`unexpected ${args.method}`);
      }),
    };

    let solanaAccountGets = 0;
    const refreshGate = deferred<Response>();
    const bindingPosts = { count: 0 };

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/airdrop/config') return json(configFixture());
        if (url.startsWith('/api/airdrop/accounts/')) return json(accountFixture());
        if (url === `/api/airdrop/solana/${SOLANA_ADDRESS}`) {
          solanaAccountGets += 1;
          if (solanaAccountGets >= 2) return refreshGate.promise;
          return json(solanaAccountFixture());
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
          bindingPosts.count += 1;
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
        throw new Error(url);
      }),
    );

    render(createElement(AirdropClient, { locale: 'en' }));

    await waitFor(() => expect(document.querySelector('[data-airdrop-account]')).toBeTruthy());

    fireEvent.click(document.querySelector('[data-airdrop-action="connect-phantom"]')!);
    const verifyButton = await waitFor(() => {
      const button = document.querySelector<HTMLButtonElement>(
        '[data-airdrop-action="verify-phantom-binding"]',
      );
      expect(button).toBeTruthy();
      return button!;
    });
    fireEvent.click(verifyButton);

    const bindButton = await waitFor(() => {
      const button = document.querySelector<HTMLButtonElement>(
        '[data-airdrop-action="bind-solana"]',
      );
      expect(button).toBeTruthy();
      expect(button!.disabled).toBe(false);
      return button!;
    });
    fireEvent.click(bindButton);

    await waitFor(() => expect(bindingPosts.count).toBe(1));
    await waitFor(() =>
      expect(
        document.querySelector('[data-airdrop-action="verify-phantom-binding"]') ??
          document.querySelector('[data-airdrop-binding]'),
      ).toBeTruthy(),
    );
    await act(async () => {
      await Promise.resolve();
    });

    // The post-bind refresh is still pending: the render must stay on the bound view and not
    // re-expose the verify-phantom-binding button.
    const binding = document.querySelector('[data-airdrop-binding]');
    expect(binding?.getAttribute('data-airdrop-state')).toBe('bound');
    expect(document.querySelector('[data-airdrop-action="verify-phantom-binding"]')).toBeNull();

    await act(async () => {
      refreshGate.resolve(json(solanaAccountFixture()));
      await Promise.resolve();
    });
  });
});
