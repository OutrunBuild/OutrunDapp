// Transaction center contract tests (architecture.md §6.4/§7):
// - the eleven states are the §7 verbatim set and advance only on events (no timers)
// - the review panel gates signing; gas shortage blocks authorization AND signature
// - refusal cancels with no error tone (state.transaction.rejected)
// - a source-chain receipt is not completion; scope drift discards auth/simulation
import { describe, expect, it } from 'vitest';

import {
  INITIAL_TX_CONTEXT,
  isReviewComplete,
  reduceTx,
  txDisplayOf,
  TX_STATES,
  type TxContext,
  type TxEvent,
  type TxReview,
} from '../../../lib/web3/tx-center';

const REVIEW: TxReview = {
  chainId: 421614,
  account: '0x1111111111111111111111111111111111111111',
  targetContract: '0x2222222222222222222222222222222222222222',
  functionName: 'swap',
  inputs: 'in/out amounts',
  minOutput: 'min out',
  fee: 'fee',
  gasPayer: '0x1111111111111111111111111111111111111111',
  authorizationChange: 'new delegation',
  estimatedGas: 'estimate',
  nativeBalance: 'balance',
};

const run = (events: TxEvent[]): TxContext => events.reduce(reduceTx, INITIAL_TX_CONTEXT);

describe('transaction state set', () => {
  it('is the §7 verbatim eleven', () => {
    expect([...TX_STATES]).toEqual([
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
    ]);
  });
});

