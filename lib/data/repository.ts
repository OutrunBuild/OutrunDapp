// Onchain data repository (contract read layer, §9.1 direct-RPC list) -- the real-data side of the
// The site's only repository; serves testnets now and mainnets after their deployment round.
// Only returns real data sources or structured unavailable states; never falls back to prototype
// data. Raw contract returns map to domain ViewModels before anything downstream sees them
// (architecture.md §4).
//
// RPC facts come from the frozen ABI set (contracts/abi/<abiVersion>) + deployments/<env>/{chainId}.json
// addresses via lib/web3; the RpcPort seam is the interface-level mock point for unit tests
// (§11.1: mock the RPC edge, never the domain mapping rules).
import 'server-only';

import type { Abi } from 'viem';
import { getChainConfig } from '../web3/chains.server';
import { activeEnvironment, hubChainId as activeHubChainId } from '../web3/environment';
import type { OutrunChainConfig, ResolvedChain } from '../web3/chains';
import { getPublicClient } from '../web3/public-client';
import { redactRpcSecrets } from '../web3/redact';
import { createViemRpcPort } from '../web3/viem-rpc-port';
import type { LaunchFeeWindow } from './domain';
import { LruMap } from './lru-map';
import type {
  ContractCallSpec,
  MulticallSettledResult,
  ReceiptView,
  RpcPort,
} from '../web3/rpc-port';
import {
  erc20ReadAbi,
  faucetAbi,
  hookAbi,
  hookLensAbi,
  launcherAbi,
  outrunRouterAbi,
  polendAbi,
  psmAbi,
  referralRegistryAbi,
  registrationCenterAbi,
  splitterAbi,
  stakingPositionAbi,
  swapRouterAbi,
  syReadAbi,
  yieldVaultAbi,
  incentivizerAbi,
} from '../web3/abis';
import {
  normalizeReferralTier,
  referralEpochOf,
  referralSplitBps,
  type ReferralTier,
} from '../web3/referral-math';

export type DataUnavailable =
  | { reason: 'undeployed'; detail: string } // Structured undeployed (zero addresses/placeholders forbidden)
  | { reason: 'rpc-error'; detail: string }
  | { reason: 'not-configured'; detail: string };

export type DataResult<T> =
  { status: 'ok'; data: T } | ({ status: 'unavailable' } & DataUnavailable);

const unavailable = <T>(reason: DataUnavailable['reason'], detail: string): DataResult<T> => ({
  status: 'unavailable',
  reason,
  detail,
});
const ok = <T>(data: T): DataResult<T> => ({ status: 'ok', data });
const spec = (
  address: string,
  abi: Abi,
  functionName: string,
  args?: readonly unknown[],
  account?: string,
): ContractCallSpec => ({
  address,
  abi,
  functionName,
  ...(args ? { args } : {}),
  ...(account ? { account } : {}),
});

// ---------------------------------------------------------------------------
// §9.1 ViewModels (already-mapped contract reads; pages never see ABI tuples)
// ---------------------------------------------------------------------------

export type TokenBalanceView = {
  address: string;
  symbol: string;
  decimals: number;
  balance: bigint;
};

export type FaucetTokenView = {
  address: string;
  symbol: string;
  name: string;
  dailyLimit: bigint;
  /** claim() probe outcome; null = probe skipped (no account given) */
  claimable: boolean | null;
};

export type FaucetStatusView = {
  chainId: number;
  faucet: string;
  /** Tokens the faucet actually serves (tokenInfos dailyLimit > 0) */
  tokens: FaucetTokenView[];
  swap: {
    psm: string;
    uAsset: string;
    reserve: string;
    /** mint fee as 18-dec point value (1e18 = 100%; OutrunPSMUpgradeable tin) */
    tinWad: bigint;
    /** redeem fee as 18-dec point value (1e18 = 100%; OutrunPSMUpgradeable tout) */
    toutWad: bigint;
    /** stockCap − netUAssetMinted, clamped at 0 */
    headroom: bigint;
    /** account-scoped balances; null when no account was given */
    myUAsset: bigint | null;
    myReserve: bigint | null;
  };
};

export type ReferralSnapshotView = {
  /** Referrer's current tier (1, 2, or 3) from MemeverseReferralRegistry.referrerTier */
  tier: ReferralTier;
  /** Stored discount setting in bps of total swap fee (0..1500) from referralSettings */
  discountSettingBps: number;
  /** Effective rebate rate in percentage of total swap fee (e.g. 500 bps -> 5) */
  ratePercent: number;
  /** Effective referee discount rate in percentage of total swap fee */
  discountPercent: number;
  /** Epoch start unix timestamp in seconds (0 until setHook) */
  epochStartSec: number;
  /** Active referees in current epoch (null for zero address or unset epochStart) */
  currentEpochActive: number | null;
  /** Active referees in previous epoch (null for epoch 0, zero address, or unset epochStart) */
  previousEpochActive: number | null;
  /** in-kind pending rebates and activity thresholds per supported fee currency */
  pending: Array<{
    currency: string;
    symbol: string;
    amount: bigint;
    activityThreshold: bigint;
  }>;
};

export type RegistrationPreviewView = {
  /** Chain hosting MemeverseRegistrationCenter (symbol gate + duration bounds live there) */
  hubChainId: number;
  /** previewRegistration == true => symbol registrable now */
  symbolAvailable: boolean;
  minDurationDays: number;
  maxDurationDays: number;
  /** FIXED_LOCKUP_DURATION contract constant (365d), not a registration parameter */
  lockupDays: number;
};

export type VerseRuntimeView = {
  /** Launcher Stage enum: 0 Genesis / 1 Refund / 2 Locked / 3 Unlocked */
  stage: 'genesis' | 'refund' | 'locked' | 'unlocked';
  paused: boolean;
  remainingGenesisCapacity: bigint;
  remainingPreorderCapacity: bigint;
  uAsset: string;
};

/** Stage union alone, for the single-field head read */
export type VerseStage = VerseRuntimeView['stage'];

/** Genesis financial params (surface.verse): registration-time constraints the participation UI needs —
 * preorder capacity ratio (launcher parameters, bps), min success threshold (per-uAsset fund
 * metadata), leverage lend-market rate + debt cap (POLend). Raw units; scaling is the
 * consumer's concern. */
export type VerseFinancialsView = {
  preorderCapRatioBps: bigint;
  minTotalFund: bigint;
  interestRate: bigint;
  debtCap: bigint;
};

export type PsmStateView = {
  psm: string;
  reserve: string;
  uAsset: string;
  /** mint fee as 18-dec point value (1e18 = 100%; OutrunPSMUpgradeable tin) */
  tinWad: bigint;
  /** redeem fee as 18-dec point value (1e18 = 100%; OutrunPSMUpgradeable tout) */
  toutWad: bigint;
  stockCap: bigint;
  netMinted: bigint;
};

