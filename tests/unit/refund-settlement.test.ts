// RefundSettlement render states (SSR): the claim-all CTA exists only where a claim can
// actually run — a harness build keeps the inert disabled CTA (recorded baselines stay
// meaningful), and a real build without a connected wallet renders the no-participation
// empty state. The connected live-read path is effect-driven (client-only), so these
// suites pin the static shells around it.
import { createElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';

import { RefundSettlement } from '../../components/verse/refund-settlement';

/** Mutable account state — suites flip source/connected/address per case. */
const account = {
  source: 'harness' as 'harness' | 'real',
  connected: false,
  address: null as string | null,
  connectAction: () => undefined,
};
vi.mock('@/components/global/use-account-center', () => ({
  useAccountCenter: () => account,
}));

// Dialog internals call Privy's useWallets; without a provider the real hook warns on every
// call. Same provider-less shape the other dialog tests use (empty wallet list).
vi.mock('@privy-io/react-auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@privy-io/react-auth')>();
  return { ...actual, useWallets: () => ({ wallets: [] }) };
});

vi.mock('next/navigation', () => ({
  useParams: () => ({
    verseId: '73363025250192864140789080786391899917043760974437985697330756690479144491454',
  }),
}));

/** Chain the component scopes its ledger reader to — hoisted: the mock factory runs during
 *  the component import, before module-level consts initialise. */
const reader = vi.hoisted(() => ({ chains: [] as Array<number | null> }));
vi.mock('@/components/global/wallet-provider-reader', () => ({
  useBrowserReader: (chainId: number | null) => {
    reader.chains.push(chainId);
    return null;
  },
}));

vi.mock('@/components/global/use-execution-chain', () => ({
  useEnsureExecutionChain: () => async () => true,
}));

vi.mock('@/components/global/use-tx-center', () => ({
  useTxCenter: () => ({
    running: false,
    active: false,
    reviewing: false,
    display: 'idle',
    context: { txHash: null, chainId: null, errorKind: null, submitted: false, receiptLogs: null },
    reset: () => undefined,
  }),
}));

vi.mock('@/lib/web3/active-provider', () => ({
  isWeb3Configured: () => true,
  getActiveEip1193Provider: () => null,
  useActiveEip1193Provider: () => null,
}));

const BASE = {
  locale: 'en' as const,
  raiseAsset: 'UUSD',
  viewChain: 421614,
};

function render(
  harness: Array<{ kind: 'normal' | 'leverage' | 'preorder'; amount: number }>,
): string {
  return renderToString(createElement(RefundSettlement, { ...BASE, harness }));
}

beforeEach(() => {
  reader.chains.length = 0;
  account.source = 'harness';
  account.connected = false;
  account.address = null;
});

describe('RefundSettlement claim CTA states', () => {
  it('harness build: legs render and the CTA stays inert (disabled)', () => {
    account.source = 'harness';
    const html = render([
      { kind: 'normal', amount: 30_000 },
      { kind: 'leverage', amount: 30_000 },
      { kind: 'preorder', amount: 200_000 },
    ]);
    expect(html).toContain('Claim all refunds');
    expect(html).toContain('Refund total');
    // The harness CTA carries the disabled attribute — no claim can be armed from a sample row.
    expect(html).toMatch(/<button[^>]*disabled/);
  });

  it('real build, wallet not connected: no-participation empty state, no CTA', () => {
    account.source = 'real';
    account.connected = false;
    const html = render([]);
    expect(html).toContain('No genesis participation of this wallet is recorded');
    expect(html).not.toContain('Claim all refunds');
  });

  it('real build, wallet connected: the live read has not landed yet, so the body holds the -- placeholder', () => {
    account.source = 'real';
    account.connected = true;
    account.address = '0xd769abf765b492c02b0eb633efba5456ba89b429';
    const html = render([]);
    expect(html).toContain('--');
    expect(html).not.toContain('Claim all refunds');
  });
});

describe('RefundSettlement chain scope', () => {
  it('reads the ledger on the rendered (view) chain, where the Refund stage and the funds live', () => {
    // Genesis settles per chain and each launcher holds only its own users' funds: the card is
    // rendered off the VIEW chain's stage, so a governance-chain read would show another
    // chain's locked-stage ledger and arm a claim that reverts NotRefundStage there.
    account.source = 'real';
    account.connected = true;
    account.address = '0xd769abf765b492c02b0eb633efba5456ba89b429';
    render([]);
    expect(reader.chains).toEqual([421614]);
  });
});
