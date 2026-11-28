// @vitest-environment jsdom
// Session warm-up for the write surfaces is triggered by use (the dialog opening, the first
// interaction inside a tab-mounted panel), never by page mount: a closed dialog costs no read,
// an open one warms once per provider+chain+verse+account, a changed key warms again, and a
// failed warm-up is retried later instead of being pinned.
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hex } from 'viem';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import type { Eip1193ProviderLike } from '../../lib/web3/active-provider';
import {
  useVerseSessionPrefetch,
  useVerseSessionPrefetchOn,
  useVerseSessionPrefetchOnInteract,
  type VerseSessionPrefetchInput,
} from '../../components/global/use-verse-session-prefetch';

const warm = vi.hoisted(() => ({
  warm: vi.fn((_input: unknown) => Promise.resolve()),
  provider: null as Eip1193ProviderLike | null,
  address: null as string | null,
}));

vi.mock('../../components/global/write-session', () => ({
  warmVerseSession: warm.warm,
}));
vi.mock('../../lib/web3/active-provider', () => ({
  useActiveEip1193Provider: () => warm.provider,
}));
vi.mock('../../components/global/use-account-center', () => ({
  useAccountCenter: () => ({ address: warm.address }),
}));

const EOA = '0x1111111111111111111111111111111111111111' as Hex;
const provider = { request: vi.fn() } as unknown as Eip1193ProviderLike;

function Host({ input }: { input: VerseSessionPrefetchInput | null }): null {
  useVerseSessionPrefetch(input);
  return null;
}

/** A write dialog: `open` is its own state, the wallet comes from the app shell. */
function DialogHost({ open, verseId }: { open: boolean; verseId: string | null }): null {
  useVerseSessionPrefetchOn(open, {
    chainId: 421614,
    verseId: verseId != null ? BigInt(verseId) : null,
  });
  return null;
}

/** A tab-mounted panel: its root carries the interaction handlers the hook hands back. */
function PanelHost({ chainIds }: { chainIds?: readonly number[] }): React.ReactElement {
  const interaction = useVerseSessionPrefetchOnInteract({
    chainId: 421614,
    chainIds,
    verseId: 9n,
  });
  return createElement('section', interaction, createElement('button', null, 'Claim'));
}

const onChain = (chainId: number): VerseSessionPrefetchInput => ({
  provider,
  chains: [chainId],
  eoa: EOA,
  verseId: 61n,
});

/** Let the effect and the warm-up's own promise settle. */
const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  warm.provider = provider;
  warm.address = EOA;
  warm.warm.mockReset().mockImplementation(() => Promise.resolve());
});

afterEach(() => {
  cleanup();
});

