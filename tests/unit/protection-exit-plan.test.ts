import { describe, expect, it } from 'vitest';
import { decodeFunctionData } from 'viem';

import {
  deriveProtectionExit,
  type ProtectionExitSnapshot,
} from '../../components/portfolio/protection-exit-plan';
import { exitProtectionCall } from '../../lib/web3/session-actions';
import { exitHelperAbi } from '../../lib/web3/abis';

const baseSnapshot: ProtectionExitSnapshot = {
  userFund: 100n,
  isRedeemed: false,
  totalNormalFunds: 1000n,
  auxLp: [100n, 200n, 300n],
  residualPol: 10n,
  residualPt: 20n,
  totalNormalClaimableYT: 500n,
  normalYTClaimed: false,
  feeAccUAsset: 100n,
  feeAccPT: 100n,
  feeClaimedUAsset: 0n,
  feeClaimedPT: 0n,
  balances: {
    polUAssetLp: 1n,
    ptUAssetLp: 2n,
    ptPolLp: 3n,
    pt: 4n,
    pol: 5n,
    yt: 6n,
  },
};

describe('deriveProtectionExit', () => {
  it('mirrors the launcher pro-rata shares and includes every user-context claim', () => {
    const derived = deriveProtectionExit(baseSnapshot);
    expect(derived.includeYtClaim).toBe(true);
    expect(derived.includeFeeClaim).toBe(true);
    expect(derived.includeAuxClaim).toBe(true);
    expect(derived.ytClaim).toBe(50n);
    expect(derived.ytRedeem).toBe(56n);
    expect(derived.amounts).toEqual({
      polUAssetLp: 11n,
      ptUAssetLp: 22n,
      ptPolLp: 33n,
      pt: 6n,
      pol: 6n,
    });
  });

  it('skips the one-shot auxiliary and YT claims when already consumed', () => {
    const derived = deriveProtectionExit({
      ...baseSnapshot,
      isRedeemed: true,
      normalYTClaimed: true,
    });
    expect(derived.includeAuxClaim).toBe(false);
    expect(derived.includeYtClaim).toBe(false);
    // Fees are included only while a real pending entitlement exists.
    expect(derived.includeFeeClaim).toBe(true);
    expect(derived.pendingFeeUAsset).toBe(10n);
    expect(derived.pendingFeePT).toBe(10n);
    expect(derived.ytClaim).toBe(0n);
    expect(derived.amounts).toEqual({
      polUAssetLp: 1n,
      ptUAssetLp: 2n,
      ptPolLp: 3n,
      pt: 4n,
      pol: 5n,
    });
  });

  it('omits the fee claim once the accrued entitlement has been fully claimed', () => {
    const derived = deriveProtectionExit({
      ...baseSnapshot,
      feeAccUAsset: 50n,
      feeAccPT: 100n,
      feeClaimedUAsset: 5n,
      feeClaimedPT: 10n,
    });
    expect(derived.pendingFeeUAsset).toBe(0n);
    expect(derived.pendingFeePT).toBe(0n);
    expect(derived.includeFeeClaim).toBe(false);
  });

  it('drops every participant claim for a wallet with no normal-side genesis fund', () => {
    const derived = deriveProtectionExit({ ...baseSnapshot, userFund: 0n });
    expect(derived.includeAuxClaim).toBe(false);
    expect(derived.includeYtClaim).toBe(false);
    expect(derived.includeFeeClaim).toBe(false);
    expect(derived.amounts).toEqual({
      polUAssetLp: 1n,
      ptUAssetLp: 2n,
      ptPolLp: 3n,
      pt: 4n,
      pol: 5n,
    });
  });
});

describe('exitProtectionCall', () => {
  it('encodes the helper entrypoint with the exact amounts and end-to-end limits', () => {
    const call = exitProtectionCall('0x00000000000000000000000000000000000000ee', {
      verseId: 7n,
      amounts: { polUAssetLp: 1n, ptUAssetLp: 2n, ptPolLp: 3n, pt: 4n, pol: 5n },
      minUAssetOut: 6n,
      minMemecoinOut: 7n,
      deadline: 123n,
    });
    expect(call.target).toBe('0x00000000000000000000000000000000000000ee');
    const decoded = decodeFunctionData({ abi: exitHelperAbi, data: call.callData });
    expect(decoded.functionName).toBe('exitProtection');
    expect(decoded.args).toEqual([
      7n,
      { polUAssetLp: 1n, ptUAssetLp: 2n, ptPolLp: 3n, pt: 4n, pol: 5n },
      { minUAssetOut: 6n, minMemecoinOut: 7n, deadline: 123n },
    ]);
  });
});
