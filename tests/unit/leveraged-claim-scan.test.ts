// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Hex } from 'viem';

import {
  MAX_LEVERAGED_CLAIM_MEMO_ENTRIES,
  hasMemoizedLeveragedYtClaim,
  rememberLeveragedYtClaimed,
  resetLeveragedClaimMemoForTests,
  scanLeveragedYtClaims,
} from '../../components/portfolio/leveraged-claim-scan';
import {
  ParticipationsZone,
  type ParticipationCandidate,
} from '../../components/portfolio/participations-zone';
import { getCopy } from '../../components/global/copy';

const ACCOUNT = '0xAbCdEf0123456789aBcDeF0123456789AbCdEf01' as Hex;
const OTHER_ACCOUNT = '0x0000000000000000000000000000000000000099' as Hex;
const POLEND = '0x00000000000000000000000000000000000000a2' as Hex;
const LAUNCHER = '0x00000000000000000000000000000000000000a1' as Hex;
const SPLITTER = '0x00000000000000000000000000000000000000a3' as Hex;
const ROUTER = '0x00000000000000000000000000000000000000a4' as Hex;
const UASSET = '0x00000000000000000000000000000000000000c1' as Hex;
const MEME = '0x00000000000000000000000000000000000000c2' as Hex;
const POL = '0x00000000000000000000000000000000000000c3' as Hex;
const PT = '0x00000000000000000000000000000000000000c4' as Hex;
const YT = '0x00000000000000000000000000000000000000c5' as Hex;
const CHAIN = 11155111;

type RecordedLogQuery = {
  fromBlock: bigint | string;
  toBlock: bigint | string;
};

type ZoneScenario = {
  interestPaid: bigint;
  totalLeveragedYT: bigint;
  totalLeveragedInterest: bigint;
  latestBlock: bigint;
  maxRange?: bigint;
  claimedInRange?: (fromBlock: bigint, toBlock: bigint) => Array<{ args: { verseId: bigint } }>;
};

const H = vi.hoisted(() => ({
  scenario: null as ZoneScenario | null,
  scans: 0,
  blockNumberCalls: 0,
  logQueries: [] as Array<{ fromBlock: bigint | string; toBlock: bigint | string }>,
}));

