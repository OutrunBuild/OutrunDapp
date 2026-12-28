import { AirdropClientError } from './client';
import { AirdropEvmError, type AirdropEvmErrorCode } from './evm';
import type { AirdropAccount, AirdropConfig, AirdropSolanaVoucher } from './types';

export interface AirdropUiError {
  code: string;
  message: string;
  lockedChainId: number | null;
  retryAfterSeconds: number | null;
}

const STABLE_CODE = /^[A-Z][A-Z0-9_]*$/;

function positiveSafeInt(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null;
}

function positiveRetryAfter(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null;
  const seconds = Math.ceil(value);
  return Number.isFinite(seconds) && seconds > 0 ? seconds : null;
}

function toUiError(
  code: string,
  message: string,
  details: { lockedChainId?: unknown; retryAfter?: unknown } = {},
): AirdropUiError {
  return {
    code,
    message,
    lockedChainId: positiveSafeInt(details.lockedChainId),
    retryAfterSeconds: positiveRetryAfter(details.retryAfter),
  };
}

function evmErrorCode(code: AirdropEvmErrorCode): string {
  switch (code) {
    case 'wrong-network':
      return 'WRONG_NETWORK';
    case 'user-rejected':
      return 'WALLET_REJECTED';
    case 'missing-wallet':
      return 'MISSING_WALLET';
    case 'tx-reverted':
      return 'TX_REVERTED';
    case 'tx-failed':
      return 'TX_FAILED';
    case 'verification-failed':
      return 'VERIFICATION_FAILED';
    case 'invalid-signature':
      return 'INVALID_SIGNATURE';
  }
}

function isWalletRejection(error: unknown): boolean {
  if (error === null || typeof error !== 'object') return false;
  const record = error as {
    code?: unknown;
    message?: unknown;
    data?: { code?: unknown };
  };
  if (record.code === 4001 || record.data?.code === 4001) return true;
  return (
    typeof record.message === 'string' &&
    /user rejected|user denied|rejected the request|request cancelled|request canceled/i.test(
      record.message,
    )
  );
}

function phantomErrorCode(error: unknown): string | null {
  if (!(error instanceof Error)) return null;
  switch (error.message) {
    case 'phantom-not-connected':
      return 'WALLET_REJECTED';
    case 'phantom-connect-unavailable':
    case 'phantom-sign-message-unavailable':
      return 'WALLET_UNSUPPORTED';
    case 'phantom-invalid-signature':
      return 'INVALID_SIGNATURE';
    default:
      return null;
  }
}

export function normalizeAirdropError(error: unknown): AirdropUiError {
  if (error instanceof AirdropEvmError) {
    return toUiError(evmErrorCode(error.code), error.message);
  }
  if (error instanceof AirdropClientError) {
    const code =
      typeof error.code === 'string' && STABLE_CODE.test(error.code) ? error.code : 'UNKNOWN_ERROR';
    const details = error.details ?? {};
    return toUiError(code, error.message, {
      lockedChainId: details.lockedChainId,
      retryAfter: details.retryAfter ?? details.retryAfterSeconds,
    });
  }
  if (isWalletRejection(error)) {
    return toUiError('WALLET_REJECTED', 'Wallet request was rejected');
  }
  const phantomCode = phantomErrorCode(error);
  if (phantomCode !== null) {
    return toUiError(
      phantomCode,
      error instanceof Error ? error.message : 'Phantom request failed',
    );
  }
  return toUiError('UNKNOWN_ERROR', error instanceof Error ? error.message : 'Unknown claim error');
}

export function errorCodeDataState(code: string): string {
  switch (code) {
    case 'ALREADY_CLAIMED':
      return 'state.transaction.succeeded';
    case 'VOUCHER_ALREADY_USED':
    case 'TX_PENDING':
      return 'state.transaction.confirming';
    case 'WALLET_REJECTED':
      return 'state.transaction.rejected';
    case 'WRONG_NETWORK':
      return 'state.wallet.wrong-network';
    case 'MISSING_WALLET':
      return 'state.wallet.disconnected';
    case 'CAMPAIGN_PAUSED':
    case 'VOUCHER_POOL_PAUSED':
    case 'LOCKED_CHAIN_DISABLED':
      return 'state.protocol.paused';
    case 'SNAPSHOT_NOT_ACTIVE':
      return 'state.protocol.undeployed';
    default:
      return 'state.data.error';
  }
}

