// Domain view types consumed by pages and components. Pure types: no runtime code, no data
// source. The onchain adapter produces these shapes; every page imports them from here (or
// through the site-data facade) so a display rule can never drift between readers.
import type { StakingApr } from './staking-apr';
import type { SourceRecord } from './view-models';
import type { VerseStage } from './types';

export type { StakingApr, StakingAprValue, StakingAprWindow } from './staking-apr';

export type Market = SourceRecord & {
  verseId: string;
  pool: 'main' | 'pol-uasset' | 'pt-uasset' | 'pt-pol';
  tvl: number;
  feeState: string;
  /** Pool dynamic fee rate (markets feeRate bps -> ratio, e.g. 0.008=0.8%); null=slot */
  feeRate: number | null;
  /** 24h volume snapshot; null=source missing -> UI does not render */
  volume24h: number | null;
  /** Trailing 7-day fee APR sample (display-derived value); null=this APR slot is not rendered */
  apr7d: number | null;
  /** LP mint rate sample: LP amount minted per 1 quote-side supplied (derived from Add Liquidity dialog output); null=dialog output falls back to 0.00 on empty */
  lpPerQuote: number | null;
};

export type Social = {
  kind: 'website' | 'x' | 'telegram' | 'discord';
  url: string;
};

export type VerseChainAggregates = {
  normalRaised: number;
  leverageInterest: number;
  preorderRaised: number;
  participantCount: number;
};

