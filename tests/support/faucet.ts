// Shared Faucet fixtures and the usePsmSwap mock shape used by the faucet write-dialog suites.
import { vi } from 'vitest';

import type { Faucet } from '@/lib/data/site-data';

const EOA = '0x00000000000000000000000000000000000000cc';

export function faucetFixture(overrides: Partial<Faucet> = {}): Faucet {
  return {
    chainId: 11155111,
    chainName: 'Ethereum Sepolia',
    tokens: [
      { symbol: 'USDC', name: 'Mock USDC', dailyLimit: 1_000_000, cooldownRemainingMs: null },
      { symbol: 'sUSDS', name: 'Mock sUSDS', dailyLimit: 1_000_000, cooldownRemainingMs: null },
      { symbol: 'aUSDC', name: 'Mock aUSDC', dailyLimit: 1_000_000, cooldownRemainingMs: null },
    ],
    swap: {
      uAssetSymbol: 'UUSD',
      reserveSymbol: 'USDC',
      feeIn: 0.001,
      feeOut: 0.001,
      feeInWad: '1000000000000000',
      feeOutWad: '1000000000000000',
      headroom: 999,
      myUAsset: 50,
      myReserve: 120,
    },
    ...overrides,
  };
}

export type PsmCenter = {
  source: string;
  connected: boolean;
  address: string | null;
  chainId: number | null;
  chainSupported: boolean;
  connectAction?: () => undefined;
};

export type PsmSwapMockOptions = {
  center?: PsmCenter;
  connected?: boolean;
  tx: unknown;
  executionReady?: boolean;
  start?: () => unknown;
};

export function psmSwapMock(options: PsmSwapMockOptions) {
  const {
    center = {
      source: 'real',
      connected: true,
      address: EOA,
      chainId: 11155111,
      chainSupported: true,
    },
    connected = true,
    tx,
    executionReady = true,
    start = vi.fn(),
  } = options;
  return {
    center,
    connected,
    toggle: () => undefined,
    tx,
    executionReady,
    start,
    resolving: false,
    resolveFailed: false,
    walletUnsupported: false,
    executionFailed: false,
    confirm: {
      open: false,
      preparing: false,
      pendingSpec: null,
      running: false,
      invalid: false,
      gasEditing: false,
      gasQuote: {
        ready: false,
        settled: false,
        wallet: null,
        invalid: false,
        rowValue: '—',
        rowUsd: null,
      },
      enterGas: () => undefined,
      leaveGas: () => undefined,
      request: async () => undefined,
      execute: async () => undefined,
      reset: () => undefined,
    },
  };
}
