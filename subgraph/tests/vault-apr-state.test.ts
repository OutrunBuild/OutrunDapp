// Behavior tests for the APR precompute fold (`foldVaultAprState` + `carriedRate`).
// Share price is piecewise constant between accruals, so every window-start sample the mapping
// stores must equal the carried price at (lastRateAt − W). These cases pin the four branch
// shapes (par / previous-accrual rate / hourly walk within the start day / previous-day close)
// plus the bucket overwrite, the defensive row reconstruction and per-vault id scoping.
import { assert, test } from 'matchstick-as/assembly/index';
import { BigInt } from '@graphprotocol/graph-ts';
import { Vault, VaultRateHour } from '../generated/schema';
import {
  DAY,
  DAY0,
  HOUR,
  PAR,
  R1,
  R2,
  R3,
  VEE2_ID,
  VEE_ID,
  VAULT,
  VAULT2,
  YIELD_AMOUNT,
  accrue,
  begin,
  dayBucketId,
  deployVault,
  hourBucketId,
  seedVerse,
  vaultIdOf,
  depositEvent,
  delegateEvent,
  redeemRequestEvent,
  withdrawEvent,
} from './helpers';

const vaultId = vaultIdOf(VAULT);

test('deploy seeds the hot row at par with no accrual anchor and no buckets', () => {
  begin();
  seedVerse(VEE_ID);
  deployVault(VEE_ID, VAULT, DAY0);

  assert.fieldEquals('Vault', vaultId, 'deployedAt', DAY0.toString());
  assert.fieldEquals('Vault', vaultId, 'startRate7d', PAR);
  assert.fieldEquals('Vault', vaultId, 'startRate14d', PAR);
  assert.fieldEquals('Vault', vaultId, 'startRate30d', PAR);
  assert.fieldEquals('Vault', vaultId, 'totalAccrued', '0');
  const row = Vault.load(vaultId);
  assert.assertTrue(row != null);
  assert.assertTrue(row!.firstAccrualAt === null);
  assert.entityCount('VaultRateHour', 0);
  assert.entityCount('VaultRateDay', 0);
});

test('first accrual folds par window samples, hot fields and both closing buckets', () => {
  begin();
  seedVerse(VEE_ID);
  deployVault(VEE_ID, VAULT, DAY0);
  const t1 = DAY0.plus(HOUR);
  accrue(VAULT, BigInt.fromString(R1), BigInt.fromString(YIELD_AMOUNT), t1);

  // First accrual sits inside every window → start samples stay at par
  assert.fieldEquals('Vault', vaultId, 'firstAccrualAt', t1.toString());
  assert.fieldEquals('Vault', vaultId, 'lastRate', R1);
  assert.fieldEquals('Vault', vaultId, 'lastRateAt', t1.toString());
  assert.fieldEquals('Vault', vaultId, 'totalAccrued', YIELD_AMOUNT);
  assert.fieldEquals('Vault', vaultId, 'startRate7d', PAR);
  assert.fieldEquals('Vault', vaultId, 'startRate14d', PAR);
  assert.fieldEquals('Vault', vaultId, 'startRate30d', PAR);

  // The accrual's hour and day both close at the post-accrual price
  assert.fieldEquals('VaultRateHour', hourBucketId(VAULT, t1), 'rate', R1);
  assert.fieldEquals('VaultRateDay', dayBucketId(VAULT, t1), 'rate', R1);
  assert.entityCount('VaultRateHour', 1);
  assert.entityCount('VaultRateDay', 1);
});