export type Verse = SourceRecord & {
  name: string;
  symbol: string;
  stage: VerseStage;
  governanceChain: number;
  governanceChainName: string;
  /** Viewing chain id: the chain whose local genesis state this row shows (equals governanceChain
   * in single-row sources; in the onchain build each omnichain verse expands to one row per
   * registered chain, each row carrying that chain's own raised/progress/participants). Detail
   * links keep the verse id only — the detail page scopes to the ?chain= view chain, falling
   * back to the governance chain when absent or unlanded. */
  chainId: number;
  chainName: string;
  /** Cross-chain totals for the fact row (same uAsset denomination on every chain): the verse's
   *  raised sums across all landed chains. Single-chain Progress/Success-threshold meters
   *  never use these — each chain settles its own genesis independently. Partial sum: a
   *  chain whose read failed is skipped, not voided — the slot shows the sum over the chains
   *  that answered (mirrors the rank table's sum over stored rows). */
  omniRaised: number | null;
  /** Same partial-sum contract as omniRaised: the count over every chain that answered; a
   *  failed chain read is skipped instead of degrading the slot. */
  omniParticipantCount: number | null;
  /** Registered omnichain chain ids, first = governance chain (on-chain registration truth).
   * This is the registration request set — not every chain necessarily landed the verse. */
  omnichainIds: number[] | null;
  /** Chains whose subgraph actually holds this verse (landed set). null = the source carries no
   *  per-chain presence data, so no chain icons are rendered. */
  deployedChainIds: number[] | null;
  /** Per-chain local genesis state for every landed chain (onchain detail build only): the
   *  wallet-chain-following displays (threshold meters, participation panel aggregates) switch
   *  rows by the connected wallet's chain. null/absent = single-row sources (single-row sources)
   *  keep the canonical props. Keyed by chain id as string (RSC-serializable). */
  chainAggregates?: Record<string, VerseChainAggregates> | null;
  /** null = the source timestamp is outside the representable date range (dirty index row):
   *  the slot does not render instead of failing the whole row */
  createdAt: string | null;
  participantCount: number;
  /** One-line description (registration-phase metadata); source missing=null -> UI does not render */
  description: string | null;
  /** Social links (registration-phase metadata); source missing=empty array -> UI does not render */
  socials: Social[];
  /** Verse-wide cap in USD, per-chain contribution summed (the discovery card's rank-table
   *  derivation): genesis chain = (normal + leveraged principal) × 7 / 10 + preorder — the
   *  principal POLend lent (`totalLeveragedDebt`), not the interest the user paid, which only
   *  sizes `leverageInterest`; locked/unlocked chain = local memecoin supply × local
   *  main-pool price; refund chain = 0 (an all-refund verse is 0, not null). Contributions
   *  are summed in uAsset, then priced by the uAsset USD sample. A chain whose read failed
   *  (or whose leveraged principal is unknown) is skipped — the cap is the sum over the
   *  chains that answered; null only when nothing is readable (never a fabricated 0). */
  marketCapUsd: number | null;
  /** null = the min success threshold could not be read (the rank table does not store it and
   *  the RPC fallback failed); the panels hide the threshold and its ratios instead of
   *  claiming a 0 minimum */
  minSuccessThreshold: number | null;
  normalRaised: number;
  leverageInterest: number;
  preorderRaised: number;
  /** Ranked size key = normal + leverage only; preorder is its own capacity slot and never
   *  counted as raised size. Cross-chain: the sum of every readable landed chain's legs —
   *  same metric as the rank table's `verse_totals.size_uasset` (sum over stored rows), so
   *  db and live rungs rank one verse identically. List assemblies overwrite the
   *  single-chain placeholder from `toVerse` with the cross-chain sum. null = the db row's
   *  size has not been computed yet; the size axis sinks it instead of ranking it as 0. */
  participationSize: number | null;
  /** participationSize × the raise asset's USD price — the `size` sort compares this (uAsset
   *  sums of different assets are only comparable priced, same axis as the rank table's
   *  cross-asset merge). null = unpriced; the size sort sinks nulls. */
  participationSizeUsd: number | null;
  /** Raise uAsset symbol resolved from the on-chain address via the deployment tables
   *  (onchain build); null = address outside the tables — every raise-asset slot degrades
   *  (cap/labels hide, participation and swap lookups fail closed) instead of borrowing a
   *  known symbol with a real price */
  raiseAsset: string | null;
  /** null = the threshold needed to compute the ratio is unavailable; the card renders its
   *  unavailable slot instead of an invented 0% (same rule as preorder below) */
  normalProgress: number | null;
  leverageProgress: number | null;
  /** null = the min success threshold needed to compute the ratio is unavailable; the card
   *  renders its unavailable slot instead of an invented 0% */
  preorderProgress: number | null;
  /** null = the source timestamp is outside the representable date range (dirty index row) */
  endsAt: string | null;
  /** Preorder capacity ratio snapshot (capacity=(normal funds + leverage debt principal)×70%×capacity ratio); source missing=null -> UI does not render */
  preorderCapacityRatio: number | null;
  /** Leverage one-time interest rate snapshot (locked at registration, not annualized; debt allowance=interest÷rate); source missing=null -> UI does not render */
  leverageInterestRate: number | null;
  /** Leverage debt cap snapshot (in uAsset); source missing=null -> UI does not render */
  leverageDebtCap: number | null;
  /** Exact on-chain rate as an 18-dec wad string (the panel's debt math uses this, not the float) */
  leverageInterestRateWad: string | null;
  /** Exact preorder capacity ratio in bps (integer; the panel's cap math uses this) */
  preorderCapRatioBps: number | null;
  /** Chain `previewPreorderCapacity` remaining, uAsset 18-dec base units; null = unread */
  preorderRemainingBase: string | null;
  /** Fast Mode: genesis ends early once any threshold is met (false when the source does not mark it) */
  fastGenesis: boolean;
  /** Unlock time = genesis deadline + FIXED_LOCKUP_DURATION(365d); shown on locked/unlocked cards.
   *  null = the source timestamp is outside the representable date range (dirty index row) */
  unlockTimeAt: string | null;
  /** 24h main-pool volume (USD on the discovery card); source missing=null -> unavailable slot */
  volume24h: number | null;
  /** Staking APR snapshot (percentage value, 5.688 ratio -> 568.8); source missing=null -> UI shows an unavailable slot */
  stakingApr: number | null;
  /** DAO treasury balance snapshot (in USD); source missing=null -> UI shows an unavailable slot */
  treasuryFundUsd: number | null;
  unlockedAt: string | null;
  currentPrice: number | null;
  change24h: number | null;
  /** Memecoin CA (subgraph verse.memecoin, deployed at registration and carried in every stage); null=source row omitted it -> address search does not match */
  memecoinAddress: string | null;
  markets: Market[];
};

