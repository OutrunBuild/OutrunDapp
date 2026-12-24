// Unified transaction center core (architecture.md §7 + §6.4).
// Event-driven 11-state machine: no timers, no auto-advance — every transition is caused by
// a wallet/chain event or an explicit user action (the state names below are the §7 verbatim
// set).
// Copy rule: error lines are single short sentences with no interpolated values;
// the confirm button never changes its label after click, it only disables (wiring rule,
// asserted at the component layer).
import type { RevertKind } from './kernel';
import type { ReceiptLogView } from './transfer-receipt';

/** Center-level error classes (UI copy maps them per locale; never English literals here). */
export type TxErrorKind =
  | 'simulation'
  | 'reverted'
  | 'replaced'
  | 'gas'
  /** Ran out of gas inside the transaction (limit too low), not a balance problem. */
  | 'out-of-gas'
  | 'wrong-network'
  | 'wallet-unsupported'
  | 'wallet-pending'
  /** Another write still holds the cross-tab session lock; retry shortly. */
  | 'session-busy'
  | 'network';

export const TX_STATES = [
  'Preparing…',
  'Preflighting…',
  'Awaiting authorization…',
  'Simulating Type-4 transaction…',
  'Awaiting transaction signature…',
  'Submitted',
  'Confirming…',
  'Confirmed',
  'Reverted',
  'Replaced',
  'Cancelled',
] as const;

export type TxState = (typeof TX_STATES)[number];

export type TxTerminal = 'Confirmed' | 'Reverted' | 'Replaced' | 'Cancelled';

export function isTxTerminal(state: TxState): state is TxTerminal {
  return (
    state === 'Confirmed' || state === 'Reverted' || state === 'Replaced' || state === 'Cancelled'
  );
}

/** Pre-signature review panel fields (§7 + §6.4 gas gate inputs). */
export type TxReview = {
  chainId: number;
  account: string;
  targetContract: string;
  functionName: string;
  inputs: string;
  minOutput: string;
  fee: string;
  gasPayer: string;
  authorizationChange: string;
  estimatedGas: string;
  nativeBalance: string;
};

const REVIEW_FIELDS: (keyof TxReview)[] = [
  'chainId',
  'account',
  'targetContract',
  'functionName',
  'inputs',
  'minOutput',
  'fee',
  'gasPayer',
  'authorizationChange',
  'estimatedGas',
  'nativeBalance',
];

/** The review panel gates signing: every field must be present before authorization. */
export function isReviewComplete(review: Partial<TxReview>): review is TxReview {
  return REVIEW_FIELDS.every((field) => {
    const value = review[field];
    return typeof value === 'string' ? value.length > 0 : value !== undefined;
  });
}

export type TxContext = {
  state: TxState;
  review: TxReview | null;
  /** Chain the write targets, off the spec's expectedChainId — the receipt/gas-quote chain
   *  without depending on the review object. */
  chainId: number | null;
  /** §6.4: insufficient native balance blocks authorization AND signature requests. */
  gasGate: 'ok' | 'insufficient';
  // state.transaction.rejected: a rejected signature returns to the form; the dialog keeps its own input state.
  // Non-null also means the write was broadcast: the cancelled display keys off it, so
  // user-rejected must keep it rather than clear it.
  txHash: string | null;
  /** The settled receipt's event logs, handed up by the write pipeline — the success
   *  dialog decodes its echo rows from these instead of re-fetching the receipt. Null on
   *  every path that never landed a receipt (pre-broadcast, 5792 without receipts and
   *  without a by-hash fallback hit). */
  receiptLogs: readonly ReceiptLogView[] | null;
  /** Source-chain receipt is not completion: the message stays pending to destination. */
  crossChain: { sourceHash: string; destinationConfirmed: boolean } | null;
  errorKind: TxErrorKind | RevertKind | null;
  /** The transaction/bundle was handed to the chain (signed or submitted). Failures before
   *  this point must read as "not sent", not as a chain rejection. */
  submitted: boolean;
};

