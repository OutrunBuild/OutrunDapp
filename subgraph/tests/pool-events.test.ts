// Pool liquidity legs, fee claims and the YT flash-swap history on the Hook / YTFlashSwapRouter
// sources — the PoolLiquidity / PoolFee / YTFlashSwap rows the pool cards and fee rollups read.
// Smoke-level: each handler writes its scoped row with the leg's own kind and amounts; the fee
// claim must land TWO rows (one per currency, the second scoped by its currency) — a shared
// scope would make the second save overwrite the first.
// Assertion style note: single-assert statements (AssemblyScript 0.19 crashes on compound
// boolean expressions mixing loose null comparisons — the cdp suite's conservative shape).
import { assert, newTypedMockEventWithParams, test } from 'matchstick-as/assembly/index';
import { Address, BigInt, Bytes, ethereum } from '@graphprotocol/graph-ts';
import {
  FeesClaimed as HookFeesClaimed,
  LiquidityAdded as HookLiquidityAdded,
  LiquidityRemoved as HookLiquidityRemoved,
  ProtocolFeeCollected as HookProtocolFeeCollected,
} from '../generated/Hook/Hook';
import {
  YTFlashSwapPOLForYT,
  YTFlashSwapYTForPOL,
} from '../generated/YTFlashSwapRouter/YTFlashSwapRouter';
import { PoolLiquidity } from '../generated/schema';
import {
  handleFeesClaimed,
  handleLiquidityAdded,
  handleLiquidityRemoved,
  handleProtocolFeeCollected,
  handleYTFlashSwapPOLForYT,
  handleYTFlashSwapYTForPOL,
} from '../src/swap';
import { CHAIN_ID, begin } from './helpers';

const HOOK = Address.fromString('0x0000000000000000000000000000000000000061');
const YT_ROUTER = Address.fromString('0x0000000000000000000000000000000000000062');
const PROVIDER = Address.fromString('0x70997970c51812dc3a010235711629d1188c9218');
const RECEIVER = Address.fromString('0x3c44cdddb6a900fa2b585dd299e03d12fa4293bc');
const CURRENCY0 = Address.fromString('0x0000000000000000000000000000000000000065');
const CURRENCY1 = Address.fromString('0x0000000000000000000000000000000000000066');
const TREASURY = Address.fromString('0x0000000000000000000000000000000000000067');
const REFERRER = Address.fromString('0x0000000000000000000000000000000000000068');
const POOL_ID = Bytes.fromHexString('0x3333333333333333333333333333333333333333333333333333333333333333');
/** 2024-01-01T00:00:00Z — aligned boundaries like the other suites */
const DAY0 = BigInt.fromString('1704067200');
// distinct values so a slot swap between same-typed legs cannot pass
const LIQUIDITY = BigInt.fromI32(1000);
const AMOUNT0 = BigInt.fromI32(700);
const AMOUNT1 = BigInt.fromI32(300);
const FEE0 = BigInt.fromI32(11);
const FEE1 = BigInt.fromI32(7);
const VERSE_ID = BigInt.fromI32(42);
const EXACT_YT = BigInt.fromI32(500);
const POL_USED = BigInt.fromI32(60);
const POL_OUT = BigInt.fromI32(55);

/** {chainId}-{poolId}-liq-{kind}-{txHash}-{logIndex}: the liquidity row id. */
function liqRowId(kind: string, event: ethereum.Event): string {
  return (
    CHAIN_ID +
    '-' +
    POOL_ID.toHexString() +
    '-liq-' +
    kind +
    '-' +
    event.transaction.hash.toHexString() +
    '-' +
    event.logIndex.toString()
  );
}

/** {chainId}-{poolId}-fee-{kind}-{txHash}-{logIndex}: the pool-fee row id. */
function feeRowId(kind: string, event: ethereum.Event): string {
  return (
    CHAIN_ID +
    '-' +
    POOL_ID.toHexString() +
    '-fee-' +
    kind +
    '-' +
    event.transaction.hash.toHexString() +
    '-' +
    event.logIndex.toString()
  );
}

/** {chainId}-{verseId}-ytflash-{direction}-{txHash}-{logIndex}: the flash-swap row id. */
function ytRowId(direction: string, event: ethereum.Event): string {
  return (
    CHAIN_ID +
    '-' +
    VERSE_ID.toString() +
    '-ytflash-' +
    direction +
    '-' +
    event.transaction.hash.toHexString() +
    '-' +
    event.logIndex.toString()
  );
}