describe('reduceTx', () => {
  it('walks the single-chain happy path on events only', () => {
    const end = run([
      { type: 'begin', review: REVIEW, chainId: REVIEW.chainId },
      { type: 'preflight-ok' },
      { type: 'authorization-requested' },
      { type: 'authorization-signed' },
      { type: 'simulation-ok' },
      { type: 'tx-signed', hash: '0xabc' },
      { type: 'receipt-pending' },
      { type: 'receipt-success', hash: '0xabc' },
    ]);
    expect(end.state).toBe('Confirmed');
    expect(end.txHash).toBe('0xabc');
  });

  it('carries the settled receipt logs into the context for the echo rows', () => {
    const logs = [{ address: '0xaaa', data: '0x01', topics: ['0xt'] }] as never;
    const end = run([
      { type: 'begin', review: REVIEW, chainId: REVIEW.chainId },
      { type: 'preflight-ok' },
      { type: 'authorization-requested' },
      { type: 'authorization-signed' },
      { type: 'simulation-ok' },
      { type: 'tx-signed', hash: '0xabc' },
      { type: 'receipt-pending' },
      { type: 'receipt-success', hash: '0xabc', logs },
    ]);
    expect(end.receiptLogs).toBe(logs);
    // A receipt-success without logs (5792 fallback miss) clears them — never stale logs
    // from a previous flow.
    const bare = run([
      { type: 'begin', review: REVIEW, chainId: REVIEW.chainId },
      { type: 'preflight-ok' },
      { type: 'authorization-requested' },
      { type: 'authorization-signed' },
      { type: 'simulation-ok' },
      { type: 'tx-signed', hash: '0xabc' },
      { type: 'receipt-pending' },
      { type: 'receipt-success', hash: '0xabc' },
    ]);
    expect(bare.receiptLogs).toBeNull();
  });

  it('blocks authorization and signature while gas is insufficient (§6.4)', () => {
    const gated = run([
      { type: 'begin', review: REVIEW, chainId: REVIEW.chainId },
      { type: 'preflight-block-gas' },
      { type: 'authorization-requested' },
    ]);
    expect(gated.gasGate).toBe('insufficient');
    expect(gated.state).toBe('Preparing…');
    const signed = reduceTx(
      { ...gated, state: 'Awaiting transaction signature…' },
      { type: 'tx-signed', hash: '0xabc' },
    );
    expect(signed.state).toBe('Awaiting transaction signature…');
    expect(signed.txHash).toBeNull();
  });

  it('cancels on refusal with no error tone (state.transaction.rejected)', () => {
    const end = run([
      { type: 'begin', review: REVIEW, chainId: REVIEW.chainId },
      { type: 'preflight-ok' },
      { type: 'authorization-requested' },
      { type: 'user-rejected' },
    ]);
    expect(end.state).toBe('Cancelled');
    expect(end.errorKind).toBeNull();
    // Refusal before broadcast: no hash exists, so "nothing was sent" stays true.
    expect(end.txHash).toBeNull();
  });

  it('keeps the broadcast hash when a wallet cancel lands after send', () => {
    const end = run([
      { type: 'begin', review: REVIEW, chainId: REVIEW.chainId },
      { type: 'preflight-ok' },
      { type: 'authorization-requested' },
      { type: 'authorization-signed' },
      { type: 'simulation-ok' },
      { type: 'tx-signed', hash: '0xabc' },
      { type: 'receipt-pending' },
      { type: 'user-rejected' },
    ]);
    expect(end.state).toBe('Cancelled');
    // The display splits cancel-after-send on this hash; clearing it would silently bring
    // the "nothing was sent" line back on a broadcast write.
    expect(end.txHash).toBe('0xabc');
    expect(txDisplayOf(end.state, end.txHash)).toBe('cancelled-after-send');
  });

  it('concludes the bridge dialog at the source receipt (arrival is a separate later event)', () => {
    const done = run([
      { type: 'begin', review: REVIEW, chainId: REVIEW.chainId },
      { type: 'preflight-ok' },
      { type: 'authorization-requested' },
      { type: 'authorization-signed' },
      { type: 'simulation-ok' },
      { type: 'tx-signed', hash: '0xsrc' },
      { type: 'receipt-pending' },
      { type: 'source-confirmed', hash: '0xsrc' },
      { type: 'receipt-success', hash: '0xsrc' },
    ]);
    expect(done.state).toBe('Confirmed');
    expect(done.txHash).toBe('0xsrc');
    // The arrival leg stays recorded for a future destination event without re-opening
    // the dialog lifecycle
    expect(done.crossChain).toEqual({ sourceHash: '0xsrc', destinationConfirmed: false });
  });

  it('lands simulation failure in the error state and discards drifted scope', () => {
    const failed = run([
      { type: 'begin', review: REVIEW, chainId: REVIEW.chainId },
      { type: 'preflight-ok' },
      { type: 'authorization-requested' },
      { type: 'authorization-signed' },
      { type: 'simulation-failed', kind: 'batch-reverted' },
    ]);
    expect(failed.state).toBe('Reverted');
    expect(failed.errorKind).toBe('batch-reverted');
    const stale = reduceTx(
      run([
        { type: 'begin', review: REVIEW, chainId: REVIEW.chainId },
        { type: 'preflight-ok' },
        { type: 'authorization-requested' },
      ]),
      { type: 'scope-stale' },
    );
    expect(stale.state).toBe('Preparing…');
    expect(stale.review).toEqual(REVIEW);
  });

  it('ignores meaningless events and freezes terminal states', () => {
    expect(run([{ type: 'tx-signed', hash: '0xabc' }]).state).toBe('Preparing…');
    const done = run([
      { type: 'begin', review: REVIEW, chainId: REVIEW.chainId },
      { type: 'preflight-ok' },
      { type: 'authorization-requested' },
      { type: 'authorization-signed' },
      { type: 'simulation-ok' },
      { type: 'tx-signed', hash: '0xabc' },
      { type: 'receipt-pending' },
      { type: 'receipt-success', hash: '0xabc' },
    ]);
    expect(reduceTx(done, { type: 'user-rejected' }).state).toBe('Confirmed');
    expect(reduceTx(done, { type: 'scope-stale' }).state).toBe('Confirmed');
  });

  it('lands replacement with the replaced error kind and the substitute hash', () => {
    const replaced = run([
      { type: 'begin', review: REVIEW, chainId: REVIEW.chainId },
      { type: 'preflight-ok' },
      { type: 'authorization-requested' },
      { type: 'authorization-signed' },
      { type: 'simulation-ok' },
      { type: 'tx-signed', hash: '0xabc' },
      { type: 'receipt-pending' },
      { type: 'tx-replaced', hash: '0xsub' },
    ]);
    expect(replaced.state).toBe('Replaced');
    expect(replaced.errorKind).toBe('replaced');
    expect(replaced.txHash).toBe('0xsub');
  });

  it('clears a bundle id when the batch confirms without receipts (no explorer dead link)', () => {
    const end = run([
      { type: 'begin', review: REVIEW, chainId: REVIEW.chainId },
      { type: 'preflight-ok' },
      { type: 'calls-submitted', batchId: '0xbatch-1' },
      { type: 'receipt-success', hash: null },
    ]);
    expect(end.state).toBe('Confirmed');
    expect(end.txHash).toBeNull();
  });

  it('keeps the broadcast hash on an on-chain revert (failure links its receipt)', () => {
    const end = run([
      { type: 'begin', review: REVIEW, chainId: REVIEW.chainId },
      { type: 'preflight-ok' },
      { type: 'authorization-requested' },
      { type: 'authorization-signed' },
      { type: 'simulation-ok' },
      { type: 'tx-signed', hash: '0xabc' },
      { type: 'receipt-pending' },
      { type: 'tx-reverted', kind: 'unknown' },
    ]);
    expect(end.state).toBe('Reverted');
    expect(end.txHash).toBe('0xabc');
  });

  it('holds no hash when the revert happened before broadcast', () => {
    const end = run([
      { type: 'begin', review: REVIEW, chainId: REVIEW.chainId },
      { type: 'preflight-ok' },
      { type: 'tx-reverted', kind: 'unknown' },
    ]);
    expect(end.state).toBe('Reverted');
    expect(end.txHash).toBeNull();
  });

  it('links the batch receipt hash and never the bundle id on a 5792 revert', () => {
    const linked = run([
      { type: 'begin', review: REVIEW, chainId: REVIEW.chainId },
      { type: 'preflight-ok' },
      { type: 'calls-submitted', batchId: '0xbatch-1' },
      { type: 'tx-reverted', kind: 'batch-reverted', hash: '0xrev' },
    ]);
    expect(linked.txHash).toBe('0xrev');
    const noReceipt = run([
      { type: 'begin', review: REVIEW, chainId: REVIEW.chainId },
      { type: 'preflight-ok' },
      { type: 'calls-submitted', batchId: '0xbatch-1' },
      { type: 'tx-reverted', kind: 'batch-reverted', hash: null },
    ]);
    expect(noReceipt.txHash).toBeNull();
  });
});

