// Verse.lastActivityAt pins: every participation/lifecycle leg (registration, genesis, preorder,
// leveraged direct/credit, ChangeStage) stamps the verse row with the event's block timestamp —
// the listing "active" sort key. Swaps deliberately do NOT touch it: swap-driven activity is
// carried by VerseHourData, so the swap tests below assert lastActivityAt stays frozen while
// Pool.lastSqrtPriceX96 and the hourly volume bucket move (the already-implemented swap-side
// fields, verified here per the task brief).
// Assertion style note: single-assert statements (AssemblyScript 0.19 crashes on compound
// boolean expressions mixing loose null comparisons — the cdp suite's conservative shape).
import {
  assert,
  createMockedFunction,
  newTypedMockEventWithParams,
  test,
} from 'matchstick-as/assembly/index';
import { Address, BigInt, Bytes, ethereum } from '@graphprotocol/graph-ts';
import { PoolInitializationAuthorized, PoolInitialized } from '../generated/Hook/Hook';
import {
  ChangeStage,
  Genesis,
  Preorder,
  RegisterMemeverse,
} from '../generated/Launcher/Launcher';
import { Swap as PoolManagerSwap } from '../generated/PoolManager/PoolManager';
import {
  LeveragedGenesis,
  LeveragedGenesisWithCredit,
} from '../generated/Polend/Polend';
import {
  handleLeveragedGenesis,
  handleLeveragedGenesisWithCredit,
} from '../src/participation-polend';
import {
  handlePoolInitializationAuthorized,
  handlePoolInitialized,
  handlePoolSwap,
} from '../src/swap';
import {
  handleChangeStage,
  handleGenesis,
  handlePreorder,
  handleRegisterMemeverse,
} from '../src/verse-participation';
import { CHAIN_ID, DAY0, HOUR, VEE_ID, begin } from './helpers';

const LAUNCHER = Address.fromString('0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266');
const POOL_MANAGER = Address.fromString('0x59b670e9fa9d0a427751af201d676719a970851b');
const HOOK = Address.fromString('0x3c44cdddb6a900fa2b585dd299e03d12fa4293bc');
const USER = Address.fromString('0x70997970c51812dc3a010235711629d1188c9218');
const UASSET = Address.fromString('0x0000000000000000000000000000000000000001');
const MEMECOIN = Address.fromString('0x0000000000000000000000000000000000000002');
const LIQ_TOKEN = Address.fromString('0x0000000000000000000000000000000000000003');
const ZERO = Address.fromString('0x0000000000000000000000000000000000000000');
const POOL_ID = Bytes.fromHexString('0x0101010101010101010101010101010101010101010101010101010101010101');
/** sqrt(1.0) * 2^96 and a first post-swap price, both arbitrary well-formed X96 values */
const START_X96 = BigInt.fromString('79228162514264337593543950336');
const PRICE1 = BigInt.fromString('80000000000000000000000000000');
const PRICE2 = BigInt.fromString('81000000000000000000000000000');
const FIVE_E18 = BigInt.fromString('5000000000000000000');
const TWO_E18 = BigInt.fromString('2000000000000000000');
const THREE_E18 = BigInt.fromString('3000000000000000000');
const ONE_E18 = BigInt.fromString('1000000000000000000');
/** Borrowed principal the mocked POLend view reports (10x the interest paid: a 10% rate). */
const TEN_E18 = BigInt.fromString('10000000000000000000');
const THIRTY_E18 = BigInt.fromString('30000000000000000000');

function verseRowId(): string {
  return CHAIN_ID + '-' + VEE_ID.toString();
}

function poolRowId(): string {
  return CHAIN_ID + '-' + POOL_ID.toHexString();
}

function hourBucketId(at: BigInt): string {
  const hourStart = at.div(HOUR).times(HOUR);
  return verseRowId() + '-' + hourStart.toString();
}

