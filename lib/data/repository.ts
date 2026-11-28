// Onchain data repository (contract read layer, §9.1 direct-RPC list) -- the real-data side of the
// The site's only repository; serves testnets now and mainnets after their deployment round.
// Only returns real data sources or structured unavailable states; never falls back to prototype
// data. Raw contract returns map to domain ViewModels before anything downstream sees them
// (architecture.md §4).
//
// RPC facts come from the frozen ABI set (contracts/abi/<abiVersion>) + deployments/{chainId}.json
// addresses via lib/web3; the RpcPort seam is the interface-level mock point for unit tests
// (§11.1: mock the RPC edge, never the domain mapping rules).
import 'server-only';

import type { Abi } from 'viem';
import {
  getChainConfig,
  REGISTRATION_HUB_CHAIN_ID,
  type OutrunChainConfig,
  type ResolvedChain,
} from '../web3/chains';
import { getPublicClient } from '../web3/public-client';
import { redactRpcSecrets } from '../web3/redact';
import { createViemRpcPort } from '../web3/viem-rpc-port';
import type { ContractCallSpec, ReceiptView, RpcPort } from '../web3/rpc-port';
import {
  erc20ReadAbi,
  faucetAbi,
  hookAbi,
  hookLensAbi,
  launcherAbi,
  outrunRouterAbi,
  polendAbi,
  psmAbi,
  registrationCenterAbi,
  splitterAbi,
  stakingPositionAbi,
  swapRouterAbi,
  syReadAbi,
  usrVaultAbi,
  yieldVaultAbi,
  incentivizerAbi,
} from '../web3/abis';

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

export type AccountStateView = {
  address: string;
  nativeBalance: bigint;
  nonce: number;
  /** EIP-7702 delegation state read from eth_getCode (§6.5 detection order) */
  delegation: 'eoa' | 'kernel-delegated' | 'unsupported-delegation' | 'contract';
};

export type TokenBalanceView = {
  address: string;
  symbol: string;
  decimals: number;
  balance: bigint;
};

export type AllowanceView = { token: string; spender: string; amount: bigint };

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
  /** referrerRebateBps / 100 (1000 bps -> 10) */
  ratePercent: number;
  /** in-kind pending rebates per supported fee currency */
  pending: Array<{ currency: string; amount: bigint }>;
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