export type Asset = SourceRecord & {
  symbol: string;
  /** ERC20 decimals (chain meta on the onchain build, assets.json sample from the chain);
   * amount math parses typed strings straight into these units — never via float */
  decimals?: number;
  /** Token proper name (assets.json name; missing=components fall back to symbol) */
  name?: string;
  anchorNote?: string;
  /** sy asset to anchor-asset conversion sample rate (1 sy ≈ N anchor assets -> N uAsset, changes in real time; missing=falls back to face value 1, no slot) */
  anchorValue?: number;
  /** PSM mint-side fee (tin) for a reserve payable on the face-value direct path; null/absent=rate unread
   *  (par preview, fee row not rendered) */
  psmFeeIn?: number | null;
  /** Same tin as an exact 18-dec wad string — the amount math deducts THIS (float is display only) */
  psmFeeInWad?: string;
  /** Stake-leg preview: uAsset base units minted per ONE whole input token (router
   * `previewStakeFromToken` at 10^decimals), exactly as read on-chain — the panel multiplies
   * the typed amount by this ratio in bigint */
  anchorPreviewBase?: string;
  /** Stake-manager address driving the stake-funded genesis leg (FundInput.sp); carried only by
   *  the on-chain pay-asset registry — samples have no SP */
  sp?: string;
};

export type Snapshot = {
  timeAnchor: string;
  verses: Verse[];
  assets: Asset[];
  /** Mirrors the live getHomeMetrics() shape: TVL is protocol-absorbed uAsset supply, the
   *  economy count comes from the derived index (Graph fallback), and participants are the
   *  sum of per-chain distinct counts over the chains that answered (null when none did). */
  homeMetrics: {
    tvlUsd: number | null;
    deployedVerseCount: number | null;
    participantCount: number | null;
  };
  displayAccount: {
    address: string;
    sourceRef: string;
  };
};

export type Participation = {
  verseId: string;
  owner: string;
  kind: 'normal' | 'leverage' | 'preorder';
  /** Participation route (only meaningful for kind=normal; other kinds should omit it, not schema-enforced; null=absent from the record) */
  route: 'direct' | 'stake' | null;
  amount: number;
  sourceRef: string;
};

export type YieldSource = {
  /** Source id (sample registry, ysrc prefix) */
  id: string;
  sourceRef: string;
  /** Source name (Lido/Aave...) */
  name: string;
  /** Asset group participable under this source (determined only after choosing the source) */
  assets: Asset[];
};

export type ParticipationOptions = {
  /** uAsset raised by this verse (specified at creation, the sole denomination asset for direct pay/preorder; null=missing from the raise-asset whitelist) */
  raiseAsset: Asset | null;
  /** Reserve assets payable on the face-value direct-swap path (PSM pairs read from the registry, no project affiliation assumed) */
  reserves: Asset[];
  /** Staking-path source registry (source -> asset group, read from the registry, no project affiliation assumed) */
  yieldSourceRegistry: YieldSource[];
  /** Leverage-interest Credit direct-pay asset (kind=credit and pairedUAssetId=this verse's raised uAsset; null=no paired Credit) */
  creditAsset: Asset | null;
};

export type Candle = { t: string; o: number; h: number; l: number; c: number; v: number };

export type FineCandles = {
  '1m': Candle[];
  '5m': Candle[];
  '15m': Candle[];
};

export type VerseTrade = {
  /** Main-pool candles (1h raw granularity); empty=no sample (degradation notice) */
  candles: Candle[];
  /** Fine-granularity candle samples (all granularities selectable); null=source missing */
  fineCandles: FineCandles | null;
  tokenStats: {
    price: number | null;
    change24h: number | null;
    /** Market cap = current price × total supply (derived); null=any input missing */
    marketCap: number | null;
    /** Main-pool TVL (stats-bar convention; the four-pool total is computed by the Liquidity tab itself).
     *  null = uAsset USD sample missing (feed failure / unresolved raise asset) -> the $ slot hides */
    liquidity: number | null;
    /** Main-pool 24h volume; null=main-pool volume missing */
    volume24h: number | null;
    holders: number | null;
    /** Omnichain memecoin supply = Σ readable landed chains' totalSupply (a chain whose read
     *  failed contributes nothing); null only when no chain's read answered */
    totalSupply: number | null;
    /** Memecoin CA (sample); null=no sample */
    tokenAddress: string | null;
  };
  pools: Array<
    Omit<Market, 'tvl'> & {
      /** USD-denominated pool TVL; null = uAsset USD sample missing — the uAsset-unit raw value
       *  is deliberately NOT rendered with a $ prefix (never a constant-ratio stand-in) */
      tvl: number | null;
      /** Both-side asset symbols of the pool (display order: MEME first); uAsset side = the verse's raise asset */
      baseSymbol: string;
      quoteSymbol: string;
    }
  >;
};