vi.mock('../../components/global/use-account-center', () => ({
  useAccountCenter: () => ({ source: 'real', connected: true, address: ACCOUNT }),
}));
vi.mock('../../lib/web3/browser-rpc', () => ({ browserReadChainIds: () => [CHAIN] }));
vi.mock('../../components/global/wallet-provider-reader', () => ({
  browserReaderFor: () => ({
    addresses: {
      MemeverseLauncher: LAUNCHER,
      POLend: POLEND,
      POLSplitter: SPLITTER,
      MemeverseSwapRouter: ROUTER,
    },
    client: {
      async multicall({
        contracts,
      }: {
        contracts: Array<{ address: string; functionName: string }>;
      }) {
        const s = H.scenario as ZoneScenario;
        if (contracts.some((c) => c.functionName === 'userGenesisData')) H.scans += 1;
        return contracts.map((c) => {
          const ok = (result: unknown) => ({ status: 'success', result });
          const fail = () => ({ status: 'failure' });
          switch (c.functionName) {
            case 'userGenesisData':
              return ok([100n * 10n ** 18n, false, false]);
            case 'userPreorderData':
              return ok([0n, 0n, false]);
            case 'getUserLeveragedDebt':
              return ok(s.interestPaid > 0n ? 50n * 10n ** 18n : 0n);
            case 'getUAssetByVerseId':
              return ok(UASSET);
            case 'decimals':
              return ok(18);
            case 'getMemeverseByVerseId':
              return ok([
                'Verse',
                'LEV',
                'uri',
                'desc',
                UASSET,
                2,
                false,
                MEME,
                POL,
                LAUNCHER,
                LAUNCHER,
                0n,
                0n,
                [],
              ]);
            case 'getPTAndYTAndPOL':
              return ok([PT, YT, POL]);
            case 'totalNormalFunds':
              return ok(200n * 10n ** 18n);
            case 'totalNormalClaimableYT':
              return ok(0n);
            case 'normalYTClaimed':
              return ok(true);
            case 'balanceOf':
              return ok(10n * 10n ** 18n);
            case 'normalFeeStates':
            case 'userNormalFeeClaims':
            case 'previewClaimableFees':
              return ok([0n, 0n]);
            case 'getLendMarket':
              return ok([0n, 0n, 0n, s.totalLeveragedInterest, 0n, s.totalLeveragedYT, 2n]);
            case 'totalInterestPaid':
              return ok(s.interestPaid);
            case 'getTotalLeveragedInterest':
              return ok(s.totalLeveragedInterest);
            case 'getTotalLeveragedDebt':
              return ok(s.interestPaid > 0n ? 100n * 10n ** 18n : 0n);
            case 'auxiliaryLiquidities':
              return ok([0n, 0n, 0n]);
            case 'quoteExactAmountsForLiquidity':
              return ok([10n ** 18n, 10n ** 18n]);
            default:
              return fail();
          }
        });
      },
      async getBlockNumber() {
        H.blockNumberCalls += 1;
        return (H.scenario as ZoneScenario).latestBlock;
      },
      async getLogs(args: RecordedLogQuery) {
        const s = H.scenario as ZoneScenario;
        H.logQueries.push({ fromBlock: args.fromBlock, toBlock: args.toBlock });
        if (typeof args.fromBlock !== 'bigint' || typeof args.toBlock !== 'bigint') {
          throw new Error('eth_getLogs range exceeds max block range');
        }
        const span = args.toBlock - args.fromBlock + 1n;
        if (s.maxRange != null && span > s.maxRange) {
          throw new Error(`query exceeds max block range of ${s.maxRange} blocks`);
        }
        return s.claimedInRange ? s.claimedInRange(args.fromBlock, args.toBlock) : [];
      },
      async readContract() {
        return 0n;
      },
    },
  }),
}));
vi.mock('../../components/portfolio/participation-claim-dialog', () => ({
  ParticipationClaimDialog: ({
    onSuccess,
    onDismiss,
  }: {
    onSuccess: () => void;
    onDismiss: () => void;
  }) =>
    createElement(
      'div',
      { role: 'dialog' },
      createElement(
        'button',
        {
          type: 'button',
          onClick: () => {
            onSuccess();
            onDismiss();
          },
        },
        'confirm-leveraged-claim',
      ),
    ),
}));

const makeCandidate = (id = '42'): ParticipationCandidate => ({
  id,
  symbol: 'LEV',
  name: 'LeveragedVerse',
  stage: 'locked',
  raiseAsset: 'UUSD',
  endsAt: null,
  unlockAt: null,
  unlockedAt: null,
  execChain: CHAIN,
});

afterEach(() => {
  cleanup();
  resetLeveragedClaimMemoForTests();
  H.scenario = null;
  H.scans = 0;
  H.blockNumberCalls = 0;
  H.logQueries = [];
});