export type GenesisEntitlementsView = {
  genesisFund: bigint;
  genesisIsRefunded: boolean;
  genesisIsRedeemed: boolean;
  preorderFunds: bigint;
  preorderClaimedMemecoin: bigint;
  preorderIsRefunded: boolean;
  normalYTClaimed: boolean;
  /** msg.sender-scoped read: the account must ride on the eth_call from-address */
  claimablePreorderMemecoin: bigint;
  pendingUAssetFee: bigint;
  pendingPTFee: bigint;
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

/** Genesis financial params (R-04): registration-time constraints the participation UI needs —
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

export type UsrVaultStateView = {
  vault: string;
  asset: string;
  usrRate: bigint;
  accrualIndex: bigint;
  totalAssets: bigint;
  account?: { address: string; shares: bigint; assets: bigint };
};

export type CdpPositionView = {
  positionId: bigint;
  owner: string;
  syStaked: bigint;
  principalDebt: bigint;
  accruedInterest: bigint;
  lastRate: bigint;
};

/** Staking-path pay asset (R-04): one SP depositable token with its live anchor preview */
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
  /** Balances/allowances/nonce/EIP-7702 code (§9.1) */
  getAccountState(chainId: number, address: string): Promise<DataResult<AccountStateView>>;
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
  getAllowances(
    chainId: number,
    owner: string,
    spender: string,
    tokens: readonly string[],
  ): Promise<DataResult<AllowanceView[]>>;
  /** RPC head block minus the chain's safeBlockLag (finalityPolicy) */
  getSafeBlockNumber(chainId: number): Promise<DataResult<number>>;
  getTransactionReceipt(chainId: number, hash: string): Promise<DataResult<ReceiptView | null>>;

  /** R-07 faucet: daily limits + claimable probes + UUSD PSM pair state */
  getFaucetStatus(chainId: number, account?: string): Promise<DataResult<FaucetStatusView>>;
  /** R-06 referral: rate + in-kind pending rebates on the chain's fee currencies */
  getReferralSnapshot(chainId: number, referrer: string): Promise<DataResult<ReferralSnapshotView>>;
  /** R-03 launch: symbol gate + duration bounds from the registration hub chain */
  getRegistrationPreview(symbol: string): Promise<DataResult<RegistrationPreviewView>>;
  /** R-04 verse: user entitlements/claim state */
  getGenesisEntitlements(
    chainId: number,
    verseId: bigint,
    account: string,
  ): Promise<DataResult<GenesisEntitlementsView>>;
  /** R-04 verse: account's equivalent genesis funds on one chain (normal + leveraged debt
   *  principal) in uAsset base units — the per-chain leg of the all-chain 「你的参与」 sum.
   *  Mirrors the client-side readGenesisParticipation (launcher + POLend multicall). */
  getAccountGenesisFunds(
    chainId: number,
    verseId: bigint,
    account: string,
  ): Promise<DataResult<bigint>>;
  /** R-04 verse: stage/pause/capacity runtime state */
  getVerseRuntime(chainId: number, verseId: bigint): Promise<DataResult<VerseRuntimeView>>;
  /** R-04 verse: authoritative stage off the launcher at head — the subgraph entity trails
   *  re-indexing, and stage gates whole page sections (degrade rules live on the caller) */
  getVerseStage(chainId: number, verseId: bigint): Promise<DataResult<VerseStage>>;
  /** R-04 verse: settlement (Locked) timestamp off the launcher's ChangeStage event log at
   *  head; null = the verse never locked. A provider log-range cap degrades to rpc-error. */
  getVerseLockedAt(chainId: number, verseId: bigint): Promise<DataResult<number | null>>;
  /** R-04 verse: unlock (Unlocked) timestamp off the same ChangeStage log — the start of the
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
  /** R-04 verse: genesis financial params (preorder ratio / min success / leverage rate+cap) */
  getVerseFinancials(
    chainId: number,
    verseId: bigint,
    uAsset: string,
  ): Promise<DataResult<VerseFinancialsView>>;
  /** Rates/capacity reads (§9.1) */
  getPsmState(chainId: number, psm: string): Promise<DataResult<PsmStateView>>;
  getUsrVaultState(
    chainId: number,
    vault: string,
    account?: string,
  ): Promise<DataResult<UsrVaultStateView>>;
  /** CDP position detail on a named OutrunStakingPosition deployment (id discovery is Graph-side) */
  getCdpPosition(
    chainId: number,
    stakingPosition: string,
    positionId: bigint,
  ): Promise<DataResult<CdpPositionView>>;
  /** R-04 stake route: SP instances bound to the family uAsset + their SY depositable tokens */
  getStakeSources(chainId: number, uAsset: string): Promise<DataResult<StakeSourceView[]>>;
  /** R-04 trade desk quote via MemeverseUniswapHookLens (pool key comes from verse metadata).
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
   *  treasury balances and the remaining reward pool in two dependent rounds. */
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
    }>
  >;
}

type PortResolver = (chainId: number) => RpcPort | null;
type ConfigResolver = (chainId: number) => ResolvedChain;

const STAGE_NAMES = ['genesis', 'refund', 'locked', 'unlocked'] as const;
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

class RpcOnchainRepository implements OnchainRepository {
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
          `contract ${name} not present in deployments/${config.chainId}.json`,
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