export function isAlertErrorCode(code: string): boolean {
  return code !== 'ALREADY_CLAIMED' && code !== 'VOUCHER_ALREADY_USED';
}

export interface MerkleClaimRecord {
  account: string;
  chainId: number;
  txHash: string | null;
  distributor: string;
  credit: string;
  amountWei: string;
  campaignId: string;
}

export type MerkleFlowPhase =
  | 'idle'
  | 'signing'
  | 'submitting'
  | 'confirming'
  | 'reporting'
  | 'report_retryable'
  | 'succeeded'
  | 'rejected'
  | 'wrong_network'
  | 'missing_wallet'
  | 'failed';

export type MerkleFlowState =
  | { phase: 'idle' }
  | { phase: 'signing'; claim: MerkleClaimRecord }
  | { phase: 'submitting'; claim: MerkleClaimRecord }
  | { phase: 'confirming'; claim: MerkleClaimRecord }
  | { phase: 'reporting'; claim: MerkleClaimRecord }
  | { phase: 'report_retryable'; claim: MerkleClaimRecord; error: AirdropUiError }
  | { phase: 'succeeded'; claim: MerkleClaimRecord }
  | { phase: 'rejected'; claim: MerkleClaimRecord; error: AirdropUiError }
  | { phase: 'wrong_network'; claim: MerkleClaimRecord; error: AirdropUiError }
  | { phase: 'missing_wallet'; claim: MerkleClaimRecord; error: AirdropUiError }
  | { phase: 'failed'; claim: MerkleClaimRecord; error: AirdropUiError };

export type MerkleFlowEvent =
  | { type: 'START_SIGNING'; claim: MerkleClaimRecord }
  | { type: 'AUTHORIZED'; claim: MerkleClaimRecord }
  | { type: 'TX_SENT'; txHash: string }
  | { type: 'REPORTING' }
  | { type: 'REPORT_PENDING'; error: AirdropUiError }
  | { type: 'REPORT_RETRYABLE'; error: AirdropUiError }
  | { type: 'SUCCEEDED' }
  | { type: 'WALLET_REJECTED'; claim: MerkleClaimRecord; error: AirdropUiError }
  | { type: 'WRONG_NETWORK'; claim: MerkleClaimRecord; error: AirdropUiError }
  | { type: 'MISSING_WALLET'; claim: MerkleClaimRecord; error: AirdropUiError }
  | { type: 'FAILED'; claim: MerkleClaimRecord; error: AirdropUiError }
  | { type: 'RESET' };

function hasClaim(state: MerkleFlowState): state is Exclude<MerkleFlowState, { phase: 'idle' }> {
  return state.phase !== 'idle';
}

