// @vitest-environment jsdom
import { createElement, useLayoutEffect, useRef } from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  account: `0x${'a'.repeat(40)}`,
  connected: true,
  verseId: '23',
  writeNonce: 0,
  reader: { reader: {}, addresses: { MemeverseLauncher: '0x1', POLend: '0x2' } },
  wallet: vi.fn(),
  siblings: vi.fn(),
}));
vi.mock('next/navigation', () => ({ useParams: () => ({ verseId: state.verseId }) }));
vi.mock('@/components/global/use-account-center', () => ({
  useAccountCenter: () => ({ source: 'real', connected: state.connected, address: state.account }),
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

const commits: string[] = [];
const E18 = 10n ** 18n;
function Stat({ chains = [11155111, 84532] }: { chains?: number[] }) {
  const ref = useRef<HTMLDListElement>(null);
  useLayoutEffect(() => {
    commits.push(ref.current?.textContent ?? '');
  });
  return createElement(
    'dl',
    { ref },
    createElement(MyParticipationStat, {
      locale: 'en',
      raiseAsset: 'U',
      governanceChain: 11155111,
      viewChain: 11155111,
      landedChains: chains,
      harness: 0,
    }),
  );
}

beforeEach(() => {
  state.account = `0x${'a'.repeat(40)}`;
  state.connected = true;
  state.verseId = '23';
  state.writeNonce = 0;
  state.wallet.mockReset().mockResolvedValue(2n * E18);
  state.siblings.mockReset().mockResolvedValue({ 84532: String(3n * E18) });
  commits.length = 0;
});
afterEach(cleanup);

describe('MyParticipationStat identity and source freshness', () => {
  it.each(['account', 'verse', 'disconnect'])(
    'never commits the previous sum on %s',
    async (move) => {
      const view = render(createElement(Stat));
      await screen.findByText('5 U');
      commits.length = 0;
      if (move === 'account') state.account = `0x${'b'.repeat(40)}`;
      if (move === 'verse') state.verseId = '24';
      if (move === 'disconnect') state.connected = false;
      state.wallet.mockResolvedValue(4n * E18);
      view.rerender(createElement(Stat));
      expect(commits[0]).not.toBe('5 U');
      if (move !== 'disconnect') {
        expect(commits[0]).toBe('--');
        await screen.findByText('7 U');
      }
    },
  );

  it('does not queue a redundant Server Action for the browser leg or wait for it', async () => {
    state.siblings.mockReturnValue(new Promise(() => {}));
    render(createElement(Stat, { chains: [11155111] }));
    await screen.findByText('2 U');
    expect(state.siblings).not.toHaveBeenCalled();
  });

  it('only reads siblings remotely; missing legs stay unknown and a write re-reads only the page chain', async () => {
    const view = render(createElement(Stat));
    await screen.findByText('5 U');
    expect(state.siblings).toHaveBeenCalledWith({
      account: state.account,
      verseId: '23',
      chains: [84532],
    });
    state.wallet.mockResolvedValue(5n * E18);
    state.writeNonce++;
    view.rerender(createElement(Stat));
    await screen.findByText('8 U');
    expect(state.siblings).toHaveBeenCalledTimes(1);
    view.rerender(createElement(Stat, { chains: [11155111, 84532, 421614] }));
    expect(screen.getByText('--')).toBeDefined();
    await vi.waitFor(() => expect(state.siblings).toHaveBeenCalledTimes(2));
    expect(screen.getByText('--')).toBeDefined();
  });
});
