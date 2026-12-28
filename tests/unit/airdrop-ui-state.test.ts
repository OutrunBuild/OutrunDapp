// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { AirdropClientError } from '../../lib/airdrop/client';
import { AirdropEvmError } from '../../lib/airdrop/evm';
import {
  deriveAirdropRootState,
  errorCodeDataState,
  isAlertErrorCode,
  merkleFlowDataState,
  merkleFlowError,
  merkleFlowPendingTxHash,
  merkleFlowReducer,
  normalizeAirdropError,
  voucherFlowDataState,
  voucherFlowError,
  voucherFlowPendingTxHash,
  voucherFlowReducer,
  voucherFlowsReducer,
  type MerkleClaimRecord,
  type MerkleFlowState,
  type VoucherClaimRecord,
  type VoucherFlowState,
} from '../../lib/airdrop/ui-state';
import type { AirdropAccount } from '../../lib/airdrop/types';

const ACCOUNT = '0xabc';
const CLAIM: MerkleClaimRecord = {
  account: ACCOUNT,
  chainId: 11155111,
  txHash: null,
  distributor: '0xdist',
  credit: '0xcredit',
  amountWei: '1000',
  campaignId: '1',
};
const VOUCHER: VoucherClaimRecord = {
  voucherId: '0xvoucher',
  account: ACCOUNT,
  chainId: 11155111,
  txHash: null,
  distributor: '0xdist',
  credit: '0xcredit',
  poolId: '1',
  amountWei: '2500',
};

function accountFixture(overrides: Partial<AirdropAccount> = {}): AirdropAccount {
  return {
    environment: 'testnet',
    campaignId: '1',
    snapshotUtc: '2026-12-27T00:00:00.000Z',
    account: ACCOUNT,
    eligible: true,
    claimable: true,
    reasonCode: null,
    allocation: {
      amountUsd: '10',
      amountWei: '1000',
      tier: 'T4',
      primaryChain: 'ethereum',
      protocols: [],
    },
    defaultTargetChainId: 11155111,
    lock: null,
    claimed: { status: 'unclaimed', chainId: null, txHash: null },
    solanaVouchers: [],
    ...overrides,
  };
}

describe('normalizeAirdropError', () => {
  it('maps EVM error codes to stable UI codes', () => {
    expect(normalizeAirdropError(new AirdropEvmError('wrong-network', 'x')).code).toBe(
      'WRONG_NETWORK',
    );
    expect(normalizeAirdropError(new AirdropEvmError('user-rejected', 'x')).code).toBe(
      'WALLET_REJECTED',
    );
    expect(normalizeAirdropError(new AirdropEvmError('missing-wallet', 'x')).code).toBe(
      'MISSING_WALLET',
    );
    expect(normalizeAirdropError(new AirdropEvmError('tx-reverted', 'x')).code).toBe('TX_REVERTED');
    expect(normalizeAirdropError(new AirdropEvmError('tx-failed', 'x')).code).toBe('TX_FAILED');
    expect(normalizeAirdropError(new AirdropEvmError('verification-failed', 'x')).code).toBe(
      'VERIFICATION_FAILED',
    );
    expect(normalizeAirdropError(new AirdropEvmError('invalid-signature', 'x')).code).toBe(
      'INVALID_SIGNATURE',
    );
  });

  it('keeps safe numeric details from client errors', () => {
    const error = new AirdropClientError('CHAIN_LOCK_CONFLICT', 409, 'locked', 'req-1', {
      lockedChainId: 84532,
      retryAfter: 3.2,
    });
    expect(normalizeAirdropError(error)).toEqual({
      code: 'CHAIN_LOCK_CONFLICT',
      message: 'locked',
      lockedChainId: 84532,
      retryAfterSeconds: 4,
    });
    const unsafe = new AirdropClientError('CHAIN_LOCK_CONFLICT', 409, 'locked', 'req-1', {
      lockedChainId: Number.NaN,
      retryAfter: -2,
    });
    expect(normalizeAirdropError(unsafe)).toMatchObject({
      lockedChainId: null,
      retryAfterSeconds: null,
    });
  });

  it('never treats arbitrary error messages as stable codes', () => {
    expect(normalizeAirdropError(new Error('TX_PENDING')).code).toBe('UNKNOWN_ERROR');
    expect(normalizeAirdropError(new AirdropClientError('not a code', 400, 'x')).code).toBe(
      'UNKNOWN_ERROR',
    );
    expect(normalizeAirdropError('random').code).toBe('UNKNOWN_ERROR');
  });

  it('normalizes wallet rejections and Phantom error codes', () => {
    expect(normalizeAirdropError({ code: 4001, message: 'nope' }).code).toBe('WALLET_REJECTED');
    expect(normalizeAirdropError({ data: { code: 4001 } }).code).toBe('WALLET_REJECTED');
    expect(normalizeAirdropError(new Error('User rejected the request')).code).toBe(
      'WALLET_REJECTED',
    );
    expect(normalizeAirdropError(new Error('phantom-not-connected')).code).toBe('WALLET_REJECTED');
    expect(normalizeAirdropError(new Error('phantom-sign-message-unavailable')).code).toBe(
      'WALLET_UNSUPPORTED',
    );
    expect(normalizeAirdropError(new Error('phantom-invalid-signature')).code).toBe(
      'INVALID_SIGNATURE',
    );
    expect(normalizeAirdropError(new Error('phantom-failed')).code).toBe('UNKNOWN_ERROR');
  });
});