test('a liquidity add records the provider, the receiver and both amounts', () => {
  begin();
  const event = newTypedMockEventWithParams<HookLiquidityAdded>([
    new ethereum.EventParam('poolId', ethereum.Value.fromBytes(POOL_ID)),
    new ethereum.EventParam('provider', ethereum.Value.fromAddress(PROVIDER)),
    new ethereum.EventParam('to', ethereum.Value.fromAddress(RECEIVER)),
    new ethereum.EventParam('liquidity', ethereum.Value.fromUnsignedBigInt(LIQUIDITY)),
    new ethereum.EventParam('amount0', ethereum.Value.fromUnsignedBigInt(AMOUNT0)),
    new ethereum.EventParam('amount1', ethereum.Value.fromUnsignedBigInt(AMOUNT1)),
  ]);
  event.address = HOOK;
  event.block.timestamp = DAY0;
  handleLiquidityAdded(event);
  const id = liqRowId('add', event);
  assert.fieldEquals('PoolLiquidity', id, 'kind', 'add');
  assert.fieldEquals('PoolLiquidity', id, 'poolId', POOL_ID.toHexString());
  assert.fieldEquals('PoolLiquidity', id, 'provider', PROVIDER.toHexString());
  assert.fieldEquals('PoolLiquidity', id, 'to', RECEIVER.toHexString());
  assert.fieldEquals('PoolLiquidity', id, 'liquidity', LIQUIDITY.toString());
  assert.fieldEquals('PoolLiquidity', id, 'amount0', AMOUNT0.toString());
  assert.fieldEquals('PoolLiquidity', id, 'amount1', AMOUNT1.toString());
  assert.entityCount('PoolLiquidity', 1);
});

test('a liquidity remove keeps no receiver', () => {
  begin();
  const event = newTypedMockEventWithParams<HookLiquidityRemoved>([
    new ethereum.EventParam('poolId', ethereum.Value.fromBytes(POOL_ID)),
    new ethereum.EventParam('provider', ethereum.Value.fromAddress(PROVIDER)),
    new ethereum.EventParam('liquidity', ethereum.Value.fromUnsignedBigInt(LIQUIDITY)),
    new ethereum.EventParam('amount0', ethereum.Value.fromUnsignedBigInt(AMOUNT0)),
    new ethereum.EventParam('amount1', ethereum.Value.fromUnsignedBigInt(AMOUNT1)),
  ]);
  event.address = HOOK;
  event.block.timestamp = DAY0;
  handleLiquidityRemoved(event);
  const id = liqRowId('remove', event);
  assert.fieldEquals('PoolLiquidity', id, 'kind', 'remove');
  assert.fieldEquals('PoolLiquidity', id, 'provider', PROVIDER.toHexString());
  const row = PoolLiquidity.load(id);
  assert.assertTrue(row !== null);
  assert.assertTrue(row!.to === null);
  assert.entityCount('PoolLiquidity', 1);
});

test('a fee claim lands one row per currency under distinct scopes', () => {
  begin();
  const event = newTypedMockEventWithParams<HookFeesClaimed>([
    new ethereum.EventParam('poolId', ethereum.Value.fromBytes(POOL_ID)),
    new ethereum.EventParam('user', ethereum.Value.fromAddress(PROVIDER)),
    new ethereum.EventParam('currency0', ethereum.Value.fromAddress(CURRENCY0)),
    new ethereum.EventParam('currency1', ethereum.Value.fromAddress(CURRENCY1)),
    new ethereum.EventParam('fee0Amount', ethereum.Value.fromUnsignedBigInt(FEE0)),
    new ethereum.EventParam('fee1Amount', ethereum.Value.fromUnsignedBigInt(FEE1)),
  ]);
  event.address = HOOK;
  event.block.timestamp = DAY0;
  handleFeesClaimed(event);
  const first = feeRowId('claimed', event);
  const second = feeRowId('claimed-' + CURRENCY1.toHexString(), event);
  assert.fieldEquals('PoolFee', first, 'currency', CURRENCY0.toHexString());
  assert.fieldEquals('PoolFee', first, 'amount', FEE0.toString());
  assert.fieldEquals('PoolFee', first, 'pairedCurrency', CURRENCY1.toHexString());
  assert.fieldEquals('PoolFee', first, 'pairedAmount', FEE1.toString());
  assert.fieldEquals('PoolFee', second, 'currency', CURRENCY1.toHexString());
  assert.fieldEquals('PoolFee', second, 'amount', FEE1.toString());
  assert.fieldEquals('PoolFee', second, 'pairedCurrency', CURRENCY0.toHexString());
  assert.fieldEquals('PoolFee', second, 'pairedAmount', FEE0.toString());
  assert.entityCount('PoolFee', 2);
});