/** Staking-path pay asset (surface.verse): one SP depositable token with its live anchor preview */
export type StakeTokenView = {
  address: string;
  symbol: string;
  decimals: number;
  /** uAsset minted per 1 display token (router.previewStakeFromToken at one unit); null = preview
   * unavailable, callers fall back to face value */
  anchorValue: number | null;
  /** Same preview in exact base units (uAsset base per ONE whole token) — the panel's bigint
   * conversion uses this; null when the preview read failed */
  previewBase: bigint | null;
};

/** One OutrunStakingPosition instance minting the requested family uAsset */
export type StakeSourceView = {
  sp: string;
  sy: string;
  /** deployments instance key (OutrunStakingPosition.<name>) — the yield-source brand has no chain source */
  name: string;
  uAsset: string;
  tokens: StakeTokenView[];
};

export type SwapQuotePool = {
  currency0: string;
  currency1: string;
  fee: number;
  tickSpacing: number;
  hooks: string;
};

/** POLSplitter.splitInfos row: the verse's PT/YT wiring, bootstrap backing ratio and
 *  settlement pools (uAsset/memecoin legs are populated at settlement). */
export type SplitInfoView = {
  pt: string;
  yt: string;
  pol: string;
  memecoin: string;
  uAsset: string;
  totalPOLCollateral: bigint;
  settlementUAsset: bigint;
  settlementMemecoin: bigint;
  ptBackingNumerator: bigint;
  ptBackingDenominator: bigint;
  settled: boolean;
};

export type SwapQuoteView = {
  feeBps: bigint;
  estimatedUserInputAmount: bigint;
  estimatedUserOutputAmount: bigint;
  estimatedProtocolFeeAmount: bigint;
  estimatedLpFeeAmount: bigint;
  protocolFeeOnInput: boolean;
};

export interface OnchainRepository {
  getTokenBalances(
    chainId: number,
    address: string,
    tokens: readonly string[],
  ): Promise<DataResult<TokenBalanceView[]>>;
  /** ERC20 decimals + totalSupply for a batch of tokens (one multicall). */
  getTokenStats(
    chainId: number,
    tokens: readonly string[],
  ): Promise<DataResult<Map<string, { decimals: number; totalSupply: bigint }>>>;
  /** balanceOf(owner) for many owners of one token (one multicall). */
  getBalancesOf(
    chainId: number,
    token: string,
    owners: readonly string[],
  ): Promise<DataResult<Map<string, bigint>>>;
  /** RPC head block minus the chain's safeBlockLag (finalityPolicy) */
  getSafeBlockNumber(chainId: number): Promise<DataResult<number>>;
  getTransactionReceipt(chainId: number, hash: string): Promise<DataResult<ReceiptView | null>>;

  /** surface.faucet faucet: daily limits + claimable probes + UUSD PSM pair state */
  getFaucetStatus(chainId: number, account?: string): Promise<DataResult<FaucetStatusView>>;
  /** surface.referral referral: rate + in-kind pending rebates on the chain's fee currencies */
  getReferralSnapshot(chainId: number, referrer: string): Promise<DataResult<ReferralSnapshotView>>;
  /** surface.launch launch: symbol gate + duration bounds from the registration hub chain */
  getRegistrationPreview(symbol: string): Promise<DataResult<RegistrationPreviewView>>;
  /** surface.verse verse: account's equivalent genesis funds on one chain (normal + leveraged debt
   *  principal) in uAsset base units — the per-chain leg of the all-chain 「你的参与」 sum.
   *  Mirrors the client-side readGenesisParticipation (launcher + POLend multicall). */
  getAccountGenesisFunds(
    chainId: number,
    verseId: bigint,
    account: string,
  ): Promise<DataResult<bigint>>;
  /** surface.verse verse: stage/pause/capacity runtime state */
  getVerseRuntime(chainId: number, verseId: bigint): Promise<DataResult<VerseRuntimeView>>;
  /** surface.verse verse: authoritative stage off the launcher at head — the subgraph entity trails
   *  re-indexing, and stage gates whole page sections (degrade rules live on the caller) */
  getVerseStage(chainId: number, verseId: bigint): Promise<DataResult<VerseStage>>;
  /** surface.verse verse: settlement (Locked) timestamp off the launcher's ChangeStage event log at
   *  head; null = the verse never locked. A provider log-range cap degrades to rpc-error. */
  getVerseLockedAt(chainId: number, verseId: bigint): Promise<DataResult<number | null>>;
  /** surface.verse verse: unlock (Unlocked) timestamp off the same ChangeStage log — the start of the
   *  24-hour liquidity protection window (the scheduled unlockTime is only the eligibility
   *  gate); null = the verse never unlocked. */
  getVerseUnlockedAt(chainId: number, verseId: bigint): Promise<DataResult<number | null>>;
  /** Whether `account` already claimed its leverage-interest refund on the verse. POLend keeps
   *  the per-user claim flag private (no view exposes it), so the ClaimRefund / CreditRefunded
   *  logs are the only on-chain record. */
  getInterestRefundClaimed(
    chainId: number,
    verseId: bigint,
    account: string,
  ): Promise<DataResult<boolean>>;
  /** surface.verse verse: genesis financial params (preorder ratio / min success / leverage rate+cap) */
  getVerseFinancials(
    chainId: number,
    verseId: bigint,
    uAsset: string,
  ): Promise<DataResult<VerseFinancialsView>>;
  /** Rates/capacity reads (§9.1) */
  getPsmState(chainId: number, psm: string): Promise<DataResult<PsmStateView>>;
  /** surface.verse stake route: SP instances bound to the family uAsset + their SY depositable tokens */
  getStakeSources(chainId: number, uAsset: string): Promise<DataResult<StakeSourceView[]>>;
  /** surface.verse trade desk quote via MemeverseUniswapHookLens (pool key comes from verse metadata).
   *  `sqrtPriceLimitX96` defaults to 0n (no limit — the trade desk's use); the hook rejects
   *  a zero limit on pools whose current tick sits against it, so directional callers (the
   *  flash-channel dust read) pass MIN+1/MAX−1 like the client quote path does. */
  getSwapQuote(
    chainId: number,
    pool: SwapQuotePool,
    zeroForOne: boolean,
    amountSpecified: bigint,
    trader: string,
    sqrtPriceLimitX96?: bigint,
  ): Promise<DataResult<SwapQuoteView>>;
  /** Trade-desk pool composition (Router.quoteAmountsForLiquidity): the (tokenA, tokenB)
   *  full-range reserve amounts backing `liquidity` at the pool's current price. */
  getPoolReserveAmounts(
    chainId: number,
    router: string,
    tokenA: string,
    tokenB: string,
    liquidity: bigint,
  ): Promise<DataResult<[bigint, bigint]>>;
  /** Hook LP-supply cache for one pool id — equals the full-range liquidity once any LP has
   *  been minted; 0 = the pool holds no LP (price/TVL slots degrade, never fabricated). */
  getPoolLpSupply(chainId: number, hook: string, poolId: string): Promise<DataResult<bigint>>;
  /** Hook opening-fee decay schedule for one pool (`poolLaunchTimestamp` + `defaultLaunchFeeConfig`).
   *  Null when the pool has no launch timestamp or decay duration is zero. */
  getPoolLaunchFeeWindow?(
    chainId: number,
    hook: string,
    poolId: string,
  ): Promise<DataResult<LaunchFeeWindow | null>>;
  /** POLSplitter PT address for a verse (the PT pools' base token). */
  getVersePtAddress(
    chainId: number,
    splitter: string,
    verseId: bigint,
  ): Promise<DataResult<string>>;
  /** ERC20 totalSupply (memecoin supply for the market-cap stat, POL supply for positions). */
  getTokenTotalSupply(chainId: number, token: string): Promise<DataResult<bigint>>;
  /** POLSplitter.splitInfos: PT/YT addresses, backing ratio and settlement pools in one read. */
  getVerseSplitInfo(
    chainId: number,
    splitter: string,
    verseId: bigint,
  ): Promise<DataResult<SplitInfoView>>;
  /** POLSplitter.previewRedeemYTUAsset for one whole YT (18-dec base): the uAsset leg per unit;
   *  reverts pre-settlement — callers treat that as "no leg value". */
  getPreviewRedeemYtUAsset(
    chainId: number,
    splitter: string,
    verseId: bigint,
    ytAmount: bigint,
  ): Promise<DataResult<bigint>>;
  /** Memecoin yield vault protocol half: total staked assets + the per-share conversion at one
   *  whole share (account state is client-side through the wallet provider). */
  getVaultState(
    chainId: number,
    vault: string,
  ): Promise<DataResult<{ totalAssets: bigint; assetsPerShareBase: bigint }>>;
  /** Governance cycle snapshot off the incentivizer: current + previous cycle timing/votes,
   *  treasury balances, the remaining reward pool and the live reward-token registry/ratio. */
  getGovernanceSnapshot(
    chainId: number,
    incentivizer: string,
  ): Promise<
    DataResult<{
      currentCycleId: bigint;
      cycleDurationSecs: bigint;
      current: { startTime: bigint; endTime: bigint; totalVotes: bigint };
      previous: { startTime: bigint; endTime: bigint; totalVotes: bigint } | null;
      treasury: { tokens: string[]; balances: bigint[] };
      previousTreasury: { tokens: string[]; balances: bigint[] } | null;
      rewards: { tokens: string[]; amounts: bigint[] };
      metaData: { rewardRatio: bigint; rewardTokenList: string[] } | null;
    }>
  >;
}