describe('scanLeveragedYtClaims', () => {
  it('makes zero RPC calls when no candidate verses require scanning', async () => {
    let blockCalls = 0;
    let logCalls = 0;
    const result = await scanLeveragedYtClaims({
      chainId: CHAIN,
      account: ACCOUNT,
      polend: POLEND,
      deploymentBlock: 100_000n,
      candidateVerseIds: [],
      client: {
        getBlockNumber: async () => {
          blockCalls += 1;
          return 250_000n;
        },
        getLogs: async () => {
          logCalls += 1;
          return [];
        },
      },
    });
    expect(result.scanOk).toBe(true);
    expect(result.claimed.size).toBe(0);
    expect(blockCalls).toBe(0);
    expect(logCalls).toBe(0);
  });

  it('walks bounded newest-first chunks covering the full range with no gaps or overlaps', async () => {
    const queries: Array<{ fromBlock: bigint; toBlock: bigint }> = [];
    let blockCalls = 0;
    const result = await scanLeveragedYtClaims({
      chainId: CHAIN,
      account: ACCOUNT,
      polend: POLEND,
      deploymentBlock: 100_000n,
      candidateVerseIds: ['7'],
      chunkSize: 40_000n,
      client: {
        getBlockNumber: async () => {
          blockCalls += 1;
          return 249_999n;
        },
        getLogs: async (args: never) => {
          const q = args as unknown as { fromBlock: bigint; toBlock: bigint };
          queries.push({ fromBlock: q.fromBlock, toBlock: q.toBlock });
          return [];
        },
      },
    });
    expect(result.scanOk).toBe(true);
    expect(result.claimed.size).toBe(0);
    expect(blockCalls).toBe(1);
    expect(queries).toEqual([
      { fromBlock: 210_000n, toBlock: 249_999n },
      { fromBlock: 170_000n, toBlock: 209_999n },
      { fromBlock: 130_000n, toBlock: 169_999n },
      { fromBlock: 100_000n, toBlock: 129_999n },
    ]);
    for (const q of queries) {
      expect(q.toBlock - q.fromBlock + 1n).toBeLessThanOrEqual(40_000n);
    }
  });

  it('stops early as soon as all pending verseIds are found in recent chunks', async () => {
    const queries: Array<{ fromBlock: bigint; toBlock: bigint }> = [];
    const result = await scanLeveragedYtClaims({
      chainId: CHAIN,
      account: ACCOUNT,
      polend: POLEND,
      deploymentBlock: 100_000n,
      candidateVerseIds: ['11', '12'],
      chunkSize: 40_000n,
      client: {
        getBlockNumber: async () => 299_999n,
        getLogs: async (args: never) => {
          const q = args as unknown as { fromBlock: bigint; toBlock: bigint };
          queries.push({ fromBlock: q.fromBlock, toBlock: q.toBlock });
          if (q.fromBlock <= 280_000n && q.toBlock >= 280_000n) {
            return [{ args: { verseId: 11n } }];
          }
          if (q.fromBlock <= 230_000n && q.toBlock >= 230_000n) {
            return [{ args: { verseId: 12n } }];
          }
          return [];
        },
      },
    });
    expect(result.scanOk).toBe(true);
    expect([...result.claimed].sort()).toEqual(['11', '12']);
    // 5 full chunks would cover 200k blocks; early stop halts after chunk 2.
    expect(queries).toHaveLength(2);
  });

  it('memoizes confirmed claims case-insensitively per (chain, account, verse) with bounded LRU', async () => {
    let logCalls = 0;
    const client = {
      getBlockNumber: async () => 120_000n,
      getLogs: async () => {
        logCalls += 1;
        return [{ args: { verseId: 55n } }];
      },
    };

    const first = await scanLeveragedYtClaims({
      chainId: CHAIN,
      account: ACCOUNT,
      polend: POLEND,
      deploymentBlock: 100_000n,
      candidateVerseIds: ['55'],
      client,
    });
    expect(first.scanOk).toBe(true);
    expect(first.claimed.has('55')).toBe(true);
    expect(logCalls).toBe(1);

    // Repeated scan with different address casing hits memo with zero RPC calls.
    const second = await scanLeveragedYtClaims({
      chainId: CHAIN,
      account: ACCOUNT.toLowerCase() as Hex,
      polend: POLEND,
      deploymentBlock: 100_000n,
      candidateVerseIds: ['55'],
      client,
    });
    expect(second.scanOk).toBe(true);
    expect(second.claimed.has('55')).toBe(true);
    expect(logCalls).toBe(1);

    // Distinct account or distinct chain does not share the memo entry.
    expect(hasMemoizedLeveragedYtClaim(CHAIN, OTHER_ACCOUNT, '55')).toBe(false);
    expect(hasMemoizedLeveragedYtClaim(84532, ACCOUNT, '55')).toBe(false);

    // Bounded LRU evicts oldest entries past capacity.
    resetLeveragedClaimMemoForTests();
    for (let index = 0; index < MAX_LEVERAGED_CLAIM_MEMO_ENTRIES + 5; index += 1) {
      rememberLeveragedYtClaimed(CHAIN, ACCOUNT, String(index));
    }
    expect(hasMemoizedLeveragedYtClaim(CHAIN, ACCOUNT, '0')).toBe(false);
    expect(hasMemoizedLeveragedYtClaim(CHAIN, ACCOUNT, '4')).toBe(false);
    expect(hasMemoizedLeveragedYtClaim(CHAIN, ACCOUNT, '5')).toBe(true);
    expect(
      hasMemoizedLeveragedYtClaim(CHAIN, ACCOUNT, String(MAX_LEVERAGED_CLAIM_MEMO_ENTRIES + 4)),
    ).toBe(true);
  });

  it('halves chunk size on provider range-limit errors and succeeds cleanly', async () => {
    const succeededSpans: bigint[] = [];
    let attempts = 0;
    const result = await scanLeveragedYtClaims({
      chainId: CHAIN,
      account: ACCOUNT,
      polend: POLEND,
      deploymentBlock: 100_000n,
      candidateVerseIds: ['88'],
      chunkSize: 40_000n,
      client: {
        getBlockNumber: async () => 124_999n,
        getLogs: async (args: never) => {
          attempts += 1;
          const q = args as unknown as { fromBlock: bigint; toBlock: bigint };
          const span = q.toBlock - q.fromBlock + 1n;
          if (span > 10_000n) {
            throw new Error('eth_getLogs exceeds max block range: 10000');
          }
          succeededSpans.push(span);
          return q.fromBlock <= 105_000n && q.toBlock >= 105_000n
            ? [{ args: { verseId: 88n } }]
            : [];
        },
      },
    });
    expect(result.scanOk).toBe(true);
    expect(result.claimed.has('88')).toBe(true);
    expect(succeededSpans.every((span) => span <= 10_000n)).toBe(true);
    // 25,000-block window rejects 25k -> halves to 12.5k (reject) -> halves to 6,250 -> scans to 105,000.
    expect(attempts).toBeGreaterThan(succeededSpans.length);
  });

  it('fails closed on non-range errors or chunk-cap exhaustion while keeping confirmed claims', async () => {
    const nonRange = await scanLeveragedYtClaims({
      chainId: CHAIN,
      account: ACCOUNT,
      polend: POLEND,
      deploymentBlock: 100_000n,
      candidateVerseIds: ['1', '2'],
      chunkSize: 40_000n,
      client: {
        getBlockNumber: async () => 199_999n,
        getLogs: async (args: never) => {
          const q = args as unknown as { fromBlock: bigint; toBlock: bigint };
          if (q.toBlock === 199_999n) return [{ args: { verseId: 1n } }];
          throw new Error('connection refused');
        },
      },
    });
    expect(nonRange.scanOk).toBe(false);
    expect(nonRange.claimed.has('1')).toBe(true);
    expect(nonRange.claimed.has('2')).toBe(false);

    const capped = await scanLeveragedYtClaims({
      chainId: CHAIN,
      account: ACCOUNT,
      polend: POLEND,
      deploymentBlock: 0n,
      candidateVerseIds: ['2'],
      chunkSize: 10_000n,
      maxChunks: 2,
      client: {
        getBlockNumber: async () => 100_000n,
        getLogs: async () => [],
      },
    });
    expect(capped.scanOk).toBe(false);
  });
});

