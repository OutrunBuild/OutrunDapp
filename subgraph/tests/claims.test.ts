// Participation claim and refund history: the launcher's normal/preorder claims and refunds,
// the POLend leveraged claims and refunds, and the POLSplitter split/merge/redeem legs. The claim
// views read participationClaims by receiver (verseId, kind, receiver, timestamp), so each leg's
// kind, recipient and the amounts it carries are pinned here.
// Assertion style note: single-assert statements (AssemblyScript 0.19 crashes on compound
// boolean expressions mixing loose null comparisons — the cdp suite's conservative shape).
import { assert, newTypedMockEventWithParams, test } from 'matchstick-as/assembly/index';
import { Address, BigInt, ethereum } from '@graphprotocol/graph-ts';
import {
  ClaimNormalFees,
  ClaimNormalYT,
  ClaimPreorderMemecoin,
  Refund,
  RefundPreorder,
} from '../generated/Launcher/Launcher';
import {
  ClaimLeveragedYT,
  ClaimRefund,
  ClaimResidual,
  CreditRefunded,
} from '../generated/Polend/Polend';
import { Merge, RedeemPT, RedeemYT, Split } from '../generated/PolSplitter/PolSplitter';
import {
  handleClaimNormalFees,
  handleClaimNormalYT,
  handleClaimPreorderMemecoin,
  handleRefund,
  handleRefundPreorder,
} from '../src/verse-participation';
import {
  handleClaimLeveragedYT,
  handleClaimResidual,
  handleCreditRefunded,
  handlePolendClaimRefund,
} from '../src/participation-polend';
import { handleMerge, handleRedeemPT, handleRedeemYT, handleSplit } from '../src/tokens';
import { DAY0, VEE_ID, begin, scopedTestId } from './helpers';

const LAUNCHER = Address.fromString('0x00000000000000000000000000000000000000f1');
const POLEND = Address.fromString('0x00000000000000000000000000000000000000f2');
const SPLITTER = Address.fromString('0x00000000000000000000000000000000000000f3');
const RECEIVER = Address.fromString('0x70997970c51812dc3a010235711629d1188c9218');
const SENDER = Address.fromString('0x3c44cdddb6a900fa2b585dd299e03d12fa4293bc');
const ONE_E18 = BigInt.fromString('1000000000000000000');
const TWO_E18 = BigInt.fromString('2000000000000000000');
const THREE_E18 = BigInt.fromString('3000000000000000000');

function claimNormalFees(): ClaimNormalFees {
  const event = newTypedMockEventWithParams<ClaimNormalFees>([
    new ethereum.EventParam('verseId', ethereum.Value.fromUnsignedBigInt(VEE_ID)),
    new ethereum.EventParam('receiver', ethereum.Value.fromAddress(RECEIVER)),
    new ethereum.EventParam('uAssetAmount', ethereum.Value.fromUnsignedBigInt(ONE_E18)),
    new ethereum.EventParam('ptAmount', ethereum.Value.fromUnsignedBigInt(TWO_E18)),
  ]);
  event.address = LAUNCHER;
  event.block.timestamp = DAY0;
  handleClaimNormalFees(event);
  return event;
}

function claimNormalYT(): ClaimNormalYT {
  const event = newTypedMockEventWithParams<ClaimNormalYT>([
    new ethereum.EventParam('verseId', ethereum.Value.fromUnsignedBigInt(VEE_ID)),
    new ethereum.EventParam('receiver', ethereum.Value.fromAddress(RECEIVER)),
    new ethereum.EventParam('claimedAmount', ethereum.Value.fromUnsignedBigInt(TWO_E18)),
  ]);
  event.address = LAUNCHER;
  event.block.timestamp = DAY0;
  handleClaimNormalYT(event);
  return event;
}

function claimPreorderMemecoin(): ClaimPreorderMemecoin {
  const event = newTypedMockEventWithParams<ClaimPreorderMemecoin>([
    new ethereum.EventParam('verseId', ethereum.Value.fromUnsignedBigInt(VEE_ID)),
    new ethereum.EventParam('user', ethereum.Value.fromAddress(RECEIVER)),
    new ethereum.EventParam('amount', ethereum.Value.fromUnsignedBigInt(THREE_E18)),
  ]);
  event.address = LAUNCHER;
  event.block.timestamp = DAY0;
  handleClaimPreorderMemecoin(event);
  return event;
}

function launcherRefund(): Refund {
  const event = newTypedMockEventWithParams<Refund>([
    new ethereum.EventParam('verseId', ethereum.Value.fromUnsignedBigInt(VEE_ID)),
    new ethereum.EventParam('receiver', ethereum.Value.fromAddress(RECEIVER)),
    new ethereum.EventParam('refundAmount', ethereum.Value.fromUnsignedBigInt(ONE_E18)),
  ]);
  event.address = LAUNCHER;
  event.block.timestamp = DAY0;
  handleRefund(event);
  return event;
}

