// @vitest-environment jsdom
// Page-chain ⇄ URL mirror direction gates: the pick always rewrites the URL; the URL
// wins back on a document boot onto that URL (refresh/deep link, path-matched), a
// popstate (back/forward), or a soft navigation whose URL carries an explicit ?chain=
// (the sender's view intent — a param-less soft navigation keeps the pick). Any other
// mismatch is the pick's own write landing — the exact race that must not revert a
// user's click (selector says X, page shows Y).
import { StrictMode, createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';

const pageChain = vi.hoisted(() => ({
  pageChainId: 11155111,
  setPageChain: vi.fn(),
}));
const replace = vi.fn();

vi.mock('../../components/global/page-chain-provider', () => ({
  usePageChain: () => pageChain,
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace }),
}));

const BASE = '/memeverse/21';
const GOVERNANCE = 11155111;
const BASE_CHAIN = 84532;

function setLocation(pathname: string, search: string): void {
  window.history.replaceState(null, '', `${pathname}${search}`);
}

beforeEach(() => {
  pageChain.pageChainId = GOVERNANCE;
  pageChain.setPageChain.mockClear();
  replace.mockClear();
  setLocation(BASE, '');
});

afterEach(() => {
  cleanup();
  setLocation(BASE, '');
});

describe('VersePageChainMirror direction gates', () => {
  it('a document boot onto a ?chain= deep link adopts that chain', async () => {
    setLocation(BASE, '?chain=84532');
    const { VersePageChainMirror } = await import('../../components/verse/verse-page-chain-mirror');
    render(
      createElement(VersePageChainMirror, {
        locale: 'en',
        verseId: '21',
        urlChain: '84532',
        governanceChain: GOVERNANCE,
      }),
    );
    await Promise.resolve();
    expect(pageChain.setPageChain).toHaveBeenCalledWith(BASE_CHAIN);
    expect(replace).not.toHaveBeenCalled();
  });

  it('a param-less document boot resets the pick to governance (param-less = governance view)', async () => {
    pageChain.pageChainId = BASE_CHAIN;
    const { VersePageChainMirror } = await import('../../components/verse/verse-page-chain-mirror');
    render(
      createElement(VersePageChainMirror, {
        locale: 'en',
        verseId: '21',
        governanceChain: GOVERNANCE,
      }),
    );
    await Promise.resolve();
    expect(pageChain.setPageChain).toHaveBeenCalledWith(GOVERNANCE);
    expect(replace).not.toHaveBeenCalled();
  });

  it('a soft navigation from another page keeps the global pick (and rewrites the URL)', async () => {
    // The document landed on /portfolio (no chain param); the user later soft-navigates
    // into the verse with the pick still on Base and a param-less URL.
    setLocation('/portfolio', '');
    pageChain.pageChainId = BASE_CHAIN;
    const { VersePageChainMirror } = await import('../../components/verse/verse-page-chain-mirror');
    render(
      createElement(VersePageChainMirror, {
        locale: 'en',
        verseId: '21',
        governanceChain: GOVERNANCE,
      }),
    );
    await Promise.resolve();
    expect(pageChain.setPageChain).not.toHaveBeenCalled();
    expect(replace).toHaveBeenCalledWith('/memeverse/21?chain=84532');
  });

  it('a soft navigation with an explicit ?chain= adopts it (the sender view intent)', async () => {
    // The document landed on /explore; the discovery card linked ?chain=84532 while the
    // pick is still on governance — the URL's explicit chain seeds the pick, no rewrite.
    setLocation('/memeverse/explore', '');
    const { VersePageChainMirror } = await import('../../components/verse/verse-page-chain-mirror');
    render(
      createElement(VersePageChainMirror, {
        locale: 'en',
        verseId: '21',
        urlChain: '84532',
        governanceChain: GOVERNANCE,
      }),
    );
    await Promise.resolve();
    expect(pageChain.setPageChain).toHaveBeenCalledWith(BASE_CHAIN);
    expect(replace).not.toHaveBeenCalled();
  });

  it('a pick change after mount rewrites the URL once (no adopt-back of the stale URL)', async () => {
    const { VersePageChainMirror } = await import('../../components/verse/verse-page-chain-mirror');
    const view = render(
      createElement(VersePageChainMirror, {
        locale: 'en',
        verseId: '21',
        governanceChain: GOVERNANCE,
      }),
    );
    await Promise.resolve();
    replace.mockClear();
    // The hero/selector writes the pick; the URL prop is still the old one for a render.
    pageChain.pageChainId = BASE_CHAIN;
    view.rerender(
      createElement(VersePageChainMirror, {
        locale: 'en',
        verseId: '21',
        governanceChain: GOVERNANCE,
      }),
    );
    await Promise.resolve();
    expect(pageChain.setPageChain).not.toHaveBeenCalled();
    expect(replace).toHaveBeenCalledWith('/memeverse/21?chain=84532');
  });

  it('an in-flight URL adoption survives React StrictMode effect re-runs', async () => {
    // StrictMode re-runs mount effects before the adoption's state update has rendered.
    // A marker cleared by that second run would let the context→URL effect rewrite the
    // URL back to the stale pick — the discovery→detail "stuck on ETH until refresh" bug.
    setLocation('/memeverse/explore', '');
    const { VersePageChainMirror } = await import('../../components/verse/verse-page-chain-mirror');
    render(
      createElement(
        StrictMode,
        null,
        createElement(VersePageChainMirror, {
          locale: 'en',
          verseId: '21',
          urlChain: '84532',
          governanceChain: GOVERNANCE,
        }),
      ),
    );
    await Promise.resolve();
    expect(pageChain.setPageChain).toHaveBeenCalledWith(BASE_CHAIN);
    expect(replace).not.toHaveBeenCalled();
  });

  it('a pick landing inside the adoption lag window is not held hostage by the adoption', async () => {
    // Drives the adoption marker's exit path: the URL adopts Base into the pick, the
    // context catches up (no rewrite), and a pick that moves to a THIRD chain while the
    // URL prop still holds the adopted one must push — the marker only exempts the lag
    // window, never a pick that moved under its own steam.
    setLocation('/memeverse/explore', '');
    const { VersePageChainMirror } = await import('../../components/verse/verse-page-chain-mirror');
    const view = render(
      createElement(VersePageChainMirror, {
        locale: 'en',
        verseId: '21',
        urlChain: '84532',
        governanceChain: GOVERNANCE,
      }),
    );
    await Promise.resolve();
    expect(pageChain.setPageChain).toHaveBeenCalledWith(BASE_CHAIN);
    expect(replace).not.toHaveBeenCalled();
    // The adoption's state update lands: context now matches the URL — marker exits.
    pageChain.pageChainId = BASE_CHAIN;
    view.rerender(
      createElement(VersePageChainMirror, {
        locale: 'en',
        verseId: '21',
        urlChain: '84532',
        governanceChain: GOVERNANCE,
      }),
    );
    await Promise.resolve();
    expect(replace).not.toHaveBeenCalled();
    // The user picks a third chain while the URL prop still says Base: push it.
    pageChain.pageChainId = 421614;
    view.rerender(
      createElement(VersePageChainMirror, {
        locale: 'en',
        verseId: '21',
        urlChain: '84532',
        governanceChain: GOVERNANCE,
      }),
    );
    await Promise.resolve();
    expect(replace).toHaveBeenCalledWith('/memeverse/21?chain=421614');
  });

  it('a popstate (back/forward) lets the URL win', async () => {
    pageChain.pageChainId = BASE_CHAIN;
    const { VersePageChainMirror } = await import('../../components/verse/verse-page-chain-mirror');
    const view = render(
      createElement(VersePageChainMirror, {
        locale: 'en',
        verseId: '21',
        urlChain: '84532',
        governanceChain: GOVERNANCE,
      }),
    );
    await Promise.resolve();
    pageChain.setPageChain.mockClear();
    replace.mockClear();
    // User navigates to another pathname with the governance URL (context still holds Base).
    window.dispatchEvent(new PopStateEvent('popstate'));
    setLocation('/memeverse/explore', '');
    view.rerender(
      createElement(VersePageChainMirror, {
        locale: 'en',
        verseId: '21',
        governanceChain: GOVERNANCE,
      }),
    );
    await Promise.resolve();
    expect(pageChain.setPageChain).toHaveBeenCalledWith(GOVERNANCE);
    // The URL already says governance — no corrective rewrite after the adoption.
    expect(replace).not.toHaveBeenCalled();
  });
});