function registerVerse(at: BigInt): void {
  const verse = changetype<ethereum.Tuple>([
    ethereum.Value.fromString('Test'),
    ethereum.Value.fromString('TST'),
    ethereum.Value.fromString(''),
    ethereum.Value.fromString(''),
    ethereum.Value.fromAddress(UASSET),
    ethereum.Value.fromI32(0), // currentStage: Genesis
    ethereum.Value.fromBoolean(false),
    ethereum.Value.fromAddress(MEMECOIN),
    ethereum.Value.fromAddress(ZERO), // pol
    ethereum.Value.fromAddress(ZERO), // yieldVault
    ethereum.Value.fromAddress(ZERO), // governor
    ethereum.Value.fromAddress(ZERO), // incentivizer
    ethereum.Value.fromUnsignedBigInt(BigInt.fromI32(0)), // endTime
    ethereum.Value.fromUnsignedBigInt(BigInt.fromI32(0)), // unlockTime
    ethereum.Value.fromUnsignedBigIntArray([BigInt.fromI32(1)]), // omnichainIds
  ]);
  const event = newTypedMockEventWithParams<RegisterMemeverse>([
    new ethereum.EventParam('verseId', ethereum.Value.fromUnsignedBigInt(VEE_ID)),
    new ethereum.EventParam('verse', ethereum.Value.fromTuple(verse)),
  ]);
  event.address = LAUNCHER;
  event.block.timestamp = at;
  handleRegisterMemeverse(event);
}

function genesis(at: BigInt): void {
  const event = newTypedMockEventWithParams<Genesis>([
    new ethereum.EventParam('verseId', ethereum.Value.fromUnsignedBigInt(VEE_ID)),
    new ethereum.EventParam('payer', ethereum.Value.fromAddress(USER)),
    new ethereum.EventParam('depositer', ethereum.Value.fromAddress(USER)),
    new ethereum.EventParam('amount', ethereum.Value.fromUnsignedBigInt(ONE_E18)),
  ]);
  event.address = LAUNCHER;
  event.block.timestamp = at;
  handleGenesis(event);
}

function preorder(at: BigInt): void {
  const event = newTypedMockEventWithParams<Preorder>([
    new ethereum.EventParam('verseId', ethereum.Value.fromUnsignedBigInt(VEE_ID)),
    new ethereum.EventParam('caller', ethereum.Value.fromAddress(USER)),
    new ethereum.EventParam('user', ethereum.Value.fromAddress(USER)),
    new ethereum.EventParam('amountInUAsset', ethereum.Value.fromUnsignedBigInt(ONE_E18)),
  ]);
  event.address = LAUNCHER;
  event.block.timestamp = at;
  handlePreorder(event);
}

function leveragedGenesis(at: BigInt, interestAmount: BigInt): void {
  const event = newTypedMockEventWithParams<LeveragedGenesis>([
    new ethereum.EventParam('verseId', ethereum.Value.fromUnsignedBigInt(VEE_ID)),
    new ethereum.EventParam('payer', ethereum.Value.fromAddress(USER)),
    new ethereum.EventParam('user', ethereum.Value.fromAddress(USER)),
    new ethereum.EventParam('interestAmount', ethereum.Value.fromUnsignedBigInt(interestAmount)),
  ]);
  event.address = HOOK;
  event.block.timestamp = at;
  handleLeveragedGenesis(event);
}

/** POLend view the leveraged handlers read after each event: the borrowed principal is the
 * contract's own answer (interest x 1e18 / rate), so the mapping stores whatever it returns. */
function mockLeveragedDebt(debt: BigInt): void {
  createMockedFunction(
    HOOK,
    'getLeveragedDebtInfo',
    'getLeveragedDebtInfo(uint256):((uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256))',
  )
    .withArgs([ethereum.Value.fromUnsignedBigInt(VEE_ID)])
    .returns([
      ethereum.Value.fromTuple(
        changetype<ethereum.Tuple>([
          ethereum.Value.fromUnsignedBigInt(debt.div(BigInt.fromI32(10))),
          ethereum.Value.fromUnsignedBigInt(debt.div(BigInt.fromI32(20))),
          ethereum.Value.fromUnsignedBigInt(debt.div(BigInt.fromI32(20))),
          ethereum.Value.fromUnsignedBigInt(debt),
          ethereum.Value.fromUnsignedBigInt(BigInt.fromString('100000000000000000')),
          ethereum.Value.fromUnsignedBigInt(BigInt.fromString('500000000000000000000')),
          ethereum.Value.fromUnsignedBigInt(BigInt.fromString('400000000000000000000')),
          ethereum.Value.fromUnsignedBigInt(BigInt.fromString('100000000000000000000')),
          ethereum.Value.fromUnsignedBigInt(BigInt.fromString('80000000000000000000')),
        ]),
      ),
    ]);
}