function launcherRefundPreorder(): RefundPreorder {
  const event = newTypedMockEventWithParams<RefundPreorder>([
    new ethereum.EventParam('verseId', ethereum.Value.fromUnsignedBigInt(VEE_ID)),
    new ethereum.EventParam('receiver', ethereum.Value.fromAddress(RECEIVER)),
    new ethereum.EventParam('refundAmount', ethereum.Value.fromUnsignedBigInt(ONE_E18)),
  ]);
  event.address = LAUNCHER;
  event.block.timestamp = DAY0;
  handleRefundPreorder(event);
  return event;
}

function claimLeveragedYT(): ClaimLeveragedYT {
  const event = newTypedMockEventWithParams<ClaimLeveragedYT>([
    new ethereum.EventParam('verseId', ethereum.Value.fromUnsignedBigInt(VEE_ID)),
    new ethereum.EventParam('user', ethereum.Value.fromAddress(SENDER)),
    new ethereum.EventParam('to', ethereum.Value.fromAddress(RECEIVER)),
    new ethereum.EventParam('amount', ethereum.Value.fromUnsignedBigInt(TWO_E18)),
  ]);
  event.address = POLEND;
  event.block.timestamp = DAY0;
  handleClaimLeveragedYT(event);
  return event;
}

function claimResidual(): ClaimResidual {
  const event = newTypedMockEventWithParams<ClaimResidual>([
    new ethereum.EventParam('verseId', ethereum.Value.fromUnsignedBigInt(VEE_ID)),
    new ethereum.EventParam('user', ethereum.Value.fromAddress(SENDER)),
    new ethereum.EventParam('to', ethereum.Value.fromAddress(RECEIVER)),
    new ethereum.EventParam('uAssetAmount', ethereum.Value.fromUnsignedBigInt(ONE_E18)),
    new ethereum.EventParam('memecoinAmount', ethereum.Value.fromUnsignedBigInt(THREE_E18)),
  ]);
  event.address = POLEND;
  event.block.timestamp = DAY0;
  handleClaimResidual(event);
  return event;
}

function polendClaimRefund(): ClaimRefund {
  const event = newTypedMockEventWithParams<ClaimRefund>([
    new ethereum.EventParam('verseId', ethereum.Value.fromUnsignedBigInt(VEE_ID)),
    new ethereum.EventParam('user', ethereum.Value.fromAddress(SENDER)),
    new ethereum.EventParam('to', ethereum.Value.fromAddress(RECEIVER)),
    new ethereum.EventParam('refundedAmount', ethereum.Value.fromUnsignedBigInt(ONE_E18)),
  ]);
  event.address = POLEND;
  event.block.timestamp = DAY0;
  handlePolendClaimRefund(event);
  return event;
}

function creditRefunded(): CreditRefunded {
  const event = newTypedMockEventWithParams<CreditRefunded>([
    new ethereum.EventParam('verseId', ethereum.Value.fromUnsignedBigInt(VEE_ID)),
    new ethereum.EventParam('user', ethereum.Value.fromAddress(SENDER)),
    new ethereum.EventParam('to', ethereum.Value.fromAddress(RECEIVER)),
    new ethereum.EventParam('amount', ethereum.Value.fromUnsignedBigInt(ONE_E18)),
  ]);
  event.address = POLEND;
  event.block.timestamp = DAY0;
  handleCreditRefunded(event);
  return event;
}

function split(): Split {
  const event = newTypedMockEventWithParams<Split>([
    new ethereum.EventParam('verseId', ethereum.Value.fromUnsignedBigInt(VEE_ID)),
    new ethereum.EventParam('user', ethereum.Value.fromAddress(RECEIVER)),
    new ethereum.EventParam('polAmount', ethereum.Value.fromUnsignedBigInt(ONE_E18)),
    new ethereum.EventParam('ptAmount', ethereum.Value.fromUnsignedBigInt(TWO_E18)),
    new ethereum.EventParam('ytAmount', ethereum.Value.fromUnsignedBigInt(TWO_E18)),
  ]);
  event.address = SPLITTER;
  event.block.timestamp = DAY0;
  handleSplit(event);
  return event;
}

function merge(): Merge {
  const event = newTypedMockEventWithParams<Merge>([
    new ethereum.EventParam('verseId', ethereum.Value.fromUnsignedBigInt(VEE_ID)),
    new ethereum.EventParam('user', ethereum.Value.fromAddress(RECEIVER)),
    new ethereum.EventParam('amount', ethereum.Value.fromUnsignedBigInt(TWO_E18)),
    new ethereum.EventParam('polAmount', ethereum.Value.fromUnsignedBigInt(ONE_E18)),
  ]);
  event.address = SPLITTER;
  event.block.timestamp = DAY0;
  handleMerge(event);
  return event;
}

