// POLSplitter operations (split/merge/redeem) and MemecoinYieldVault activity for dynamically
// deployed vaults. PT/YT/POL token Transfer indexing is intentionally absent: current product
// surfaces consume domain events and RPC balance reads; raw transfer replay has no query path
// (and would grow unbounded on mainnet).
import { Merge, RedeemPT, RedeemYT, Split } from '../generated/PolSplitter/PolSplitter';
import {
  AccumulateYields,
  DelegateChanged,
  Deposit,
  RedeemRequest,
  Transfer,
  Withdraw,
} from '../generated/templates/MemecoinYieldVault/MemecoinYieldVault';
import {
  ParticipationClaim,
  Vault,
  VaultActivity,
  VaultDelegation,
  VaultDelegateWeight,
  VaultRateDay,
  VaultRateHour,
  VaultVoteStats,
} from '../generated/schema';
import { Address, BigInt, Bytes, ethereum } from '@graphprotocol/graph-ts';
import { chainId, chainIdInt, ratePar, scopedId } from './utils';

export function handleSplit(event: Split): void {
  const e = new ParticipationClaim(scopedId(event.params.verseId.toString() + '-pol-split', event));
  e.chainId = chainIdInt();
  e.verseId = event.params.verseId;
  e.kind = 'pol-split';
  e.receiver = event.params.user;
  e.polAmount = event.params.polAmount;
  e.ptAmount = event.params.ptAmount;
  e.ytAmount = event.params.ytAmount;
  e.blockTimestamp = event.block.timestamp;
  e.tx = event.transaction.hash;
  e.save();
}

export function handleMerge(event: Merge): void {
  const e = new ParticipationClaim(scopedId(event.params.verseId.toString() + '-pol-merge', event));
  e.chainId = chainIdInt();
  e.verseId = event.params.verseId;
  e.kind = 'pol-merge';
  e.receiver = event.params.user;
  // merging consumes `amount` PT plus `amount` YT and mints `polAmount` POL
  e.ptAmount = event.params.amount;
  e.ytAmount = event.params.amount;
  e.polAmount = event.params.polAmount;
  e.blockTimestamp = event.block.timestamp;
  e.tx = event.transaction.hash;
  e.save();
}

export function handleRedeemPT(event: RedeemPT): void {
  const e = new ParticipationClaim(scopedId(event.params.verseId.toString() + '-redeem-pt', event));
  e.chainId = chainIdInt();
  e.verseId = event.params.verseId;
  e.kind = 'redeem-pt';
  e.receiver = event.params.to;
  e.ptAmount = event.params.ptAmount;
  e.blockTimestamp = event.block.timestamp;
  e.tx = event.transaction.hash;
  e.save();
}

export function handleRedeemYT(event: RedeemYT): void {
  const e = new ParticipationClaim(scopedId(event.params.verseId.toString() + '-redeem-yt', event));
  e.chainId = chainIdInt();
  e.verseId = event.params.verseId;
  e.kind = 'redeem-yt';
  e.receiver = event.params.to;
  e.ytAmount = event.params.ytAmount;
  e.uAssetAmount = event.params.uAssetAmount;
  e.memecoinAmount = event.params.memecoinAmount;
  e.blockTimestamp = event.block.timestamp;
  e.tx = event.transaction.hash;
  e.save();
}

function writeVault(kind: string, event: ethereum.Event): VaultActivity {
  const e = new VaultActivity(scopedId('vault-' + kind, event));
  e.chainId = chainIdInt();
  e.vault = event.address;
  e.kind = kind;
  e.blockTimestamp = event.block.timestamp;
  e.tx = event.transaction.hash;
  return e;
}

export function handleVaultDeposit(event: Deposit): void {
  const e = writeVault('deposit', event);
  e.sender = event.params.sender;
  e.owner = event.params.owner;
  e.assets = event.params.assets;
  e.shares = event.params.shares;
  e.save();
}