test('same-hour accrual overwrites the closing buckets and accumulates the credited yield', () => {
  begin();
  seedVerse(VEE_ID);
  deployVault(VEE_ID, VAULT, DAY0);
  const t1 = DAY0.plus(HOUR);
  accrue(VAULT, BigInt.fromString(R1), BigInt.fromString(YIELD_AMOUNT), t1);
  const t2 = t1.plus(BigInt.fromI32(60));
  accrue(VAULT, BigInt.fromString(R2), BigInt.fromString(YIELD_AMOUNT), t2);

  // Same hour and day → the bucket is an upsert, not a second row
  assert.fieldEquals('VaultRateHour', hourBucketId(VAULT, t2), 'rate', R2);
  assert.fieldEquals('VaultRateDay', dayBucketId(VAULT, t2), 'rate', R2);
  assert.entityCount('VaultRateHour', 1);
  assert.entityCount('VaultRateDay', 1);
  // The hour keeps both accrual samples in event order, closing rate still the newest
  const hourRow = VaultRateHour.load(hourBucketId(VAULT, t2));
  assert.assertTrue(hourRow != null);
  assert.assertTrue(hourRow!.sampleTimestamps.length == 2);
  assert.assertTrue(hourRow!.sampleRates.length == 2);
  assert.assertTrue(hourRow!.sampleTimestamps[0].equals(t1));
  assert.assertTrue(hourRow!.sampleTimestamps[1].equals(t2));
  assert.assertTrue(hourRow!.sampleRates[0].equals(BigInt.fromString(R1)));
  assert.assertTrue(hourRow!.sampleRates[1].equals(BigInt.fromString(R2)));

  const total = BigInt.fromString(YIELD_AMOUNT).times(BigInt.fromI32(2));
  assert.fieldEquals('Vault', vaultId, 'lastRate', R2);
  assert.fieldEquals('Vault', vaultId, 'lastRateAt', t2.toString());
  assert.fieldEquals('Vault', vaultId, 'totalAccrued', total.toString());
  // Both accruals sit inside every window → start samples remain at par
  assert.fieldEquals('Vault', vaultId, 'startRate7d', PAR);
  assert.fieldEquals('Vault', vaultId, 'startRate14d', PAR);
  assert.fieldEquals('Vault', vaultId, 'startRate30d', PAR);
});

test('previous accrual older than the window start freezes the sample at its rate', () => {
  begin();
  seedVerse(VEE_ID);
  deployVault(VEE_ID, VAULT, DAY0);
  const t1 = DAY0.plus(HOUR); // the only accrual before the 40-day gap
  accrue(VAULT, BigInt.fromString(R1), BigInt.fromString(YIELD_AMOUNT), t1);
  const t2 = DAY0.plus(DAY.times(BigInt.fromI32(40)));
  accrue(VAULT, BigInt.fromString(R2), BigInt.fromString(YIELD_AMOUNT), t2);

  // windowStart(7d) = t2 − 7d lands after t1 → branch 2: the carried price is t1's rate for
  // all three windows (the price did not move between t1 and each window start)
  assert.fieldEquals('Vault', vaultId, 'startRate7d', R1);
  assert.fieldEquals('Vault', vaultId, 'startRate14d', R1);
  assert.fieldEquals('Vault', vaultId, 'startRate30d', R1);
  assert.fieldEquals('Vault', vaultId, 'lastRate', R2);
});

test('window start resolves through the hourly buckets inside the start day', () => {
  begin();
  seedVerse(VEE_ID);
  deployVault(VEE_ID, VAULT, DAY0);
  accrue(VAULT, BigInt.fromString(R1), BigInt.fromString(YIELD_AMOUNT), DAY0.plus(HOUR.times(BigInt.fromI32(2))));
  accrue(VAULT, BigInt.fromString(R2), BigInt.fromString(YIELD_AMOUNT), DAY0.plus(HOUR.times(BigInt.fromI32(20))));
  const t3 = DAY0.plus(DAY.times(BigInt.fromI32(7))).plus(HOUR.times(BigInt.fromI32(5)));
  accrue(VAULT, BigInt.fromString(R3), BigInt.fromString(YIELD_AMOUNT), t3);

  // windowStart(7d) = DAY0 + 5h: the last accrual before it is R1 (hour 2 of the same day).
  // Only the hourly walk can find it — the daily fallback starts one day BEFORE the start day
  // and would never see day 0's buckets, so this assertion pins the hourly walk specifically.
  assert.fieldEquals('Vault', vaultId, 'startRate7d', R1);
  // 14D/30D windows start before the vault existed → par
  assert.fieldEquals('Vault', vaultId, 'startRate14d', PAR);
  assert.fieldEquals('Vault', vaultId, 'startRate30d', PAR);
});

