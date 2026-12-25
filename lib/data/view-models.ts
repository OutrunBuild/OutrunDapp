// Neutral ViewModel types shared by the data adapter and the presentation layer. Zero-dependency
// leaf: both sides re-export or implement these shapes so pages never see raw ABI tuples
// (architecture.md §4).
export type SourceRecord = { id: string; sourceRef: string };

export type CreateConfig = {
  /** Allowed genesis duration range (center min/maxDurationDays read-value sample) */
  minDurationDays: number;
  maxDurationDays: number;
  /** Fixed lockup: unlockTime = endTime + 365 days (FIXED_LOCKUP_DURATION contract constant, not a registration parameter) */
  lockupDays: number;
  sourceRef: string;
};

export type ReferralAssetAmount = {
  assetId: string;
  symbol: string;
  chainId: number;
  chainName: string;
  amount: number;
  /** Sample-price conversion; no sample price=null (the ≈$ row is not rendered) */
  usd: number | null;
};

export type ReferralTransaction = {
  id?: string;
  txId: string;
  friendAddress: string;
  chainId: number;
  chainName: string;
  rebate: { symbol: string; amount: number; usd: number | null };
  at: string;
};

export type ReferralFriend = {
  address: string;
  joinedAt: string;
  /** null = per-friend volume is not indexed on-chain yet (unknown, never $0) */
  volumeUsd: number | null;
  /** null = per-friend USD earnings are not priced on-chain yet (unknown, never $0) */
  earnedUsd: number | null;
};

export type ReferralActivityThreshold = {
  symbol: string;
  address: string;
  /** Protocol-fee threshold per 30-day epoch in token units (18-dec uAsset) */
  threshold: number;
};

export type Referral = {
  /** Invite short code. There is no code→address registry on-chain yet, so this is always null
   *  and the link panel then renders nothing (never an empty-code /ref/ link) */
  referralCode: string | null;
  /** Baseline rebate rate (percentage of total swap fees; from MemeverseReferralRegistry T1
   *  baseline via accountless SSR snapshot). null=snapshot read failed (unknown, never 0%) →
   *  rate cell / split you+protocol / {rate} step render no slot */
  ratePercent: number | null;
  /** Baseline referee discount rate (percentage of total swap fees). null=snapshot read failed */
  discountPercent?: number | null;
  /** On-chain per-currency epoch activity thresholds (empty when snapshot unavailable) */
  activityThresholds?: ReferralActivityThreshold[];
  /** Cumulative earned USD. null=the per-referrer history read is not wired yet (unknown,
   *  never $0) → the earned cell renders no slot; a readable sum keeps its real value */
  totalEarnedUsd: number | null;
  /** Claimable USD (same convention as totalEarnedUsd: null=unknown, never $0) */
  pendingUsd: number | null;
  /** Friends referred. null=no wired source for the referrer's downline → the cell renders
   *  no slot (the downline is a subgraph read, absent on-chain) */
  friendsCount: number | null;
  earned: ReferralAssetAmount[];
  pending: ReferralAssetAmount[];
  transactions: ReferralTransaction[];
  friends: ReferralFriend[];
};

export type FaucetToken = {
  symbol: string;
  name: string;
  /** Daily claim allowance (contract dailyLimit, one-time full mint) */
  dailyLimit: number;
  /** Cooldown remaining milliseconds sample (0=claimable; >0=ClaimTooSoon error domain).
   *  null=unreadable on-chain (Faucet getter exposes no per-user lastClaimed; null renders no
   *  cooldown slot, claimable set comes from claim() probes) */
  cooldownRemainingMs: number | null;
};

export type Faucet = {
  chainId: number;
  chainName: string;
  tokens: FaucetToken[];
  swap: {
    /** uAsset side of the faucet swap; null = address unresolved from the deployment tables
     *  (PSM lookup fails closed, symbol slots hide) */
    uAssetSymbol: string | null;
    reserveSymbol: string;
    /** mint fee rate (ratio, 10bps->0.001) — display only; money math uses the wad below */
    feeIn: number;
    /** redeem fee rate (ratio) — display only */
    feeOut: number;
    /** Exact PSM tin as an 18-dec wad string (null = unread; display falls back to the ratio) */
    feeInWad: string | null;
    /** Exact PSM tout as an 18-dec wad string (null = unread) */
    feeOutWad: string | null;
    /** Mint allowance headroom (stockCap−netMinted, PSM status read); null=slot */
    headroom: number | null;
    /** Caller's UUSD balance fallback (Max source for the Back to USDC direction); 0=accountless SSR path — the dialog's wallet balance probe is the real source once landed */
    myUAsset: number;
    /** Caller's reserve balance fallback (Max source for the Get UUSD direction); 0=accountless SSR path — wallet probe fills when landed */
    myReserve: number;
  };
};