describe('ParticipationsZone ClaimLeveragedYT scan gating, chunking, and memoization', () => {
  it('skips getLogs entirely (1 -> 0 calls) when every locked scope has interestPaid === 0n', async () => {
    H.scenario = {
      interestPaid: 0n,
      totalLeveragedYT: 100n * 10n ** 18n,
      totalLeveragedInterest: 50n * 10n ** 18n,
      latestBlock: 12_600_000n,
    };
    const view = render(
      createElement(ParticipationsZone, {
        locale: 'en',
        candidates: [makeCandidate('42')],
        rows: [],
      }),
    );
    await waitFor(() => {
      expect(view.container.querySelector('.pf-participation-row')).not.toBeNull();
    });
    expect(H.blockNumberCalls).toBe(0);
    expect(H.logQueries).toHaveLength(0);
  });

  it('chunks wide ranges under a 10k provider cap and surfaces unclaimed leveraged YT', async () => {
    // Sepolia deploymentBlock = 12_434_790; span = 50_000 blocks > 10k cap.
    H.scenario = {
      interestPaid: 25n * 10n ** 18n,
      totalLeveragedYT: 100n * 10n ** 18n,
      totalLeveragedInterest: 100n * 10n ** 18n,
      latestBlock: 12_484_789n,
      maxRange: 10_000n,
    };
    const copy = getCopy('en').portfolio.participations;
    const view = render(
      createElement(ParticipationsZone, {
        locale: 'en',
        candidates: [makeCandidate('43')],
        rows: [],
      }),
    );
    const expand = await screen.findByRole('button', { name: copy.expandEntitlements });
    fireEvent.click(expand);
    expect(view.container.textContent).toContain('25');
    expect(screen.getByRole('button', { name: `${copy.filterClaimable} (1)` })).toBeTruthy();
    expect(H.blockNumberCalls).toBe(1);
    expect(H.logQueries.length).toBeGreaterThan(1);
    expect(H.logQueries.every((q) => typeof q.toBlock === 'bigint')).toBe(true);
  });

  it('memoizes confirmed ClaimLeveragedYT so repeated scans make 0 getLogs calls', async () => {
    H.scenario = {
      interestPaid: 25n * 10n ** 18n,
      totalLeveragedYT: 100n * 10n ** 18n,
      totalLeveragedInterest: 100n * 10n ** 18n,
      latestBlock: 12_634_789n,
      claimedInRange: (fromBlock, toBlock) =>
        fromBlock <= 12_630_000n && toBlock >= 12_630_000n ? [{ args: { verseId: 44n } }] : [],
    };
    const copy = getCopy('en').portfolio.participations;
    const view = render(
      createElement(ParticipationsZone, {
        locale: 'en',
        candidates: [makeCandidate('44')],
        rows: [],
      }),
    );
    await waitFor(() => {
      expect(view.container.querySelector('.pf-participation-row')).not.toBeNull();
    });
    // Claim was in the latest chunk: early stop after 1 bounded getLogs call.
    expect(H.logQueries).toHaveLength(1);
    expect(screen.queryByRole('button', { name: `${copy.filterClaimable} (1)` })).toBeNull();

    // Trigger a second full scan (remount simulates return/refocus without waiting for focus throttle).
    cleanup();
    const secondView = render(
      createElement(ParticipationsZone, {
        locale: 'en',
        candidates: [makeCandidate('44')],
        rows: [],
      }),
    );
    await waitFor(() => {
      expect(secondView.container.querySelector('.pf-participation-row')).not.toBeNull();
    });
    expect(H.scans).toBe(2);
    expect(H.logQueries).toHaveLength(1);
    expect(H.blockNumberCalls).toBe(1);
  });

  it('memoizes a leveraged-yt claim on dialog success so the post-claim re-scan issues 0 getLogs calls', async () => {
    H.scenario = {
      interestPaid: 25n * 10n ** 18n,
      totalLeveragedYT: 100n * 10n ** 18n,
      totalLeveragedInterest: 100n * 10n ** 18n,
      latestBlock: 12_454_789n,
    };
    const copy = getCopy('en').portfolio.participations;
    render(
      createElement(ParticipationsZone, {
        locale: 'en',
        candidates: [makeCandidate('45')],
        rows: [],
      }),
    );
    const expand = await screen.findByRole('button', { name: copy.expandEntitlements });
    fireEvent.click(expand);
    expect(H.logQueries).toHaveLength(1);
    fireEvent.click(await screen.findByRole('button', { name: copy.claimTile }));
    fireEvent.click(await screen.findByRole('button', { name: 'confirm-leveraged-claim' }));
    await waitFor(() => expect(H.scans).toBe(2));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
    // Post-claim re-scan reused the memoized claimed flag without issuing another getLogs.
    expect(H.logQueries).toHaveLength(1);
    expect(screen.queryByRole('button', { name: `${copy.filterClaimable} (1)` })).toBeNull();
  });
});
