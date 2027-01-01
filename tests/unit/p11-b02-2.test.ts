// b02-2: the contract's collectAndDistributeFees merges launcher.pendingAuxiliaryGovFeeStates
// (auxiliary LP fees claimed at unlock, MemeverseSettlementImpl._mergePendingAuxiliaryGovFees)
// and quoteDistributionLzFee includes it (MemeverseFeePreviewReader._previewGovFeeWithPending).
// readPendingProtocolFees never read that getter: at unlocked stage the aux gov amount was
// derived only from current pools' previewClaimableFees, so the sweep preview and destinations
// understated the fees redeemAndDistributeFees will actually distribute.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getAddress } from 'viem';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const deployment = JSON.parse(
  readFileSync(join(repo, 'deployments/testnet/11155111.json'), 'utf8'),
);

process.env.ALCHEMY_KEY_ETHEREUM_SEPOLIA ??= 'test-key';
process.env.INFURA_KEY_ETHEREUM_SEPOLIA ??= 'test-key';
process.env.SUBGRAPH_ENDPOINT_ETHEREUM_SEPOLIA ??= 'http://subgraph.test';

const MEMECOIN = getAddress('0x0a0aa00000000000000000000000000000000001');
const POL = getAddress('0x0a0aa00000000000000000000000000000000002');
const PT = getAddress('0x0a0aa00000000000000000000000000000000003');
const UUSD = deployment.contracts['UAsset.UUSD'];
const E = 10n ** 18n;
const ok = <T>(data: T) => ({ status: 'ok' as const, data });
const unavailable = { status: 'unavailable' as const, reason: 'rpc-error', detail: 'test' };

function view(verseId: bigint) {
  return {
    chainId: 11155111,
    verseId,
    name: 'Osmosis Kitty',
    symbol: 'OSMK',
    stage: 'unlocked' as const,
    flashGenesis: false,
    uAsset: UUSD,
    memecoin: MEMECOIN,
    pol: POL,
    yieldVault: null,
    governor: null,
    incentivizer: null,
    endTime: 1800000000n,
    unlockTime: 1800000000n,
    omnichainIds: [11155111n],
    communities: [],
    registeredAt: 1790000000n,
    raised: { genesis: 0n, leveraged: 0n, preorder: 0n },
    participantCount: 0,
  };
}

const graphMock = vi.hoisted(() => ({
  getVerseDetail: vi.fn(),
  getVersePoolPrices: vi.fn(),
  getGovernanceStatus: vi.fn(),
  getVerseLockedAt: vi.fn(),
  getVaultAccrualBefore: vi.fn(),
  getVaultAprStates: vi.fn(),
  getPoolLpFeesSince: vi.fn().mockResolvedValue({ status: 'ok', data: new Map() }),
}));
vi.mock('@/lib/data/graph/graph-repository', () => ({
  getGraphRepository: () => graphMock,
}));

const rpcMock = vi.hoisted(() => ({
  getVerseFinancials: vi.fn(),
  getVerseRuntime: vi.fn(),
  getVerseStage: vi.fn(),
  getVerseLockedAt: vi.fn(),
  getVersePtAddress: vi.fn(),
  getTokenBalances: vi.fn(),
  getTokenStats: vi.fn(),
  getTokenTotalSupply: vi.fn(),
  getPoolLpSupply: vi.fn(),
  getPoolReserveAmounts: vi.fn(),
  getSwapQuote: vi.fn(),
  getVerseSplitInfo: vi.fn(),
  getPreviewRedeemYtUAsset: vi.fn(),
  getVaultState: vi.fn(),
  getGovernanceSnapshot: vi.fn(),
}));
vi.mock('@/lib/data/repository', () => ({
  getOnchainRepository: () => rpcMock,
}));

const publicClientMock = vi.hoisted(() => {
  const pending = { uAsset: 5n * 10n ** 18n, pt: 0n };
  const state = { failPending: false, ptAsUAsset: 2n * 10n ** 18n };
  const calls: Array<Record<string, unknown>> = [];
  return {
    pending,
    state,
    calls,
    getPublicClient: vi.fn(() => ({
      multicall: vi.fn(async (req: { contracts: Array<Record<string, unknown>> }) =>
        req.contracts.map(() => [0n, 0n]),
      ),
      readContract: vi.fn(async (args: { functionName: string }) => {
        calls.push(args);
        if (args.functionName === 'pendingAuxiliaryGovFeeStates') {
          if (state.failPending) throw new Error('pending read failed');
          return [pending.uAsset, pending.pt];
        }
        if (args.functionName === 'previewPTToUAsset') {
          return state.ptAsUAsset;
        }
        return 0n;
      }),
      getStorageAt: vi.fn(async () => '0x' + '0'.repeat(64)),
    })),
  };
});
vi.mock('@/lib/web3/public-client', () => ({
  getPublicClient: publicClientMock.getPublicClient,
}));