type PortResolver = (chainId: number) => RpcPort | null;
type ConfigResolver = (chainId: number) => ResolvedChain;

const STAGE_NAMES = ['genesis', 'refund', 'locked', 'unlocked'] as const;

/** Launcher Stage enum ordinal → stage name; out-of-range values are decode-shape drift, not a
 *  stage (uint8 decoding does not enforce Solidity enum bounds). */
function stageFromOrdinal(raw: unknown): VerseStage | null {
  if (typeof raw !== 'number' || !Number.isInteger(raw)) return null;
  return STAGE_NAMES[raw] ?? null;
}

const FIXED_LOCKUP_DAYS = 365;
/** Faucet-served mock tokens (deployment contract key convention); SY mocks are not served */
const FAUCET_TOKEN_KEY_RE = /^Mock(USDC|SUSDS|AUSDC)$/;

/** viem decodes all-named struct outputs into an object keyed by field name (inserted in ABI
 *  order) and unnamed ones into an array — normalize both to the positional tuple. */
function asTupleArray(value: unknown): readonly unknown[] {
  if (Array.isArray(value)) return value;
  if (value !== null && typeof value === 'object') return Object.values(value);
  throw new Error('unexpected tuple shape from contract read');
}

function contractAddress(config: OutrunChainConfig, name: string): string | undefined {
  return config.contracts.status === 'deployed' ? config.contracts.addresses[name] : undefined;
}

/** Merge a settled multicall batch into a lowercased-key Map. Each key owns `stride` results;
 *  a row is kept only when every result in its group is fulfilled, the first rejection in flat
 *  call order is remembered, and that rejection is thrown only when the Map ends up empty. */
function mergeSettledResults<T>(
  settled: readonly MulticallSettledResult[],
  keys: readonly string[],
  stride: number,
  combine: (values: readonly unknown[]) => T,
): Map<string, T> {
  const out = new Map<string, T>();
  let firstRejection: unknown = null;
  for (let i = 0; i < keys.length; i++) {
    const values: unknown[] = [];
    let fulfilled = true;
    for (let j = 0; j < stride; j++) {
      const result = settled[i * stride + j];
      if (result?.status === 'fulfilled') {
        values.push(result.value);
      } else {
        fulfilled = false;
        if (firstRejection == null && result?.status === 'rejected') {
          firstRejection = result.reason;
        }
      }
    }
    if (fulfilled) out.set(keys[i]!.toLowerCase(), combine(values));
  }
  if (out.size === 0 && firstRejection != null) throw firstRejection;
  return out;
}

/** The six sequential PSM state reads; tuple order is positional at both call sites. */
function psmStateSpecs(psm: string): ContractCallSpec[] {
  return [
    spec(psm, psmAbi, 'tin'),
    spec(psm, psmAbi, 'tout'),
    spec(psm, psmAbi, 'stockCap'),
    spec(psm, psmAbi, 'netUAssetMinted'),
    spec(psm, psmAbi, 'uAsset'),
    spec(psm, psmAbi, 'reserveToken'),
  ];
}

class RpcOnchainRepository implements OnchainRepository {
  private readonly refundClaimedTrue = new LruMap<string, true>(2_000);

  constructor(
    private readonly portFor: PortResolver,
    private readonly configFor: ConfigResolver = getChainConfig,
  ) {}

  private chain(chainId: number): DataResult<{ port: RpcPort; config: OutrunChainConfig }> {
    const resolved = this.configFor(chainId);
    if (resolved.status !== 'ok')
      return unavailable('not-configured', `chain ${chainId}: ${resolved.reason}`);
    const port = this.portFor(chainId);
    if (!port)
      return unavailable('not-configured', `chain ${chainId} has no provisioned RPC client`);
    return ok({ port, config: resolved.config });
  }

  private requireContract(config: OutrunChainConfig, name: string): DataResult<string> {
    const address = contractAddress(config, name);
    return address
      ? ok(address)
      : unavailable(
          'undeployed',
          `contract ${name} not present in deployments/${activeEnvironment}/${config.chainId}.json`,
        );
  }

  /** Wrap a port call: transport failures collapse to rpc-error, never throw to callers */
  private async guard<T>(fn: () => Promise<T>): Promise<DataResult<T>> {
    try {
      return ok(await fn());
    } catch (e) {
      const detail = e instanceof Error ? e.message : String(e);
      return unavailable('rpc-error', redactRpcSecrets(detail));
    }
  }