function leveragedGenesisWithCredit(at: BigInt, creditAmount: BigInt): void {
  const event = newTypedMockEventWithParams<LeveragedGenesisWithCredit>([
    new ethereum.EventParam('verseId', ethereum.Value.fromUnsignedBigInt(VEE_ID)),
    new ethereum.EventParam('payer', ethereum.Value.fromAddress(USER)),
    new ethereum.EventParam('user', ethereum.Value.fromAddress(USER)),
    new ethereum.EventParam('creditAmount', ethereum.Value.fromUnsignedBigInt(creditAmount)),
  ]);
  event.address = HOOK;
  event.block.timestamp = at;
  handleLeveragedGenesisWithCredit(event);
}

function changeStage(at: BigInt, stage: i32): void {
  const event = newTypedMockEventWithParams<ChangeStage>([
    new ethereum.EventParam('verseId', ethereum.Value.fromUnsignedBigInt(VEE_ID)),
    new ethereum.EventParam('currentStage', ethereum.Value.fromI32(stage)),
  ]);
  event.address = LAUNCHER;
  event.block.timestamp = at;
  handleChangeStage(event);
}

/** Authorize + initialize the memecoin/uAsset main pool for the registered verse. */
function deployMainPool(at: BigInt): void {
  const authorize = newTypedMockEventWithParams<PoolInitializationAuthorized>([
    new ethereum.EventParam('poolId', ethereum.Value.fromFixedBytes(POOL_ID)),
    new ethereum.EventParam('startPriceX96', ethereum.Value.fromUnsignedBigInt(START_X96)),
  ]);
  authorize.address = HOOK;
  authorize.block.timestamp = at;
  handlePoolInitializationAuthorized(authorize);
  const init = newTypedMockEventWithParams<PoolInitialized>([
    new ethereum.EventParam('poolId', ethereum.Value.fromFixedBytes(POOL_ID)),
    new ethereum.EventParam('liquidityToken', ethereum.Value.fromAddress(LIQ_TOKEN)),
    new ethereum.EventParam('currency0', ethereum.Value.fromAddress(MEMECOIN)),
    new ethereum.EventParam('currency1', ethereum.Value.fromAddress(UASSET)),
    new ethereum.EventParam('dynamicFeeDisabled', ethereum.Value.fromBoolean(true)),
  ]);
  init.address = HOOK;
  init.block.timestamp = at;
  init.logIndex = BigInt.fromI32(1);
  handlePoolInitialized(init);
}

function swap(uAssetAmount: BigInt, price: BigInt, at: BigInt, logIndex: i32): void {
  const event = newTypedMockEventWithParams<PoolManagerSwap>([
    new ethereum.EventParam('id', ethereum.Value.fromFixedBytes(POOL_ID)),
    new ethereum.EventParam('sender', ethereum.Value.fromAddress(USER)),
    // exact-input-zero shape: memecoin (currency0) in, uAsset (currency1) out
    new ethereum.EventParam('amount0', ethereum.Value.fromSignedBigInt(uAssetAmount)),
    new ethereum.EventParam('amount1', ethereum.Value.fromSignedBigInt(uAssetAmount.neg())),
    new ethereum.EventParam('sqrtPriceX96', ethereum.Value.fromUnsignedBigInt(price)),
    new ethereum.EventParam('liquidity', ethereum.Value.fromUnsignedBigInt(BigInt.fromI32(0))),
    new ethereum.EventParam('tick', ethereum.Value.fromI32(1)),
    new ethereum.EventParam('fee', ethereum.Value.fromI32(0)),
  ]);
  event.address = POOL_MANAGER;
  event.block.timestamp = at;
  event.logIndex = BigInt.fromI32(logIndex);
  handlePoolSwap(event);
}

