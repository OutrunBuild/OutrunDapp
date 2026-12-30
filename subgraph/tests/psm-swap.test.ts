// PSM face-value swaps — the writePsmSwap path the six per-family handlers share. Smoke-level:
// a mint or a redeem opens one immutable PsmSwap row keyed by its event, carrying the kind, the
// PSM address, the reserve leg, both amounts and the direction's own fee leg (feeIn on mint,
// feeOut on redeem) under the numeric chainId. The BigInt legs get distinct values so an
// amountIn/amountOut or feeIn/feeOut slot swap between same-typed fields cannot pass.
// Assertion style note: single-assert statements (AssemblyScript 0.19 crashes on compound
// boolean expressions mixing loose null comparisons — the cdp suite's conservative shape).
import { assert, test } from 'matchstick-as/assembly/index';
import { Address, BigInt, ethereum } from '@graphprotocol/graph-ts';
import {
  SwapMintForUAsset as SwapMintUeth,
  SwapRedeemForReserve as SwapRedeemUeth,
} from '../generated/PsmUeth/PsmUeth';
import {
  SwapMintForUAsset as SwapMintUusd,
  SwapRedeemForReserve as SwapRedeemUusd,
} from '../generated/PsmUusd/PsmUusd';
import {
  SwapMintForUAsset as SwapMintUbnb,
  SwapRedeemForReserve as SwapRedeemUbnb,
} from '../generated/PsmUbnb/PsmUbnb';
import {
  handlePsmMintUbnb,
  handlePsmMintUeth,
  handlePsmMintUusd,
  handlePsmRedeemUbnb,
  handlePsmRedeemUeth,
  handlePsmRedeemUusd,
} from '../src/outstake';
import { CHAIN_ID, begin, fireTypedEvent, scopedTestId } from './helpers';

const PSM_UETH = Address.fromString('0x0000000000000000000000000000000000000041');
const PSM_UUSD = Address.fromString('0x0000000000000000000000000000000000000042');
const PSM_UBNB = Address.fromString('0x0000000000000000000000000000000000000043');
const RESERVE = Address.fromString('0x0000000000000000000000000000000000000044');
const RECIPIENT = Address.fromString('0x70997970c51812dc3a010235711629d1188c9218');
/** DAY0 — aligned boundaries like the other suites */
const DAY0 = BigInt.fromString('1704067200');
const AMOUNT_IN = BigInt.fromString('1000000000000000000');
const AMOUNT_OUT = BigInt.fromString('990000000000000000');
const FEE_IN = BigInt.fromString('10000000000000000');
const FEE_OUT = BigInt.fromString('11000000000000000');

function mintParams(): ethereum.EventParam[] {
  return [
    new ethereum.EventParam('reserveToken', ethereum.Value.fromAddress(RESERVE)),
    new ethereum.EventParam('to', ethereum.Value.fromAddress(RECIPIENT)),
    new ethereum.EventParam('amountIn', ethereum.Value.fromUnsignedBigInt(AMOUNT_IN)),
    new ethereum.EventParam('amountOut', ethereum.Value.fromUnsignedBigInt(AMOUNT_OUT)),
    new ethereum.EventParam('feeIn', ethereum.Value.fromUnsignedBigInt(FEE_IN)),
  ];
}

function redeemParams(): ethereum.EventParam[] {
  return [
    new ethereum.EventParam('reserveToken', ethereum.Value.fromAddress(RESERVE)),
    new ethereum.EventParam('to', ethereum.Value.fromAddress(RECIPIENT)),
    new ethereum.EventParam('amountIn', ethereum.Value.fromUnsignedBigInt(AMOUNT_IN)),
    new ethereum.EventParam('amountOut', ethereum.Value.fromUnsignedBigInt(AMOUNT_OUT)),
    new ethereum.EventParam('feeOut', ethereum.Value.fromUnsignedBigInt(FEE_OUT)),
  ];
}

test('a mint records the swap row with the mint kind and the fee-in leg', () => {
  begin();
  const event = fireTypedEvent<SwapMintUeth>(mintParams(), PSM_UETH, DAY0, 1, handlePsmMintUeth);
  const id = scopedTestId('psm-mint', event);
  assert.fieldEquals('PsmSwap', id, 'kind', 'mint');
  assert.fieldEquals('PsmSwap', id, 'psm', PSM_UETH.toHexString());
  assert.fieldEquals('PsmSwap', id, 'reserveToken', RESERVE.toHexString());
  assert.fieldEquals('PsmSwap', id, 'to', RECIPIENT.toHexString());
  assert.fieldEquals('PsmSwap', id, 'amountIn', AMOUNT_IN.toString());
  assert.fieldEquals('PsmSwap', id, 'amountOut', AMOUNT_OUT.toString());
  assert.fieldEquals('PsmSwap', id, 'fee', FEE_IN.toString());
  assert.fieldEquals('PsmSwap', id, 'chainId', CHAIN_ID);
  assert.fieldEquals('PsmSwap', id, 'blockTimestamp', DAY0.toString());
  assert.entityCount('PsmSwap', 1);
});