  async getTokenBalances(
    chainId: number,
    address: string,
    tokens: readonly string[],
  ): Promise<DataResult<TokenBalanceView[]>> {
    const c = this.chain(chainId);
    if (c.status !== 'ok') return c;
    const { port } = c.data;
    if (tokens.length === 0) return ok([]);
    const metadataOnly = address.toLowerCase() === '0x0000000000000000000000000000000000000000';
    return this.guard(async () => {
      const raw = await port.multicall(
        tokens.flatMap((token) =>
          metadataOnly
            ? [spec(token, erc20ReadAbi, 'symbol'), spec(token, erc20ReadAbi, 'decimals')]
            : [
                spec(token, erc20ReadAbi, 'balanceOf', [address]),
                spec(token, erc20ReadAbi, 'symbol'),
                spec(token, erc20ReadAbi, 'decimals'),
              ],
        ),
      );
      const out: TokenBalanceView[] = [];
      const stride = metadataOnly ? 2 : 3;
      for (let i = 0; i < tokens.length; i++) {
        const symbolIndex = metadataOnly ? i * 2 : i * 3 + 1;
        out.push({
          address: tokens[i]!,
          symbol: raw[symbolIndex] as string,
          decimals: raw[symbolIndex + 1] as number,
          balance: metadataOnly ? 0n : (raw[i * stride] as bigint),
        });
      }
      return out;
    });
  }

  async getTokenStats(
    chainId: number,
    tokens: readonly string[],
  ): Promise<DataResult<Map<string, { decimals: number; totalSupply: bigint }>>> {
    const c = this.chain(chainId);
    if (c.status !== 'ok') return c;
    const { port } = c.data;
    if (tokens.length === 0) return ok(new Map());
    return this.guard(async () => {
      const specs = tokens.flatMap((token) => [
        spec(token, erc20ReadAbi, 'decimals'),
        spec(token, erc20ReadAbi, 'totalSupply'),
      ]);
      const settled = await port.multicallSettled(specs);
      return mergeSettledResults(settled, tokens, 2, ([decimals, totalSupply]) => ({
        decimals: decimals as number,
        totalSupply: totalSupply as bigint,
      }));
    });
  }

  async getBalancesOf(
    chainId: number,
    token: string,
    owners: readonly string[],
  ): Promise<DataResult<Map<string, bigint>>> {
    const c = this.chain(chainId);
    if (c.status !== 'ok') return c;
    const { port } = c.data;
    if (owners.length === 0) return ok(new Map());
    return this.guard(async () => {
      const specs = owners.map((owner) => spec(token, erc20ReadAbi, 'balanceOf', [owner]));
      const settled = await port.multicallSettled(specs);
      return mergeSettledResults(settled, owners, 1, ([balance]) => balance as bigint);
    });
  }

  async getSafeBlockNumber(chainId: number): Promise<DataResult<number>> {
    const c = this.chain(chainId);
    if (c.status !== 'ok') return c;
    const { port, config } = c.data;
    const lag = config.finalityPolicy?.safeBlockLag ?? 0;
    return this.guard(async () => Number(await port.getBlockNumber()) - lag);
  }

  async getTransactionReceipt(
    chainId: number,
    hash: string,
  ): Promise<DataResult<ReceiptView | null>> {
    const c = this.chain(chainId);
    if (c.status !== 'ok') return c;
    return this.guard(() => c.data.port.getTransactionReceipt(hash));
  }

  async getFaucetStatus(chainId: number, account?: string): Promise<DataResult<FaucetStatusView>> {
    const c = this.chain(chainId);
    if (c.status !== 'ok') return c;
    const { port, config } = c.data;
    const faucet = this.requireContract(config, 'Faucet');
    if (faucet.status !== 'ok') return faucet;
    const psm = this.requireContract(config, 'OutrunPSM.UUSD');
    if (psm.status !== 'ok') return psm;
    // Candidate tokens: the chain's mock-token deployments; the faucet itself decides
    // (tokenInfos dailyLimit > 0) which of them it actually serves
    const candidates =
      config.contracts.status === 'deployed'
        ? Object.entries(config.contracts.addresses)
            .filter(([name]) => FAUCET_TOKEN_KEY_RE.test(name))
            .map(([, address]) => address)
        : [];
    return this.guard(async () => {
      const [limitRaw, psmState] = await (async () => {
        const all = await port.multicall([
          ...candidates.map((token) => spec(faucet.data, faucetAbi, 'tokenInfos', [token])),
          ...psmStateSpecs(psm.data),
        ]);
        return [
          all.slice(0, candidates.length),
          all.slice(candidates.length) as [bigint, bigint, bigint, bigint, string, string],
        ] as const;
      })();
      const served = candidates.filter((_, i) => (limitRaw[i] as bigint) > 0n);
      const limits = served.map((token) => limitRaw[candidates.indexOf(token)] as bigint);
      const [tinWad, toutWad, stockCap, netMinted, uAsset, reserve] = psmState;
      const [metaRaw, probes, balances] = await Promise.all([
        served.length
          ? port.multicall(
              served.flatMap((token) => [
                spec(token, erc20ReadAbi, 'symbol'),
                spec(token, erc20ReadAbi, 'name'),
              ]),
            )
          : Promise.resolve([]),
        account
          ? Promise.all(
              served.map((token) =>
                port.probe(spec(faucet.data, faucetAbi, 'claim', [token], account)),
              ),
            )
          : Promise.resolve(null),
        account
          ? port.multicall([
              spec(uAsset, erc20ReadAbi, 'balanceOf', [account]),
              spec(reserve, erc20ReadAbi, 'balanceOf', [account]),
            ])
          : Promise.resolve(null),
      ]);
      const tokens: FaucetTokenView[] = served.map((token, i) => ({
        address: token,
        symbol: metaRaw[i * 2] as string,
        name: metaRaw[i * 2 + 1] as string,
        dailyLimit: limits[i]!,
        claimable: probes ? probes[i]!.ok : null,
      }));
      return {
        chainId,
        faucet: faucet.data,
        tokens,
        swap: {
          psm: psm.data,
          uAsset,
          reserve,
          tinWad,
          toutWad,
          headroom: stockCap > netMinted ? stockCap - netMinted : 0n,
          myUAsset: balances ? (balances[0] as bigint) : null,
          myReserve: balances ? (balances[1] as bigint) : null,
        },
      };
    });
  }