// --- lastActivityAt: every lifecycle/participation leg stamps it --------------------------

test('registration stamps lastActivityAt with the register block timestamp', () => {
  begin();
  registerVerse(DAY0);
  assert.fieldEquals('Verse', verseRowId(), 'lastActivityAt', DAY0.toString());
});

test('genesis participation refreshes lastActivityAt', () => {
  begin();
  registerVerse(DAY0);
  const at = DAY0.plus(HOUR);
  genesis(at);
  assert.fieldEquals('Verse', verseRowId(), 'lastActivityAt', at.toString());
});

test('preorder participation refreshes lastActivityAt', () => {
  begin();
  registerVerse(DAY0);
  const at = DAY0.plus(HOUR.times(BigInt.fromI32(2)));
  preorder(at);
  assert.fieldEquals('Verse', verseRowId(), 'lastActivityAt', at.toString());
});

test('leveraged genesis (direct, then credit) refreshes lastActivityAt', () => {
  begin();
  registerVerse(DAY0);
  const direct = DAY0.plus(HOUR);
  mockLeveragedDebt(TEN_E18);
  leveragedGenesis(direct, ONE_E18);
  assert.fieldEquals('Verse', verseRowId(), 'lastActivityAt', direct.toString());
  const credit = direct.plus(HOUR);
  mockLeveragedDebt(THIRTY_E18);
  leveragedGenesisWithCredit(credit, TWO_E18);
  assert.fieldEquals('Verse', verseRowId(), 'lastActivityAt', credit.toString());
});

// --- totalLeveragedDebt: the borrowed principal behind the leveraged leg ----------------------

test('registration seeds totalLeveragedDebt at zero', () => {
  begin();
  registerVerse(DAY0);
  assert.fieldEquals('Verse', verseRowId(), 'totalLeveragedDebt', '0');
  assert.fieldEquals('Verse', verseRowId(), 'totalCreditInterest', '0');
});

test('leveraged genesis stores the borrowed principal POLend reports, not the interest paid', () => {
  begin();
  registerVerse(DAY0);
  mockLeveragedDebt(TEN_E18);
  leveragedGenesis(DAY0.plus(HOUR), ONE_E18);
  assert.fieldEquals('Verse', verseRowId(), 'totalLeveragedInterest', ONE_E18.toString());
  assert.fieldEquals('Verse', verseRowId(), 'totalCreditInterest', '0');
  assert.fieldEquals('Verse', verseRowId(), 'totalLeveragedDebt', TEN_E18.toString());
  // Credit-funded interest borrows the same way: the view is re-read after the credit event.
  mockLeveragedDebt(THIRTY_E18);
  leveragedGenesisWithCredit(DAY0.plus(HOUR.times(BigInt.fromI32(2))), TWO_E18);
  assert.fieldEquals('Verse', verseRowId(), 'totalLeveragedInterest', THREE_E18.toString());
  assert.fieldEquals('Verse', verseRowId(), 'totalCreditInterest', TWO_E18.toString());
  assert.fieldEquals('Verse', verseRowId(), 'totalLeveragedDebt', THIRTY_E18.toString());
});

test('changeStage refreshes lastActivityAt and still updates the stage', () => {
  begin();
  registerVerse(DAY0);
  const at = DAY0.plus(HOUR);
  changeStage(at, 2); // Locked
  assert.fieldEquals('Verse', verseRowId(), 'lastActivityAt', at.toString());
  assert.fieldEquals('Verse', verseRowId(), 'stage', 'locked');
});

// --- swap-side fields (already implemented): verified, not rewritten ----------------------

test('main-pool init resolves the verse and seeds both prices from the authorized start price', () => {
  begin();
  registerVerse(DAY0);
  deployMainPool(DAY0);
  const poolId = poolRowId();
  assert.fieldEquals('Pool', poolId, 'verseId', VEE_ID.toString());
  assert.fieldEquals('Pool', poolId, 'startPriceX96', START_X96.toString());
  assert.fieldEquals('Pool', poolId, 'lastSqrtPriceX96', START_X96.toString());
});