export type Staking = {
  vaultAddress: string;
  totalStaked: number;
  /** 1 share ≈ N Memecoin (including the virtualAssets buffer) */
  assetsPerShare: number;
  /** Realized APR windows (7D/14D/30D/inception, simple-annualized share-price growth); an
   *  unavailable window (vault younger than the span) is absent, a failed history read degrades */
  apr: StakingApr;
  /** Connected-account shares; null=accountless → Balance '--' (never a fake zero) */
  myShares: number | null;
  /** Share value = myShares × assetsPerShare (derived); null=accountless */
  myShareValue: number | null;
  /** Connected-account vote delegate; null=accountless */
  delegatee: string | null;
  /** Connected-account redeem queue; null=accountless (an empty array would read as "confirmed none") */
  pendingRedeems: Array<{
    lockedAssets: number;
    requestedAt: string;
    maturesAt: string;
    /** maturesAt ≤ snapshot anchor -> matured and withdrawable (REDEEM_DELAY≈1 day) */
    ready: boolean;
    /** Milliseconds remaining from the snapshot anchor to maturity (countdown display start; 0=matured) */
    remainingMs: number;
  }> | null;
  /** Matured total (Withdraw sub-tab Total Available); null=accountless */
  claimableTotal: number | null;
};

export type PolPosition = {
  polAddress: string;
  /** POL totalSupply; 0=honestly zero supply, null=totalSupply read failed (unknown) */
  polSupply: number | null;
  /** PT's fixed redemption anchor: uAsset per 1 POL registered once at bootstrap (splitter
   *  ratio; immutable by contract). NOT the current composition — the main pool price can
   *  drift away from it, which is exactly why dialogs derive from live quotes instead. */
  uAssetPerPol: number;
  /** POL nominal = current burn value: 2 × (main-pool uAsset reserve ÷ POL supply) — moves
   *  with the memecoin price as the LP composition shifts; null=pool read failed (unknown —
   *  the gauge slots, never pins to the frozen anchor) */
  nominalValuePerPol: number | null;
  /** POL/uAsset pool market price; 0=honestly empty pool (no LP), null=pool read failed (unknown, not worthless — gauge slots) */
  marketPricePerPol: number | null;
  /** PT/uAsset pool market price (uAsset per 1 PT — the market PT actually trades on,
   *  pol-splitter.md); 0=empty pool, null=read failed. NOT a POL-route composite: the
   *  PT/POL×POL/uAsset derivation prices PT through a pool users don't trade PT on. */
  marketPricePerPt: number | null;
  /** YT market price = the Flash Swap channel's BUY-side price (2026-11-06 用户裁定，两轮):
   *  (1 − PT/POL 池 dust 边际价) × POL 的 uAsset 市价 —— mint 1 POL、把 PT 半边按边际价卖
   *  回的成本，费已含（买入方付）。废跨池相减（PT/uAsset 与 POL/uAsset 不给 YT 定价）与
   *  储备比恒等式（1:1 种子池把 YT 价坍缩成 0，读作「免费」）。null=读失败/空池/PT≥1。 */
  marketPricePerYt: number | null;
  /** Flash Swap user fee-rate sample (sample band 0.3%-85% of the user's payment; spectrum <1% to very high); null=no static sample → the dialog's fee row slots */
  flashUserFeeRate: number | null;
  /** Connected-account balances; null=accountless/unknown → '--' slots (never fake zeros: a 0 would gate dialogs' input checks) */
  myPol: number | null;
  myPt: number | null;
  myYt: number | null;
  /** Connected-account memecoin balance in this verse (Mint POL supply side); null=accountless SSR path, wallet probes fill it client-side */
  myMemecoin: number | null;
  /** Connected-account uAsset balance (wallet-level asset; Mint POL supply side); null=accountless SSR path */
  myUAsset: number | null;
  /** Connected-account PSM-paired reserve balance in this verse (wallet-level; Swap reserve-side supply); null=accountless SSR path */
  myReserve: number | null;
  /** Four-pool LP token balances (Remove Liquidity supply side; key=pool identifier); null=accountless SSR path */
  myLp: {
    main: number | null;
    'pol-uasset': number | null;
    'pt-uasset': number | null;
    'pt-pol': number | null;
  };
  /** YT claimable after genesis ends (claimNormalYT, one-time pro rata by contribution); null=account-scoped, unknown accountless */
  claimableYt: number | null;
  /** uAsset redeemed per 1 YT (remaining pool after settlement × share / circulating YT; null=leg value unavailable, dialog Receive box falls back to 0.00) */
  ytRedeemUAssetPerUnit: number | null;
  /** Memecoin redeemed per 1 YT (settlementMemecoin × share / circulating YT; null=leg value unavailable, dialog Receive box falls back to 0.00) */
  ytRedeemMemecoinPerUnit: number | null;
  /** Claim-center sample legs (fifth tab; null=that claim row's sample is absent → row not rendered;
   *  onchain builds read the wallet's own entitlements client-side instead) */
  claimablePreorder: number | null;
  claimedPreorder: number | null;
  /** User's total preorder memecoin (purchasedMemecoin; no public on-chain view — live mode derives it from the vesting clock) */
  preorderTotal: number | null;
  /** Linear-unlock progress sample (no public on-chain view — live mode renders no progress slot) */
  preorderProgress: number | null;
  claimableUAssetFee: number | null;
  claimablePtFee: number | null;
  claimableLpMeme: number | null;
  claimableLpUAsset: number | null;
};

