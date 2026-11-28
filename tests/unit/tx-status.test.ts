// @vitest-environment jsdom
import { createElement } from 'react';
import { describe, expect, it } from 'vitest';
import { renderToString } from 'react-dom/server';

import { getCopy } from '../../components/global/copy';
import { TxStatus, type TxState } from '../../components/global/tx-status';
import {
  INITIAL_TX_CONTEXT,
  reduceTx,
  txDisplayOf,
  type TxContext,
  type TxEvent,
} from '../../lib/web3/tx-center';

const HASH = '0x1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef';

const run = (events: TxEvent[]): TxContext => events.reduce(reduceTx, INITIAL_TX_CONTEXT);

/** Render exactly what the progress dialog renders, from the real machine state. */
function renderContext(context: TxContext): string {
  return renderToString(
    createElement(TxStatus, {
      locale: 'en',
      state: txDisplayOf(context.state, context.txHash),
      txHash: context.txHash,
      txChainId: context.chainId,
      errorKind: context.errorKind,
      submitted: context.submitted,
    }),
  );
}

function render(
  state: TxState,
  props: { errorKind?: 'gas' | 'replaced' | 'claim-too-soon' | null; txHash?: string | null } = {},
): string {
  return renderToString(createElement(TxStatus, { locale: 'en', state, ...props }));
}

describe('TxStatus terminal rendering', () => {
  it('confirmed shows all steps done with no spinner (never spins on settled state)', () => {
    const html = render('confirmed');
    expect(html).not.toContain('tx-status__spinner');
    expect(html.match(/data-state="done"/g)).toHaveLength(3);
  });

  it('confirming still spins only on the in-progress step', () => {
    const html = render('confirming');
    expect(html.match(/tx-status__spinner/g)).toHaveLength(1);
    expect(html).toContain('data-state="active"');
    expect(html).toContain('data-state="pending"');
  });

  it('tells a broadcast cancel apart from a declined request', () => {
    const copy = getCopy('en').verse;
    const sent = render('cancelled-after-send');
    expect(sent).toContain(copy.txCancelledAfterSendNote);
    expect(sent).not.toContain(copy.txCancelledNote);
    // Style hook + a11y role must stay on the cancelled branch, not the failure one.
    expect(sent).toContain('data-outcome="cancelled"');
    expect(sent).toContain('role="status"');

    const declined = render('cancelled');
    expect(declined).toContain(copy.txCancelledNote);
    expect(declined).not.toContain(copy.txCancelledAfterSendNote);
  });

  it('names the concrete failure reason instead of a generic chain-rejected line', () => {
    const copy = getCopy('en');
    // A pre-broadcast gas block never reaches 'reverted': the kind is the failure signal.
    const html = render('signing', { errorKind: 'gas' });
    expect(html).toContain(copy.verse.txNotSent);
    expect(html).toContain(copy.wallet.errors.gas);
    expect(html).not.toContain(copy.verse.txRevertedNote);
    expect(html).toContain('role="alert"');
  });

  it('falls back to the generic lines when no kind is available', () => {
    expect(render('reverted', { txHash: null })).toContain(getCopy('en').verse.txNotSentNote);
    expect(render('reverted', { txHash: '0xabc' })).toContain(getCopy('en').verse.txRevertedNote);
  });

  it('titles a replaced write as replaced, with the replaced copy', () => {
    const copy = getCopy('en');
    const html = render('reverted', { errorKind: 'replaced' });
    expect(html).toContain(copy.verse.txReplaced);
    expect(html).toContain(copy.wallet.errors.replaced);
  });
});

describe('TxStatus × tx machine (broadcast vs local failure)', () => {
  const begin: TxEvent[] = [
    { type: 'begin', review: null, chainId: 11155111 },
    { type: 'preflight-ok' },
    { type: 'authorization-requested' },
    { type: 'authorization-signed' },
    { type: 'simulation-ok' },
    { type: 'tx-signed', hash: HASH },
    { type: 'receipt-pending' },
  ];

  it('links the receipt when a broadcast write reverted on chain', () => {
    const context = run([...begin, { type: 'tx-reverted', kind: 'reverted' }]);
    const html = renderContext(context);
    expect(html).toContain(getCopy('en').verse.txReverted);
    expect(html).toContain('class="tx-hash"');
    expect(html).toContain('0x1234');
    expect(html).toContain('/tx/');
  });

  it('says not sent and links nothing when the write never reached the chain', () => {
    const context = run([
      { type: 'begin', review: null, chainId: 11155111 },
      { type: 'preflight-ok' },
      { type: 'authorization-requested' },
      { type: 'authorization-signed' },
      { type: 'simulation-failed', kind: 'batch-reverted' },
    ]);
    const html = renderContext(context);
    expect(html).toContain(getCopy('en').verse.txNotSent);
    expect(html).not.toContain('tx-hash');
  });

  it('links the substitute hash and still marks the write submitted on replacement', () => {
    const context = run([...begin, { type: 'tx-replaced', hash: HASH }]);
    expect(context.submitted).toBe(true);
    const html = renderContext(context);
    expect(html).toContain(getCopy('en').verse.txReplaced);
    expect(html).toContain('class="tx-hash"');
  });

  it('links the reverted receipt of an EIP-5792 batch and drops an unknown bundle id', () => {
    const landed = run([
      { type: 'begin', review: null, chainId: 11155111 },
      { type: 'preflight-ok' },
      { type: 'calls-submitted', batchId: '0xbatch-1' },
      { type: 'tx-reverted', kind: 'batch-reverted', hash: HASH },
    ]);
    expect(renderContext(landed)).toContain('class="tx-hash"');
    const unreported = run([
      { type: 'begin', review: null, chainId: 11155111 },
      { type: 'preflight-ok' },
      { type: 'calls-submitted', batchId: '0xbatch-1' },
      { type: 'tx-reverted', kind: 'batch-reverted', hash: null },
    ]);
    expect(renderContext(unreported)).not.toContain('tx-hash');
    expect(renderContext(unreported)).not.toContain('0xbatch');
  });
});
