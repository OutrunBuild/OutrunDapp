// Shared live-scan harness for the p11 portfolio regressions. Drives the real scanVerseChain
// through ParticipationsZone with a fake per-chain multicall client and a per-chain Chainlink
// feed price, so the rendered participation rows reflect the production pricing/valuation
// code path.
import { render } from '@testing-library/react';
import { createElement } from 'react';

import {
  ParticipationsZone,
  type ParticipationCandidate,
} from '@/components/portfolio/participations-zone';

export const EOA = '0x' + '11'.repeat(20);
export const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';
export const REFERENCE_BASE = 10n ** 18n;

export const ADDR = {
  MemeverseLauncher: '0x' + 'a1'.repeat(20),
  POLend: '0x' + 'a2'.repeat(20),
  POLSplitter: '0x' + 'a3'.repeat(20),
  MemeverseSwapRouter: '0x' + 'a4'.repeat(20),
} as const;

export type Quote = [bigint, bigint];

export type VerseSpec = {
  id: string;
  symbol?: string;
  raiseAsset?: string | null;
  uAsset: string;
  memecoin: string;
  pol: string;
  pt: string;
  yt: string;
  userFund: bigint;
  totalNormalFunds: bigint;
  totalNormalClaimableYT?: bigint;
  ytClaimed?: boolean;
  auxLp?: [bigint, bigint, bigint] | null;
  totalLeveragedDebt?: bigint;
  totalLeveragedInterest?: bigint;
  interestPaid?: bigint;
  feeStates?: [bigint, bigint];
  feeClaims?: [bigint, bigint];
  holdings?: { pol?: bigint; pt?: bigint; yt?: bigint };
  memecoinBalance?: bigint;
  /** Default price-ratio quotes per USDC-equivalent unit; [baseOut, quoteOut]. */
  pricePol?: Quote;
  pricePt?: Quote;
  priceMain?: Quote;
  /** Explicit quote results keyed `${tokenA.toLowerCase()}:${tokenB.toLowerCase()}:${amount}`. */
  quotes?: Record<string, Quote | 'fail'>;
  ownLpTokens?: Partial<Record<0 | 1 | 2, string>>;
  ownLpBalances?: Partial<Record<0 | 1 | 2, bigint>>;
};

export type ChainSpec = {
  chainId: number;
  /** Chainlink native/USD feed answer for this chain (e.g. 2000 → $2000/ETH). */
  ethUsd: number;
  verses: VerseSpec[];
};

type TokenRef =
  | { spec: VerseSpec; kind: 'pt' | 'yt' | 'pol' | 'memecoin' }
  | { spec: VerseSpec; kind: 'lp'; pool: number };

export type ChainWorld = {
  chainId: number;
  addresses: Record<string, string>;
  client: {
    multicall: (args: {
      contracts: Array<{ address: string; functionName: string; args?: readonly unknown[] }>;
      allowFailure?: boolean;
    }) => Promise<Array<{ status: string; result?: unknown }>>;
    readContract: (args: {
      address: string;
      functionName: string;
      args?: readonly unknown[];
    }) => Promise<unknown>;
    getLogs: (args: unknown) => Promise<unknown[]>;
  };
};

export type World = {
  chainIds: number[];
  readers: Map<number, ChainWorld>;
};

const pairKey = (a: string, b: string, amount: bigint) =>
  `${a.toLowerCase()}:${b.toLowerCase()}:${amount}`;