describe('merkleFlowReducer', () => {
  it('walks the happy path and clears pending txHash on success', () => {
    let state: MerkleFlowState = { phase: 'idle' };
    state = merkleFlowReducer(state, { type: 'START_SIGNING', claim: CLAIM });
    expect(state).toMatchObject({ phase: 'signing', claim: { txHash: null } });
    state = merkleFlowReducer(state, { type: 'AUTHORIZED', claim: CLAIM });
    expect(state.phase).toBe('submitting');
    state = merkleFlowReducer(state, { type: 'TX_SENT', txHash: '0xtx1' });
    expect(state).toMatchObject({ phase: 'confirming', claim: { txHash: '0xtx1' } });
    expect(merkleFlowPendingTxHash(state)).toBe('0xtx1');
    expect(merkleFlowDataState(state)).toBe('state.transaction.confirming');
    state = merkleFlowReducer(state, { type: 'REPORTING' });
    expect(state.phase).toBe('reporting');
    state = merkleFlowReducer(state, { type: 'SUCCEEDED' });
    expect(state).toMatchObject({ phase: 'succeeded', claim: { txHash: null } });
    expect(merkleFlowPendingTxHash(state)).toBeNull();
    expect(merkleFlowDataState(state)).toBe('state.transaction.succeeded');
  });

  it('keeps the txHash in report_retryable for pending and transient errors', () => {
    const error = normalizeAirdropError(new AirdropClientError('TX_PENDING', 202, 'pending'));
    let state: MerkleFlowState = { phase: 'submitting', claim: CLAIM };
    state = merkleFlowReducer(state, { type: 'TX_SENT', txHash: '0xtx1' });
    state = merkleFlowReducer(state, { type: 'REPORT_PENDING', error });
    expect(state).toMatchObject({
      phase: 'report_retryable',
      claim: { txHash: '0xtx1' },
      error: { code: 'TX_PENDING' },
    });
    expect(merkleFlowError(state)?.code).toBe('TX_PENDING');
    expect(merkleFlowPendingTxHash(state)).toBe('0xtx1');
    const transient = normalizeAirdropError(new Error('boom'));
    const retry = merkleFlowReducer(
      { phase: 'submitting', claim: { ...CLAIM, txHash: '0xtx1' } },
      { type: 'FAILED', claim: { ...CLAIM, txHash: '0xtx1' }, error: transient },
    );
    expect(retry).toMatchObject({ phase: 'report_retryable', claim: { txHash: '0xtx1' } });
  });

  it('fails a reverted broadcast without pending retry and converges ALREADY_CLAIMED', () => {
    const reverted = normalizeAirdropError(new AirdropEvmError('tx-reverted', 'reverted'));
    const failed = merkleFlowReducer(
      { phase: 'submitting', claim: { ...CLAIM, txHash: '0xtx1' } },
      { type: 'FAILED', claim: { ...CLAIM, txHash: '0xtx1' }, error: reverted },
    );
    expect(failed.phase).toBe('failed');
    expect(merkleFlowPendingTxHash(failed)).toBeNull();
    expect(merkleFlowDataState(failed)).toBe('state.transaction.failed');

    const already = normalizeAirdropError(new AirdropClientError('ALREADY_CLAIMED', 409, 'done'));
    const succeeded = merkleFlowReducer(
      { phase: 'reporting', claim: { ...CLAIM, txHash: '0xtx1' } },
      { type: 'FAILED', claim: { ...CLAIM, txHash: '0xtx1' }, error: already },
    );
    expect(succeeded.phase).toBe('succeeded');
    expect(merkleFlowPendingTxHash(succeeded)).toBeNull();
  });

  it('handles rejected/wrong-network/missing-wallet and resets', () => {
    const error = normalizeAirdropError(new AirdropEvmError('user-rejected', 'no'));
    const rejected = merkleFlowReducer(
      { phase: 'signing', claim: CLAIM },
      { type: 'WALLET_REJECTED', claim: CLAIM, error },
    );
    expect(merkleFlowDataState(rejected)).toBe('state.transaction.rejected');
    const wrong = merkleFlowReducer(
      { phase: 'signing', claim: CLAIM },
      {
        type: 'WRONG_NETWORK',
        claim: CLAIM,
        error: normalizeAirdropError(new AirdropEvmError('wrong-network', 'wrong')),
      },
    );
    expect(merkleFlowDataState(wrong)).toBe('state.wallet.wrong-network');
    const missing = merkleFlowReducer(
      { phase: 'signing', claim: CLAIM },
      {
        type: 'MISSING_WALLET',
        claim: CLAIM,
        error: normalizeAirdropError(new AirdropEvmError('missing-wallet', 'missing')),
      },
    );
    expect(merkleFlowDataState(missing)).toBe('state.wallet.disconnected');
    expect(merkleFlowReducer(rejected, { type: 'RESET' })).toEqual({ phase: 'idle' });
  });

  it('ignores invalid transitions', () => {
    const idle: MerkleFlowState = { phase: 'idle' };
    expect(merkleFlowReducer(idle, { type: 'AUTHORIZED', claim: CLAIM })).toBe(idle);
    const signing: MerkleFlowState = { phase: 'signing', claim: CLAIM };
    expect(merkleFlowReducer(signing, { type: 'TX_SENT', txHash: '0xtx' })).toBe(signing);
    const confirming = merkleFlowReducer(signing, { type: 'TX_SENT', txHash: '0xtx' });
    expect(merkleFlowReducer(confirming, { type: 'TX_SENT', txHash: '0xtx2' })).toBe(confirming);
  });
});