export function handleVaultWithdraw(event: Withdraw): void {
  const e = writeVault('withdraw', event);
  e.sender = event.params.sender;
  e.receiver = event.params.receiver;
  e.owner = event.params.owner;
  e.assets = event.params.assets;
  e.shares = event.params.shares;
  e.save();
}

export function handleVaultRedeemRequest(event: RedeemRequest): void {
  const e = writeVault('redeem-request', event);
  e.controller = event.params.controller;
  e.owner = event.params.owner;
  e.sender = event.params.sender;
  e.shares = event.params.shares;
  e.assets = event.params.lockedAssets;
  e.save();
}

function voteStatsId(vault: Address): string {
  return chainId() + '-' + vault.toHexString() + '-vote-stats';
}

function delegationId(vault: Address, account: Address): string {
  return chainId() + '-' + vault.toHexString() + '-' + account.toHexString();
}

function delegateWeightId(vault: Address, delegatee: Bytes): string {
  return chainId() + '-' + vault.toHexString() + '-' + delegatee.toHexString();
}

function loadOrCreateVoteStats(vault: Address): VaultVoteStats {
  const id = voteStatsId(vault);
  let row = VaultVoteStats.load(id);
  if (row === null) {
    row = new VaultVoteStats(id);
    row.chainId = chainIdInt();
    row.vault = vault;
    row.activeDelegateCount = 0;
  }
  return row;
}

function adjustDelegateWeight(vault: Address, delegatee: Bytes, delta: BigInt): void {
  const zero = BigInt.fromI32(0);
  if (delegatee.equals(Address.zero()) || delta.equals(zero)) return;
  const id = delegateWeightId(vault, delegatee);
  let weight = VaultDelegateWeight.load(id);
  if (weight === null) {
    weight = new VaultDelegateWeight(id);
    weight.chainId = chainIdInt();
    weight.vault = vault;
    weight.delegatee = delegatee;
    weight.shares = zero;
  }
  const before = weight.shares;
  let after = before.plus(delta);
  if (after.lt(zero)) after = zero;
  weight.shares = after;
  weight.save();
  if (before.equals(zero) && after.gt(zero)) {
    const stats = loadOrCreateVoteStats(vault);
    stats.activeDelegateCount = stats.activeDelegateCount + 1;
    stats.save();
  } else if (before.gt(zero) && after.equals(zero)) {
    const stats = loadOrCreateVoteStats(vault);
    stats.activeDelegateCount = stats.activeDelegateCount - 1;
    stats.save();
  }
}

function changeShareBalance(vault: Address, account: Address, delta: BigInt): void {
  const zero = BigInt.fromI32(0);
  if (account.equals(Address.zero()) || delta.equals(zero)) return;
  const id = delegationId(vault, account);
  let row = VaultDelegation.load(id);
  if (row === null) {
    row = new VaultDelegation(id);
    row.chainId = chainIdInt();
    row.vault = vault;
    row.delegator = account;
    row.delegatee = Address.zero();
    row.shares = zero;
  }
  const before = row.shares;
  let after = before.plus(delta);
  if (after.lt(zero)) after = zero;
  const applied = after.minus(before);
  row.shares = after;
  row.save();
  if (!applied.equals(zero) && !row.delegatee.equals(Address.zero())) {
    adjustDelegateWeight(vault, row.delegatee, applied);
  }
}

export function handleVaultTransfer(event: Transfer): void {
  const from = event.params.from;
  const to = event.params.to;
  if (from.equals(to)) return;
  const value = event.params.value;
  if (!from.equals(Address.zero())) {
    changeShareBalance(event.address, from, BigInt.fromI32(0).minus(value));
  }
  if (!to.equals(Address.zero())) {
    changeShareBalance(event.address, to, value);
  }
}

