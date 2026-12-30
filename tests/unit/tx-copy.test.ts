// Transaction error copy contract tests: every center/revert kind resolves in
// both locales to a single short line with no interpolated values.
import { describe, expect, it } from 'vitest';

import type { RevertKind } from '../../lib/web3/kernel';
import type { TxErrorKind } from '../../lib/web3/tx-center';
import { getCopy } from '../../components/global/copy';
import { gasQuoteFailureText, txErrorText } from '../../components/global/tx-copy';

// Exhaustive by construction: annotating with the full union makes tsc reject any kind that
// is added to the unions without a line here (tx-copy.ts's switch is exhaustive the same way).
const KINDS_RECORD: Record<TxErrorKind | RevertKind, true> = {
  simulation: true,
  reverted: true,
  replaced: true,
  gas: true,
  'out-of-gas': true,
  'wrong-network': true,
  'wallet-unsupported': true,
  'wallet-pending': true,
  'session-busy': true,
  network: true,
  'batch-reverted': true,
  'kernel-error': true,
  'error-string': true,
  panic: true,
  'claim-too-soon': true,
  'psm-cap-exceeded': true,
  'token-transfer-failed': true,
  'psm-dust': true,
  'reserve-leg-unavailable': true,
  unknown: true,
};
const KINDS = Object.keys(KINDS_RECORD) as (TxErrorKind | RevertKind)[];

// Durations are mechanism facts (the 24h faucet cooldown), not interpolated values.
const KINDS_WITH_DURATION = new Set(['claim-too-soon']);

// Every kind's dedicated copy entry, written out independently of tx-copy.ts's switch.
function expectedTxErrorText(locale: 'en' | 'zh'): Record<TxErrorKind | RevertKind, string> {
  const copy = getCopy(locale);
  const errors = copy.wallet.errors;
  return {
    simulation: errors.simulation,
    reverted: errors.reverted,
    replaced: errors.replaced,
    gas: errors.gas,
    'out-of-gas': errors.outOfGas,
    'wrong-network': copy.wallet.account.wrongNetworkBody,
    'wallet-unsupported': copy.wallet.account.callsUnsupported,
    'batch-reverted': errors.batch,
    'kernel-error': errors.kernel,
    'error-string': errors.reason,
    panic: errors.panic,
    'claim-too-soon': copy.faucet.claimedHint,
    'psm-cap-exceeded': errors.psmCapExceeded,
    'token-transfer-failed': errors.tokenTransferFailed,
    'psm-dust': errors.psmDust,
    'reserve-leg-unavailable': errors.reserveLegUnavailable,
    'wallet-pending': errors.walletPending,
    'session-busy': errors.sessionBusy,
    network: errors.network,
    unknown: errors.unknown,
  };
}

// Kinds whose own line already names the recovery; every other classified quote failure is a
// measured revert.
const DIRECT_QUOTE_KINDS = new Set<TxErrorKind | RevertKind>([
  'gas',
  'network',
  'wrong-network',
  'wallet-pending',
  'wallet-unsupported',
]);

describe('txErrorText', () => {
  it('covers every kind in both locales with single lines and no values', () => {
    for (const locale of ['en', 'zh'] as const) {
      for (const kind of KINDS) {
        const line = txErrorText(locale, kind);
        expect(line.length).toBeGreaterThan(0);
        expect(line).not.toContain('\n');
        if (!KINDS_WITH_DURATION.has(kind)) {
          expect(line).not.toMatch(/[0-9]/);
        }
      }
    }
  });

  it('maps every kind to its dedicated copy entry in both locales', () => {
    for (const locale of ['en', 'zh'] as const) {
      const expected = expectedTxErrorText(locale);
      for (const kind of KINDS) {
        expect(txErrorText(locale, kind), `${locale}:${kind}`).toBe(expected[kind]);
      }
    }
  });

  it('keeps locales distinct', () => {
    expect(txErrorText('en', 'gas')).not.toBe(txErrorText('zh', 'gas'));
  });

  it('keeps the gas line chain-agnostic (no hardcoded testnet or ETH wording)', () => {
    for (const locale of ['en', 'zh'] as const) {
      const line = txErrorText(locale, 'gas');
      expect(line).not.toMatch(/testnet|测试网/i);
      expect(line).not.toMatch(/\bETH\b/);
    }
  });
});

describe('gasQuoteFailureText', () => {
  it('never claims the transaction would fail without a measured revert', () => {
    const copy = getCopy('en');
    expect(gasQuoteFailureText('en', null)).toBe(copy.verse.gasQuoteFailed);
    expect(gasQuoteFailureText('en', 'unknown')).toBe(copy.verse.gasQuoteFailed);
    expect(gasQuoteFailureText('en', 'network')).toBe(copy.wallet.errors.network);
    expect(gasQuoteFailureText('en', 'gas')).toBe(copy.wallet.errors.gas);
  });

  it('names the revert class only when the estimate actually reverted', () => {
    const copy = getCopy('en');
    expect(gasQuoteFailureText('en', 'error-string')).toBe(copy.verse.gasQuoteRevert);
    expect(gasQuoteFailureText('en', 'psm-cap-exceeded')).toBe(copy.verse.gasQuoteRevert);
    expect(gasQuoteFailureText('en', 'reverted')).toBe(copy.verse.gasQuoteRevert);
  });

  it('routes every kind to its direct line, revert copy, or the generic failure copy', () => {
    for (const locale of ['en', 'zh'] as const) {
      const copy = getCopy(locale);
      expect(gasQuoteFailureText(locale, null)).toBe(copy.verse.gasQuoteFailed);
      expect(gasQuoteFailureText(locale, 'unknown')).toBe(copy.verse.gasQuoteFailed);
      for (const kind of KINDS) {
        const expected =
          kind === 'unknown'
            ? copy.verse.gasQuoteFailed
            : DIRECT_QUOTE_KINDS.has(kind)
              ? txErrorText(locale, kind)
              : copy.verse.gasQuoteRevert;
        expect(gasQuoteFailureText(locale, kind), `${locale}:${kind}`).toBe(expected);
      }
    }
  });

  it('localizes every branch', () => {
    for (const kind of [null, ...KINDS] as const) {
      expect(gasQuoteFailureText('en', kind)).not.toBe(gasQuoteFailureText('zh', kind));
    }
  });
});