export type GovernanceAsset = {
  symbol: string;
  name: string;
  amount: number;
  usdValue: number;
};

export type GovernanceState = {
  cycleNumber: string;
  cycleDurationDays: number;
  /** null = the source timestamp is outside the representable date range (dirty index row) */
  cycleEndsAt: string | null;
  /** Cycle finalized (subgraph read; query ok but cycle unindexed reads false). null = subgraph
   *  unreadable (fault/unconfigured) — the settle banner and cycle chip degrade, never masquerade
   *  as "not finalized" */
  finalized: boolean | null;
  claimWindowEndsAt: string | null;
  governorAddress: string | null;
  incentivizerAddress: string | null;
  delegates: number | null;
  totalVotingPower: number | null;
  myVotes: number | null;
  treasuryUAsset: number | null;
  /** Allocation ratio (bps; initial 2500=25%, governance-changeable) */
  rewardRatioBps: number | null;
  cumulativeIncentivePool: number | null;
  /** Current-cycle treasury composition sample (null=no sample -> breakdown entry not rendered) */
  treasuryAssets: GovernanceAsset[] | null;
  currentCycleVotes: { total: number; mine: number | null } | null;
  /** If already voted this cycle, the estimated claimable for this cycle by vote share (derived) */
  estimatedClaimable: number | null;
  lastCycle: {
    number: string;
    /** Previous cycle's end-of-cycle treasury USD (null=pricing unavailable -> row not rendered) */
    treasuryUAsset: number | null;
    /** Previous cycle's end-of-cycle treasury composition sample (null=no sample -> breakdown entry not rendered) */
    treasuryAssets: GovernanceAsset[] | null;
    /** Unclaimed previous-cycle rewards USD (null=pricing unavailable -> row not rendered) */
    remainingRewards: number | null;
    totalVotes: number;
    myVotes: number | null;
    myClaimable: number | null;
    /** Claimable-reward composition sample (multiple tokens by voting-power share; null=no sample -> breakdown entry not rendered) */
    claimableAssets: GovernanceAsset[] | null;
    /** Unclaimed-reward composition sample (null=no sample -> breakdown entry not rendered) */
    unclaimedAssets: GovernanceAsset[] | null;
  } | null;
  /** Governor's proposal totals (subgraph read). null = subgraph unreadable — the proposals row
   *  is not rendered rather than showing a fabricated 0 */
  proposalCount: { total: number; active: number } | null;
};