export function handleVaultDelegateChanged(event: DelegateChanged): void {
  const e = writeVault('delegate-changed', event);
  e.owner = event.params.delegator;
  e.fromDelegate = event.params.fromDelegate;
  e.toDelegate = event.params.toDelegate;
  e.save();

  const vault = event.address;
  const delegator = event.params.delegator;
  const fromDelegate = event.params.fromDelegate;
  const toDelegate = event.params.toDelegate;
  const id = delegationId(vault, delegator);
  let row = VaultDelegation.load(id);
  if (row === null) {
    row = new VaultDelegation(id);
    row.chainId = chainIdInt();
    row.vault = vault;
    row.delegator = delegator;
    row.delegatee = Address.zero();
    row.shares = BigInt.fromI32(0);
  }
  const shares = row.shares;
  if (!fromDelegate.equals(toDelegate) && shares.gt(BigInt.fromI32(0))) {
    if (!fromDelegate.equals(Address.zero())) {
      adjustDelegateWeight(vault, fromDelegate, BigInt.fromI32(0).minus(shares));
    }
    if (!toDelegate.equals(Address.zero())) {
      adjustDelegateWeight(vault, toDelegate, shares);
    }
  }
  row.delegatee = toDelegate;
  row.save();
}

export function handleVaultAccumulateYields(event: AccumulateYields): void {
  const e = writeVault('yields-accumulated', event);
  e.yieldSource = event.params.yieldSource;
  e.yieldAmount = event.params.yield_;
  e.exchangeRate = event.params.exchangeRate;
  e.save();

  foldVaultAprState(event);
}

const SECONDS_PER_HOUR = BigInt.fromI32(3600);
const SECONDS_PER_DAY = BigInt.fromI32(86400);

/**
 * Folds one accrual into the APR precompute state: the hot `Vault` row (latest rate, window
 * start prices) plus the hour/day closing-price buckets. Share price is piecewise constant
 * between accruals — deposits and redeem requests mint/burn at the current rate — so the last
 * accrual rate within an hour/day is that bucket's exact closing price, and the carried rate
 * fills hours/days without accruals. `AccumulateYields` is emitted after `totalAssets += yield`,
 * so `event.params.exchangeRate` is the post-accrual price. The empty-vault burn path emits no
 * event and credits nothing, so `totalAccrued` only counts holder-credited yield.
 */
function foldVaultAprState(event: AccumulateYields): void {
  const vaultId = chainId() + '-' + event.address.toHexString();
  const ts = event.block.timestamp;
  let vault = Vault.load(vaultId);
  if (vault === null) {
    // The deploy handler always creates the row first (the template is instantiated there);
    // a missing row means the deploy event itself was missed — seed the row exactly like the
    // deploy handler at this timestamp, then fall through so the triggering accrual folds like
    // a deploy-time creation (firstAccrualAt/lastRate and both closing buckets included).
    const created = new Vault(vaultId);
    created.chainId = chainIdInt();
    created.vault = event.address;
    created.deployedAt = ts;
    created.firstAccrualAt = null;
    created.lastRate = ratePar();
    created.lastRateAt = ts;
    created.totalAccrued = BigInt.fromI32(0);
    created.startRate7d = ratePar();
    created.startRate14d = ratePar();
    created.startRate30d = ratePar();
    created.save();
    vault = created;
  }

  // Branch inputs are the PRE-event values: branch 2 ("previous accrual older than the window")
  // must be decided before lastRateAt moves to ts.
  vault.startRate7d = carriedRate(vault, event.address, ts, 7);
  vault.startRate14d = carriedRate(vault, event.address, ts, 14);
  vault.startRate30d = carriedRate(vault, event.address, ts, 30);
  if (vault.firstAccrualAt === null) vault.firstAccrualAt = ts;
  vault.lastRate = event.params.exchangeRate;
  vault.lastRateAt = ts;
  vault.totalAccrued = vault.totalAccrued + event.params.yield_;
  vault.save();

  // Closing-price buckets: the hour/day of this accrual now closes at the post-accrual rate.
  const hourIndex = ts.div(SECONDS_PER_HOUR);
  const hourBucketId = vaultId + '-' + hourIndex.toString();
  let hourBucket = VaultRateHour.load(hourBucketId);
  if (hourBucket === null) {
    hourBucket = new VaultRateHour(hourBucketId);
    hourBucket.chainId = chainIdInt();
    hourBucket.vault = event.address;
    hourBucket.hour = hourIndex;
    hourBucket.sampleTimestamps = [ts];
    hourBucket.sampleRates = [event.params.exchangeRate];
  } else {
    hourBucket.sampleTimestamps = hourBucket.sampleTimestamps.concat([ts]);
    hourBucket.sampleRates = hourBucket.sampleRates.concat([event.params.exchangeRate]);
  }
  hourBucket.rate = event.params.exchangeRate;
  hourBucket.save();

  const dayIndex = ts.div(SECONDS_PER_DAY);
  const dayBucketId = vaultId + '-' + dayIndex.toString();
  let dayBucket = VaultRateDay.load(dayBucketId);
  if (dayBucket === null) {
    dayBucket = new VaultRateDay(dayBucketId);
    dayBucket.chainId = chainIdInt();
    dayBucket.vault = event.address;
    dayBucket.day = dayIndex;
  }
  dayBucket.rate = event.params.exchangeRate;
  dayBucket.save();
}

