// Transaction error copy contract tests (决议 033): every center/revert kind resolves in
// both locales to a single short line with no interpolated values.
import { describe, expect, it } from 'vitest';

import type { RevertKind } from '../../lib/web3/kernel';
import type { TxErrorKind } from '../../lib/web3/tx-center';
import { getCopy } from '../../components/global/copy';
import { gasQuoteFailureText, txErrorText } from '../../components/global/tx-copy';

const KINDS: (TxErrorKind | RevertKind)[] = [
  'simulation',
  'reverted',
  'replaced',
  'gas',
  'wrong-network',
  'wallet-unsupported',
  'wallet-pending',
  'network',
  'batch-reverted',
  'kernel-error',
  'error-string',
  'panic',
  'claim-too-soon',
  'psm-cap-exceeded',
  'token-transfer-failed',
  'psm-dust',
  'reserve-leg-unavailable',
  'unknown',
];

// Durations are mechanism facts (the 24h faucet cooldown), not interpolated values.
const KINDS_WITH_DURATION = new Set(['claim-too-soon']);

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

  it('localizes every branch', () => {
    for (const kind of [null, 'unknown', 'gas', 'network', 'error-string'] as const) {
      expect(gasQuoteFailureText('en', kind)).not.toBe(gasQuoteFailureText('zh', kind));
    }
  });
});