test('window start resolves an accrual in the start-hour bucket at or before the cutoff', () => {
  begin();
  seedVerse(VEE_ID);
  deployVault(VEE_ID, VAULT, DAY0);
  // A1: day23 00:10, A2: day25 12:00, A3: day30 00:20
  const a1 = DAY0.plus(DAY.times(BigInt.fromI32(23))).plus(BigInt.fromI32(600));
  const a2 = DAY0.plus(DAY.times(BigInt.fromI32(25))).plus(HOUR.times(BigInt.fromI32(12)));
  const a3 = DAY0.plus(DAY.times(BigInt.fromI32(30))).plus(BigInt.fromI32(1200));
  accrue(VAULT, BigInt.fromString(R1), BigInt.fromString(YIELD_AMOUNT), a1);
  accrue(VAULT, BigInt.fromString(R2), BigInt.fromString(YIELD_AMOUNT), a2);
  accrue(VAULT, BigInt.fromString(R3), BigInt.fromString(YIELD_AMOUNT), a3);

  // windowStart(7d) = day23 00:20: the start-hour bucket (00h) holds A1 at 00:10 ≤ cutoff, so
  // the sample scan resolves R1 instead of skipping the start hour and returning par.
  assert.fieldEquals('Vault', vaultId, 'lastRate', R3);
  assert.fieldEquals('Vault', vaultId, 'startRate7d', R1);
  assert.fieldEquals('Vault', vaultId, 'startRate14d', PAR);
  assert.fieldEquals('Vault', vaultId, 'startRate30d', PAR);
});

test('window start picks the pre-cutoff sample when the start hour straddles the cutoff', () => {
  begin();
  seedVerse(VEE_ID);
  deployVault(VEE_ID, VAULT, DAY0);
  // Both straddling accruals share the start hour (day23 03h): A1 before the windowStart(7d) of
  // A3 and A2 after it. The hour's closing rate is R2; the carried price at the cutoff is R1.
  const a1 = DAY0.plus(DAY.times(BigInt.fromI32(23))).plus(HOUR.times(BigInt.fromI32(3))).plus(BigInt.fromI32(600));
  const a2 = DAY0.plus(DAY.times(BigInt.fromI32(23))).plus(HOUR.times(BigInt.fromI32(3))).plus(BigInt.fromI32(1800));
  const a3 = DAY0.plus(DAY.times(BigInt.fromI32(30))).plus(HOUR.times(BigInt.fromI32(3))).plus(BigInt.fromI32(1200));
  accrue(VAULT, BigInt.fromString(R1), BigInt.fromString(YIELD_AMOUNT), a1);
  accrue(VAULT, BigInt.fromString(R2), BigInt.fromString(YIELD_AMOUNT), a2);
  accrue(VAULT, BigInt.fromString(R3), BigInt.fromString(YIELD_AMOUNT), a3);

  // windowStart(7d) = day23 03:20: newest sample at/before it in hour 03h is A1 (03:10) → R1.
  assert.fieldEquals('Vault', vaultId, 'lastRate', R3);
  assert.fieldEquals('Vault', vaultId, 'startRate7d', R1);
  assert.fieldEquals('Vault', vaultId, 'startRate14d', PAR);
  assert.fieldEquals('Vault', vaultId, 'startRate30d', PAR);
});

