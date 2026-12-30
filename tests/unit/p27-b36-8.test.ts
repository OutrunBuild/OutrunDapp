// @vitest-environment jsdom
// 「你的参与」 slot contract (components/verse/my-participation-stat.tsx:19-26, contracts/verse.md
// 44): 「未参与」 is reserved for a proven all-chain landed zero; a missing/unknown leg (including
// a disconnected visitor with no wallet read) renders '--' (never a partial sum, never a
// fabricated 「未参与」).
import { createElement } from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  source: 'real' as 'real' | 'harness',
  account: null as string | null,
  connected: false,
  verseId: '23',
  writeNonce: 0,
  reader: { reader: {}, addresses: { MemeverseLauncher: '0x1', POLend: '0x2' } },
  wallet: vi.fn(),
  siblings: vi.fn(),
}));

vi.mock('next/navigation', () => ({ useParams: () => ({ verseId: state.verseId }) }));
vi.mock('@/components/global/use-account-center', () => ({
  useAccountCenter: () => ({
    source: state.source,
    connected: state.connected,
    address: state.account,
  }),
}));
vi.mock('@/components/global/wallet-provider-reader', () => ({
  useBrowserReader: () => state.reader,
}));
vi.mock('@/components/verse/genesis-live', () => ({
  useVerseLive: () => ({ writeNonce: state.writeNonce }),
}));
vi.mock('@/lib/web3/execution-reads', () => ({ readGenesisParticipation: state.wallet }));
vi.mock('@/lib/data/verse-reads', () => ({ readGenesisFundsByChain: state.siblings }));

import { MyParticipationStat } from '@/components/verse/my-participation-stat';

function renderStat(chains: number[] = [11155111, 84532], harness = 0) {
  return render(
    createElement(MyParticipationStat, {
      locale: 'en',
      raiseAsset: 'U',
      governanceChain: 11155111,
      viewChain: 11155111,
      landedChains: chains,
      harness,
    }),
  );
}

beforeEach(() => {
  state.source = 'real';
  state.account = null;
  state.connected = false;
  state.verseId = '23';
  state.writeNonce = 0;
  state.wallet.mockReset();
  state.siblings.mockReset();
});
afterEach(cleanup);

describe('p27 b36-8: 你的参与 unknown vs proven zero', () => {
  it('a disconnected visitor renders an unknown slot (--), never 「Not participating」', () => {
    renderStat();

    // No wallet read happened: participation is unknown, not zero.
    expect(state.wallet).not.toHaveBeenCalled();
    expect(screen.queryByText('Not participating')).toBeNull();
    expect(screen.getByText('--')).toBeDefined();
  });

  it('a connected visitor with a missing sibling leg renders (--), never 「Not participating」', async () => {
    state.account = `0x${'a'.repeat(40)}`;
    state.connected = true;
    state.wallet.mockResolvedValue(2n * 10n ** 18n);
    state.siblings.mockResolvedValue({});

    renderStat();

    await waitFor(() => expect(state.siblings).toHaveBeenCalled());
    expect(screen.queryByText('Not participating')).toBeNull();
    expect(screen.getByText('--')).toBeDefined();
  });

  it('a connected visitor with a proven all-chain zero renders 「Not participating」', async () => {
    state.account = `0x${'b'.repeat(40)}`;
    state.connected = true;
    state.wallet.mockResolvedValue(0n);
    state.siblings.mockResolvedValue({ '84532': '0' });

    renderStat();

    await screen.findByText('Not participating');
    expect(screen.queryByText('--')).toBeNull();
  });

  it('the harness seam keeps its direct value', () => {
    state.source = 'harness';
    const view = renderStat([11155111], 0);
    expect(screen.getByText('Not participating')).toBeDefined();
    expect(state.wallet).not.toHaveBeenCalled();
    view.rerender(
      createElement(MyParticipationStat, {
        locale: 'en',
        raiseAsset: 'U',
        governanceChain: 11155111,
        viewChain: 11155111,
        landedChains: [11155111],
        harness: 5,
      }),
    );
    expect(screen.getByText('5 U')).toBeDefined();
  });
});