function makeChain(spec: ChainSpec): ChainWorld {
  const everySpec = spec.verses;
  const byId = new Map(everySpec.map((s) => [s.id, s]));
  const tokenRef = new Map<string, TokenRef>();
  for (const s of everySpec) {
    tokenRef.set(s.pt.toLowerCase(), { spec: s, kind: 'pt' });
    tokenRef.set(s.yt.toLowerCase(), { spec: s, kind: 'yt' });
    tokenRef.set(s.pol.toLowerCase(), { spec: s, kind: 'pol' });
    tokenRef.set(s.memecoin.toLowerCase(), { spec: s, kind: 'memecoin' });
    for (const [pool, addr] of Object.entries(s.ownLpTokens ?? {})) {
      if (addr) tokenRef.set(addr.toLowerCase(), { spec: s, kind: 'lp', pool: Number(pool) });
    }
  }
  const fail = { status: 'failure' as const };
  const ok = (result: unknown) => ({ status: 'success' as const, result });
  const quoteFor = (s: VerseSpec, a: string, b: string, amount: bigint): unknown => {
    const key = pairKey(a, b, amount);
    const explicit = s.quotes?.[key];
    if (explicit === 'fail') return null;
    if (explicit) return explicit;
    const al = a.toLowerCase();
    const bl = b.toLowerCase();
    if (
      al === s.memecoin.toLowerCase() &&
      bl === s.uAsset.toLowerCase() &&
      amount === REFERENCE_BASE
    )
      return s.priceMain ?? [REFERENCE_BASE, 0n];
    if (al === s.pol.toLowerCase() && bl === s.uAsset.toLowerCase() && amount === REFERENCE_BASE)
      return s.pricePol ?? [REFERENCE_BASE, REFERENCE_BASE];
    if (al === s.pt.toLowerCase() && bl === s.uAsset.toLowerCase() && amount === REFERENCE_BASE)
      return s.pricePt ?? [REFERENCE_BASE, REFERENCE_BASE];
    return null;
  };
  const findSpecByPair = (a: string, b: string): VerseSpec | undefined => {
    const al = a.toLowerCase();
    const bl = b.toLowerCase();
    return everySpec.find((s) => {
      const u = s.uAsset.toLowerCase();
      return (
        (al === s.memecoin.toLowerCase() && bl === u) ||
        (al === s.pol.toLowerCase() && bl === u) ||
        (al === s.pt.toLowerCase() && bl === u) ||
        (al === s.pt.toLowerCase() && bl === s.pol.toLowerCase())
      );
    });
  };
  const findSpecByLpPair = (
    a: string,
    b: string,
  ): { spec: VerseSpec; pool: number } | undefined => {
    const al = a.toLowerCase();
    const bl = b.toLowerCase();
    for (const s of everySpec) {
      const pairs: Array<[string, string]> = [
        [s.pol, s.uAsset],
        [s.pt, s.uAsset],
        [s.pt, s.pol],
      ];
      for (let pool = 0; pool < 3; pool += 1) {
        if (al === pairs[pool][0].toLowerCase() && bl === pairs[pool][1].toLowerCase())
          return { spec: s, pool };
      }
    }
    return undefined;
  };

  const dispatch = (c: {
    address: string;
    functionName: string;
    args?: readonly unknown[];
  }): unknown => {
    const args = (c.args ?? []) as unknown[];
    const id = args[0] != null ? String(args[0]) : '';
    const s = byId.get(id);
    switch (c.functionName) {
      case 'userGenesisData':
        return s ? [s.userFund, false, false] : null;
      case 'userPreorderData':
        return [0n, 0n, false];
      case 'getUserLeveragedDebt':
        return 0n;
      case 'getUAssetByVerseId':
        return s?.uAsset ?? null;
      case 'decimals':
        return 18;
      case 'getMemeverseByVerseId': {
        if (!s) return null;
        return [
          'Verse',
          s.symbol ?? `V${s.id}`,
          'uri',
          'desc',
          s.uAsset,
          2,
          false,
          s.memecoin,
          s.pol,
          ZERO_ADDRESS,
          ZERO_ADDRESS,
          ZERO_ADDRESS,
          0n,
          0n,
          [],
        ];
      }
      case 'getPTAndYTAndPOL':
        return s ? [s.pt, s.yt, s.pol] : null;
      case 'totalNormalFunds':
        return s?.totalNormalFunds ?? null;
      case 'totalNormalClaimableYT':
        return s?.totalNormalClaimableYT ?? 0n;
      case 'normalYTClaimed':
        return s?.ytClaimed ?? false;
      case 'balanceOf': {
        const ref = tokenRef.get(c.address.toLowerCase());
        if (!ref) return null;
        const v = ref.spec;
        if (ref.kind === 'pt') return v.holdings?.pt ?? 0n;
        if (ref.kind === 'yt') return v.holdings?.yt ?? 0n;
        if (ref.kind === 'pol') return v.holdings?.pol ?? 0n;
        if (ref.kind === 'memecoin') return v.memecoinBalance ?? 0n;
        if ('pool' in ref) return v.ownLpBalances?.[ref.pool as 0 | 1 | 2] ?? 0n;
        return 0n;
      }
      case 'normalFeeStates':
        return s?.feeStates ?? [0n, 0n];
      case 'userNormalFeeClaims':
        return s?.feeClaims ?? [0n, 0n];
      case 'getLendMarket': {
        if (!s) return null;
        // field 3 = totalLeveragedInterest, 5 = totalLeveragedYT, 6 = state (2 = Locked)
        return [0n, 0n, 0n, s.totalLeveragedInterest ?? 0n, 0n, 0n, 2n];
      }
      case 'totalInterestPaid':
        return s?.interestPaid ?? 0n;
      case 'getTotalLeveragedInterest':
        return s?.totalLeveragedInterest ?? 0n;
      case 'getTotalLeveragedDebt':
        return s?.totalLeveragedDebt ?? 0n;
      case 'auxiliaryLiquidities':
        if (!s) return null;
        return s.auxLp === null ? null : (s.auxLp ?? [0n, 0n, 0n]);
      case 'lpToken': {
        const hit = findSpecByLpPair(String(args[0]), String(args[1]));
        if (!hit) return null;
        return hit.spec.ownLpTokens?.[hit.pool as 0 | 1 | 2] ?? ZERO_ADDRESS;
      }
      case 'previewClaimableFees':
        return [0n, 0n];
      case 'quoteExactAmountsForLiquidity': {
        const a = String(args[0]);
        const b = String(args[1]);
        const amount = BigInt(args[2] as bigint);
        const owner = findSpecByPair(a, b);
        if (!owner) return null;
        return quoteFor(owner, a, b, amount);
      }
      default:
        throw new Error(`unexpected multicall leg: ${c.functionName}`);
    }
  };

  const client: ChainWorld['client'] = {
    multicall: async ({ contracts }) =>
      contracts.map((c) => {
        try {
          const result = dispatch(c);
          return result == null ? fail : ok(result);
        } catch {
          return fail;
        }
      }),
    readContract: async ({ functionName }) => {
      if (functionName === 'latestRoundData') {
        const now = Math.floor(Date.now() / 1000);
        return [1n, BigInt(Math.round(spec.ethUsd * 1e8)), 0n, BigInt(now), 1n];
      }
      if (functionName === 'decimals') return 8;
      if (functionName === 'claimablePreorderMemecoin') return 0n;
      throw new Error(`unexpected readContract: ${functionName}`);
    },
    getLogs: async () => [],
  };
  return { chainId: spec.chainId, addresses: { ...ADDR }, client };
}