export function merkleFlowReducer(state: MerkleFlowState, event: MerkleFlowEvent): MerkleFlowState {
  switch (event.type) {
    case 'RESET':
      return { phase: 'idle' };
    case 'START_SIGNING':
      return { phase: 'signing', claim: { ...event.claim, txHash: null } };
    case 'AUTHORIZED':
      if (state.phase !== 'signing') return state;
      return { phase: 'submitting', claim: event.claim };
    case 'TX_SENT':
      if (state.phase !== 'submitting' && state.phase !== 'signing') return state;
      if (state.phase === 'signing') return state;
      return { phase: 'confirming', claim: { ...state.claim, txHash: event.txHash } };
    case 'REPORTING':
      if (!hasClaim(state)) return state;
      if (state.phase !== 'confirming' && state.phase !== 'report_retryable') return state;
      if (state.claim.txHash === null) return state;
      return { phase: 'reporting', claim: state.claim };
    case 'REPORT_PENDING':
      if (!hasClaim(state) || state.claim.txHash === null) return state;
      return { phase: 'report_retryable', claim: state.claim, error: event.error };
    case 'REPORT_RETRYABLE':
      if (!hasClaim(state) || state.claim.txHash === null) return state;
      return { phase: 'report_retryable', claim: state.claim, error: event.error };
    case 'SUCCEEDED':
      if (!hasClaim(state)) return state;
      return { phase: 'succeeded', claim: { ...state.claim, txHash: null } };
    case 'WALLET_REJECTED':
      if (!hasClaim(state)) return { phase: 'rejected', claim: event.claim, error: event.error };
      return { phase: 'rejected', claim: event.claim, error: event.error };
    case 'WRONG_NETWORK':
      return { phase: 'wrong_network', claim: event.claim, error: event.error };
    case 'MISSING_WALLET':
      return { phase: 'missing_wallet', claim: event.claim, error: event.error };
    case 'FAILED': {
      if (event.error.code === 'ALREADY_CLAIMED') {
        return { phase: 'succeeded', claim: { ...event.claim, txHash: null } };
      }
      if (event.claim.txHash !== null && event.error.code !== 'TX_REVERTED') {
        return { phase: 'report_retryable', claim: event.claim, error: event.error };
      }
      return { phase: 'failed', claim: event.claim, error: event.error };
    }
  }
}

export function merkleFlowDataState(state: MerkleFlowState): string | undefined {
  switch (state.phase) {
    case 'idle':
      return undefined;
    case 'signing':
      return 'state.transaction.signing';
    case 'submitting':
      return 'state.transaction.submitting';
    case 'confirming':
      return 'state.transaction.confirming';
    case 'reporting':
      return 'state.transaction.confirming';
    case 'report_retryable':
      return 'state.transaction.confirming';
    case 'succeeded':
      return 'state.transaction.succeeded';
    case 'rejected':
      return 'state.transaction.rejected';
    case 'wrong_network':
      return 'state.wallet.wrong-network';
    case 'missing_wallet':
      return 'state.wallet.disconnected';
    case 'failed':
      return 'state.transaction.failed';
  }
}

export function merkleFlowError(state: MerkleFlowState): AirdropUiError | null {
  if ('error' in state) return state.error;
  return null;
}

export function merkleFlowPendingTxHash(state: MerkleFlowState): string | null {
  switch (state.phase) {
    case 'confirming':
    case 'reporting':
    case 'report_retryable':
      return state.claim.txHash;
    default:
      return null;
  }
}

export interface VoucherClaimRecord {
  voucherId: string;
  account: string;
  chainId: number;
  txHash: string | null;
  distributor: string | null;
  credit: string | null;
  poolId: string;
  amountWei: string;
}

export type VoucherFlowPhase =
  | 'idle'
  | 'signing'
  | 'submitting'
  | 'confirming'
  | 'reporting'
  | 'report_retryable'
  | 'used_pending_sync'
  | 'succeeded'
  | 'rejected'
  | 'wrong_network'
  | 'missing_wallet'
  | 'failed';

export type VoucherFlowState =
  | { phase: 'idle' }
  | { phase: 'signing'; claim: VoucherClaimRecord }
  | { phase: 'submitting'; claim: VoucherClaimRecord }
  | { phase: 'confirming'; claim: VoucherClaimRecord }
  | { phase: 'reporting'; claim: VoucherClaimRecord }
  | { phase: 'report_retryable'; claim: VoucherClaimRecord; error: AirdropUiError }
  | { phase: 'used_pending_sync'; claim: VoucherClaimRecord; error: AirdropUiError }
  | { phase: 'succeeded'; claim: VoucherClaimRecord }
  | { phase: 'rejected'; claim: VoucherClaimRecord; error: AirdropUiError }
  | { phase: 'wrong_network'; claim: VoucherClaimRecord; error: AirdropUiError }
  | { phase: 'missing_wallet'; claim: VoucherClaimRecord; error: AirdropUiError }
  | { phase: 'failed'; claim: VoucherClaimRecord; error: AirdropUiError };