test('window start falls back to an earlier hour when the start hour only has post-cutoff accruals', () => {
  begin();
  seedVerse(VEE_ID);
  deployVault(VEE_ID, VAULT, DAY0);
  // A1 on the previous day (day22 15:00); A2 after the cutoff but inside the start hour
  // (day23 03:30); A3's windowStart(7d) = day23 03:20.
  const a1 = DAY0.plus(DAY.times(BigInt.fromI32(22))).plus(HOUR.times(BigInt.fromI32(15)));
  const a2 = DAY0.plus(DAY.times(BigInt.fromI32(23))).plus(HOUR.times(BigInt.fromI32(3))).plus(BigInt.fromI32(1800));
  const a3 = DAY0.plus(DAY.times(BigInt.fromI32(30))).plus(HOUR.times(BigInt.fromI32(3))).plus(BigInt.fromI32(1200));
  accrue(VAULT, BigInt.fromString(R1), BigInt.fromString(YIELD_AMOUNT), a1);
  accrue(VAULT, BigInt.fromString(R2), BigInt.fromString(YIELD_AMOUNT), a2);
  accrue(VAULT, BigInt.fromString(R3), BigInt.fromString(YIELD_AMOUNT), a3);

  // Hour 03h's only sample is A2 (03:30 > 03:20), so no start-hour sample qualifies; the walk
  // continues through earlier hours of day23 and falls back to day22's close (R1).
  assert.fieldEquals('Vault', vaultId, 'lastRate', R3);
  assert.fieldEquals('Vault', vaultId, 'startRate7d', R1);
  assert.fieldEquals('Vault', vaultId, 'startRate14d', PAR);
  assert.fieldEquals('Vault', vaultId, 'startRate30d', PAR);
});

test('window start falls back to the previous day close when the start day is accrual-free', () => {
  begin();
  seedVerse(VEE_ID);
  deployVault(VEE_ID, VAULT, DAY0);
  accrue(VAULT, BigInt.fromString(R1), BigInt.fromString(YIELD_AMOUNT), DAY0.plus(HOUR.times(BigInt.fromI32(20))));
  const t2 = DAY0.plus(DAY.times(BigInt.fromI32(9))).plus(HOUR.times(BigInt.fromI32(5)));
  accrue(VAULT, BigInt.fromString(R2), BigInt.fromString(YIELD_AMOUNT), t2);

  // windowStart(7d) = DAY0 + 2d + 5h: that day has no accrual before the cutoff, so the carried
  // price is the close of the previous accrual day (DAY0's close = R1) — the daily walk.
  assert.fieldEquals('Vault', vaultId, 'startRate7d', R1);
  assert.fieldEquals('Vault', vaultId, 'lastRate', R2);
  // 14D/30D windows start before the vault existed → par
  assert.fieldEquals('Vault', vaultId, 'startRate14d', PAR);
  assert.fieldEquals('Vault', vaultId, 'startRate30d', PAR);
});

test('a missed deploy row is reconstructed defensively at the accrual', () => {
  begin();
  // No seedVerse, no deploy event: the accrual still folds, anchored at its own timestamp
  const t1 = DAY0.plus(DAY.times(BigInt.fromI32(3)));
  accrue(VAULT, BigInt.fromString(R1), BigInt.fromString(YIELD_AMOUNT), t1);

  assert.fieldEquals('Vault', vaultId, 'deployedAt', t1.toString());
  assert.fieldEquals('Vault', vaultId, 'firstAccrualAt', t1.toString());
  assert.fieldEquals('Vault', vaultId, 'lastRate', R1);
  assert.fieldEquals('Vault', vaultId, 'totalAccrued', YIELD_AMOUNT);
  // No prior accrual history → window samples start at par
  assert.fieldEquals('Vault', vaultId, 'startRate7d', PAR);
  assert.fieldEquals('Vault', vaultId, 'startRate14d', PAR);
  assert.fieldEquals('Vault', vaultId, 'startRate30d', PAR);
  // The triggering accrual closes its hour/day buckets exactly like a deploy-time first accrual
  assert.fieldEquals('VaultRateHour', hourBucketId(VAULT, t1), 'rate', R1);
  assert.fieldEquals('VaultRateDay', dayBucketId(VAULT, t1), 'rate', R1);
  assert.entityCount('VaultRateHour', 1);
  assert.entityCount('VaultRateDay', 1);
});

