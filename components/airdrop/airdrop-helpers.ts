import { AirdropEvmError } from '@/lib/airdrop/evm'
import { isEvmAddress as isEvmAddressValue } from '@/lib/web3/evm-address'
import { isAirdropErrorCode, type AirdropErrorCode, type AirdropStatus } from '@/lib/airdrop/error-codes'
import {
  normalizeAirdropError, type AirdropUiError, type MerkleFlowState, type VoucherFlowState,
} from '@/lib/airdrop/ui-state'

import { getCopy } from '../global/copy'

export type AirdropCopy = ReturnType<typeof getCopy>['airdrop']

export type BindPhase =
  | 'idle'
  | 'signing'
  | 'submitting'
  | 'succeeded'
  | 'rejected'
  | 'wrong_network'
  | 'missing_wallet'
  | 'failed'

export const IDLE_MERKLE_STATE: MerkleFlowState = { phase: 'idle' }
export const IDLE_VOUCHER_STATE: VoucherFlowState = { phase: 'idle' }
export const VOUCHER_POLL_DELAYS = [2_000, 4_000, 8_000, 16_000, 30_000] as const

export function statusLabel(copy: AirdropCopy, status: AirdropStatus): string {
  switch (status) {
    case 'active':
      return copy.statusActive
    case 'paused':
      return copy.statusPaused
    case 'not_started':
      return copy.statusNotStarted
    case 'ended':
      return copy.statusEnded
    default:
      return copy.statusUnavailable
  }
}

export type ErrorCopyKey = keyof AirdropCopy

export const REQUIRED_ERROR_COPY: Record<AirdropErrorCode, ErrorCopyKey> = {
  INVALID_REQUEST: 'invalidRequest',
  INVALID_SIGNATURE: 'invalidSignature',
  INTENT_EXPIRED: 'retry',
  INTENT_REPLAY: 'retry',
  ELIGIBILITY_NOT_FOUND: 'notEligible',
  CHAIN_NOT_SUPPORTED: 'chainNotSupported',
  CHAIN_LOCK_CONFLICT: 'lockedChainNote',
  SNAPSHOT_NOT_ACTIVE: 'statusUnavailableNote',
  CAMPAIGN_NOT_ACTIVE: 'campaignNotActive',
  CAMPAIGN_PAUSED: 'statusPausedNote',
  CAMPAIGN_NOT_STARTED: 'statusNotStartedNote',
  CAMPAIGN_ENDED: 'statusEndedNote',
  LOCKED_CHAIN_DISABLED: 'statusUnavailableNote',
  NO_ACTIVE_CHAIN: 'statusUnavailableNote',
  ALREADY_CLAIMED: 'alreadyClaimed',
  SOLANA_BINDING_CONFLICT: 'solanaBindingConflict',
  SOLANA_BINDING_NOT_FOUND: 'solanaBindingNotFound',
  VOUCHER_NOT_FOUND: 'voucherNotFound',
  VOUCHER_ALREADY_USED: 'voucherClaimed',
  VOUCHER_POOL_PAUSED: 'statusPausedNote',
  TX_PENDING: 'pendingBody',
  TX_VERIFICATION_FAILED: 'txVerificationFailed',
  SIGNER_UNAVAILABLE: 'statusUnavailableNote',
  RPC_UNAVAILABLE: 'statusUnavailableNote',
  CONFIG_MISMATCH: 'statusUnavailableNote',
  RATE_LIMITED: 'retry',
  UNAUTHORIZED: 'unauthorized',
  NOT_FOUND: 'notFound',
}

export const UI_ERROR_COPY: Record<string, ErrorCopyKey> = {
  WALLET_REJECTED: 'rejected',
  TX_REVERTED: 'txReverted',
  WRONG_NETWORK: 'wrongNetworkNote',
  ACCOUNT_MISMATCH: 'readOnlyMismatch',
  MISSING_WALLET: 'connectEvmFirst',
  WALLET_UNSUPPORTED: 'walletUnsupported',
  TX_FAILED: 'txFailed',
  VERIFICATION_FAILED: 'txVerificationFailed',
  UNKNOWN_ERROR: 'serviceError',
}

export function errorDetail(copy: AirdropCopy, code: string): string {
  if (isAirdropErrorCode(code)) return copy[REQUIRED_ERROR_COPY[code]]
  const key = UI_ERROR_COPY[code]
  return key === undefined ? copy.serviceError : copy[key]
}

export function flowErrorPhase(error: AirdropUiError): BindPhase {
  if (error.code === 'WALLET_REJECTED') return 'rejected'
  if (error.code === 'WRONG_NETWORK') return 'wrong_network'
  if (error.code === 'MISSING_WALLET') return 'missing_wallet'
  return 'failed'
}

export function bindDataState(phase: BindPhase): string | undefined {
  switch (phase) {
    case 'idle':
      return undefined
    case 'signing':
      return 'state.transaction.signing'
    case 'submitting':
      return 'state.transaction.submitting'
    case 'succeeded':
      return 'state.transaction.succeeded'
    case 'rejected':
      return 'state.transaction.rejected'
    case 'wrong_network':
      return 'state.wallet.wrong-network'
    case 'missing_wallet':
      return 'state.wallet.disconnected'
    case 'failed':
      return 'state.transaction.failed'
  }
}

type FlowPhase = MerkleFlowState['phase'] | VoucherFlowState['phase']

const PHASE_COPY_KEY: Partial<Record<FlowPhase, keyof AirdropCopy>> = {
  signing: 'signing',
  submitting: 'submitting',
  confirming: 'confirming',
  reporting: 'confirming',
  report_retryable: 'confirming',
  used_pending_sync: 'voucherClaimed',
  succeeded: 'succeeded',
  rejected: 'rejected',
  failed: 'failed',
}

const MERKLE_BUTTON_PHASES: ReadonlySet<MerkleFlowState['phase']> = new Set([
  'signing',
  'submitting',
  'confirming',
  'reporting',
  'report_retryable',
  'succeeded',
])

function phaseCopy(copy: AirdropCopy, phase: FlowPhase): string | null {
  const key = PHASE_COPY_KEY[phase]
  return key === undefined ? null : copy[key]
}

export function merkleButtonLabel(copy: AirdropCopy, phase: MerkleFlowState['phase']): string {
  if (!MERKLE_BUTTON_PHASES.has(phase)) return copy.claimMerkle
  return phaseCopy(copy, phase) ?? copy.claimMerkle
}

export function merklePhaseText(copy: AirdropCopy, phase: MerkleFlowState['phase']): string | null {
  return phaseCopy(copy, phase)
}

export function voucherPhaseText(copy: AirdropCopy, phase: VoucherFlowState['phase']): string | null {
  return phaseCopy(copy, phase)
}

export function isEvmAddress(value: string): boolean {
  return isEvmAddressValue(value)
}

export function createUiError(code: string, message: string): AirdropUiError {
  return { code, message, lockedChainId: null, retryAfterSeconds: null }
}

export function missingWalletError(message = 'Wallet is not connected'): AirdropUiError {
  return normalizeAirdropError(new AirdropEvmError('missing-wallet', message))
}
