// LP fee hourly rollup: handleLPFeeCollected must fold the lp accrual stream into
// PoolFeeHourData buckets — one row per pool-hour-currency, amounts summed. The pool
// cards' 7d fee APR reads these buckets: a split bucket undercounts its window and a
// mis-keyed currency row leaks fees across pools.
import { Address, BigInt, Bytes, ethereum } from '@graphprotocol/graph-ts';
import {
  assert,
  clearStore,
  dataSourceMock,
  newTypedMockEventWithParams,
  test,
} from 'matchstick-as/assembly/index';
import { LPFeeCollected } from '../generated/Hook/Hook';
import { handleLPFeeCollected } from '../src/swap';

/** 32-byte PoolManager pool id */
const POOL = Bytes.fromHexString(
  '0x577eec766b8153810c12c9f34bf3c67822c00d35cff4adac2386605fb284fd1f',
);
const UUSD = Bytes.fromHexString('0x4d137f48b56a8c2f25e82ca60f67612b0963b0a9');
const MEME = Bytes.fromHexString('0x1111111111111111111111111111111111111111');
/** 2024-01-01T00:00:00Z — hour-aligned */
const HOUR0 = BigInt.fromString('1704067200');
const HOUR = BigInt.fromI32(3600);

function collect(poolId: Bytes, currency: Bytes, amount: BigInt, at: BigInt): void {
  const event = newTypedMockEventWithParams<LPFeeCollected>([
    new ethereum.EventParam('poolId', ethereum.Value.fromBytes(poolId)),
    // the ABI types currency as an indexed address — a Bytes-typed mock param aborts the
    // generated Address getter
    new ethereum.EventParam('currency', ethereum.Value.fromAddress(Address.fromBytes(currency))),
    new ethereum.EventParam('amount', ethereum.Value.fromUnsignedBigInt(amount)),
    new ethereum.EventParam('feePerShare', ethereum.Value.fromUnsignedBigInt(amount)),
  ]);
  event.block.timestamp = at;
  handleLPFeeCollected(event);
}

function bucketId(poolId: Bytes, currency: Bytes, hourStart: BigInt): string {
  return '97-' + poolId.toHexString() + '-' + hourStart.toString() + '-' + currency.toHexString();
}

/** Store reset + network pin: matchstick serves the manifest's network ("chapel"), so the
 *  chainId side of every bucket id reads "97-…" exactly like the vault suites. */
function begin(): void {
  clearStore();
  dataSourceMock.setNetwork('chapel');
}

test('same-hour lp accruals fold into one summed bucket', () => {
  begin();
  collect(POOL, UUSD, BigInt.fromString('1000000000000000000'), HOUR0);
  collect(POOL, UUSD, BigInt.fromString('1500000000000000000'), HOUR0.plus(HOUR.div(BigInt.fromI32(2))));
  assert.fieldEquals('PoolFeeHourData', bucketId(POOL, UUSD, HOUR0), 'amountLp', '2500000000000000000');
  assert.entityCount('PoolFeeHourData', 1);
});

test('a later hour opens its own bucket', () => {
  begin();
  collect(POOL, UUSD, BigInt.fromI32(10), HOUR0);
  collect(POOL, UUSD, BigInt.fromI32(20), HOUR0.plus(HOUR));
  assert.fieldEquals('PoolFeeHourData', bucketId(POOL, UUSD, HOUR0), 'amountLp', '10');
  assert.fieldEquals('PoolFeeHourData', bucketId(POOL, UUSD, HOUR0.plus(HOUR)), 'amountLp', '20');
  assert.entityCount('PoolFeeHourData', 2);
});

test('currencies never share a bucket row', () => {
  begin();
  collect(POOL, UUSD, BigInt.fromI32(5), HOUR0);
  collect(POOL, MEME, BigInt.fromI32(7), HOUR0);
  assert.fieldEquals('PoolFeeHourData', bucketId(POOL, UUSD, HOUR0), 'amountLp', '5');
  assert.fieldEquals('PoolFeeHourData', bucketId(POOL, MEME, HOUR0), 'amountLp', '7');
});