export function makeWorld(chains: ChainSpec[]): World {
  const readers = new Map<number, ChainWorld>();
  for (const chain of chains) readers.set(chain.chainId, makeChain(chain));
  return { chainIds: chains.map((c) => c.chainId), readers };
}

export function candidatesFor(chains: ChainSpec[]): ParticipationCandidate[] {
  const out: ParticipationCandidate[] = [];
  for (const chain of chains) {
    for (const v of chain.verses) {
      out.push({
        id: v.id,
        symbol: v.symbol ?? `V${v.id}`,
        name: `Verse ${v.id}`,
        stage: 'locked',
        raiseAsset: v.raiseAsset === undefined ? 'UUSD' : v.raiseAsset,
        endsAt: null,
        unlockAt: null,
        unlockedAt: null,
        execChain: chain.chainId,
      });
    }
  }
  return out;
}

/** Render the live zone and wait until the scan has produced rows. */
export async function renderLiveZone(chains: ChainSpec[]) {
  const view = render(
    createElement(ParticipationsZone, {
      locale: 'en',
      rows: [],
      candidates: candidatesFor(chains),
    }),
  );
  const { waitFor } = await import('@testing-library/react');
  await waitFor(() => {
    if (view.container.querySelector('.pf-participation-row') == null)
      throw new Error('scan not landed');
  });
  const rowBySymbol = (symbol: string): HTMLElement => {
    const rows = [...view.container.querySelectorAll<HTMLElement>('.pf-participation-row')];
    const found = rows.find((row) => row.textContent?.includes(symbol));
    if (!found)
      throw new Error(
        `row not found for ${symbol}; rows=${rows.map((r) => r.textContent).join(' || ')}`,
      );
    return found;
  };
  return { view, rowBySymbol };
}

/** Row-level USD total text (or `--`) for the row containing `symbol`. */
export function rowTotalText(view: { container: HTMLElement }, symbol: string): string {
  const rows = [...view.container.querySelectorAll<HTMLElement>('.pf-participation-row')];
  const row = rows.find((r) => r.textContent?.includes(symbol));
  if (!row) throw new Error(`row not found for ${symbol}`);
  const total = row.querySelector('.pf-participation-row__total');
  return (total?.textContent ?? '').trim();
}
