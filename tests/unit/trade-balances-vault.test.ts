// The balance probe's vault branch: it builds the vault state from shares/claimable/delay/
// decimals/rate without reading the standing delegate — the write path uses the Delegate-to
// selector instead. The old `delegates` multicall was removed; this test pins that the probe
// never issues it and still returns the vault state.
import { describe, expect, it, vi } from 'vitest';
import type { Hex } from 'viem';

const ZERO = '0x0000000000000000000000000000000000000000' as const;
const VAULT = '0x6666666666666666666666666666666666666666' as const;
const MEMECOIN = '0x1111111111111111111111111111111111111111' as const;
const UASSET = '0x2222222222222222222222222222222222222222' as const;
const POL = '0x3333333333333333333333333333333333333333' as const;
const ACCOUNT: Hex = '0x4444444444444444444444444444444444444444';
const LAUNCHER = '0x5555555555555555555555555555555555555555' as const;

const rpc = vi.hoisted(() => ({
  multicall: vi.fn(),
  readContract: vi.fn(),
}));

vi.mock('../../lib/web3/browser-rpc', () => ({
  getBrowserReadClient: () => ({ multicall: rpc.multicall, readContract: rpc.readContract }),
}));

vi.mock('../../lib/web3/chains', () => ({
  getClientChainConfig: () => ({
    status: 'ok',
    config: {
      viemChain: { id: 11155111, name: 'Test Chain' },
      contracts: {
        status: 'deployed',
        abiVersion: 'test',
        addresses: {
          MemeverseLauncher: LAUNCHER,
          POLSplitter: ZERO,
          MemeverseSwapRouter: ZERO,
        },
      },
    },
  }),
}));

vi.mock('../../lib/web3/execution-reads', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/web3/execution-reads')>();
  return {
    ...actual,
    readVerseAddresses: async () => ({
      uAsset: UASSET,
      memecoin: MEMECOIN,
      pol: POL,
      yieldVault: VAULT,
      governor: ZERO,
    }),
  };
});

import { sharedVerseProbe } from '../../components/verse/trade-balances';

const slot = (result: unknown) => ({ status: 'success', result }) as const;

describe('sharedVerseProbe vault branch', () => {
  it('builds the vault state without the standing-delegate read', async () => {
    const calls: Array<{ functionName: string }> = [];
    rpc.multicall.mockImplementation(
      async ({ contracts }: { contracts: Array<{ functionName: string }> }) => {
        calls.push(...contracts);
        return contracts.map((call) => {
          switch (call.functionName) {
            case 'getPTAndYT':
              return slot([ZERO, ZERO]);
            case 'reserveToken':
              return slot(ZERO);
            case 'lpToken':
              return slot(ZERO);
            case 'claimableRedeemRequest':
              return slot(0n);
            case 'REDEEM_DELAY':
              return slot(0n);
            case 'redeemRequestQueues':
              return slot([0n, 0n, 0n]);
            case 'convertToAssets':
              return slot(10n ** 18n);
            case 'decimals':
              return slot(18);
            case 'balanceOf':
            case 'totalSupply':
              return slot(10n ** 18n);
            default:
              throw new Error(`unexpected multicall read: ${call.functionName}`);
          }
        });
      },
    );

    const balances = await sharedVerseProbe({
      execChain: 11155111,
      account: ACCOUNT,
      verseId: '42',
    });
    expect(balances.vault).toEqual({
      shares: 1,
      assetsPerShare: 1,
      claimableTotal: 0,
      pending: [],
    });
    expect(calls.some((call) => call.functionName === 'delegates')).toBe(false);
  });
});