  async getAccountState(chainId: number, address: string): Promise<DataResult<AccountStateView>> {
    const c = this.chain(chainId);
    if (c.status !== 'ok') return c;
    const { port, config } = c.data;
    return this.guard(async () => {
      const [nativeBalance, nonce, code] = await Promise.all([
        port.getBalance(address),
        port.getTransactionCount(address),
        port.getCode(address),
      ]);
      // §6.5 detection order: empty=EOA; 0xef0100-prefixed=7702 delegation (Kernel when the suffix
      // address matches the manifest, otherwise unsupported); other non-empty=plain contract
      let delegation: AccountStateView['delegation'] = 'contract';
      if (code === '0x') delegation = 'eoa';
      else if (code.startsWith('0xef0100')) {
        const implementation = '0x' + code.slice('0xef0100'.length).padStart(40, '0');
        delegation =
          implementation.toLowerCase() === config.kernel7702Implementation.toLowerCase()
            ? 'kernel-delegated'
            : 'unsupported-delegation';
      }
      return { address, nativeBalance, nonce, delegation };
    });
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
    return this.guard(async () => {
      const raw = await port.multicall(
        tokens.flatMap((token) => [
          spec(token, erc20ReadAbi, 'balanceOf', [address]),
          spec(token, erc20ReadAbi, 'symbol'),
          spec(token, erc20ReadAbi, 'decimals'),
        ]),
      );
      const out: TokenBalanceView[] = [];
      for (let i = 0; i < tokens.length; i++) {
        out.push({
          address: tokens[i]!,
          symbol: raw[i * 3 + 1] as string,
          decimals: raw[i * 3 + 2] as number,
          balance: raw[i * 3] as bigint,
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
      const raw = await port.multicall(
        tokens.flatMap((token) => [
          spec(token, erc20ReadAbi, 'decimals'),
          spec(token, erc20ReadAbi, 'totalSupply'),
        ]),
      );
      const out = new Map<string, { decimals: number; totalSupply: bigint }>();
      for (let i = 0; i < tokens.length; i++) {
        out.set(tokens[i]!.toLowerCase(), {
          decimals: raw[i * 2] as number,
          totalSupply: raw[i * 2 + 1] as bigint,
        });
      }
      return out;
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
      const raw = await port.multicall(
        owners.map((owner) => spec(token, erc20ReadAbi, 'balanceOf', [owner])),
      );
      return new Map(owners.map((owner, i) => [owner.toLowerCase(), raw[i] as bigint]));
    });
  }

  async getAllowances(
    chainId: number,
    owner: string,
    spender: string,
    tokens: readonly string[],
  ): Promise<DataResult<AllowanceView[]>> {
    const c = this.chain(chainId);
    if (c.status !== 'ok') return c;
    const { port } = c.data;
    if (tokens.length === 0) return ok([]);
    return this.guard(async () => {
      const raw = await port.multicall(
        tokens.map((token) => spec(token, erc20ReadAbi, 'allowance', [owner, spender])),
      );
      return raw.map((amount, i) => ({ token: tokens[i]!, spender, amount: amount as bigint }));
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
      const limitRaw = await port.multicall(
        candidates.map((token) => spec(faucet.data, faucetAbi, 'tokenInfos', [token])),
      );
      const served = candidates.filter((_, i) => (limitRaw[i] as bigint) > 0n);
      const limits = served.map((token) => limitRaw[candidates.indexOf(token)] as bigint);
      const metaRaw = served.length
        ? await port.multicall(
            served.flatMap((token) => [
              spec(token, erc20ReadAbi, 'symbol'),
              spec(token, erc20ReadAbi, 'name'),
            ]),
          )
        : [];
      const probes = account
        ? await Promise.all(
            served.map((token) =>
              port.probe(spec(faucet.data, faucetAbi, 'claim', [token], account)),
            ),
          )
        : null;
      const tokens: FaucetTokenView[] = served.map((token, i) => ({
        address: token,
        symbol: metaRaw[i * 2] as string,
        name: metaRaw[i * 2 + 1] as string,
        dailyLimit: limits[i]!,
        claimable: probes ? probes[i]!.ok : null,
      }));

      const psmState = (await port.multicall([
        spec(psm.data, psmAbi, 'tin'),
        spec(psm.data, psmAbi, 'tout'),
        spec(psm.data, psmAbi, 'stockCap'),
        spec(psm.data, psmAbi, 'netUAssetMinted'),
        spec(psm.data, psmAbi, 'uAsset'),
        spec(psm.data, psmAbi, 'reserveToken'),
      ])) as [bigint, bigint, bigint, bigint, string, string];
      const [tinWad, toutWad, stockCap, netMinted, uAsset, reserve] = psmState;
      const balances = account
        ? await port.multicall([
            spec(uAsset, erc20ReadAbi, 'balanceOf', [account]),
            spec(reserve, erc20ReadAbi, 'balanceOf', [account]),
          ])
        : null;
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
    const hook = this.requireContract(config, 'MemeverseUniswapHook');
    if (hook.status !== 'ok') return hook;
    // Fee currencies on this chain = the uAsset family deployments
    const currencies =
      config.contracts.status === 'deployed'
        ? Object.entries(config.contracts.addresses)
            .filter(([name]) => name.startsWith('UAsset.'))
            .map(([, address]) => address)
        : [];
    return this.guard(async () => {
      const raw = await port.multicall([
        spec(hook.data, hookAbi, 'referrerRebateBps'),
        ...currencies.map((currency) =>
          spec(hook.data, hookAbi, 'pendingRebateOf', [referrer, currency]),
        ),
      ]);
      const bps = raw[0] as bigint;
      return {
        ratePercent: Number(bps) / 100,
        pending: currencies.map((currency, i) => ({
          currency,
          amount: raw[i + 1] as bigint,
        })),
      };
    });
  }

  async getRegistrationPreview(symbol: string): Promise<DataResult<RegistrationPreviewView>> {
    // Symbol gate + duration bounds live at the single registration hub
    // (MemeverseRegistrationCenter); spokes only carry the omnichain registrar facade. The hub is
    // a fixed deployment fact (REGISTRATION_HUB_CHAIN_ID), not a per-call search.
    const hubChainId = REGISTRATION_HUB_CHAIN_ID;
    const c = this.chain(hubChainId);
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
      hubChainId,
      symbolAvailable: available,
      minDurationDays: Number(minDays),
      maxDurationDays: Number(maxDays),
      lockupDays: FIXED_LOCKUP_DAYS,
    });
  }

  async getGenesisEntitlements(
    chainId: number,
    verseId: bigint,
    account: string,
  ): Promise<DataResult<GenesisEntitlementsView>> {
    const c = this.chain(chainId);
    if (c.status !== 'ok') return c;
    const launcher = this.requireContract(c.data.config, 'MemeverseLauncher');
    if (launcher.status !== 'ok') return launcher;
    const { port } = c.data;
    const raw = await this.guard(() =>
      port.multicall([
        spec(launcher.data, launcherAbi, 'userGenesisData', [verseId, account]),
        spec(launcher.data, launcherAbi, 'userPreorderData', [verseId, account]),
        spec(launcher.data, launcherAbi, 'normalYTClaimed', [verseId, account]),
        spec(launcher.data, launcherAbi, 'claimablePreorderMemecoin', [verseId], account),
        spec(launcher.data, launcherAbi, 'pendingAuxiliaryGovFeeStates', [verseId]),
      ]),
    );
    if (raw.status !== 'ok') return raw;
    const [genesis, preorder, ytClaimed, claimable, auxFees] = raw.data as [
      [bigint, boolean, boolean],
      [bigint, bigint, boolean],
      boolean,
      bigint,
      [bigint, bigint],
    ];
    return ok({
      genesisFund: genesis[0],
      genesisIsRefunded: genesis[1],
      genesisIsRedeemed: genesis[2],
      preorderFunds: preorder[0],
      preorderClaimedMemecoin: preorder[1],
      preorderIsRefunded: preorder[2],
      normalYTClaimed: ytClaimed,
      claimablePreorderMemecoin: claimable,
      pendingUAssetFee: auxFees[0],
      pendingPTFee: auxFees[1],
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
    // userGenesisData is a named tuple: viem may decode positionally or by field names
    const genesisFund = Array.isArray(genesis)
      ? BigInt(String(genesis[0]))
      : BigInt(String((genesis as { genesisFund?: unknown }).genesisFund ?? 0n));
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
    return ok({
      stage: STAGE_NAMES[stageRaw] ?? 'locked',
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
    const stage = STAGE_NAMES[raw.data as number];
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
    const { port } = c.data;
    return this.guard(async () => {
      const logs = await port.getLogs({
        address: launcher.data,
        abi: launcherAbi,
        eventName: 'ChangeStage',
        args: { verseId },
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
    const { port } = c.data;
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
          }),
        ),
      );
      return logs.some((entries) => entries.length > 0);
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
    // oftReceiveGasLimit, yieldDispatcherGasLimit}; LeveragedDebtInfo = {totalInterest,
    // totalDebt, interestRate, debtCap, remainingAdditionalInterest}; FundMetaData =
    // [minTotalFund, fundBasedAmount]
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
    const raw = await this.guard(() =>
      port.multicall([
        spec(psm, psmAbi, 'tin'),
        spec(psm, psmAbi, 'tout'),
        spec(psm, psmAbi, 'stockCap'),
        spec(psm, psmAbi, 'netUAssetMinted'),
        spec(psm, psmAbi, 'uAsset'),
        spec(psm, psmAbi, 'reserveToken'),
      ]),
    );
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

  async getUsrVaultState(
    chainId: number,
    vault: string,
    account?: string,
  ): Promise<DataResult<UsrVaultStateView>> {
    const c = this.chain(chainId);
    if (c.status !== 'ok') return c;
    const { port } = c.data;
    return this.guard(async () => {
      const base = await port.multicall([
        spec(vault, usrVaultAbi, 'usrRate'),
        spec(vault, usrVaultAbi, 'accrualIndex'),
        spec(vault, usrVaultAbi, 'totalAssets'),
        spec(vault, usrVaultAbi, 'asset'),
        ...(account ? [spec(vault, usrVaultAbi, 'balanceOf', [account])] : []),
      ]);
      if (!account) {
        return {
          vault,
          asset: base[3] as string,
          usrRate: base[0] as bigint,
          accrualIndex: base[1] as bigint,
          totalAssets: base[2] as bigint,
        };
      }
      const shares = base[4] as bigint;
      const assets = (await port.call(
        spec(vault, usrVaultAbi, 'convertToAssets', [shares]),
      )) as bigint;
      return {
        vault,
        asset: base[3] as string,
        usrRate: base[0] as bigint,
        accrualIndex: base[1] as bigint,
        totalAssets: base[2] as bigint,
        account: { address: account, shares, assets },
      };
    });
  }

  async getCdpPosition(
    chainId: number,
    stakingPosition: string,
    positionId: bigint,
  ): Promise<DataResult<CdpPositionView>> {
    const c = this.chain(chainId);
    if (c.status !== 'ok') return c;
    const raw = await this.guard(() =>
      c.data.port.call(spec(stakingPosition, stakingPositionAbi, 'positions', [positionId])),
    );
    if (raw.status !== 'ok') return raw;
    const [owner, syStaked, principalDebt, accruedInterest, lastRate] = raw.data as [
      string,
      bigint,
      bigint,
      bigint,
      bigint,
    ];
    return ok({ positionId, owner, syStaked, principalDebt, accruedInterest, lastRate });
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
      // Family binding per SP: uAsset() must equal the requested family uAsset (asset-flows S2:
      // registry is chain-read, never hardcoded — a UETH verse never sees USD sources)
      const bound = await Promise.all(
        entries.map(async ([name, sp]) => {
          const meta = await port.multicall([
            spec(sp, stakingPositionAbi, 'uAsset'),
            spec(sp, stakingPositionAbi, 'SY'),
          ]);
          return { name, sp, uAsset: meta[0] as string, sy: meta[1] as string };
        }),
      );
      // Sources are independent — each one's SY→tokens→previews chain closes internally — so the
      // family fans out concurrently; serial sources were the measured cold-path wall driver
      return Promise.all(
        bound
          .filter((row) => row.uAsset.toLowerCase() === uAsset.toLowerCase())
          .map(async (source) => {
            const tokensIn = (
              (await port.call(spec(source.sy, syReadAbi, 'getTokensIn'))) as string[]
            ).filter((token) => token !== ZERO);
            const tokens = await Promise.all(
              tokensIn.map(async (address) => {
                const meta = await port.multicall([
                  spec(address, erc20ReadAbi, 'symbol'),
                  spec(address, erc20ReadAbi, 'decimals'),
                ]);
                return { address, symbol: meta[0] as string, decimals: meta[1] as number };
              }),
            );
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
    }>
  > {
    const c = this.chain(chainId);
    if (c.status !== 'ok') return c;
    const head = await this.guard(() =>
      c.data.port.multicall([
        spec(incentivizer, incentivizerAbi, 'currentCycleId'),
        spec(incentivizer, incentivizerAbi, 'CYCLE_DURATION'),
      ]),
    );
    if (head.status !== 'ok') return head;
    const [cycleId, duration] = head.data as [bigint, bigint];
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