export type WalletAsset = {
  assetId: string;
  symbol: string;
  kind: 'uasset' | 'credit';
  /** uAsset USD sample price (sample); null=hide conversion */
  usdPrice: number | null;
  total: number;
  chains: Array<{ chainId: number; chainName: string; amount: number }>;
  /** Bridgeable via the protocol OFT (uAsset family + GenesisCredit; reserve/native are read-only) */
  bridgeable: boolean;
};

export type PsmPair = {
  chainId: number;
  reserveSymbol: string;
  /** mint fee / redeem fee (bps -> ratio) */
  feeIn: number;
  feeOut: number;
  /** Remaining mint allowance = stockCap − netMinted */
  headroom: number;
  /** Remaining redeemable reserve */
  reserveAvailable: number;
};

export type CdpPosition = {
  id: string;
  chainId: number;
  chainName: string;
  collateralSymbol: string;
  collateralAmount: number;
  /** Outstanding uAsset debt (v1 face-value parity = the collateral amount) */
  debt: number;
  uAssetSymbol: string;
  yieldSource: string;
  /** Onchain redemption plumbing (live rows only): numeric position id + staking-position
   *  contract. Undefined on sample rows — the dialog's execution legs stay unplugged there. */
  positionId?: number;
  spAddress?: `0x${string}`;
};

export type UsrSavings = {
  id: string;
  /** Share symbol (suETH/suUSD/suBNB) */
  shareSymbol: string;
  /** Underlying uAsset symbol (UETH/UUSD/UBNB) */
  uAssetSymbol: string;
  chainId: number;
  chainName: string;
  /** Rate (ratio -> percentage handled by the presentation layer); 0=inactive (inactive state still shown) */
  rate: number;
  rateActive: boolean;
  /** Cap clamp flag */
  capped: boolean;
  myShares: number;
  /** Deposit value (derived) */
  myAssets: number;
  /** uAsset USD sample price (missing=null -> UI hides USD conversion) */
  usdPrice: number | null;
  lastSettledAt: string;
};

export type VaultRow = {
  /** The chain this holding lives on (every landed chain contributes its own row — the same
   *  verse's vault is a different contract per chain); null/absent on SSR sample rows */
  chainId?: number | null;
  verse: { id: string; symbol: string; name: string };
  shareSymbol: string;
  myShares: number;
  /** 7-day realized APR (percentage); null = the window is not available yet (vault younger than 7d) */
  apr7d: number | null;
  /** Total tokens locked in pending redeems (requestRedeem -> REDEEM_DELAY) */
  waitingTotal: number;
  /** Total matured and withdrawable (claimableRedeemRequest convention) */
  readyTotal: number;
  /** Claimable USD conversion (portfolio net-value hero: readyTotal × verse.currentPrice; no sample price=null) */
  readyUsd: number | null;
};

/** The to-do zone carries the protection-window reminder alone (user ruling 2026-11-22) —
 *  refunds, matured vault withdrawals and cycle incentives are not to-dos and live in their own
 *  zones. */
export type PortfolioActionKind = 'protection';

export type PortfolioAction = {
  kind: PortfolioActionKind;
  /** The chain the reminder lives on — the card's link targets it. The to-do zone is
   *  all-chain (every landed chain is scanned); null/absent on SSR sample rows. */
  chainId?: number | null;
  /** Single-verse target (aggregate card=null) */
  verse: { id: string; symbol: string; name: string; raiseAsset: string | null } | null;
  /** Deep-link target for the action row; null when the action has no single-verse destination (currently unconsumed -- incentive rows carry their own verse) */
  focusVerseId: string | null;
  /** Aggregate count (null=single card) */
  count: number | null;
  /** Deadline ISO (null=no deadline; aggregate card=nearest deadline) */
  deadline: string | null;
  /** Milliseconds remaining from the snapshot anchor to the deadline (null=no deadline; non-null remaining ms=limited-window item, null=do-anytime item) */
  remainingMs: number | null;
  /**
   * Amount anchor (sample convention): refund=total participation (uAsset); protection=genesis principal
   * (myPt + myPol×uAssetPerPol); incentive=native myClaimable
   */
  amount: number | null;
  /** USD sample conversion (incentive=myClaimable × verse sample price; vault=Σ readyUsd; null=no sample price) */
  amountUsd: number | null;
  bridgeMessageId: string | null;
};

/** Participation mode of one locked verse — both can coexist on the same wallet+verse. */
export type ParticipationMode = 'standard' | 'leverage';