function redeemPT(): RedeemPT {
  const event = newTypedMockEventWithParams<RedeemPT>([
    new ethereum.EventParam('verseId', ethereum.Value.fromUnsignedBigInt(VEE_ID)),
    new ethereum.EventParam('from', ethereum.Value.fromAddress(SENDER)),
    new ethereum.EventParam('to', ethereum.Value.fromAddress(RECEIVER)),
    new ethereum.EventParam('ptAmount', ethereum.Value.fromUnsignedBigInt(TWO_E18)),
  ]);
  event.address = SPLITTER;
  event.block.timestamp = DAY0;
  handleRedeemPT(event);
  return event;
}

function redeemYT(): RedeemYT {
  const event = newTypedMockEventWithParams<RedeemYT>([
    new ethereum.EventParam('verseId', ethereum.Value.fromUnsignedBigInt(VEE_ID)),
    new ethereum.EventParam('from', ethereum.Value.fromAddress(SENDER)),
    new ethereum.EventParam('to', ethereum.Value.fromAddress(RECEIVER)),
    new ethereum.EventParam('ytAmount', ethereum.Value.fromUnsignedBigInt(TWO_E18)),
    new ethereum.EventParam('uAssetAmount', ethereum.Value.fromUnsignedBigInt(ONE_E18)),
    new ethereum.EventParam('memecoinAmount', ethereum.Value.fromUnsignedBigInt(THREE_E18)),
  ]);
  event.address = SPLITTER;
  event.block.timestamp = DAY0;
  handleRedeemYT(event);
  return event;
}

// --- launcher claims: the fields the claim-center query selects ----------------------------------

test('claim-normal-fees records the uAsset and PT amounts for the receiver', () => {
  begin();
  const event = claimNormalFees();
  const id = scopedTestId(VEE_ID.toString() + '-claim-fees', event);
  assert.fieldEquals('ParticipationClaim', id, 'verseId', VEE_ID.toString());
  assert.fieldEquals('ParticipationClaim', id, 'kind', 'normal-fees');
  assert.fieldEquals('ParticipationClaim', id, 'receiver', RECEIVER.toHexString());
  assert.fieldEquals('ParticipationClaim', id, 'uAssetAmount', ONE_E18.toString());
  assert.fieldEquals('ParticipationClaim', id, 'ptAmount', TWO_E18.toString());
  assert.fieldEquals('ParticipationClaim', id, 'blockTimestamp', DAY0.toString());
});

test('claim-normal-yt records the claimed YT amount', () => {
  begin();
  const event = claimNormalYT();
  const id = scopedTestId(VEE_ID.toString() + '-claim-yt', event);
  assert.fieldEquals('ParticipationClaim', id, 'kind', 'normal-yt');
  assert.fieldEquals('ParticipationClaim', id, 'ytAmount', TWO_E18.toString());
});

test('claim-preorder-memecoin records the memecoin amount for the claiming user', () => {
  begin();
  const event = claimPreorderMemecoin();
  const id = scopedTestId(VEE_ID.toString() + '-claim-preorder', event);
  assert.fieldEquals('ParticipationClaim', id, 'kind', 'preorder-memecoin');
  assert.fieldEquals('ParticipationClaim', id, 'receiver', RECEIVER.toHexString());
  assert.fieldEquals('ParticipationClaim', id, 'memecoinAmount', THREE_E18.toString());
});

test('launcher refunds land in the refund history as the genesis and preorder kinds', () => {
  begin();
  const genesis = launcherRefund();
  const preorder = launcherRefundPreorder();
  assert.fieldEquals(
    'ParticipationRefund',
    scopedTestId(VEE_ID.toString() + '-refund', genesis),
    'kind',
    'genesis',
  );
  assert.fieldEquals(
    'ParticipationRefund',
    scopedTestId(VEE_ID.toString() + '-refund', genesis),
    'amount',
    ONE_E18.toString(),
  );
  assert.fieldEquals(
    'ParticipationRefund',
    scopedTestId(VEE_ID.toString() + '-refund-preorder', preorder),
    'kind',
    'preorder',
  );
  assert.fieldEquals(
    'ParticipationRefund',
    scopedTestId(VEE_ID.toString() + '-refund-preorder', preorder),
    'receiver',
    RECEIVER.toHexString(),
  );
  assert.entityCount('ParticipationRefund', 2);
});

// --- POLend leveraged legs ----------------------------------------------------------------------