describe('useVerseSessionPrefetch: warm on use, not on mount', () => {
  it('does nothing while the dialog is closed (a reader-only visit costs no read)', () => {
    render(createElement(Host, { input: null }));
    expect(warm.warm).not.toHaveBeenCalled();
  });

  it('warms once when the dialog opens, and not again on re-renders with the same inputs', () => {
    const { rerender } = render(createElement(Host, { input: null }));
    rerender(createElement(Host, { input: onChain(421614) }));
    rerender(createElement(Host, { input: onChain(421614) }));
    expect(warm.warm).toHaveBeenCalledTimes(1);
    expect(warm.warm.mock.calls[0]![0]).toMatchObject({
      chains: [421614],
      eoa: EOA,
      verseId: 61n,
    });
  });

  it('closing and reopening on the same inputs does not warm twice (the cache is warm already)', () => {
    const { rerender } = render(createElement(Host, { input: onChain(421614) }));
    rerender(createElement(Host, { input: null }));
    rerender(createElement(Host, { input: onChain(421614) }));
    expect(warm.warm).toHaveBeenCalledTimes(1);
  });

  it('warms again for a re-registered provider (a new connection has no warm cache)', () => {
    const reRegistered = { request: vi.fn() } as unknown as Eip1193ProviderLike;
    const { rerender } = render(createElement(Host, { input: onChain(421614) }));
    rerender(createElement(Host, { input: { ...onChain(421614), provider: reRegistered } }));
    expect(warm.warm).toHaveBeenCalledTimes(2);
  });

  it('closes the loop per pick: opening on another chain warms that chain too', () => {
    const { rerender } = render(createElement(Host, { input: onChain(421614) }));
    rerender(createElement(Host, { input: onChain(84532) }));
    expect(warm.warm).toHaveBeenCalledTimes(2);
  });

  it('retries a failed warm-up on a later render, at most once per backoff window', async () => {
    const now = vi.spyOn(performance, 'now').mockReturnValue(0);
    try {
      warm.warm.mockRejectedValueOnce(new Error('node hiccup'));
      const { rerender } = render(createElement(Host, { input: onChain(421614) }));
      await flush();
      expect(warm.warm).toHaveBeenCalledTimes(1);

      // Inside the backoff window a re-render does not hammer the failing read…
      rerender(createElement(Host, { input: onChain(421614) }));
      await flush();
      expect(warm.warm).toHaveBeenCalledTimes(1);

      // …after it, the next re-render tries again (the wallet may have landed on the chain).
      now.mockReturnValue(5_000);
      rerender(createElement(Host, { input: onChain(421614) }));
      await flush();
      expect(warm.warm).toHaveBeenCalledTimes(2);
    } finally {
      now.mockRestore();
    }
  });
});

describe('useVerseSessionPrefetchOn: the dialog-side wiring', () => {
  it('takes the wallet from the app shell and warms the target chain when the dialog opens', () => {
    const { rerender } = render(createElement(DialogHost, { open: false, verseId: '9' }));
    rerender(createElement(DialogHost, { open: true, verseId: '9' }));
    expect(warm.warm).toHaveBeenCalledTimes(1);
    expect(warm.warm.mock.calls[0]![0]).toEqual({
      provider,
      chains: [421614],
      eoa: EOA,
      verseId: 9n,
    });
  });

  it('stays quiet without a wallet or without a verse', () => {
    warm.address = null;
    const { rerender } = render(createElement(DialogHost, { open: true, verseId: '9' }));
    warm.address = EOA;
    warm.provider = null;
    rerender(createElement(DialogHost, { open: true, verseId: '9' }));
    warm.provider = provider;
    rerender(createElement(DialogHost, { open: true, verseId: null }));
    expect(warm.warm).not.toHaveBeenCalled();
  });
});

describe('useVerseSessionPrefetchOnInteract: tab-mounted panels', () => {
  // A deep link (?tab=claim) mounts the panel on page load: mount is a read, not a use.
  it('stays quiet at mount and warms at the first pointer entry', () => {
    render(createElement(PanelHost));
    expect(warm.warm).not.toHaveBeenCalled();

    fireEvent.pointerEnter(screen.getByRole('button', { name: 'Claim' }));

    expect(warm.warm).toHaveBeenCalledTimes(1);
    expect(warm.warm.mock.calls[0]![0]).toMatchObject({ chains: [421614], verseId: 9n });
  });

  it('warms when keyboard focus reaches the surface, once', () => {
    render(createElement(PanelHost));
    const button = screen.getByRole('button', { name: 'Claim' });
    fireEvent.focusIn(button);
    fireEvent.pointerEnter(button);
    expect(warm.warm).toHaveBeenCalledTimes(1);
  });

  it("warms with the click's own chain set when the panel passes one", () => {
    // A click that lands while the warm-up is in flight joins it only when both resolve
    // against the same allow-set (the in-flight merge keys on it).
    render(createElement(PanelHost, { chainIds: [421614, 84532] }));
    fireEvent.pointerEnter(screen.getByRole('button', { name: 'Claim' }));
    expect(warm.warm.mock.calls[0]![0]).toMatchObject({ chains: [421614, 84532] });
  });
});