export type VoucherFlowEvent =
  | { type: 'START_SIGNING'; claim: VoucherClaimRecord }
  | { type: 'AUTHORIZED'; claim: VoucherClaimRecord }
  | { type: 'TX_SENT'; txHash: string }
  | { type: 'REPORTING' }
  | { type: 'REPORT_PENDING'; error: AirdropUiError }
  | { type: 'REPORT_RETRYABLE'; error: AirdropUiError }
  | { type: 'USED_PENDING_SYNC'; error: AirdropUiError }
  | { type: 'SUCCEEDED' }
  | { type: 'WALLET_REJECTED'; claim: VoucherClaimRecord; error: AirdropUiError }
  | { type: 'WRONG_NETWORK'; claim: VoucherClaimRecord; error: AirdropUiError }
  | { type: 'MISSING_WALLET'; claim: VoucherClaimRecord; error: AirdropUiError }
  | { type: 'FAILED'; claim: VoucherClaimRecord; error: AirdropUiError }
  | { type: 'RESET' };

function hasVoucherClaim(
  state: VoucherFlowState,
): state is Exclude<VoucherFlowState, { phase: 'idle' }> {
  return state.phase !== 'idle';
}

export function voucherFlowReducer(
  state: VoucherFlowState,
  event: VoucherFlowEvent,
): VoucherFlowState {
  switch (event.type) {
    case 'RESET':
      return { phase: 'idle' };
    case 'START_SIGNING':
      return { phase: 'signing', claim: { ...event.claim, txHash: null } };
    case 'AUTHORIZED':
      if (state.phase !== 'signing') return state;
      return { phase: 'submitting', claim: event.claim };
    case 'TX_SENT':
      if (state.phase !== 'submitting') return state;
      return { phase: 'confirming', claim: { ...state.claim, txHash: event.txHash } };
    case 'REPORTING':
      if (!hasVoucherClaim(state)) return state;
      if (state.phase !== 'confirming' && state.phase !== 'report_retryable') return state;
      if (state.claim.txHash === null) return state;
      return { phase: 'reporting', claim: state.claim };
    case 'REPORT_PENDING':
      if (!hasVoucherClaim(state) || state.claim.txHash === null) return state;
      return { phase: 'report_retryable', claim: state.claim, error: event.error };
    case 'REPORT_RETRYABLE':
      if (!hasVoucherClaim(state) || state.claim.txHash === null) return state;
      return { phase: 'report_retryable', claim: state.claim, error: event.error };
    case 'USED_PENDING_SYNC': {
      const claim = hasVoucherClaim(state)
        ? state.claim
        : {
            voucherId: '',
            account: '',
            chainId: 0,
            txHash: null,
            distributor: null,
            credit: null,
            poolId: '1',
            amountWei: '',
          };
      return { phase: 'used_pending_sync', claim, error: event.error };
    }
    case 'SUCCEEDED':
      if (!hasVoucherClaim(state)) return state;
      return { phase: 'succeeded', claim: { ...state.claim, txHash: null } };
    case 'WALLET_REJECTED':
      return { phase: 'rejected', claim: event.claim, error: event.error };
    case 'WRONG_NETWORK':
      return { phase: 'wrong_network', claim: event.claim, error: event.error };
    case 'MISSING_WALLET':
      return { phase: 'missing_wallet', claim: event.claim, error: event.error };
    case 'FAILED': {
      if (event.error.code === 'VOUCHER_ALREADY_USED') {
        return { phase: 'used_pending_sync', claim: event.claim, error: event.error };
      }
      if (event.error.code === 'ALREADY_CLAIMED') {
        return { phase: 'succeeded', claim: { ...event.claim, txHash: null } };
      }
      if (event.claim.txHash !== null && event.error.code !== 'TX_REVERTED') {
        return { phase: 'report_retryable', claim: event.claim, error: event.error };
      }
      return { phase: 'failed', claim: event.claim, error: event.error };
    }
  }
}