test('the leveraged YT claim and the residual claim record their own kinds and amounts', () => {
  begin();
  const yt = claimLeveragedYT();
  const residual = claimResidual();
  assert.fieldEquals(
    'ParticipationClaim',
    scopedTestId(VEE_ID.toString() + '-claim-lev-yt', yt),
    'kind',
    'leveraged-yt',
  );
  assert.fieldEquals(
    'ParticipationClaim',
    scopedTestId(VEE_ID.toString() + '-claim-lev-yt', yt),
    'ytAmount',
    TWO_E18.toString(),
  );
  // the event names the claiming user separately from the recipient; the row credits the recipient
  assert.fieldEquals(
    'ParticipationClaim',
    scopedTestId(VEE_ID.toString() + '-claim-lev-yt', yt),
    'receiver',
    RECEIVER.toHexString(),
  );
  assert.fieldEquals(
    'ParticipationClaim',
    scopedTestId(VEE_ID.toString() + '-claim-residual', residual),
    'kind',
    'residual',
  );
  assert.fieldEquals(
    'ParticipationClaim',
    scopedTestId(VEE_ID.toString() + '-claim-residual', residual),
    'uAssetAmount',
    ONE_E18.toString(),
  );
  assert.fieldEquals(
    'ParticipationClaim',
    scopedTestId(VEE_ID.toString() + '-claim-residual', residual),
    'memecoinAmount',
    THREE_E18.toString(),
  );
});

test('polend refunds land in the refund history as leveraged or leveraged-credit', () => {
  begin();
  const leveraged = polendClaimRefund();
  const credit = creditRefunded();
  assert.fieldEquals(
    'ParticipationRefund',
    scopedTestId(VEE_ID.toString() + '-lev-refund', leveraged),
    'kind',
    'leveraged',
  );
  assert.fieldEquals(
    'ParticipationRefund',
    scopedTestId(VEE_ID.toString() + '-lev-refund', leveraged),
    'amount',
    ONE_E18.toString(),
  );
  assert.fieldEquals(
    'ParticipationRefund',
    scopedTestId(VEE_ID.toString() + '-credit-refund', credit),
    'kind',
    'leveraged-credit',
  );
  assert.fieldEquals(
    'ParticipationRefund',
    scopedTestId(VEE_ID.toString() + '-credit-refund', credit),
    'receiver',
    RECEIVER.toHexString(),
  );
});

// --- POLSplitter legs --------------------------------------------------------------------------

test('a pol split records the POL, PT and YT amounts', () => {
  begin();
  const event = split();
  const id = scopedTestId(VEE_ID.toString() + '-pol-split', event);
  assert.fieldEquals('ParticipationClaim', id, 'kind', 'pol-split');
  assert.fieldEquals('ParticipationClaim', id, 'polAmount', ONE_E18.toString());
  assert.fieldEquals('ParticipationClaim', id, 'ptAmount', TWO_E18.toString());
  assert.fieldEquals('ParticipationClaim', id, 'ytAmount', TWO_E18.toString());
});

test('a pol merge stores the merged amount on both PT and YT', () => {
  begin();
  const event = merge();
  const id = scopedTestId(VEE_ID.toString() + '-pol-merge', event);
  assert.fieldEquals('ParticipationClaim', id, 'kind', 'pol-merge');
  assert.fieldEquals('ParticipationClaim', id, 'ptAmount', TWO_E18.toString());
  assert.fieldEquals('ParticipationClaim', id, 'ytAmount', TWO_E18.toString());
  assert.fieldEquals('ParticipationClaim', id, 'polAmount', ONE_E18.toString());
});

test('redeem-pt records the PT amount for the recipient', () => {
  begin();
  const event = redeemPT();
  const id = scopedTestId(VEE_ID.toString() + '-redeem-pt', event);
  assert.fieldEquals('ParticipationClaim', id, 'kind', 'redeem-pt');
  assert.fieldEquals('ParticipationClaim', id, 'receiver', RECEIVER.toHexString());
  assert.fieldEquals('ParticipationClaim', id, 'ptAmount', TWO_E18.toString());
});

test('redeem-yt records the YT, uAsset and memecoin amounts', () => {
  begin();
  const event = redeemYT();
  const id = scopedTestId(VEE_ID.toString() + '-redeem-yt', event);
  assert.fieldEquals('ParticipationClaim', id, 'kind', 'redeem-yt');
  assert.fieldEquals('ParticipationClaim', id, 'ytAmount', TWO_E18.toString());
  assert.fieldEquals('ParticipationClaim', id, 'uAssetAmount', ONE_E18.toString());
  assert.fieldEquals('ParticipationClaim', id, 'memecoinAmount', THREE_E18.toString());
});

test('every claim leg is its own row', () => {
  begin();
  claimNormalFees();
  claimNormalYT();
  split();
  assert.entityCount('ParticipationClaim', 3);
});
