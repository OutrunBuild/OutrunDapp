// POLend leveraged-genesis participation and claim history (leveraged genesis, credit-funded
// genesis, leveraged refunds, leveraged YT claims, residual claims).
import { Address, BigInt, Bytes, ethereum } from '@graphprotocol/graph-ts';
import {
  ClaimLeveragedYT,
  ClaimRefund,
  ClaimResidual,
  CreditRefunded,
  LeveragedGenesis,
  LeveragedGenesisWithCredit,
  Polend,
} from '../generated/Polend/Polend';
import {
  LeveragedGenesisParticipation,
  ParticipationClaim,
  ParticipationRefund,
  Verse,
} from '../generated/schema';
import { accumulateParticipation, chainId, chainIdInt, scopedId } from './utils';

/** Mirror of verse-participation accumulateFunds. Besides the interest the user paid, it
 * refreshes the borrowed principal from POLend's own view: the genesis market cap is funded
 * from (normal funds + this debt), so it must track _totalLeveragedDebt exactly. Direct
 * leveraged genesis contributes only to totalLeveragedInterest; credit-funded genesis also
 * contributes its creditAmount to the totalCreditInterest slice. */
function accumulateLeveraged(
  verseId: BigInt,
  amount: BigInt,
  creditAmount: BigInt,
  account: Bytes,
  activityAt: BigInt,
  polend: Address,
): void {
  const verse = Verse.load(chainId() + '-' + verseId.toString());
  if (verse === null) return;
  verse.lastActivityAt = activityAt;
  verse.totalLeveragedInterest = verse.totalLeveragedInterest.plus(amount);
  verse.totalCreditInterest = verse.totalCreditInterest.plus(creditAmount);
  verse.totalLeveragedDebt = Polend.bind(polend).getLeveragedDebtInfo(verseId).totalLeveragedDebt;
  accumulateParticipation(verse, verseId, account, amount);
}

function leveraged(
  eventKind: string,
  kind: string,
  verseId: BigInt,
  payer: Bytes,
  user: Bytes,
  amount: BigInt,
  event: ethereum.Event,
): void {
  const e = new LeveragedGenesisParticipation(
    scopedId(verseId.toString() + '-' + eventKind, event),
  );
  e.chainId = chainIdInt();
  e.verseId = verseId;
  e.kind = kind;
  e.payer = payer;
  e.user = user;
  e.amount = amount;
  e.blockTimestamp = event.block.timestamp;
  e.tx = event.transaction.hash;
  e.save();
}

export function handleLeveragedGenesis(event: LeveragedGenesis): void {
  leveraged(
    'lev-genesis',
    'direct',
    event.params.verseId,
    event.params.payer,
    event.params.user,
    event.params.interestAmount,
    event,
  );
  accumulateLeveraged(
    event.params.verseId,
    event.params.interestAmount,
    BigInt.fromI32(0),
    event.params.user,
    event.block.timestamp,
    event.address,
  );
}

export function handleLeveragedGenesisWithCredit(event: LeveragedGenesisWithCredit): void {
  leveraged(
    'lev-genesis-credit',
    'credit',
    event.params.verseId,
    event.params.payer,
    event.params.user,
    event.params.creditAmount,
    event,
  );
  accumulateLeveraged(
    event.params.verseId,
    event.params.creditAmount,
    event.params.creditAmount,
    event.params.user,
    event.block.timestamp,
    event.address,
  );
}

export function handlePolendClaimRefund(event: ClaimRefund): void {
  const e = new ParticipationRefund(
    scopedId(event.params.verseId.toString() + '-lev-refund', event),
  );
  e.chainId = chainIdInt();
  e.verseId = event.params.verseId;
  e.kind = 'leveraged';
  e.receiver = event.params.to;
  e.amount = event.params.refundedAmount;
  e.blockTimestamp = event.block.timestamp;
  e.tx = event.transaction.hash;
  e.save();
}

export function handleCreditRefunded(event: CreditRefunded): void {
  const e = new ParticipationRefund(
    scopedId(event.params.verseId.toString() + '-credit-refund', event),
  );
  e.chainId = chainIdInt();
  e.verseId = event.params.verseId;
  e.kind = 'leveraged-credit';
  e.receiver = event.params.to;
  e.amount = event.params.amount;
  e.blockTimestamp = event.block.timestamp;
  e.tx = event.transaction.hash;
  e.save();
}

export function handleClaimLeveragedYT(event: ClaimLeveragedYT): void {
  const e = new ParticipationClaim(
    scopedId(event.params.verseId.toString() + '-claim-lev-yt', event),
  );
  e.chainId = chainIdInt();
  e.verseId = event.params.verseId;
  e.kind = 'leveraged-yt';
  e.receiver = event.params.to;
  e.ytAmount = event.params.amount;
  e.blockTimestamp = event.block.timestamp;
  e.tx = event.transaction.hash;
  e.save();
}

export function handleClaimResidual(event: ClaimResidual): void {
  const e = new ParticipationClaim(
    scopedId(event.params.verseId.toString() + '-claim-residual', event),
  );
  e.chainId = chainIdInt();
  e.verseId = event.params.verseId;
  e.kind = 'residual';
  e.receiver = event.params.to;
  e.uAssetAmount = event.params.uAssetAmount;
  e.memecoinAmount = event.params.memecoinAmount;
  e.blockTimestamp = event.block.timestamp;
  e.tx = event.transaction.hash;
  e.save();
}