export const INITIAL_TX_CONTEXT: TxContext = {
  state: 'Preparing…',
  review: null,
  chainId: null,
  gasGate: 'ok',
  txHash: null,
  receiptLogs: null,
  crossChain: null,
  errorKind: null,
  submitted: false,
};

export type TxEvent =
  | { type: 'begin'; review: TxReview | null; chainId: number }
  | { type: 'preflight-ok' }
  | { type: 'preflight-block-gas' }
  | { type: 'authorization-requested' }
  | { type: 'authorization-signed' }
  | { type: 'simulation-ok' }
  | { type: 'simulation-failed'; kind: RevertKind | TxErrorKind }
  | { type: 'tx-signed'; hash: string }
  | { type: 'receipt-pending' }
  | { type: 'calls-submitted'; batchId: string }
  | { type: 'source-confirmed'; hash: string }
  | { type: 'destination-confirmed' }
  | {
      type: 'receipt-success';
      hash: string | null;
      /** Settled receipt logs, when the pipeline holds them (echo rows decode these). */
      logs?: readonly ReceiptLogView[];
    }
  | { type: 'tx-reverted'; kind: RevertKind | TxErrorKind; hash?: string | null }
  | { type: 'tx-replaced'; hash: string }
  | { type: 'wallet-unsupported' }
  | { type: 'user-rejected' }
  | { type: 'scope-stale' };

/**
 * Total reducer: meaningless events leave the context unchanged. Refusal is Cancelled;
 * scope drift (nonce/quote/manifest change, §16) discards auth and simulation and
 * restarts at Preparing…; a cross-chain source receipt concludes the write (bridge done
 * = source confirmed) while the crossChain context stays for a destination event.
 */