test('a reconstructed row carries its first accrual rate into later windows', () => {
  begin();
  // No deploy event: A1 reconstructs the row at day0 10:00; A2 later writes day10/day10 12h.
  const a1 = DAY0.plus(HOUR.times(BigInt.fromI32(10)));
  const a2 = DAY0.plus(DAY.times(BigInt.fromI32(10))).plus(HOUR.times(BigInt.fromI32(12)));
  const a3 = DAY0.plus(DAY.times(BigInt.fromI32(17))).plus(HOUR.times(BigInt.fromI32(10)));
  accrue(VAULT, BigInt.fromString(R1), BigInt.fromString(YIELD_AMOUNT), a1);
  accrue(VAULT, BigInt.fromString(R2), BigInt.fromString(YIELD_AMOUNT), a2);
  accrue(VAULT, BigInt.fromString(R3), BigInt.fromString(YIELD_AMOUNT), a3);

  // For A3: windowStart(7d) = day10 10:00 → last accrual at/before it is A1 (A2 is at +12:00).
  assert.fieldEquals('Vault', vaultId, 'lastRate', R3);
  assert.fieldEquals('Vault', vaultId, 'startRate7d', R1);
  // windowStart(14d) = day3 10:00 → last accrual at/before it is also A1.
  assert.fieldEquals('Vault', vaultId, 'startRate14d', R1);
  assert.fieldEquals('Vault', vaultId, 'startRate30d', PAR);
  assert.entityCount('VaultRateHour', 3);
  assert.entityCount('VaultRateDay', 3);
});

test('two vaults keep independent hot rows and id-scoped buckets', () => {
  begin();
  seedVerse(VEE_ID);
  seedVerse(VEE2_ID);
  deployVault(VEE_ID, VAULT, DAY0);
  deployVault(VEE2_ID, VAULT2, DAY0);
  const t1 = DAY0.plus(HOUR);
  accrue(VAULT, BigInt.fromString(R1), BigInt.fromString(YIELD_AMOUNT), t1);
  accrue(VAULT2, BigInt.fromString(R2), BigInt.fromString(YIELD_AMOUNT), t1);

  assert.fieldEquals('Vault', vaultIdOf(VAULT), 'lastRate', R1);
  assert.fieldEquals('Vault', vaultIdOf(VAULT2), 'lastRate', R2);
  // One bucket per vault per scope: the ids embed the vault address
  assert.fieldEquals('VaultRateHour', hourBucketId(VAULT, t1), 'rate', R1);
  assert.fieldEquals('VaultRateHour', hourBucketId(VAULT2, t1), 'rate', R2);
  assert.entityCount('VaultRateHour', 2);
  assert.entityCount('VaultRateDay', 2);
});

test('deposit/withdraw/redeem/delegate events never touch the APR state', () => {
  begin();
  seedVerse(VEE_ID);
  deployVault(VEE_ID, VAULT, DAY0);
  const t1 = DAY0.plus(HOUR.times(BigInt.fromI32(2)));
  accrue(VAULT, BigInt.fromString(R1), BigInt.fromString(YIELD_AMOUNT), t1);
  depositEvent(VAULT, BigInt.fromString('500000000000000000'), BigInt.fromString('454545454545454545'), t1.plus(HOUR));
  withdrawEvent(VAULT, BigInt.fromString('200000000000000000'), BigInt.fromString('181818181818181818'), t1.plus(HOUR.times(BigInt.fromI32(2))));
  redeemRequestEvent(VAULT, BigInt.fromString('100000000000000000'), t1.plus(HOUR.times(BigInt.fromI32(3))));
  delegateEvent(VAULT, t1.plus(HOUR.times(BigInt.fromI32(4))));
  // The hot row is frozen at the last accrual and no closing bucket appears: share price is
  // piecewise constant, so none of these events is a sample point.
  assert.fieldEquals('Vault', vaultId, 'lastRate', R1);
  assert.fieldEquals('Vault', vaultId, 'lastRateAt', t1.toString());
  assert.fieldEquals('Vault', vaultId, 'startRate7d', PAR);
  assert.fieldEquals('Vault', vaultId, 'totalAccrued', YIELD_AMOUNT);
  assert.entityCount('VaultRateHour', 1);
  assert.entityCount('VaultRateDay', 1);
});

