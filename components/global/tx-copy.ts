// Locale mapping for transaction-center error kinds (copy §wallet.errors).
// lib/web3 only carries kind codes; every user-facing line resolves here per locale:
// single short sentences with no interpolated values.
import type { Locale } from '@/lib/data/site-data';
import type { RevertKind } from '@/lib/web3/kernel';
import type { TxErrorKind } from '@/lib/web3/tx-center';

import { getCopy } from './copy';

/** Kinds whose own line already names the recovery; every other classified quote failure
 *  is a measured revert (the estimate executed and reverted), which is the only case where
 *  the UI may say the transaction would fail. */
const QUOTE_DIRECT_KINDS = new Set<TxErrorKind | RevertKind>([
  'gas',
  'network',
  'wrong-network',
  'wallet-pending',
  'wallet-unsupported',
]);

export function gasQuoteFailureText(
  locale: Locale,
  kind: TxErrorKind | RevertKind | null,
): string {
  const copy = getCopy(locale).verse;
  if (kind == null || kind === 'unknown') return copy.gasQuoteFailed;
  return QUOTE_DIRECT_KINDS.has(kind) ? txErrorText(locale, kind) : copy.gasQuoteRevert;
}

export function txErrorText(locale: Locale, kind: TxErrorKind | RevertKind): string {
  const wallet = getCopy(locale).wallet;
  const errors = wallet.errors;
  switch (kind) {
    case 'simulation':
      return errors.simulation;
    case 'reverted':
      return errors.reverted;
    case 'replaced':
      return errors.replaced;
    case 'gas':
      return errors.gas;
    case 'out-of-gas':
      return errors.outOfGas;
    case 'wrong-network':
      return wallet.account.wrongNetworkBody;
    case 'wallet-unsupported':
      return wallet.account.callsUnsupported;
    case 'batch-reverted':
      return errors.batch;
    case 'kernel-error':
      return errors.kernel;
    case 'error-string':
      return errors.reason;
    case 'panic':
      return errors.panic;
    case 'claim-too-soon':
      return getCopy(locale).faucet.claimedHint;
    case 'psm-cap-exceeded':
      return errors.psmCapExceeded;
    case 'token-transfer-failed':
      return errors.tokenTransferFailed;
    case 'psm-dust':
      return errors.psmDust;
    case 'reserve-leg-unavailable':
      return errors.reserveLegUnavailable;
    case 'wallet-pending':
      return errors.walletPending;
    case 'session-busy':
      return errors.sessionBusy;
    case 'network':
      return errors.network;
    case 'unknown':
      return errors.unknown;
  }
}
