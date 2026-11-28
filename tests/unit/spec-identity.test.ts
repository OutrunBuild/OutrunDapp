// @vitest-environment jsdom
// The independent identity guard: even if a host key or the prewarm cache key were wrong,
// a product is only signed when the spec's own chain, payer and verse scope match the click.
import { describe, expect, it } from 'vitest';
import type { Hex } from 'viem';

import { specMatches } from '../../components/global/write-prewarm';
import type { WriteSpec } from '../../lib/web3/tx-executor';

const EOA = '0x1111111111111111111111111111111111111111';
const OTHER = '0x2222222222222222222222222222222222222222';

function spec(overrides: Partial<WriteSpec> = {}): WriteSpec {
  return {
    expectedChainId: 421614,
    account: EOA as Hex,
    batchCallData: '0x1234' as Hex,
    quoteId: 'q',
    minOutput: '—',
    slippageBps: 0,
    deadline: 0,
    manifestVersion: 'test',
    writeScope: { kind: 'verse', chainId: 421614, verseId: '111' },
    ...overrides,
  } as WriteSpec;
}

describe('specMatches', () => {
  it('accepts a spec for the same chain, payer and verse', () => {
    expect(specMatches({ spec: spec(), chainId: 421614, account: EOA, verseId: '111' })).toBe(true);
  });

  it('is case-insensitive on the payer', () => {
    expect(
      specMatches({ spec: spec(), chainId: 421614, account: EOA.toUpperCase(), verseId: '111' }),
    ).toBe(true);
  });

  it('reads the payer from review.account when account is absent', () => {
    const legacy = spec({ account: undefined, review: { account: EOA } as never });
    expect(specMatches({ spec: legacy, chainId: 421614, account: EOA })).toBe(true);
  });

  it('rejects a spec built for another payer', () => {
    expect(specMatches({ spec: spec(), chainId: 421614, account: OTHER, verseId: '111' })).toBe(
      false,
    );
  });

  it('rejects a spec built for another chain', () => {
    expect(specMatches({ spec: spec(), chainId: 84532, account: EOA, verseId: '111' })).toBe(false);
  });

  it('rejects a spec built for another verse', () => {
    expect(specMatches({ spec: spec(), chainId: 421614, account: EOA, verseId: '222' })).toBe(
      false,
    );
  });

  it('rejects a portfolio-scoped spec where a verse is required', () => {
    const portfolio = spec({ writeScope: { kind: 'portfolio', chainId: 421614 } as never });
    expect(specMatches({ spec: portfolio, chainId: 421614, account: EOA, verseId: '111' })).toBe(
      false,
    );
  });

  it('rejects a verse spec whose scope chain differs from the execution chain', () => {
    const wrongChain = spec({
      expectedChainId: 421614,
      writeScope: { kind: 'verse', chainId: 84532, verseId: '111' },
    });
    expect(specMatches({ spec: wrongChain, chainId: 421614, account: EOA, verseId: '111' })).toBe(
      false,
    );
  });

  it('accepts a portfolio spec when no verse is required (Mint / Bridge)', () => {
    const portfolio = spec({ writeScope: { kind: 'portfolio', chainId: 421614 } as never });
    expect(specMatches({ spec: portfolio, chainId: 421614, account: EOA })).toBe(true);
  });
});