  async getReferralSnapshot(
    chainId: number,
    referrer: string,
  ): Promise<DataResult<ReferralSnapshotView>> {
    const c = this.chain(chainId);
    if (c.status !== 'ok') return c;
    const { port, config } = c.data;
    const registry = this.requireContract(config, 'MemeverseReferralRegistry');
    if (registry.status !== 'ok') return registry;
    // Fee currencies on this chain = the uAsset family deployments
    const currencies =
      config.contracts.status === 'deployed'
        ? Object.entries(config.contracts.addresses)
            .filter(([name]) => name.startsWith('UAsset.'))
            .map(([name, address]) => ({
              symbol: name.slice('UAsset.'.length),
              address,
            }))
        : [];
    const isZero = /^0x0{40}$/i.test(referrer);
    return this.guard(async () => {
      const raw = await port.multicall([
        spec(registry.data, referralRegistryAbi, 'referrerTier', [referrer]),
        spec(registry.data, referralRegistryAbi, 'referralSettings', [referrer]),
        spec(registry.data, referralRegistryAbi, 'epochStart'),
        ...currencies.map(({ address }) =>
          spec(registry.data, referralRegistryAbi, 'pendingRebate', [referrer, address]),
        ),
        ...currencies.map(({ address }) =>
          spec(registry.data, referralRegistryAbi, 'activityThreshold', [address]),
        ),
      ]);
      const tier = normalizeReferralTier(raw[0] as number | bigint);
      const discountSettingBps = Number(raw[1] as number | bigint);
      const epochStartSec = Number(raw[2] as bigint);
      const split = referralSplitBps(tier, discountSettingBps);
      let currentEpochActive: number | null = null;
      let previousEpochActive: number | null = null;
      if (!isZero && epochStartSec > 0) {
        const currentEpoch = referralEpochOf(epochStartSec, Math.floor(Date.now() / 1000));
        const epochCalls = [
          spec(registry.data, referralRegistryAbi, 'activeCount', [referrer, BigInt(currentEpoch)]),
        ];
        if (currentEpoch > 0) {
          epochCalls.push(
            spec(registry.data, referralRegistryAbi, 'activeCount', [
              referrer,
              BigInt(currentEpoch - 1),
            ]),
          );
        }
        const epochRaw = await port.multicall(epochCalls);
        currentEpochActive = Number(epochRaw[0] as number | bigint);
        previousEpochActive = currentEpoch > 0 ? Number(epochRaw[1] as number | bigint) : 0;
      }
      const currencyCount = currencies.length;
      return {
        tier,
        discountSettingBps,
        ratePercent: split.rebateBps / 100,
        discountPercent: split.discountBps / 100,
        epochStartSec,
        currentEpochActive,
        previousEpochActive,
        pending: currencies.map(({ symbol, address }, i) => ({
          currency: address,
          symbol,
          amount: raw[3 + i] as bigint,
          activityThreshold: raw[3 + currencyCount + i] as bigint,
        })),
      };
    });
  }

  async getRegistrationPreview(symbol: string): Promise<DataResult<RegistrationPreviewView>> {
    // Symbol gate + duration bounds live at the single registration hub
    // (MemeverseRegistrationCenter); spokes only carry the omnichain registrar facade. The hub is
    // a fixed deployment fact from the active environment manifest, not a per-call search.
    const hub = activeHubChainId();
    const c = this.chain(hub);
    if (c.status !== 'ok') return c;
    const center = this.requireContract(c.data.config, 'MemeverseRegistrationCenter');
    if (center.status !== 'ok') return center;
    const raw = await this.guard(() =>
      c.data.port.multicall([
        spec(center.data, registrationCenterAbi, 'previewRegistration', [symbol]),
        spec(center.data, registrationCenterAbi, 'minDurationDays'),
        spec(center.data, registrationCenterAbi, 'maxDurationDays'),
      ]),
    );
    if (raw.status !== 'ok') return raw;
    const [available, minDays, maxDays] = raw.data as [boolean, bigint, bigint];
    return ok({
      hubChainId: hub,
      symbolAvailable: available,
      minDurationDays: Number(minDays),
      maxDurationDays: Number(maxDays),
      lockupDays: FIXED_LOCKUP_DAYS,
    });
  }

  async getAccountGenesisFunds(
    chainId: number,
    verseId: bigint,
    account: string,
  ): Promise<DataResult<bigint>> {
    const c = this.chain(chainId);
    if (c.status !== 'ok') return c;
    const launcher = this.requireContract(c.data.config, 'MemeverseLauncher');
    if (launcher.status !== 'ok') return launcher;
    const polend = this.requireContract(c.data.config, 'POLend');
    if (polend.status !== 'ok') return polend;
    const { port } = c.data;
    const raw = await this.guard(() =>
      port.multicall([
        spec(launcher.data, launcherAbi, 'userGenesisData', [verseId, account]),
        spec(polend.data, polendAbi, 'getUserLeveragedDebt', [verseId, account]),
      ]),
    );
    if (raw.status !== 'ok') return raw;
    const [genesis, leveragedDebt] = raw.data as [unknown, unknown];
    const genesisFund = BigInt(String(asTupleArray(genesis)[0]));
    return ok(genesisFund + BigInt(String(leveragedDebt)));
  }

  async getVerseRuntime(chainId: number, verseId: bigint): Promise<DataResult<VerseRuntimeView>> {
    const c = this.chain(chainId);
    if (c.status !== 'ok') return c;
    const launcher = this.requireContract(c.data.config, 'MemeverseLauncher');
    if (launcher.status !== 'ok') return launcher;
    const { port } = c.data;
    const raw = await this.guard(() =>
      port.multicall([
        spec(launcher.data, launcherAbi, 'getStageByVerseId', [verseId]),
        spec(launcher.data, launcherAbi, 'paused'),
        spec(launcher.data, launcherAbi, 'remainingGenesisCapacity', [verseId]),
        spec(launcher.data, launcherAbi, 'previewPreorderCapacity', [verseId]),
        spec(launcher.data, launcherAbi, 'getUAssetByVerseId', [verseId]),
      ]),
    );
    if (raw.status !== 'ok') return raw;
    const [stageRaw, paused, genesisCapacity, preorderCapacity, uAsset] = raw.data as [
      number,
      boolean,
      bigint,
      bigint,
      string,
    ];
    const stage = stageFromOrdinal(stageRaw);
    if (stage == null) {
      return unavailable('rpc-error', `unknown stage ordinal ${String(stageRaw)}`);
    }
    return ok({
      stage,
      paused,
      remainingGenesisCapacity: genesisCapacity,
      remainingPreorderCapacity: preorderCapacity,
      uAsset,
    });
  }

  async getVerseStage(chainId: number, verseId: bigint): Promise<DataResult<VerseStage>> {
    const c = this.chain(chainId);
    if (c.status !== 'ok') return c;
    const launcher = this.requireContract(c.data.config, 'MemeverseLauncher');
    if (launcher.status !== 'ok') return launcher;
    const raw = await this.guard(() =>
      c.data.port.call(spec(launcher.data, launcherAbi, 'getStageByVerseId', [verseId])),
    );
    if (raw.status !== 'ok') return raw;
    const stage = stageFromOrdinal(raw.data);
    // An out-of-range ordinal is a decode-shape drift, not a stage — degrade, never guess
    return stage
      ? ok(stage)
      : unavailable('rpc-error', `unknown stage ordinal ${String(raw.data)}`);
  }

  async getVerseLockedAt(chainId: number, verseId: bigint): Promise<DataResult<number | null>> {
    return this.getVerseStageAt(chainId, verseId, 2);
  }