describe('voucher flows', () => {
  it('moves VOUCHER_ALREADY_USED into the read-only used_pending_sync state', () => {
    const error = normalizeAirdropError(
      new AirdropClientError('VOUCHER_ALREADY_USED', 409, 'used'),
    );
    let state: VoucherFlowState = voucherFlowReducer(
      { phase: 'idle' },
      { type: 'START_SIGNING', claim: VOUCHER },
    );
    state = voucherFlowReducer(state, {
      type: 'FAILED',
      claim: VOUCHER,
      error,
    });
    expect(state).toMatchObject({
      phase: 'used_pending_sync',
      error: { code: 'VOUCHER_ALREADY_USED' },
    });
    expect(voucherFlowError(state)?.code).toBe('VOUCHER_ALREADY_USED');
    expect(voucherFlowDataState('unclaimed', state)).toBe('state.transaction.confirming');
    expect(voucherFlowDataState('claimed', state)).toBe('state.transaction.succeeded');
    expect(isAlertErrorCode('VOUCHER_ALREADY_USED')).toBe(false);
  });

  it('retains txHash for retryable voucher report failures and clears it on success', () => {
    let state: VoucherFlowState = { phase: 'submitting', claim: VOUCHER };
    state = voucherFlowReducer(state, { type: 'TX_SENT', txHash: '0xvtx' });
    expect(voucherFlowPendingTxHash(state)).toBe('0xvtx');
    state = voucherFlowReducer(state, {
      type: 'REPORT_RETRYABLE',
      error: normalizeAirdropError(new Error('temporary')),
    });
    expect(state).toMatchObject({ phase: 'report_retryable', claim: { txHash: '0xvtx' } });
    state = voucherFlowReducer(state, { type: 'SUCCEEDED' });
    expect(state).toMatchObject({ phase: 'succeeded', claim: { txHash: null } });
    expect(voucherFlowPendingTxHash(state)).toBeNull();
  });

  it('keeps each voucher flow isolated and resets all flows together', () => {
    const flows = voucherFlowsReducer(
      {},
      {
        type: 'DISPATCH',
        voucherId: 'a',
        event: { type: 'START_SIGNING', claim: { ...VOUCHER, voucherId: 'a' } },
      },
    );
    const both = voucherFlowsReducer(flows, {
      type: 'DISPATCH',
      voucherId: 'b',
      event: {
        type: 'FAILED',
        claim: { ...VOUCHER, voucherId: 'b' },
        error: normalizeAirdropError(new AirdropClientError('VOUCHER_ALREADY_USED', 409, 'used')),
      },
    });
    expect(both.a?.phase).toBe('signing');
    expect(both.b?.phase).toBe('used_pending_sync');
    expect(voucherFlowsReducer(both, { type: 'RESET' })).toEqual({});
  });
});

