// Ethereum Sepolia StakingPosition instances (UETH / UUSD / aUSDC / sUSDS families). Per-chain
// mapping files are required because codegen event classes are nominal per datasource name and
// each chain's manifest only generates the SP families actually deployed there; the shared write
// helpers live in ./outstake.
import { Stake as StakeStakingUeth, StakeForGenesis as StakeForGenesisStakingUeth, Redeem as RedeemStakingUeth } from '../generated/StakingPositionUeth/StakingPositionUeth';
import { Stake as StakeStakingUusd, StakeForGenesis as StakeForGenesisStakingUusd, Redeem as RedeemStakingUusd } from '../generated/StakingPositionUusd/StakingPositionUusd';
import { Stake as StakeStakingAusdc, StakeForGenesis as StakeForGenesisStakingAusdc, Redeem as RedeemStakingAusdc } from '../generated/StakingPositionAusdc/StakingPositionAusdc';
import { Stake as StakeStakingSusds, StakeForGenesis as StakeForGenesisStakingSusds, Redeem as RedeemStakingSusds } from '../generated/StakingPositionSusds/StakingPositionSusds';
import { writeStake, writeStakeForGenesis, writeRedeem } from './outstake';

export function handleCdpStakeUeth(event: StakeStakingUeth): void {
  writeStake(event.params.positionId, event.params.owner, event.params.amountInSY, event.params.mintedUAsset, event);
}
export function handleCdpStakeForGenesisUeth(event: StakeForGenesisStakingUeth): void {
  writeStakeForGenesis(event.params.positionId, event.params.positionOwner, event.params.verseId, event.params.mintedUAsset, event);
}
export function handleCdpRedeemUeth(event: RedeemStakingUeth): void {
  writeRedeem(event.params.positionId, event.params.owner, event.params.syRedeemed, event.params.principalBurned, event.params.interestPaid, event.params.receiver, event.params.tokenOut, event.params.amountTokenOut, event);
}
export function handleCdpStakeUusd(event: StakeStakingUusd): void {
  writeStake(event.params.positionId, event.params.owner, event.params.amountInSY, event.params.mintedUAsset, event);
}
export function handleCdpStakeForGenesisUusd(event: StakeForGenesisStakingUusd): void {
  writeStakeForGenesis(event.params.positionId, event.params.positionOwner, event.params.verseId, event.params.mintedUAsset, event);
}
export function handleCdpRedeemUusd(event: RedeemStakingUusd): void {
  writeRedeem(event.params.positionId, event.params.owner, event.params.syRedeemed, event.params.principalBurned, event.params.interestPaid, event.params.receiver, event.params.tokenOut, event.params.amountTokenOut, event);
}
export function handleCdpStakeAusdc(event: StakeStakingAusdc): void {
  writeStake(event.params.positionId, event.params.owner, event.params.amountInSY, event.params.mintedUAsset, event);
}
export function handleCdpStakeForGenesisAusdc(event: StakeForGenesisStakingAusdc): void {
  writeStakeForGenesis(event.params.positionId, event.params.positionOwner, event.params.verseId, event.params.mintedUAsset, event);
}
export function handleCdpRedeemAusdc(event: RedeemStakingAusdc): void {
  writeRedeem(event.params.positionId, event.params.owner, event.params.syRedeemed, event.params.principalBurned, event.params.interestPaid, event.params.receiver, event.params.tokenOut, event.params.amountTokenOut, event);
}
export function handleCdpStakeSusds(event: StakeStakingSusds): void {
  writeStake(event.params.positionId, event.params.owner, event.params.amountInSY, event.params.mintedUAsset, event);
}
export function handleCdpStakeForGenesisSusds(event: StakeForGenesisStakingSusds): void {
  writeStakeForGenesis(event.params.positionId, event.params.positionOwner, event.params.verseId, event.params.mintedUAsset, event);
}
export function handleCdpRedeemSusds(event: RedeemStakingSusds): void {
  writeRedeem(event.params.positionId, event.params.owner, event.params.syRedeemed, event.params.principalBurned, event.params.interestPaid, event.params.receiver, event.params.tokenOut, event.params.amountTokenOut, event);
}
