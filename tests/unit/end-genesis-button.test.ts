// End-genesis CTA pending label: before the deadline the button shows the countdown,
// not the action text (the stats card carries no deadline row). Rendered on the
// server so the suites below need no provider: the page's RSC supplies the clock.
// The clock is pinned to a fixed instant, so these cases fail if the component goes back to
// reading its own wall clock instead of the server-supplied initialNow.
//
// Page-chain verdict suites: genesis settles per chain, and the page renders ONE chain
// (verse.chainId) whose rows, canonical verdict and advance target all agree — probe >
// view-chain SSR row > server canonical verdict. There is no wallet-chain branch and no
// cross-chain fallback window: the wallet silently aligns onto the rendered chain at
// submission (useEnsureExecutionChain).
import { createElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';

import { EndGenesisButton } from '../../components/verse/end-genesis-button';
import { VerseLiveProvider } from '../../components/verse/genesis-live';

/** Mutable account state — suites arm/disarm the submit slot via this object. */
const account: {
  source: 'harness' | 'real';
  connected: boolean;
  address: string | null;
  connectAction: () => void;
} = {
  source: 'harness',
  connected: false,
  address: null,
  connectAction: () => undefined,
};
vi.mock('@/components/global/use-account-center', () => ({
  useAccountCenter: () => account,
}));

// Submission-time alignment is silent (fire-and-forget seam); nothing renders a switch CTA.
const ensureState = vi.hoisted(() => ({
  ensure: vi.fn(async (_chainId: number) => true),
}));
vi.mock('@/components/global/use-execution-chain', () => ({
  useEnsureExecutionChain: () => ensureState.ensure,
}));

vi.mock('@/components/global/use-tx-center', () => ({
  useTxCenter: () => ({
    running: false,
    active: false,
    display: 'idle',
    context: { txHash: null, chainId: null },
    reset: () => undefined,
  }),
}));
vi.mock('@/lib/web3/active-provider', () => ({
  isWeb3Configured: () => true,
  getActiveEip1193Provider: () => null,
  useActiveEip1193Provider: () => null,
}));

/** Fixed server render clock — decoupled from the wall clock so the assertions pin the source. */
const NOW = Date.parse('2026-01-01T00:00:00Z');

const BASE = {
  locale: 'en',
  verseIdParam: '21',
  fastGenesis: false,
  thresholdMet: false,
  // Min success threshold (uAsset units) — the live verdict's denominator.
  threshold: 20_000,
  // Server render clock, wired by the page's RSC (verse-page.tsx); the component never reads
  // its own clock before mount.
  initialNow: NOW,
  // Chain the page rendered (verse.chainId) — the advance target.
  viewChain: 11155111,
} as const;

function render(endsAt: string | null): string {
  return renderToString(createElement(EndGenesisButton, { ...BASE, endsAt }));
}

beforeEach(() => {
  Object.assign(account, { source: 'harness', connected: false, address: null });
  ensureState.ensure.mockClear();
});

describe('EndGenesisButton pending label', () => {
  it('shows the countdown while the deadline is pending', () => {
    const html = render(new Date(NOW + 2 * 86_400_000 + 4 * 3_600_000 + 60_000).toISOString());
    expect(html).toContain('Advance in 2d 4h');
    // gated ⇒ outcome still open ⇒ generic hover explanation
    expect(html).toContain('title="Advance to the Next Stage"');
  });

  it('past the deadline unmet: plain label names the Refund stage', () => {
    const html = render(new Date(NOW - 1_000).toISOString());
    expect(html).not.toContain('Advance in');
    expect(html).toContain('Enter Refund');
  });

  it('Fast with a threshold met shows the Locked stage even before the deadline', () => {
    const html = renderToString(
      createElement(EndGenesisButton, {
        ...BASE,
        fastGenesis: true,
        thresholdMet: true,
        endsAt: new Date(NOW + 2 * 86_400_000).toISOString(),
      }),
    );
    expect(html).not.toContain('Advance in');
    expect(html).toContain('Enter Locked');
  });

  it('an unrepresentable deadline renders without a countdown (on-chain gate decides)', () => {
    const html = render(null);
    expect(html).not.toContain('Advance in');
    expect(html).toContain('Enter Refund');
  });
});

// Cross-chain verse: governance chain 11155111 raised nothing, spoke 84532 met the min.
const CHAIN_ROWS = {
  '11155111': { normalRaised: 0, leverageInterest: 0, preorderRaised: 0, participantCount: 0 },
  '84532': {
    normalRaised: 20_000,
    leverageInterest: 2_000,
    preorderRaised: 0,
    participantCount: 1,
  },
} as const;
const PAST_END = new Date(NOW - 1_000).toISOString();

// A source that carries a row for only one chain: the rendered chain's own row is missing.
const GOV_ONLY_ROWS = {
  '11155111': { normalRaised: 0, leverageInterest: 0, preorderRaised: 0, participantCount: 0 },
} as const;

/** The provider's data chain IS the rendered view chain; the button's `viewChain` is that
 *  same chain, so the row / canonical verdict / advance target all describe one chain. */
function renderOnChain({
  dataChainId = 11155111,
  chainAggregates = CHAIN_ROWS,
  fastGenesis,
  endsAt,
}: {
  dataChainId?: number;
  chainAggregates?: typeof CHAIN_ROWS | typeof GOV_ONLY_ROWS;
  fastGenesis?: boolean;
  endsAt?: string;
} = {}): string {
  return renderToString(
    createElement(VerseLiveProvider, {
      verseIdParam: '21',
      dataChainId,
      deployedChainIds: [11155111, 84532, 421614],
      chainAggregates,
      children: createElement(EndGenesisButton, {
        ...BASE,
        endsAt: endsAt ?? PAST_END,
        viewChain: dataChainId,
        ...(fastGenesis != null ? { fastGenesis } : {}),
      }),
    }),
  );
}

describe('EndGenesisButton rendered-chain verdict', () => {
  it('a met spoke page names Locked even though the server canonical verdict is unmet', () => {
    const html = renderOnChain({ dataChainId: 84532 });
    expect(html).toContain('Enter Locked');
    expect(html).not.toContain('Enter Refund');
  });

  it('the unmet governance page names Refund', () => {
    const html = renderOnChain();
    expect(html).toContain('Enter Refund');
    expect(html).not.toContain('Enter Locked');
  });

  it('Fast early trigger follows the rendered chain verdict, not the server one', () => {
    const html = renderOnChain({
      dataChainId: 84532,
      fastGenesis: true,
      endsAt: new Date(NOW + 2 * 86_400_000).toISOString(),
    });
    // Server verdict unmet + deadline pending would keep the countdown gated; the rendered
    // chain met the threshold, so the Fast verse is triggerable now and names Locked.
    expect(html).not.toContain('Advance in');
    expect(html).toContain('Enter Locked');
  });

  it('a rendered chain with no per-chain row falls back to its canonical verdict', () => {
    // No cross-chain fallback window exists: the canonical props describe the SAME rendered
    // chain, so a missing row degrades to that verdict instead of a neutral hold.
    const html = renderOnChain({ dataChainId: 84532, chainAggregates: GOV_ONLY_ROWS });
    expect(html).toContain('Enter Refund');
    expect(html).not.toContain('Advance to the Next Stage');
  });

  it('an unread threshold yields no chain verdict, even when the server fallback says met', () => {
    // The view chain has rows, so the chain-scoped branch answers; with no threshold there is
    // no comparison to make and the answer must stay false — returning `thresholdMet` here
    // would label an unknown verse "Enter Locked" on a Fast page.
    const html = renderToString(
      createElement(VerseLiveProvider, {
        verseIdParam: '21',
        dataChainId: 11155111,
        deployedChainIds: [11155111, 84532, 421614],
        chainAggregates: CHAIN_ROWS,
        children: createElement(EndGenesisButton, {
          ...BASE,
          threshold: null,
          thresholdMet: true,
          fastGenesis: true,
          endsAt: new Date(NOW + 2 * 86_400_000).toISOString(),
        }),
      }),
    );
    expect(html).toContain('Advance in');
    expect(html).not.toContain('Enter Locked');
  });
});