test('one accrual resolves the three windows through different branches', () => {
  begin();
  seedVerse(VEE_ID);
  deployVault(VEE_ID, VAULT, DAY0);
  const a1 = DAY0.plus(HOUR.times(BigInt.fromI32(2)));
  const a2 = DAY0.plus(DAY.times(BigInt.fromI32(20))).plus(HOUR.times(BigInt.fromI32(3)));
  const a3 = DAY0.plus(DAY.times(BigInt.fromI32(41))).plus(HOUR);
  accrue(VAULT, BigInt.fromString('1020000000000000000'), BigInt.fromString(YIELD_AMOUNT), a1);
  accrue(VAULT, BigInt.fromString('1050000000000000000'), BigInt.fromString(YIELD_AMOUNT), a2);
  accrue(VAULT, BigInt.fromString('1100000000000000000'), BigInt.fromString(YIELD_AMOUNT), a3);
  // 7D and 14D starts predate the 20-day accrual → branch 2 freezes both at its rate
  assert.fieldEquals('Vault', vaultId, 'startRate7d', '1050000000000000000');
  assert.fieldEquals('Vault', vaultId, 'startRate14d', '1050000000000000000');
  // 30D start predates it too, but its day chain reaches the day-0 close → branch 3 walk
  assert.fieldEquals('Vault', vaultId, 'startRate30d', '1020000000000000000');
  assert.fieldEquals('Vault', vaultId, 'lastRate', '1100000000000000000');
});

test('the daily walk crosses long accrual-free stretches', () => {
  begin();
  seedVerse(VEE_ID);
  deployVault(VEE_ID, VAULT, DAY0);
  accrue(VAULT, BigInt.fromString('1020000000000000000'), BigInt.fromString(YIELD_AMOUNT), DAY0.plus(HOUR.times(BigInt.fromI32(2))));
  accrue(VAULT, BigInt.fromString('1100000000000000000'), BigInt.fromString(YIELD_AMOUNT), DAY0.plus(DAY.times(BigInt.fromI32(45))).plus(HOUR.times(BigInt.fromI32(3))));
  // All three starts land inside the 45-day silence (only the day-45 accrual is inside the
  // 30D window itself): every walk steps back across the empty days to the day-0 close, which
  // is exactly the share price carried at each cutoff
  assert.fieldEquals('Vault', vaultId, 'startRate7d', '1020000000000000000');
  assert.fieldEquals('Vault', vaultId, 'startRate14d', '1020000000000000000');
  assert.fieldEquals('Vault', vaultId, 'startRate30d', '1020000000000000000');
  assert.fieldEquals('Vault', vaultId, 'lastRate', '1100000000000000000');
});

test('a zero-yield accrual refreshes the freshness anchor without moving the price', () => {
  begin();
  seedVerse(VEE_ID);
  deployVault(VEE_ID, VAULT, DAY0);
  const t1 = DAY0.plus(HOUR.times(BigInt.fromI32(2)));
  const t2 = t1.plus(HOUR.div(BigInt.fromI32(2)));
  accrue(VAULT, BigInt.fromString(R1), BigInt.fromString(YIELD_AMOUNT), t1);
  accrue(VAULT, BigInt.fromString(R1), BigInt.fromI32(0), t2);
  assert.fieldEquals('Vault', vaultId, 'lastRateAt', t2.toString());
  assert.fieldEquals('Vault', vaultId, 'lastRate', R1);
  assert.fieldEquals('Vault', vaultId, 'totalAccrued', YIELD_AMOUNT);
});

test('totalAccrued accumulates across days', () => {
  begin();
  seedVerse(VEE_ID);
  deployVault(VEE_ID, VAULT, DAY0);
  accrue(VAULT, BigInt.fromString(R1), BigInt.fromString(YIELD_AMOUNT), DAY0.plus(HOUR.times(BigInt.fromI32(2))));
  accrue(VAULT, BigInt.fromString(R2), BigInt.fromString('500000000000000000'), DAY0.plus(DAY.times(BigInt.fromI32(5))).plus(HOUR));
  assert.fieldEquals('Vault', vaultId, 'totalAccrued', '1500000000000000000');
  assert.fieldEquals('Vault', vaultId, 'lastRate', R2);
});