function wireVerse(verseId: bigint) {
  graphMock.getVerseDetail.mockImplementation((chainId: number, id: bigint) =>
    Promise.resolve(chainId === 11155111 && id === verseId ? ok(view(verseId)) : ok(null)),
  );
  rpcMock.getVerseFinancials.mockResolvedValue(unavailable);
  rpcMock.getVerseRuntime.mockResolvedValue(unavailable);
  rpcMock.getVerseStage.mockResolvedValue(unavailable);
  rpcMock.getVersePtAddress.mockResolvedValue(ok(PT));
  rpcMock.getTokenBalances.mockResolvedValue(
    ok(
      [MEMECOIN, POL, PT, UUSD].map((address) => ({
        address,
        symbol: address === UUSD ? 'UUSD' : 'X',
        decimals: 18,
        balance: 0n,
      })),
    ),
  );
}

beforeEach(() => {
  for (const fn of Object.values(graphMock)) fn.mockReset();
  for (const fn of Object.values(rpcMock)) fn.mockReset();
  graphMock.getPoolLpFeesSince.mockResolvedValue(ok(new Map()));
  graphMock.getVersePoolPrices.mockResolvedValue(ok(new Map()));
  rpcMock.getTokenStats.mockResolvedValue(ok(new Map()));
  publicClientMock.calls.length = 0;
  publicClientMock.pending.uAsset = 5n * E;
  publicClientMock.pending.pt = 0n;
  publicClientMock.state.failPending = false;
  publicClientMock.state.ptAsUAsset = 2n * E;
});

describe('p11 b02-2: pending auxiliary gov fees in the fee-sweep preview', () => {
  it('includes launcher.pendingAuxiliaryGovFeeStates in the sweep destinations', async () => {
    wireVerse(9701n);
    const adapter = await import('../../lib/data/onchain-source');
    const fees = await adapter.getPendingProtocolFees('9701');
    expect(fees).not.toBeNull();

    // Contract truth: redeemAndDistributeFees merges the 5 UUSD pending auxiliary gov fee into
    // the fee set (pendingUAssetFee → auxiliaryGovUAssetFee) and distributes it to the
    // treasury dispatcher. All current pool previews are zero, so the whole 5 UUSD is pending.
    expect(fees!.destinations.treasuryUAsset).toBeCloseTo(5, 12);
    expect(fees!.uAsset).toBeCloseTo(5, 12);
    expect(
      publicClientMock.calls.some((call) => call.functionName === 'pendingAuxiliaryGovFeeStates'),
    ).toBe(true);
  });

  it('converts the pending PT gov fee together with current aux PT via previewPTToUAsset', async () => {
    wireVerse(9702n);
    publicClientMock.pending.uAsset = 0n;
    publicClientMock.pending.pt = 3n * E;
    publicClientMock.state.ptAsUAsset = 2n * E;
    const adapter = await import('../../lib/data/onchain-source');
    const fees = await adapter.getPendingProtocolFees('9702');
    expect(fees).not.toBeNull();
    expect(fees!.pt).toBeCloseTo(3, 12);
    expect(fees!.destinations.treasuryUAsset).toBeCloseTo(2, 12);
    expect(fees!.destinations.treasuryPt).toBeNull();
    expect(fees!.destinations.splitUnknown).toBe(false);
    const previewCall = publicClientMock.calls.find(
      (call) => call.functionName === 'previewPTToUAsset',
    );
    expect(previewCall?.args).toEqual([9702n, 3n * E]);
  });

  it('fails closed when the pending aux gov fee read fails (no fabricated zero)', async () => {
    wireVerse(9703n);
    publicClientMock.state.failPending = true;
    const adapter = await import('../../lib/data/onchain-source');
    const fees = await adapter.getPendingProtocolFees('9703');
    expect(fees).not.toBeNull();
    expect(fees!.uAsset).toBeNull();
    expect(fees!.pt).toBeNull();
    expect(fees!.destinations.treasuryUAsset).toBeNull();
    expect(fees!.destinations.participantsUAsset).toBeNull();
    expect(fees!.destinations.splitUnknown).toBe(true);
  });
});