  async getVerseUnlockedAt(chainId: number, verseId: bigint): Promise<DataResult<number | null>> {
    return this.getVerseStageAt(chainId, verseId, 3);
  }

  /** Header timestamp of the LAST ChangeStage emission that decodes to `stage` (IMemeverseLauncher
   *  Stage ordinal: 2 = Locked, 3 = Unlocked) — the re-emissions of the other stage must not
   *  shadow it. null = the verse never reached that stage. */
  private async getVerseStageAt(
    chainId: number,
    verseId: bigint,
    stage: 2 | 3,
  ): Promise<DataResult<number | null>> {
    const c = this.chain(chainId);
    if (c.status !== 'ok') return c;
    const launcher = this.requireContract(c.data.config, 'MemeverseLauncher');
    if (launcher.status !== 'ok') return launcher;
    const contracts = c.data.config.contracts;
    const deploymentBlock =
      contracts.status === 'deployed' ? BigInt(contracts.deploymentBlock) : 0n;
    const { port } = c.data;
    return this.guard(async () => {
      const logs = await port.getLogs({
        address: launcher.data,
        abi: launcherAbi,
        eventName: 'ChangeStage',
        args: { verseId },
        fromBlock: deploymentBlock,
      });
      let stageBlock: number | null = null;
      for (const log of logs) {
        if (Number(log.args.currentStage) === stage) stageBlock = log.blockNumber;
      }
      if (stageBlock == null) return null;
      const ts = await port.getBlockTimestamp(stageBlock);
      return ts > 0n ? Number(ts) : null;
    });
  }

  async getInterestRefundClaimed(
    chainId: number,
    verseId: bigint,
    account: string,
  ): Promise<DataResult<boolean>> {
    const c = this.chain(chainId);
    if (c.status !== 'ok') return c;
    const polend = this.requireContract(c.data.config, 'POLend');
    if (polend.status !== 'ok') return polend;
    const contracts = c.data.config.contracts;
    const deploymentBlock =
      contracts.status === 'deployed' ? BigInt(contracts.deploymentBlock) : 0n;
    const { port } = c.data;
    const cacheKey = `${chainId}:${verseId}:${account.toLowerCase()}`;
    if (this.refundClaimedTrue.get(cacheKey) === true) return ok(true);
    return this.guard(async () => {
      // A credit-only participant emits no ClaimRefund at all (IPOLend.sol:105) — both events
      // are consulted, filtered to this verse AND this user (both indexed).
      const logs = await Promise.all(
        (['ClaimRefund', 'CreditRefunded'] as const).map((eventName) =>
          port.getLogs({
            address: polend.data,
            abi: polendAbi,
            eventName,
            args: { verseId, user: account },
            fromBlock: deploymentBlock,
          }),
        ),
      );
      const claimed = logs.some((entries) => entries.length > 0);
      if (claimed) this.refundClaimedTrue.set(cacheKey, true);
      return claimed;
    });
  }

  async getVerseFinancials(
    chainId: number,
    verseId: bigint,
    uAsset: string,
  ): Promise<DataResult<VerseFinancialsView>> {
    const c = this.chain(chainId);
    if (c.status !== 'ok') return c;
    const launcher = this.requireContract(c.data.config, 'MemeverseLauncher');
    if (launcher.status !== 'ok') return launcher;
    const polend = this.requireContract(c.data.config, 'POLend');
    if (polend.status !== 'ok') return polend;
    const { port } = c.data;
    const raw = await this.guard(() =>
      port.multicall([
        spec(launcher.data, launcherAbi, 'getLauncherParameters'),
        spec(launcher.data, launcherAbi, 'fundMetaDatas', [uAsset]),
        spec(polend.data, polendAbi, 'getLeveragedDebtInfo', [verseId]),
      ]),
    );
    if (raw.status !== 'ok') return raw;
    // viem decode shape (decodeTuple: all-named components -> object, unnamed -> array):
    // getLauncherParameters/getLeveragedDebtInfo return single named structs -> objects keyed
    // by component name; fundMetaDatas returns two unnamed outputs -> positional array.
    // LauncherParameters = {executorRewardRate, preorderCapRatio, preorderVestingDuration,
    // oftReceiveGasLimit, yieldDispatcherGasLimit}; LeveragedDebtInfo = {
    // totalLeveragedInterest, totalRealLeveragedInterest, totalCreditInterest, totalLeveragedDebt,
    // interestRate, debtCap, remainingAdditionalInterest, creditDebtCap,
    // remainingAdditionalCreditInterest }; FundMetaData = [minTotalFund, fundBasedAmount]
    const [params, fundMeta, debtInfo] = raw.data as [
      { preorderCapRatio: bigint },
      [bigint, bigint],
      { interestRate: bigint; debtCap: bigint },
    ];
    return ok({
      preorderCapRatioBps: params.preorderCapRatio,
      minTotalFund: fundMeta[0],
      interestRate: debtInfo.interestRate,
      debtCap: debtInfo.debtCap,
    });
  }

  async getPsmState(chainId: number, psm: string): Promise<DataResult<PsmStateView>> {
    const c = this.chain(chainId);
    if (c.status !== 'ok') return c;
    const { port } = c.data;
    const raw = await this.guard(() => port.multicall(psmStateSpecs(psm)));
    if (raw.status !== 'ok') return raw;
    const [tinWad, toutWad, stockCap, netMinted, uAsset, reserve] = raw.data as [
      bigint,
      bigint,
      bigint,
      bigint,
      string,
      string,
    ];
    return ok({ psm, reserve, uAsset, tinWad, toutWad, stockCap, netMinted });
  }

