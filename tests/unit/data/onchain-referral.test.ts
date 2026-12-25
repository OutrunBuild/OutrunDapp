// Referral SSR getter (getReferral): the rate rides the hook's global referrerRebateBps
// (zero-address read via the config cache); the short code has no on-chain source at all.
// Both degrade to null slots — a failed read must never surface as a fabricated 0% and the
// missing code never as an empty-code /ref/ link.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deleteSeed, writeSeed } from '../../../lib/data/persisted-swr';

// Chain resolution fails closed without RPC env placeholders — provision before the adapter import.
process.env.ALCHEMY_KEY_BSC_TESTNET ??= 'test-key';
process.env.INFURA_KEY_BSC_TESTNET ??= 'test-key';
process.env.SUBGRAPH_ENDPOINT_BSC_TESTNET ??= 'http://subgraph.test';

// The cleanup namespace must ride the same constant production writes seeds under — a literal
// copy here would silently orphan this cleanup on the next seed-namespace bump
const { CONFIG_SEED_NS } = await import('../../../lib/data/onchain-source');

const rpcMock = vi.hoisted(() => ({
  getReferralSnapshot: vi.fn(),
}));
vi.mock('@/lib/data/repository', () => ({
  getOnchainRepository: () => rpcMock,
}));
const graphMock = vi.hoisted(() => ({}));
vi.mock('@/lib/data/graph/graph-repository', () => ({
  getGraphRepository: () => graphMock,
}));

const ok = <T>(data: T) => ({ status: 'ok' as const, data });
const unavailable = { status: 'unavailable' as const, reason: 'rpc-error', detail: 'test' };

describe('getReferral degradation', () => {
  beforeEach(() => {
    // The config cache and its disk seed outlive the module across resetModules — clear
    // both so each test starts from a cold cache regardless of execution order
    deleteSeed(CONFIG_SEED_NS, 'referral-hub');
    rpcMock.getReferralSnapshot.mockReset();
    vi.resetModules();
  });

  afterEach(() => {
    // The stale-seed case writes a real disk seed; clean it even when an assertion fails so
    // a later file/test cannot inherit the 99% sample.
    deleteSeed(CONFIG_SEED_NS, 'referral-hub');
  });

  it('a failed snapshot read degrades the rate to null (never a fabricated 0%)', async () => {
    rpcMock.getReferralSnapshot.mockResolvedValue(unavailable);
    const adapter = await import('../../../lib/data/onchain-source');
    const referral = await adapter.getReferral();
    expect(referral).not.toBeNull();
    expect(referral!.ratePercent).toBeNull();
    expect(referral!.referralCode).toBeNull();
    // the three per-referrer KPIs are unwired — unknown must stay null, never a $0 reading
    expect(referral!.totalEarnedUsd).toBeNull();
    expect(referral!.pendingUsd).toBeNull();
    expect(referral!.friendsCount).toBeNull();
  });

  it('a good snapshot serves the baseline rate and activity thresholds; the code stays null with no on-chain source', async () => {
    rpcMock.getReferralSnapshot.mockResolvedValue(
      ok({
        tier: 1,
        discountSettingBps: 0,
        ratePercent: 5,
        discountPercent: 0,
        epochStartSec: 1_700_000_000,
        currentEpochActive: null,
        previousEpochActive: null,
        pending: [
          {
            currency: '0x0C59169421884871504b7Ce14bDde58fc89b0540',
            symbol: 'UUSD',
            amount: 0n,
            activityThreshold: 35n * 10n ** 18n,
          },
        ],
      }),
    );
    const adapter = await import('../../../lib/data/onchain-source');
    const referral = await adapter.getReferral();
    expect(referral!.ratePercent).toBe(5);
    expect(referral!.discountPercent).toBe(0);
    expect(referral!.activityThresholds).toEqual([
      {
        symbol: 'UUSD',
        address: '0x0C59169421884871504b7Ce14bDde58fc89b0540',
        threshold: 35,
      },
    ]);
    expect(referral!.referralCode).toBeNull();
    // a readable rate does not imply the per-referrer KPIs are readable
    expect(referral!.totalEarnedUsd).toBeNull();
    expect(referral!.pendingUsd).toBeNull();
    expect(referral!.friendsCount).toBeNull();
  });

  it('does not serve a config seed older than 2× TTL on a cold start', async () => {
    writeSeed(CONFIG_SEED_NS, 'referral-hub', Date.now() - 62_000, {
      ratePercent: 99,
      pending: [],
    });
    rpcMock.getReferralSnapshot.mockResolvedValue(ok({ ratePercent: 10, pending: [] }));
    const adapter = await import('../../../lib/data/onchain-source');
    const referral = await adapter.getReferral();
    expect(referral!.ratePercent).toBe(10);
  });

  it('serves a seed inside the 2× stale window instead of waiting for the refresh', async () => {
    writeSeed(CONFIG_SEED_NS, 'referral-hub', Date.now() - 45_000, {
      ratePercent: 99,
      pending: [],
    });
    rpcMock.getReferralSnapshot.mockResolvedValue(ok({ ratePercent: 10, pending: [] }));
    const adapter = await import('../../../lib/data/onchain-source');
    const referral = await adapter.getReferral();
    // 45s is past the 30s TTL but inside the 60s stale window: the cached seed must answer
    // immediately. Discarding seed.at makes the gate wait for the 10% refresh instead.
    expect(referral!.ratePercent).toBe(99);
  });
});