describe('wallet capability failure', () => {
  it('keeps the form open and surfaces the capability error instead of cancelling', () => {
    const started = run([{ type: 'begin', review: REVIEW, chainId: REVIEW.chainId }]);
    const unsupported = reduceTx(started, { type: 'wallet-unsupported' });
    expect(unsupported.state).toBe(started.state);
    expect(unsupported.errorKind).toBe('wallet-unsupported');
  });

  it('is ignored once the flow is terminal', () => {
    const done = run([
      { type: 'begin', review: REVIEW, chainId: REVIEW.chainId },
      { type: 'preflight-ok' },
      { type: 'authorization-requested' },
      { type: 'authorization-signed' },
      { type: 'simulation-ok' },
      { type: 'tx-signed', hash: '0xabc' },
      { type: 'receipt-pending' },
      { type: 'receipt-success', hash: '0xabc' },
    ]);
    expect(reduceTx(done, { type: 'wallet-unsupported' }).state).toBe('Confirmed');
  });
});

describe('review gate', () => {
  it('requires every pre-signature field before authorization', () => {
    expect(isReviewComplete(REVIEW)).toBe(true);
    const rest = { ...REVIEW, fee: '' };
    expect(isReviewComplete(rest)).toBe(false);
  });
});

describe('txDisplayOf', () => {
  it('projects onto the existing status strip', () => {
    expect(txDisplayOf(null, null)).toBe('idle');
    expect(txDisplayOf('Preparing…', null)).toBe('signing');
    expect(txDisplayOf('Awaiting transaction signature…', null)).toBe('signing');
    expect(txDisplayOf('Submitted', null)).toBe('confirming');
    expect(txDisplayOf('Confirmed', null)).toBe('confirmed');
    expect(txDisplayOf('Cancelled', null)).toBe('cancelled');
    expect(txDisplayOf('Reverted', null)).toBe('reverted');
    expect(txDisplayOf('Replaced', null)).toBe('reverted');
  });

  it('separates a pre-broadcast refusal from a cancel that landed after send', () => {
    expect(txDisplayOf('Cancelled', null)).toBe('cancelled');
    expect(txDisplayOf('Cancelled', '0xabc')).toBe('cancelled-after-send');
  });
});