  async getStakeSources(chainId: number, uAsset: string): Promise<DataResult<StakeSourceView[]>> {
    const c = this.chain(chainId);
    if (c.status !== 'ok') return c;
    const router = this.requireContract(c.data.config, 'OutrunRouter');
    if (router.status !== 'ok') return router;
    const contracts =
      c.data.config.contracts.status === 'deployed' ? c.data.config.contracts.addresses : {};
    const entries = Object.entries(contracts).filter(([key]) =>
      key.startsWith('OutrunStakingPosition.'),
    ) as [string, string][];
    if (entries.length === 0) return ok([]);
    const ZERO = '0x' + '0'.repeat(40);
    return this.guard(async () => {
      const port = c.data.port;
      // Family binding per SP: uAsset() must equal the requested family uAsset (asset-flows source.outstake.accounting:
      // registry is chain-read, never hardcoded — a UETH verse never sees USD sources)
      const boundMeta = await port.multicall(
        entries.flatMap(([, sp]) => [
          spec(sp, stakingPositionAbi, 'uAsset'),
          spec(sp, stakingPositionAbi, 'SY'),
        ]),
      );
      const bound = entries.map(([name, sp], i) => ({
        name,
        sp,
        uAsset: boundMeta[i * 2] as string,
        sy: boundMeta[i * 2 + 1] as string,
      }));
      const kept = bound.filter((row) => row.uAsset.toLowerCase() === uAsset.toLowerCase());
      const tokensInBySource = await Promise.all(
        kept.map(async (source) => {
          const tokensIn = (await port.call(spec(source.sy, syReadAbi, 'getTokensIn'))) as string[];
          return tokensIn.filter((token) => token !== ZERO);
        }),
      );
      const allTokens = tokensInBySource.flat();
      const tokenMeta = allTokens.length
        ? await port.multicall(
            allTokens.flatMap((address) => [
              spec(address, erc20ReadAbi, 'symbol'),
              spec(address, erc20ReadAbi, 'decimals'),
            ]),
          )
        : [];
      let tokenOffset = 0;
      const tokensBySource = tokensInBySource.map((tokensIn) =>
        tokensIn.map((address) => {
          const index = tokenOffset++;
          return {
            address,
            symbol: tokenMeta[index * 2] as string,
            decimals: tokenMeta[index * 2 + 1] as number,
          };
        }),
      );
      // Sources are independent — each one's SY→tokens→previews chain closes internally — so the
      // family fans out concurrently; serial sources were the measured cold-path wall driver
      return Promise.all(
        kept.map(async (source, sourceIndex) => {
          const tokens = tokensBySource[sourceIndex] ?? [];
          // Anchor preview: uAsset minted for exactly one display token — the same math the UI
          // multiplies the input by; a failed preview degrades to null (face value 1), never blocks
          const anchored = await Promise.all(
            tokens.map(async (token) => {
              try {
                const preview = (await port.call(
                  spec(router.data, outrunRouterAbi, 'previewStakeFromToken', [
                    source.sp,
                    token.address,
                    10n ** BigInt(token.decimals),
                  ]),
                )) as bigint;
                return { ...token, anchorValue: Number(preview) / 1e18, previewBase: preview };
              } catch {
                return { ...token, anchorValue: null, previewBase: null };
              }
            }),
          );
          return { ...source, tokens: anchored };
        }),
      );
    });
  }

  async getSwapQuote(
    chainId: number,
    pool: SwapQuotePool,
    zeroForOne: boolean,
    amountSpecified: bigint,
    trader: string,
    sqrtPriceLimitX96 = 0n,
  ): Promise<DataResult<SwapQuoteView>> {
    const c = this.chain(chainId);
    if (c.status !== 'ok') return c;
    const lens = this.requireContract(c.data.config, 'MemeverseUniswapHookLens');
    if (lens.status !== 'ok') return lens;
    const raw = await this.guard(() =>
      c.data.port.call(
        spec(lens.data, hookLensAbi, 'quoteSwap', [
          pool.hooks,
          [pool.currency0, pool.currency1, pool.fee, pool.tickSpacing, pool.hooks],
          [zeroForOne, amountSpecified, sqrtPriceLimitX96],
          trader,
        ]),
      ),
    );
    if (raw.status !== 'ok') return raw;
    // The lens returns ONE named struct (`quote`): the port hands back either the struct's
    // field-keyed object or a {quote: …} wrapper — normalize to the positional tuple the
    // same way splitInfos does (fields are ABI-ordered: bps, in, out, protocolFee, lpFee,
    // onInput).
    const decoded = asTupleArray((raw.data as { quote?: unknown } | null)?.quote ?? raw.data) as [
      bigint,
      bigint,
      bigint,
      bigint,
      bigint,
      boolean,
    ];
    const [feeBps, inAmount, outAmount, protocolFee, lpFee, protocolFeeOnInput] = decoded;
    return ok({
      feeBps,
      estimatedUserInputAmount: inAmount,
      estimatedUserOutputAmount: outAmount,
      estimatedProtocolFeeAmount: protocolFee,
      estimatedLpFeeAmount: lpFee,
      protocolFeeOnInput,
    });
  }

  async getPoolReserveAmounts(
    chainId: number,
    router: string,
    tokenA: string,
    tokenB: string,
    liquidity: bigint,
  ): Promise<DataResult<[bigint, bigint]>> {
    const c = this.chain(chainId);
    if (c.status !== 'ok') return c;
    const raw = await this.guard(() =>
      c.data.port.call(
        spec(router, swapRouterAbi, 'quoteAmountsForLiquidity', [tokenA, tokenB, liquidity]),
      ),
    );
    if (raw.status !== 'ok') return raw;
    const [amountA, amountB] = raw.data as [bigint, bigint];
    return ok([BigInt(String(amountA)), BigInt(String(amountB))]);
  }

  async getPoolLpSupply(
    chainId: number,
    hook: string,
    poolId: string,
  ): Promise<DataResult<bigint>> {
    const c = this.chain(chainId);
    if (c.status !== 'ok') return c;
    const raw = await this.guard(() =>
      c.data.port.call(spec(hook, hookAbi, 'cachedLpTotalSupply', [poolId])),
    );
    if (raw.status !== 'ok') return raw;
    return ok(BigInt(String(raw.data)));
  }

  async getPoolLaunchFeeWindow(
    chainId: number,
    hook: string,
    poolId: string,
  ): Promise<DataResult<LaunchFeeWindow | null>> {
    const c = this.chain(chainId);
    if (c.status !== 'ok') return c;
    const raw = await this.guard(() =>
      Promise.all([
        c.data.port.call(spec(hook, hookAbi, 'poolLaunchTimestamp', [poolId])),
        c.data.port.call(spec(hook, hookAbi, 'defaultLaunchFeeConfig')),
      ]),
    );
    if (raw.status !== 'ok') return raw;
    const [tsRaw, configRaw] = raw.data;
    const config = asTupleArray(configRaw);
    if (config.length < 3 || tsRaw == null) return ok(null);
    let launchTimestamp: number;
    let startFeeBps: number;
    let minFeeBps: number;
    let decayDurationSeconds: number;
    try {
      launchTimestamp = Number(BigInt(String(tsRaw)));
      startFeeBps = Number(BigInt(String(config[0])));
      minFeeBps = Number(BigInt(String(config[1])));
      decayDurationSeconds = Number(BigInt(String(config[2])));
    } catch {
      return ok(null);
    }
    if (
      !Number.isFinite(launchTimestamp) ||
      launchTimestamp <= 0 ||
      !Number.isFinite(decayDurationSeconds) ||
      decayDurationSeconds <= 0 ||
      !Number.isFinite(startFeeBps) ||
      !Number.isFinite(minFeeBps) ||
      startFeeBps < 0 ||
      minFeeBps < 0 ||
      startFeeBps > 10_000 ||
      minFeeBps > 10_000
    ) {
      return ok(null);
    }
    return ok({
      launchTimestamp,
      decayDurationSeconds,
      startFeeBps,
      minFeeBps,
    });
  }

