// @vitest-environment jsdom
// The verse page's stage is the page's own truth: once it renders locked/unlocked, the
// Genesis-era write session (zero yieldVault/governor) must not survive. The sync component
// drops it at mount/transition — including an advance made by another account or tab, which
// carries no write-confirm signal in this page.
import { createElement } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import type { Hex } from 'viem';

import type { VerseSession } from '../../components/global/execution-reads';
import { getVerseSession } from '../../components/global/write-session';
import { VerseSessionStageSync } from '../../components/verse/verse-session-stage-sync';

const EOA = '0x1111111111111111111111111111111111111111' as Hex;
const TOKEN = '0x2222222222222222222222222222222222222222' as Hex;
const ZERO = '0x0000000000000000000000000000000000000000' as Hex;
const CHAIN = 97;

function sessionOf(governance: Hex): VerseSession {
  return {
    client: {} as VerseSession['client'],
    reader: { read: async () => 18n },
    contracts: {},
    verse: {
      uAsset: TOKEN,
      memecoin: TOKEN,
      pol: TOKEN,
      yieldVault: governance,
      governor: governance,
    },
    kernel: TOKEN,
    hook: TOKEN,
    launcher: TOKEN,
    eoa: EOA,
    chain: {} as VerseSession['chain'],
    chainId: CHAIN,
    manifestVersion: 'test',
  };
}

const provider = {
  request: async ({ method }: { method: string }): Promise<unknown> => {
    if (method === 'eth_chainId') return `0x${CHAIN.toString(16)}`;
    throw new Error(`unexpected ${method}`);
  },
};

const input = (verseId: bigint) => ({ provider, chains: [CHAIN], eoa: EOA, verseId });

afterEach(cleanup);

describe('VerseSessionStageSync: the rendered stage retires undeployed sessions', () => {
  it('drops the Genesis-era session when the page renders locked', async () => {
    let governance = ZERO;
    let calls = 0;
    const resolve = async () => {
      calls += 1;
      return sessionOf(governance);
    };
    await getVerseSession(input(81n), resolve);
    governance = TOKEN;

    render(createElement(VerseSessionStageSync, { verseId: '81', stage: 'locked' }));
    const fresh = await getVerseSession(input(81n), resolve);

    expect(fresh.verse.yieldVault).toBe(TOKEN);
    expect(calls).toBe(2);
  });

  it('leaves the session warm while the page still renders genesis', async () => {
    let calls = 0;
    const resolve = async () => {
      calls += 1;
      return sessionOf(ZERO);
    };
    await getVerseSession(input(82n), resolve);
    render(createElement(VerseSessionStageSync, { verseId: '82', stage: 'genesis' }));
    await getVerseSession(input(82n), resolve);
    expect(calls).toBe(1);
  });

  it('does not drop a deployed session on a locked render', async () => {
    let calls = 0;
    const resolve = async () => {
      calls += 1;
      return sessionOf(TOKEN);
    };
    await getVerseSession(input(83n), resolve);
    render(createElement(VerseSessionStageSync, { verseId: '83', stage: 'locked' }));
    await getVerseSession(input(83n), resolve);
    expect(calls).toBe(1);
  });
});