describe('reducer terminal and submission invariants', () => {
  const ALL_EVENTS: TxEvent[] = [
    { type: 'begin', review: REVIEW, chainId: REVIEW.chainId },
    { type: 'preflight-ok' },
    { type: 'preflight-block-gas' },
    { type: 'authorization-requested' },
    { type: 'authorization-signed' },
    { type: 'simulation-ok' },
    { type: 'simulation-failed', kind: 'unknown' },
    { type: 'tx-signed', hash: '0xabc' },
    { type: 'receipt-pending' },
    { type: 'calls-submitted', batchId: '0xbatch' },
    { type: 'source-confirmed', hash: '0xsrc' },
    { type: 'destination-confirmed' },
    { type: 'receipt-success', hash: '0xabc' },
    { type: 'tx-reverted', kind: 'unknown', hash: '0xrev' },
    { type: 'tx-replaced', hash: '0xsub' },
    { type: 'wallet-unsupported' },
    { type: 'user-rejected' },
    { type: 'scope-stale' },
  ];
  const CROSS_CHAIN = { sourceHash: '0xsrc', destinationConfirmed: false };

  it('keeps every failed terminal state stable across the event alphabet', () => {
    for (const state of ['Reverted', 'Replaced', 'Cancelled'] as const) {
      for (const event of ALL_EVENTS) {
        if (event.type === 'begin') continue; // a new flow intentionally resets the machine
        const context: TxContext = { ...INITIAL_TX_CONTEXT, state, crossChain: CROSS_CHAIN };
        expect(reduceTx(context, event)).toEqual(context);
      }
    }
  });

  it('keeps Confirmed terminal except for recording the destination arrival flag', () => {
    for (const event of ALL_EVENTS) {
      if (event.type === 'begin') continue;
      const context: TxContext = {
        ...INITIAL_TX_CONTEXT,
        state: 'Confirmed',
        crossChain: CROSS_CHAIN,
      };
      const next = reduceTx(context, event);
      if (event.type === 'destination-confirmed') {
        expect(next.state).toBe('Confirmed');
        expect(next.crossChain).toEqual({ ...CROSS_CHAIN, destinationConfirmed: true });
      } else {
        expect(next).toEqual(context);
      }
    }
  });

  it('records the arrival flag on Confirming without a separate terminal state', () => {
    const context: TxContext = {
      ...INITIAL_TX_CONTEXT,
      state: 'Confirming…',
      crossChain: CROSS_CHAIN,
    };
    expect(reduceTx(context, { type: 'destination-confirmed' })).toMatchObject({
      state: 'Confirmed',
      crossChain: { sourceHash: '0xsrc', destinationConfirmed: true },
    });
  });

  it('marks a reverted write submitted when its event carries an on-chain hash', () => {
    const context = run([
      { type: 'begin', review: REVIEW, chainId: REVIEW.chainId },
      { type: 'tx-reverted', kind: 'unknown', hash: '0xrev' },
    ]);
    expect(context.state).toBe('Reverted');
    expect(context.submitted).toBe(true);
    expect(context.txHash).toBe('0xrev');
  });

  it('does not advance a 5792 batch past the gas gate', () => {
    const context = run([
      { type: 'begin', review: REVIEW, chainId: REVIEW.chainId },
      { type: 'preflight-ok' },
      { type: 'preflight-block-gas' },
      { type: 'calls-submitted', batchId: '0xbatch' },
    ]);
    expect(context.state).toBe('Preflighting…');
    expect(context.submitted).toBe(false);
    expect(context.gasGate).toBe('insufficient');
  });
});