export function voucherFlowDataState(
  voucherStatus: AirdropSolanaVoucher['status'],
  state: VoucherFlowState,
): string | undefined {
  if (voucherStatus === 'claimed') return 'state.transaction.succeeded';
  switch (state.phase) {
    case 'idle':
      return undefined;
    case 'signing':
      return 'state.transaction.signing';
    case 'submitting':
      return 'state.transaction.submitting';
    case 'confirming':
      return 'state.transaction.confirming';
    case 'reporting':
      return 'state.transaction.confirming';
    case 'report_retryable':
      return 'state.transaction.confirming';
    case 'used_pending_sync':
      return 'state.transaction.confirming';
    case 'succeeded':
      return 'state.transaction.succeeded';
    case 'rejected':
      return 'state.transaction.rejected';
    case 'wrong_network':
      return 'state.wallet.wrong-network';
    case 'missing_wallet':
      return 'state.wallet.disconnected';
    case 'failed':
      return 'state.transaction.failed';
  }
}

export function voucherFlowError(state: VoucherFlowState): AirdropUiError | null {
  if ('error' in state) return state.error;
  return null;
}

export function voucherFlowPendingTxHash(state: VoucherFlowState): string | null {
  switch (state.phase) {
    case 'confirming':
    case 'reporting':
    case 'report_retryable':
      return state.claim.txHash;
    default:
      return null;
  }
}

export type VoucherFlowsState = Record<string, VoucherFlowState>;

export type VoucherFlowsEvent =
  | { type: 'RESET' }
  | { type: 'DISPATCH'; voucherId: string; event: VoucherFlowEvent }
  | { type: 'SET'; voucherId: string; state: VoucherFlowState };

export function voucherFlowsReducer(
  state: VoucherFlowsState,
  action: VoucherFlowsEvent,
): VoucherFlowsState {
  if (action.type === 'RESET') return {};
  if (action.type === 'SET') {
    return { ...state, [action.voucherId]: action.state };
  }
  const current = state[action.voucherId] ?? { phase: 'idle' };
  const next = voucherFlowReducer(current, action.event);
  return { ...state, [action.voucherId]: next };
}

export interface AirdropRootStateInput {
  configError: AirdropUiError | null;
  configLoading: boolean;
  config: Pick<AirdropConfig, 'campaignStatus'> | null;
  accountLoading: boolean;
  account: AirdropAccount | null;
  accountError: AirdropUiError | null;
  connectedAddress: string | null;
  merkleState: MerkleFlowState;
}

function reasonDataState(reasonCode: AirdropAccount['reasonCode']): string {
  switch (reasonCode) {
    case 'CAMPAIGN_PAUSED':
    case 'LOCKED_CHAIN_DISABLED':
      return 'state.protocol.paused';
    case 'SNAPSHOT_NOT_ACTIVE':
      return 'state.protocol.undeployed';
    case 'ALREADY_CLAIMED':
      return 'state.transaction.succeeded';
    case 'CAMPAIGN_NOT_STARTED':
    case 'CAMPAIGN_ENDED':
    case 'NO_ACTIVE_CHAIN':
    case 'SIGNER_UNAVAILABLE':
    case 'CONFIG_MISMATCH':
    case 'RPC_UNAVAILABLE':
    case 'ELIGIBILITY_NOT_FOUND':
      return 'state.data.error';
    default:
      return 'state.data.error';
  }
}

export function deriveAirdropRootState(input: AirdropRootStateInput): string {
  if (input.configError !== null) return 'state.data.error';
  if (input.configLoading) return 'state.data.loading';
  if (input.config?.campaignStatus === 'paused') return 'state.protocol.paused';
  if (input.config?.campaignStatus === 'unavailable') return 'state.data.error';
  if (input.accountError !== null) return errorCodeDataState(input.accountError.code);
  if (input.accountLoading) return 'state.data.loading';
  const account = input.account;
  if (account === null) {
    return input.connectedAddress === null ? 'state.wallet.disconnected' : 'state.data.empty';
  }
  if (account.claimed.status === 'claimed') return 'state.transaction.succeeded';
  const flowState = merkleFlowDataState(input.merkleState);
  if (flowState !== undefined) return flowState;
  if (!account.eligible) return 'state.data.empty';
  if (account.claimable) return 'state.page.result';
  return reasonDataState(account.reasonCode);
}