/**
 * Share price at (ts - days): the window start sample for one realized-return window.
 * Branch order (PRE-event state): par before the first accrual; the previous accrual's rate
 * when it is older than the window (pps unchanged since); otherwise the closing price of the
 * last accrual at or before the window start — hourly buckets within that day, then daily
 * closes further back (both exact: pps is piecewise constant).
 */
function carriedRate(vault: Vault, vaultAddress: Bytes, ts: BigInt, days: i32): BigInt {
  const windowStart = ts.minus(BigInt.fromI32(days).times(SECONDS_PER_DAY));
  if (vault.firstAccrualAt === null || vault.firstAccrualAt!.gt(windowStart)) return ratePar();
  if (vault.lastRateAt.le(windowStart)) return vault.lastRate;

  const prefix = chainId() + '-' + vaultAddress.toHexString() + '-';
  const startDay = windowStart.div(SECONDS_PER_DAY);
  const startHour = windowStart.div(SECONDS_PER_HOUR);
  // The window-start hour can hold accruals on both sides of the cutoff: scan its per-accrual
  // samples backwards for the newest one at or before windowStart, instead of using the hour's
  // closing rate (which a later accrual in the same hour would overwrite) or skipping the hour.
  const startBucket = VaultRateHour.load(prefix + startHour.toString());
  if (startBucket !== null) {
    const sampleTimestamps = startBucket.sampleTimestamps;
    const sampleRates = startBucket.sampleRates;
    let i = sampleTimestamps.length - 1;
    while (i >= 0) {
      if (sampleTimestamps[i].le(windowStart)) return sampleRates[i];
      i = i - 1;
    }
  }
  let hour = startHour.minus(BigInt.fromI32(1));
  const hourFloor = startDay.times(BigInt.fromI32(24));
  while (hour.ge(hourFloor)) {
    const bucket = VaultRateHour.load(prefix + hour.toString());
    if (bucket !== null) return bucket.rate;
    hour = hour.minus(BigInt.fromI32(1));
  }
  // No accrual on the window-start day before the cutoff: the price carried over from the
  // previous day's close. Bounded by the vault age in days (the first accrual's day has a
  // bucket, and branch 1 guarantees firstAccrualAt ≤ windowStart here).
  let day = startDay.minus(BigInt.fromI32(1));
  const dayFloor = vault.firstAccrualAt!.div(SECONDS_PER_DAY);
  while (day.ge(dayFloor)) {
    const bucket = VaultRateDay.load(prefix + day.toString());
    if (bucket !== null) return bucket.rate;
    day = day.minus(BigInt.fromI32(1));
  }
  return ratePar(); // unreachable: the first accrual's day bucket exists
}