test('a protocol fee collect names the treasury', () => {
  begin();
  const event = newTypedMockEventWithParams<HookProtocolFeeCollected>([
    new ethereum.EventParam('poolId', ethereum.Value.fromBytes(POOL_ID)),
    new ethereum.EventParam('currency', ethereum.Value.fromAddress(CURRENCY0)),
    new ethereum.EventParam('treasury', ethereum.Value.fromAddress(TREASURY)),
    new ethereum.EventParam('amount', ethereum.Value.fromUnsignedBigInt(FEE0)),
  ]);
  event.address = HOOK;
  event.block.timestamp = DAY0;
  handleProtocolFeeCollected(event);
  const id = feeRowId('protocol', event);
  assert.fieldEquals('PoolFee', id, 'kind', 'protocol');
  assert.fieldEquals('PoolFee', id, 'currency', CURRENCY0.toHexString());
  assert.fieldEquals('PoolFee', id, 'treasury', TREASURY.toHexString());
  assert.fieldEquals('PoolFee', id, 'amount', FEE0.toString());
  assert.entityCount('PoolFee', 1);
});

test('the pol-for-yt flash swap records the exact YT out and the POL in', () => {
  begin();
  const event = newTypedMockEventWithParams<YTFlashSwapPOLForYT>([
    new ethereum.EventParam('verseId', ethereum.Value.fromUnsignedBigInt(VERSE_ID)),
    new ethereum.EventParam('payer', ethereum.Value.fromAddress(PROVIDER)),
    new ethereum.EventParam('recipient', ethereum.Value.fromAddress(RECEIVER)),
    new ethereum.EventParam('exactYTOut', ethereum.Value.fromUnsignedBigInt(EXACT_YT)),
    new ethereum.EventParam('polInUsed', ethereum.Value.fromUnsignedBigInt(POL_USED)),
    new ethereum.EventParam('referrer', ethereum.Value.fromAddress(REFERRER)),
  ]);
  event.address = YT_ROUTER;
  event.block.timestamp = DAY0;
  handleYTFlashSwapPOLForYT(event);
  const id = ytRowId('pol-for-yt', event);
  assert.fieldEquals('YTFlashSwap', id, 'direction', 'pol-for-yt');
  assert.fieldEquals('YTFlashSwap', id, 'verseId', VERSE_ID.toString());
  assert.fieldEquals('YTFlashSwap', id, 'payer', PROVIDER.toHexString());
  assert.fieldEquals('YTFlashSwap', id, 'recipient', RECEIVER.toHexString());
  assert.fieldEquals('YTFlashSwap', id, 'exactYT', EXACT_YT.toString());
  assert.fieldEquals('YTFlashSwap', id, 'polAmount', POL_USED.toString());
  assert.fieldEquals('YTFlashSwap', id, 'referrer', REFERRER.toHexString());
  assert.entityCount('YTFlashSwap', 1);
});

test('the yt-for-pol flash swap records the exact YT in and the POL out', () => {
  begin();
  const event = newTypedMockEventWithParams<YTFlashSwapYTForPOL>([
    new ethereum.EventParam('verseId', ethereum.Value.fromUnsignedBigInt(VERSE_ID)),
    new ethereum.EventParam('payer', ethereum.Value.fromAddress(PROVIDER)),
    new ethereum.EventParam('recipient', ethereum.Value.fromAddress(RECEIVER)),
    new ethereum.EventParam('exactYTIn', ethereum.Value.fromUnsignedBigInt(EXACT_YT)),
    new ethereum.EventParam('polOut', ethereum.Value.fromUnsignedBigInt(POL_OUT)),
    new ethereum.EventParam('referrer', ethereum.Value.fromAddress(REFERRER)),
  ]);
  event.address = YT_ROUTER;
  event.block.timestamp = DAY0;
  handleYTFlashSwapYTForPOL(event);
  const id = ytRowId('yt-for-pol', event);
  assert.fieldEquals('YTFlashSwap', id, 'direction', 'yt-for-pol');
  assert.fieldEquals('YTFlashSwap', id, 'exactYT', EXACT_YT.toString());
  assert.fieldEquals('YTFlashSwap', id, 'polAmount', POL_OUT.toString());
  assert.entityCount('YTFlashSwap', 1);
});