describe('data-state derivation', () => {
  it('maps error codes without forcing ALREADY_CLAIMED into error/alert', () => {
    expect(errorCodeDataState('ALREADY_CLAIMED')).toBe('state.transaction.succeeded');
    expect(isAlertErrorCode('ALREADY_CLAIMED')).toBe(false);
    expect(errorCodeDataState('VOUCHER_ALREADY_USED')).toBe('state.transaction.confirming');
    expect(errorCodeDataState('WALLET_REJECTED')).toBe('state.transaction.rejected');
    expect(errorCodeDataState('WRONG_NETWORK')).toBe('state.wallet.wrong-network');
    expect(errorCodeDataState('ACCOUNT_MISMATCH')).toBe('state.data.error');
    expect(errorCodeDataState('ACCOUNT_MISMATCH')).not.toBe('state.wallet.disconnected');
    expect(errorCodeDataState('CAMPAIGN_PAUSED')).toBe('state.protocol.paused');
    expect(errorCodeDataState('SNAPSHOT_NOT_ACTIVE')).toBe('state.protocol.undeployed');
  });

  it('does not mark claimable idle accounts as empty and treats claimed as succeeded', () => {
    const base = {
      configError: null,
      configLoading: false,
      config: { campaignStatus: 'active' as const },
      accountLoading: false,
      accountError: null,
      connectedAddress: ACCOUNT,
      merkleState: { phase: 'idle' } as MerkleFlowState,
    };
    expect(deriveAirdropRootState({ ...base, account: accountFixture(), accountError: null })).toBe(
      'state.page.result',
    );
    expect(
      deriveAirdropRootState({
        ...base,
        account: accountFixture({
          claimable: false,
          reasonCode: 'ALREADY_CLAIMED',
          claimed: { status: 'claimed', chainId: 11155111, txHash: '0xtx' },
        }),
        accountError: null,
      }),
    ).toBe('state.transaction.succeeded');
    expect(
      deriveAirdropRootState({
        ...base,
        account: accountFixture({
          eligible: false,
          claimable: false,
          reasonCode: 'ELIGIBILITY_NOT_FOUND',
          allocation: null,
        }),
        accountError: null,
      }),
    ).toBe('state.data.empty');
    expect(
      deriveAirdropRootState({
        ...base,
        account: null,
        accountError: {
          code: 'ALREADY_CLAIMED',
          message: 'claimed',
          lockedChainId: null,
          retryAfterSeconds: null,
        },
      }),
    ).toBe('state.transaction.succeeded');
    expect(
      deriveAirdropRootState({
        ...base,
        account: null,
        accountError: null,
        connectedAddress: null,
      }),
    ).toBe('state.wallet.disconnected');
    expect(deriveAirdropRootState({ ...base, account: null, configLoading: true })).toBe(
      'state.data.loading',
    );
    expect(
      deriveAirdropRootState({
        ...base,
        account: null,
        configError: {
          code: 'RPC_UNAVAILABLE',
          message: 'down',
          lockedChainId: null,
          retryAfterSeconds: null,
        },
      }),
    ).toBe('state.data.error');
    expect(
      deriveAirdropRootState({
        ...base,
        account: null,
        config: { campaignStatus: 'paused' as const },
      }),
    ).toBe('state.protocol.paused');
  });
});