test('a redeem records the swap row with the redeem kind and the fee-out leg', () => {
  begin();
  const event = fireTypedEvent<SwapRedeemUeth>(
    redeemParams(),
    PSM_UETH,
    DAY0,
    1,
    handlePsmRedeemUeth,
  );
  const id = scopedTestId('psm-redeem', event);
  assert.fieldEquals('PsmSwap', id, 'kind', 'redeem');
  assert.fieldEquals('PsmSwap', id, 'psm', PSM_UETH.toHexString());
  assert.fieldEquals('PsmSwap', id, 'reserveToken', RESERVE.toHexString());
  assert.fieldEquals('PsmSwap', id, 'to', RECIPIENT.toHexString());
  assert.fieldEquals('PsmSwap', id, 'amountIn', AMOUNT_IN.toString());
  assert.fieldEquals('PsmSwap', id, 'amountOut', AMOUNT_OUT.toString());
  assert.fieldEquals('PsmSwap', id, 'fee', FEE_OUT.toString());
  assert.entityCount('PsmSwap', 1);
});

test('the three family sources write their own mint rows', () => {
  begin();
  const ueth = fireTypedEvent<SwapMintUeth>(mintParams(), PSM_UETH, DAY0, 1, handlePsmMintUeth);
  const uusd = fireTypedEvent<SwapMintUusd>(mintParams(), PSM_UUSD, DAY0, 2, handlePsmMintUusd);
  const ubnb = fireTypedEvent<SwapMintUbnb>(mintParams(), PSM_UBNB, DAY0, 3, handlePsmMintUbnb);
  assert.entityCount('PsmSwap', 3);
  assert.fieldEquals('PsmSwap', scopedTestId('psm-mint', ueth), 'psm', PSM_UETH.toHexString());
  assert.fieldEquals('PsmSwap', scopedTestId('psm-mint', uusd), 'psm', PSM_UUSD.toHexString());
  assert.fieldEquals('PsmSwap', scopedTestId('psm-mint', ubnb), 'psm', PSM_UBNB.toHexString());
  // family rows carry the same legs as the Ueth row so a per-handler argument swap cannot hide
  assert.fieldEquals(
    'PsmSwap',
    scopedTestId('psm-mint', uusd),
    'reserveToken',
    RESERVE.toHexString(),
  );
  assert.fieldEquals('PsmSwap', scopedTestId('psm-mint', uusd), 'to', RECIPIENT.toHexString());
  assert.fieldEquals('PsmSwap', scopedTestId('psm-mint', uusd), 'amountIn', AMOUNT_IN.toString());
  assert.fieldEquals('PsmSwap', scopedTestId('psm-mint', uusd), 'amountOut', AMOUNT_OUT.toString());
  assert.fieldEquals('PsmSwap', scopedTestId('psm-mint', uusd), 'fee', FEE_IN.toString());
  assert.fieldEquals(
    'PsmSwap',
    scopedTestId('psm-mint', ubnb),
    'reserveToken',
    RESERVE.toHexString(),
  );
  assert.fieldEquals('PsmSwap', scopedTestId('psm-mint', ubnb), 'to', RECIPIENT.toHexString());
  assert.fieldEquals('PsmSwap', scopedTestId('psm-mint', ubnb), 'amountIn', AMOUNT_IN.toString());
  assert.fieldEquals('PsmSwap', scopedTestId('psm-mint', ubnb), 'amountOut', AMOUNT_OUT.toString());
  assert.fieldEquals('PsmSwap', scopedTestId('psm-mint', ubnb), 'fee', FEE_IN.toString());
});

test('the three family sources write their own redeem rows', () => {
  begin();
  const ueth = fireTypedEvent<SwapRedeemUeth>(
    redeemParams(),
    PSM_UETH,
    DAY0,
    1,
    handlePsmRedeemUeth,
  );
  const uusd = fireTypedEvent<SwapRedeemUusd>(
    redeemParams(),
    PSM_UUSD,
    DAY0,
    2,
    handlePsmRedeemUusd,
  );
  const ubnb = fireTypedEvent<SwapRedeemUbnb>(
    redeemParams(),
    PSM_UBNB,
    DAY0,
    3,
    handlePsmRedeemUbnb,
  );
  assert.entityCount('PsmSwap', 3);
  assert.fieldEquals('PsmSwap', scopedTestId('psm-redeem', ueth), 'kind', 'redeem');
  assert.fieldEquals('PsmSwap', scopedTestId('psm-redeem', uusd), 'kind', 'redeem');
  assert.fieldEquals('PsmSwap', scopedTestId('psm-redeem', ubnb), 'kind', 'redeem');
  // family rows carry the redeem legs too — the fee leg must come from feeOut, not feeIn
  assert.fieldEquals('PsmSwap', scopedTestId('psm-redeem', uusd), 'amountIn', AMOUNT_IN.toString());
  assert.fieldEquals(
    'PsmSwap',
    scopedTestId('psm-redeem', uusd),
    'amountOut',
    AMOUNT_OUT.toString(),
  );
  assert.fieldEquals('PsmSwap', scopedTestId('psm-redeem', uusd), 'fee', FEE_OUT.toString());
  assert.fieldEquals('PsmSwap', scopedTestId('psm-redeem', ubnb), 'amountIn', AMOUNT_IN.toString());
  assert.fieldEquals(
    'PsmSwap',
    scopedTestId('psm-redeem', ubnb),
    'amountOut',
    AMOUNT_OUT.toString(),
  );
  assert.fieldEquals('PsmSwap', scopedTestId('psm-redeem', ubnb), 'fee', FEE_OUT.toString());
});