/** One landed chain's slice of a locked verse's position. Quantities are per-chain
 *  (POL/PT/YT on different chains are different tokens — never summed across chains);
 *  only valueUAsset folds into the row's omnichain USD total. */
export type ParticipationChainPosition = {
  chainId: number;
  /** Resolved on-chain stage for this chain (gates which entitlement rows appear) */
  stage: VerseStage;
  /** Which participation modes the wallet holds on this chain (drives the mode rows) */
  modes: ParticipationMode[];
  holdings: {
    pol: number;
    pt: number;
    yt: number;
    claimableYt: number | null;
  } | null;
  /** Memecoin voucher balance (18 decimals) */
  memecoinBalance: number;
  /** uAsset-denominated subtotal of every priced leg on this chain (partial sums) */
  valueUAsset: number | null;
  entitlements: {
    feeUAsset: number | null;
    feePt: number | null;
    /** User's three-pool aux LP share folded to uAsset value (null = unpriced) */
    lpSharesValueUAsset: number | null;
    /** User-owned LP maker fees across the four pools (pending, claimable from Locked):
     *  token-denominated display legs (null = the fee read failed) + folded uAsset value */
    lpFeesLegs: Array<{ unit: string; amount: number }> | null;
    lpFeesValueUAsset: number | null;
    /** Aux-pool LP the wallet added itself (distinct from the genesis entitlement share),
     *  folded to uAsset value (null = unpriced; 0/absent = none held) */
    ownAuxLpValueUAsset: number | null;
    leveragedPendingYt: number | null;
    settlementResidualUAsset: number | null;
    /** Preorder position on this chain (the ledger is chain-local): null = the wallet never
     *  preordered this verse here. claimableMemecoin = linear-unlock claimable preview
     *  (msg.sender-scoped read); null inside = the preview read failed. */
    preorder: { claimableMemecoin: number | null } | null;
  };
  prices: {
    uAssetUsd: number | null;
    memecoinUAsset: number | null;
    polUAsset: number | null;
    ptUAsset: number | null;
    ytUAsset: number | null;
  };
};

export type ParticipationPosition = ParticipationChainPosition;

export type ParticipationRow = {
  verse: {
    id: string;
    symbol: string;
    name: string;
    stage: VerseStage;
    raiseAsset: string | null;
    /** null = the source timestamp is outside the representable date range (dirty index row) */
    endsAt: string | null;
    /** Genesis deadline + 365d fixed lockup (contract constant) = expected unlock date for locked rows */
    unlockAt: string | null;
    unlockedAt: string | null;
    /** Wallet-execution chain (governance chain id) on live rows; null on sample rows
     *  (sample verses carry no chain truth) */
    execChain: number | null;
  };
  /** Genesis-stage participation total (split by kind) + staking participation route flag */
  genesis: {
    total: number;
    normal: number;
    leverage: number;
    preorder: number;
    /** true when any normal participation used the stake route -> shows the "Stake participation" badge + section (3) position cross-link */
    stakeRoute: boolean;
  } | null;
  /** Refund-stage rows: the unrefunded principal portion (genesis + preorder legs gated by
   *  the chain ledger's isRefunded flags — the contract never zeroes refunded funds).
   *  Leveraged refund value stays out (POLend's claim flag is private); null = no holding
   *  chain could assert an unrefunded portion. Absent on non-refund rows. */
  unrefundedTotal?: number | null;
  /** POL/PT/YT/LP holdings (locked/unlocked); null=genesis stage has no vouchers; per-field
   *  null=accountless slot (mirrors PolPosition — sample snapshots fill every field) */
  holdings: {
    pol: number | null;
    pt: number | null;
    yt: number | null;
    /** Claimable YT (one-time pro rata by contribution once Stage≥Locked) */
    claimableYt: number | null;
  } | null;
  /** Locked-stage per-chain positions (mode entitlements + pricing per landed chain).
   *  Absent/null on genesis and sample rows; unlocked rows carry holdings-only sections. */
  chains?: ParticipationChainPosition[] | null;
  /** Omnichain USD-foldable value: Σ over chains of valueUAsset (uAsset units), priced
   *  per chain; null = nothing priced anywhere (partial sums) */
  totalUAsset?: number | null;
};