  async getVersePtAddress(
    chainId: number,
    splitter: string,
    verseId: bigint,
  ): Promise<DataResult<string>> {
    const c = this.chain(chainId);
    if (c.status !== 'ok') return c;
    const raw = await this.guard(() =>
      c.data.port.call(spec(splitter, splitterAbi, 'getPT', [verseId])),
    );
    if (raw.status !== 'ok') return raw;
    return ok(String(raw.data));
  }

  async getTokenTotalSupply(chainId: number, token: string): Promise<DataResult<bigint>> {
    const c = this.chain(chainId);
    if (c.status !== 'ok') return c;
    const raw = await this.guard(() => c.data.port.call(spec(token, erc20ReadAbi, 'totalSupply')));
    if (raw.status !== 'ok') return raw;
    return ok(BigInt(String(raw.data)));
  }

  async getVerseSplitInfo(
    chainId: number,
    splitter: string,
    verseId: bigint,
  ): Promise<DataResult<SplitInfoView>> {
    const c = this.chain(chainId);
    if (c.status !== 'ok') return c;
    const raw = await this.guard(() =>
      c.data.port.call(spec(splitter, splitterAbi, 'splitInfos', [verseId])),
    );
    if (raw.status !== 'ok') return raw;
    const t = asTupleArray(raw.data);
    return ok({
      pt: String(t[0]),
      yt: String(t[1]),
      pol: String(t[2]),
      memecoin: String(t[3]),
      uAsset: String(t[4]),
      totalPOLCollateral: BigInt(String(t[5])),
      settlementUAsset: BigInt(String(t[6])),
      settlementMemecoin: BigInt(String(t[7])),
      ptBackingNumerator: BigInt(String(t[8])),
      ptBackingDenominator: BigInt(String(t[9])),
      settled: Boolean(t[10]),
    });
  }

  async getPreviewRedeemYtUAsset(
    chainId: number,
    splitter: string,
    verseId: bigint,
    ytAmount: bigint,
  ): Promise<DataResult<bigint>> {
    const c = this.chain(chainId);
    if (c.status !== 'ok') return c;
    const raw = await this.guard(() =>
      c.data.port.call(spec(splitter, splitterAbi, 'previewRedeemYTUAsset', [verseId, ytAmount])),
    );
    if (raw.status !== 'ok') return raw;
    return ok(BigInt(String(raw.data)));
  }

  async getVaultState(
    chainId: number,
    vault: string,
  ): Promise<DataResult<{ totalAssets: bigint; assetsPerShareBase: bigint }>> {
    const c = this.chain(chainId);
    if (c.status !== 'ok') return c;
    const raw = await this.guard(() =>
      c.data.port.multicall([
        spec(vault, yieldVaultAbi, 'totalAssets'),
        spec(vault, yieldVaultAbi, 'convertToAssets', [10n ** 18n]),
      ]),
    );
    if (raw.status !== 'ok') return raw;
    const [totalAssets, perShare] = raw.data as [bigint, bigint];
    return ok({ totalAssets, assetsPerShareBase: perShare });
  }

  async getGovernanceSnapshot(
    chainId: number,
    incentivizer: string,
  ): Promise<
    DataResult<{
      currentCycleId: bigint;
      cycleDurationSecs: bigint;
      current: { startTime: bigint; endTime: bigint; totalVotes: bigint };
      previous: { startTime: bigint; endTime: bigint; totalVotes: bigint } | null;
      treasury: { tokens: string[]; balances: bigint[] };
      previousTreasury: { tokens: string[]; balances: bigint[] } | null;
      rewards: { tokens: string[]; amounts: bigint[] };
      metaData: { rewardRatio: bigint; rewardTokenList: string[] } | null;
    }>
  > {
    const c = this.chain(chainId);
    if (c.status !== 'ok') return c;
    const head = await this.guard(() =>
      c.data.port.multicall([
        spec(incentivizer, incentivizerAbi, 'currentCycleId'),
        spec(incentivizer, incentivizerAbi, 'CYCLE_DURATION'),
        spec(incentivizer, incentivizerAbi, 'metaData'),
      ]),
    );
    if (head.status !== 'ok') return head;
    const [cycleId, duration] = head.data as [bigint, bigint];
    // metaData = (currentCycleId, rewardRatio, governor, treasuryTokenList, rewardTokenList);
    // keep the live ratio + registered reward list the finalize rule reads.
    const metaTuple = asTupleArray(head.data[2]);
    const metaData = {
      rewardRatio: BigInt(String(metaTuple[1])),
      rewardTokenList: (metaTuple[4] as string[] | undefined) ?? [],
    };
    const cycle = (id: bigint) => spec(incentivizer, incentivizerAbi, 'cycleInfo', [id]);
    const body = await this.guard(() =>
      c.data.port.multicall([
        cycle(cycleId),
        ...(cycleId > 0n ? [cycle(cycleId - 1n)] : []),
        spec(incentivizer, incentivizerAbi, 'getTreasuryBalances', [cycleId]),
        ...(cycleId > 0n
          ? [spec(incentivizer, incentivizerAbi, 'getTreasuryBalances', [cycleId - 1n])]
          : []),
        spec(incentivizer, incentivizerAbi, 'getRemainingClaimableRewards'),
      ]),
    );
    if (body.status !== 'ok') return body;
    const rows = body.data as unknown[];
    // cycleInfo returns named outputs (startTime/endTime/totalVotes + token lists); keep the
    // timing triple and drop the lists (balances come from getTreasuryBalances instead)
    const timingOf = (value: unknown) => {
      const t = asTupleArray(value);
      return {
        startTime: BigInt(String(t[0])),
        endTime: BigInt(String(t[1])),
        totalVotes: BigInt(String(t[2])),
      };
    };
    const listPair = (value: unknown) => {
      const t = asTupleArray(value);
      return { tokens: t[0] as string[], balances: t[1] as bigint[] };
    };
    const hasPrevious = cycleId > 0n;
    const rewardPair = (value: unknown) => {
      const t = asTupleArray(value);
      return { tokens: t[0] as string[], amounts: t[1] as bigint[] };
    };
    return ok({
      currentCycleId: cycleId,
      cycleDurationSecs: duration,
      current: timingOf(rows[0]),
      previous: hasPrevious ? timingOf(rows[1]) : null,
      treasury: listPair(rows[hasPrevious ? 2 : 1]),
      previousTreasury: hasPrevious ? listPair(rows[3]) : null,
      rewards: rewardPair(rows[hasPrevious ? 4 : 2]),
      metaData,
    });
  }
}

/** Lazy module singleton: one onchain repository instance per server process */
let cached: OnchainRepository | null = null;

export function getOnchainRepository(): OnchainRepository {
  return (cached ??= new RpcOnchainRepository((chainId) => {
    const client = getPublicClient(chainId);
    return client ? createViemRpcPort(client) : null;
  }));
}

/** Test seam: build a repository against injected port/config resolvers (no env dependence) */
export function buildRpcRepository(
  portFor: PortResolver,
  configFor?: ConfigResolver,
): OnchainRepository {
  return new RpcOnchainRepository(portFor, configFor);
}
