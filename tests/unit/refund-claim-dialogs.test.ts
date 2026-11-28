// @vitest-environment jsdom
// RefundClaimDialogs voice contract (user ruling 2026-11-23): the confirmation keys its legs
// by kind label in body copy, the amount unit (the raise uAsset being paid back) carries the
// misregistration ticker on both the confirmation and the receipt, and the verse's memecoin
// symbol never appears — the claim pays the uAsset.
import { createElement } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';

import { RefundClaimDialogs, type RefundClaim } from '../../components/verse/refund-claim';
import { getCopy } from '../../components/global/copy';
import { INITIAL_TX_CONTEXT } from '../../lib/web3/tx-center';
import type { TxConfirmFlow } from '../../components/global/tx-confirm-dialog';

const copy = getCopy('en');

function claimFixture(): RefundClaim {
  const confirm = {
    open: true,
    preparing: false,
    pendingSpec: { expectedChainId: 421614 },
    running: false,
    invalid: false,
    gasFailed: false,
    gasEditing: false,
    gasQuote: {
      ready: true,
      settled: true,
      wallet: 'embedded',
      invalid: false,
      rowValue: '0.000003 ETH',
      rowUsd: '<$0.01',
    },
    request: async () => undefined,
    enterGas: () => undefined,
    leaveGas: () => undefined,
    execute: async () => undefined,
    reset: () => undefined,
  } as unknown as TxConfirmFlow;
  return {
    tx: {
      display: 'idle',
      context: INITIAL_TX_CONTEXT,
      active: false,
      reset: () => undefined,
    },
    confirm,
    batchLegs: [
      { kind: 'normal', amount: 10_000 },
      { kind: 'preorder', amount: 1_000 },
    ],
    receipt: null,
    successOpen: false,
    setSuccessOpen: () => undefined,
  } as unknown as RefundClaim;
}

afterEach(cleanup);

describe('RefundClaimDialogs ledger voice', () => {
  it('keys legs by kind label, sets the uAsset unit in the ticker, and never shows a memecoin symbol', () => {
    const view = render(
      createElement(RefundClaimDialogs, {
        locale: 'en',
        claim: claimFixture(),
        raiseAsset: 'UUSD',
      }),
    );

    const keys = Array.from(view.container.ownerDocument.querySelectorAll('.claim-confirm__key'));
    expect(keys.map((node) => node.textContent)).toEqual([
      copy.verse.standardFunds,
      copy.verse.preorderKind,
    ]);
    for (const key of keys) expect(key.className).not.toContain('ax-ticker');

    const units = Array.from(view.container.ownerDocument.querySelectorAll('.claim-confirm__unit'));
    expect(units.map((node) => node.textContent)).toEqual(['UUSD', 'UUSD']);
    for (const unit of units) expect(unit.className).toContain('ax-ticker');

    // The ledger never renders the verse's memecoin symbol (no symbol prop exists here).
    const ledger = view.container.ownerDocument.querySelector('.claim-confirm');
    expect(ledger?.textContent).toContain('10,000');
    expect(ledger?.querySelector('.claim-confirm__symbol')).toBeNull();
  });
});