export function reduceTx(context: TxContext, event: TxEvent): TxContext {
  switch (event.type) {
    case 'begin':
      return {
        ...INITIAL_TX_CONTEXT,
        review: event.review,
        chainId: event.chainId,
      };
    case 'preflight-ok':
      return context.state === 'Preparing…' ? { ...context, state: 'Preflighting…' } : context;
    case 'preflight-block-gas':
      if (
        context.state !== 'Preparing…' &&
        context.state !== 'Preflighting…' &&
        context.state !== 'Awaiting authorization…'
      )
        return context;
      return { ...context, gasGate: 'insufficient', errorKind: 'gas' };
    case 'authorization-requested':
      if (context.gasGate === 'insufficient') return context;
      return context.state === 'Preflighting…'
        ? { ...context, state: 'Awaiting authorization…' }
        : context;
    case 'authorization-signed':
      return context.state === 'Awaiting authorization…'
        ? { ...context, state: 'Simulating Type-4 transaction…' }
        : context;
    case 'simulation-ok':
      return context.state === 'Simulating Type-4 transaction…'
        ? { ...context, state: 'Awaiting transaction signature…' }
        : context;
    case 'simulation-failed':
      return context.state === 'Simulating Type-4 transaction…'
        ? { ...context, state: 'Reverted', errorKind: event.kind }
        : context;
    case 'tx-signed':
      if (context.gasGate === 'insufficient') return context;
      return context.state === 'Awaiting transaction signature…'
        ? { ...context, state: 'Submitted', txHash: event.hash, submitted: true }
        : context;
    case 'receipt-pending':
      return context.state === 'Submitted' ? { ...context, state: 'Confirming…' } : context;
    case 'calls-submitted':
      // EIP-5792 path: the wallet accepted the batch (bundle id assigned), the dapp-side
      // event chain carries no staged authorization/simulation states — jump straight to
      // the shared on-chain confirmation state. The gas gate is a pre-signature rule
      // (§6.4); this guard keeps a future miswired caller from advancing the machine past
      // it. The executor still gates before the wallet call — this is the consistency net.
      if (context.gasGate === 'insufficient') return context;
      return context.state === 'Preflighting…'
        ? { ...context, state: 'Confirming…', txHash: event.batchId, submitted: true }
        : context;
    case 'source-confirmed':
      if (context.state !== 'Confirming…' && context.state !== 'Submitted') return context;
      return {
        ...context,
        state: 'Confirming…',
        // The source leg's landed hash is the only hash that exists on chain (a wallet
        // speed-up settles a substitute); the receipt link must point at that one.
        txHash: event.hash,
        crossChain: { sourceHash: event.hash, destinationConfirmed: false },
      };
    case 'destination-confirmed': {
      if (!context.crossChain || context.crossChain.destinationConfirmed) return context;
      // A failed terminal state must absorb a stray destination event: its source write
      // reverted, so there is no LayerZero message to confirm. Do not use a blanket
      // `isTxTerminal` early return — Confirmed is terminal too, and there the event only
      // records the arrival flag without changing the source-chain lifecycle.
      if (
        context.state === 'Reverted' ||
        context.state === 'Replaced' ||
        context.state === 'Cancelled'
      ) {
        return context;
      }
      const crossChain = { ...context.crossChain, destinationConfirmed: true };
      return context.state === 'Confirmed'
        ? { ...context, crossChain }
        : { ...context, state: 'Confirmed', crossChain };
    }
    case 'receipt-success':
      // Bridge done = the source receipt (arrival is a separate later event — LayerZero's
      // official DVNs auto-deliver it, and watching for it is the transfer list's job via
      // lz-arrival.ts, so holding Confirming… here would spin forever). The crossChain
      // context stays intact so a future destination-confirmed can still land on it.
      return context.state === 'Confirming…' || context.state === 'Submitted'
        ? { ...context, state: 'Confirmed', txHash: event.hash, receiptLogs: event.logs ?? null }
        : context;
    case 'tx-reverted':
      // Only a dispatched hash is on chain: absent keeps the signed hash (direct/type-4
      // revert after broadcast), while an explicit null clears the 5792 bundle id a
      // pre-receipt state carried — that id is not a transaction hash. A non-null hash is
      // positive proof the write left the device; `submitted` must agree even if a caller
      // forgot the earlier tx-signed event.
      return isTxTerminal(context.state)
        ? context
        : {
            ...context,
            state: 'Reverted',
            errorKind: event.kind,
            txHash: event.hash === undefined ? context.txHash : event.hash,
            submitted: event.hash != null ? true : context.submitted,
          };
    case 'tx-replaced':
      // A replacement only exists for a broadcast nonce, so the write WAS submitted.
      return isTxTerminal(context.state)
        ? context
        : {
            ...context,
            state: 'Replaced',
            txHash: event.hash,
            errorKind: 'replaced',
            submitted: true,
          };
    case 'wallet-unsupported':
      // No executable path for this wallet: keep the form/panel open and surface the
      // capability line instead of pretending the user cancelled.
      return isTxTerminal(context.state)
        ? context
        : { ...context, errorKind: 'wallet-unsupported' };
    case 'user-rejected':
      return isTxTerminal(context.state)
        ? context
        : { ...context, state: 'Cancelled', errorKind: null };
    case 'scope-stale':
      return isTxTerminal(context.state)
        ? context
        : { ...INITIAL_TX_CONTEXT, review: context.review };
  }
}

/** Display projection onto the existing TxStatus strip (component untouched). */
export type TxDisplay =
  | 'idle'
  | 'signing'
  | 'confirming'
  | 'confirmed'
  | 'cancelled'
  | 'cancelled-after-send'
  | 'reverted';

export function txDisplayOf(state: TxState | null, txHash: string | null): TxDisplay {
  if (state === null) return 'idle';
  if (state === 'Confirmed') return 'confirmed';
  // Replaced means the wallet substituted a different transaction on the write's nonce, so
  // the intent never executed (a speed-up is `repriced` and settles through the replacement
  // receipt as Confirmed): map it to the failure tone rather than a stuck spinner.
  if (state === 'Reverted' || state === 'Replaced') return 'reverted';
  // A wallet "Cancel" after broadcast settles as a same-nonce self-send, so the write WAS
  // sent and its gas spent: `txHash` (written by tx-signed, kept by user-rejected) separates
  // that from a pre-broadcast refusal, where "nothing was sent" is true.
  if (state === 'Cancelled') return txHash != null ? 'cancelled-after-send' : 'cancelled';
  if (state === 'Submitted' || state === 'Confirming…') return 'confirming';
  return 'signing';
}
