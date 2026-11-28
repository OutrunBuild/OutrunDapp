// Verse scan heads must stay chain-scoped: a verse's user ledgers (genesis amounts, vouchers,
// vault shares) are chain-local — each chain's launcher holds only its own users' funds — so
// the portfolio scans read a verse ON the chain the row came from. Collapsing rows per verse id
// pinned execChain to the governance chain (omnichainIds[0] = the registration hub), which hid
// every participation whose funds live on a non-governance chain: the hub row scans a zeroed
// ledger and the funds chain is never scanned at all.
import { describe, expect, it } from 'vitest';

import { verseScanHeads } from '../../components/portfolio/verse-scan-heads';
import { sampleVerse } from '../support/verse';

describe('verseScanHeads', () => {
  it('keeps one head per (verse, chain) row — the hub row must not swallow the funds chain', () => {
    const heads = verseScanHeads([
      sampleVerse({ id: '7', chainId: 11155111, stage: 'locked' }),
      sampleVerse({ id: '7', chainId: 84532, stage: 'locked' }),
    ]);
    expect(heads.map((head) => head.execChain).sort((a, b) => a - b)).toEqual([84532, 11155111]);
  });

  it('execChain follows the row chain, never the governance chain', () => {
    const heads = verseScanHeads([sampleVerse({ chainId: 84532, governanceChain: 11155111 })]);
    expect(heads).toHaveLength(1);
    expect(heads[0]!.execChain).toBe(84532);
  });

  it('carries the scan fields through from the row (id/symbol/name/stage/dates)', () => {
    const heads = verseScanHeads([
      sampleVerse({
        id: '9',
        symbol: 'RGAS3',
        name: 'ReGas Three',
        stage: 'genesis',
        chainId: 421614,
        endsAt: '2026-11-02T00:00:00.000Z',
        unlockTimeAt: null,
      }),
    ]);
    expect(heads[0]).toEqual({
      id: '9',
      symbol: 'RGAS3',
      name: 'ReGas Three',
      stage: 'genesis',
      raiseAsset: 'UUSD',
      endsAt: '2026-11-02T00:00:00.000Z',
      unlockAt: null,
      unlockedAt: null,
      execChain: 421614,
    });
  });
});