test('swaps update lastSqrtPriceX96 and accumulate the hourly volume bucket', () => {
  begin();
  registerVerse(DAY0);
  deployMainPool(DAY0);
  const poolId = poolRowId();
  // both swaps land inside DAY0's hour bucket (DAY0 is hour-aligned)
  swap(FIVE_E18, PRICE1, DAY0.plus(BigInt.fromI32(1800)), 2);
  assert.fieldEquals('Pool', poolId, 'lastSqrtPriceX96', PRICE1.toString());
  assert.fieldEquals('VerseHourData', hourBucketId(DAY0), 'volumeUAsset', FIVE_E18.toString());
  assert.fieldEquals('VerseHourData', hourBucketId(DAY0), 'swaps', '1');
  swap(TWO_E18, PRICE2, DAY0.plus(BigInt.fromI32(3000)), 3);
  assert.fieldEquals('Pool', poolId, 'lastSqrtPriceX96', PRICE2.toString());
  assert.fieldEquals(
    'VerseHourData',
    hourBucketId(DAY0),
    'volumeUAsset',
    FIVE_E18.plus(TWO_E18).toString(),
  );
  assert.fieldEquals('VerseHourData', hourBucketId(DAY0), 'swaps', '2');
  // the next hour opens a fresh bucket, leaving the previous one untouched
  swap(ONE_E18, PRICE2, DAY0.plus(HOUR).plus(BigInt.fromI32(60)), 4);
  assert.fieldEquals('VerseHourData', hourBucketId(DAY0.plus(HOUR)), 'volumeUAsset', ONE_E18.toString());
  assert.fieldEquals('VerseHourData', hourBucketId(DAY0.plus(HOUR)), 'swaps', '1');
  assert.entityCount('VerseHourData', 2);
});

test('swaps never touch lastActivityAt — hourly buckets carry swap activity', () => {
  begin();
  registerVerse(DAY0);
  deployMainPool(DAY0);
  swap(FIVE_E18, PRICE1, DAY0.plus(BigInt.fromI32(1800)), 2);
  swap(ONE_E18, PRICE2, DAY0.plus(HOUR), 3);
  assert.fieldEquals('Verse', verseRowId(), 'lastActivityAt', DAY0.toString());
});

test('main-pool PoolSwap stamps verseId, blockNumber, and logIndex for incremental candle sync', () => {
  begin();
  registerVerse(DAY0);
  deployMainPool(DAY0);
  const event = newTypedMockEventWithParams<PoolManagerSwap>([
    new ethereum.EventParam('id', ethereum.Value.fromFixedBytes(POOL_ID)),
    new ethereum.EventParam('sender', ethereum.Value.fromAddress(USER)),
    new ethereum.EventParam('amount0', ethereum.Value.fromSignedBigInt(FIVE_E18)),
    new ethereum.EventParam('amount1', ethereum.Value.fromSignedBigInt(FIVE_E18.neg())),
    new ethereum.EventParam('sqrtPriceX96', ethereum.Value.fromUnsignedBigInt(PRICE1)),
    new ethereum.EventParam('liquidity', ethereum.Value.fromUnsignedBigInt(BigInt.fromI32(0))),
    new ethereum.EventParam('tick', ethereum.Value.fromI32(1)),
    new ethereum.EventParam('fee', ethereum.Value.fromI32(0)),
  ]);
  event.address = POOL_MANAGER;
  event.block.number = BigInt.fromI32(123456);
  event.block.timestamp = DAY0.plus(BigInt.fromI32(120));
  event.logIndex = BigInt.fromI32(7);
  handlePoolSwap(event);

  const swapId =
    CHAIN_ID +
    '-' +
    POOL_ID.toHexString() +
    '-swap-' +
    event.transaction.hash.toHexString() +
    '-7';
  assert.fieldEquals('PoolSwap', swapId, 'verseId', VEE_ID.toString());
  assert.fieldEquals('PoolSwap', swapId, 'blockNumber', '123456');
  assert.fieldEquals('PoolSwap', swapId, 'logIndex', '7');
  assert.fieldEquals('PoolSwap', swapId, 'swapKey', '123456000007');
});
