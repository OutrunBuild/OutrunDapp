// @vitest-environment jsdom
// The browser verse session (lib/web3/execution-reads.ts · resolveBrowserVerseSession)
// is what the display polls, quotes and ratios resolve — every cycle, for every consumer. Its
// tuple's addresses are deployment facts, each written once (registration, then launch), so a
// deployed session is read once per chain and verse; one whose governance is still undeployed
// is read again the next time, since launch fills those slots.
import {
  CLICK,
  VERSE_ADDRESSES,
  browserReadClient,
  chainConfigMock,
  clickPathChain,
  verseRegistryRoute,
} from '../support/click-path';
import { arbitrumSepolia } from 'viem/chains';
import { createPublicClient, custom, type PublicClient } from 'viem';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { erc20ReadAbi, launcherAbi } from '../../lib/web3/abis';
import { resolveBrowserVerseSession } from '../../lib/web3/execution-reads';

const H = vi.hoisted(() => ({
  // The browser read client over the case's own fake chain, handed out by the module mock.
  browserClient: null as PublicClient | null,
}));

// The session cache is module state keyed on chain + verse: every case reads its own verse.
vi.mock('@/lib/web3/chains', () => chainConfigMock(VERSE_ADDRESSES));
vi.mock('@/lib/web3/browser-rpc', () => ({
  getBrowserReadClient: () => H.browserClient,
}));

const ZERO: `0x${string}` = `0x${'00'.repeat(20)}`;

/** A fake chain over the browser read client; an unlaunched verse has no vault or governor. */
function sessionChain(launched: boolean) {
  const chain = clickPathChain(CLICK.CHAIN, [
    verseRegistryRoute(launched ? {} : { yieldVault: ZERO, governor: ZERO }),
  ]);
  H.browserClient = browserReadClient(chain);
  return chain;
}

const session = (verseId: string) =>
  resolveBrowserVerseSession({ chainId: CLICK.CHAIN, verseId: BigInt(verseId) });

beforeEach(() => {
  H.browserClient = null;
});

describe('resolveBrowserVerseSession', () => {
  it('reads a deployed session once per chain and verse, concurrent callers sharing the read', async () => {
    const chain = sessionChain(true);
    const [first, second] = await Promise.all([session('361'), session('361')]);
    const third = await session('361');

    expect(chain.count('call:getMemeverseByVerseId')).toBe(1);
    expect([first.verse.uAsset, second.verse.uAsset, third.verse.uAsset]).toEqual([
      CLICK.UASSET,
      CLICK.UASSET,
      CLICK.UASSET,
    ]);
  });

  it('keeps one read per verse: another verse on the chain is its own session', async () => {
    const chain = sessionChain(true);
    await session('362');
    await session('363');

    expect(chain.count('call:getMemeverseByVerseId')).toBe(2);
  });

  it('does not keep a session whose governance is still undeployed', async () => {
    const chain = sessionChain(false);
    const before = await session('364');
    await session('364');

    expect(before.verse.yieldVault).toBe(ZERO);
    expect(chain.count('call:getMemeverseByVerseId')).toBe(2);
  });

  it('does not keep a failed read', async () => {
    // No route serves the tuple, so the read fails the way an unknown verse id does. The
    // rejection carries a JSON-RPC code: viem retries an uncoded one three times before it
    // gives up, and every attempt would land in the ledger.
    const chain = clickPathChain(CLICK.CHAIN, []);
    H.browserClient = createPublicClient({
      chain: arbitrumSepolia,
      transport: custom({
        request: async (args: { method: string; params?: readonly unknown[] }) => {
          try {
            return await chain.provider.request(args);
          } catch (error) {
            throw Object.assign(new Error('execution reverted', { cause: error }), {
              code: -32000,
            });
          }
        },
      }),
    });

    await expect(session('365')).rejects.toThrow();
    await expect(session('365')).rejects.toThrow();

    // Both reads reached the chain — an unserved call is ledgered under its selector.
    expect(chain.state.calls).toHaveLength(2);
  });

  it('batches same-tick session reads into one multicall while keeping account-bearing reads direct', async () => {
    const chain = clickPathChain(CLICK.CHAIN, [
      verseRegistryRoute({}),
      { abi: erc20ReadAbi, name: 'decimals', result: 6 },
      { abi: erc20ReadAbi, name: 'totalSupply', result: 1_000n },
      { abi: launcherAbi, name: 'claimablePreorderMemecoin', result: 1n },
    ]);
    H.browserClient = createPublicClient({
      chain: arbitrumSepolia,
      transport: custom({ request: chain.provider.request }),
      batch: { multicall: true },
    });
    const resolved = await session('366');
    chain.reset();

    const [decimals, supply, claimable] = await Promise.all([
      resolved.reader.read({
        address: CLICK.UASSET,
        abi: erc20ReadAbi,
        functionName: 'decimals',
      }),
      resolved.reader.read({
        address: CLICK.UASSET,
        abi: erc20ReadAbi,
        functionName: 'totalSupply',
      }),
      resolved.client.readContract({
        address: CLICK.LAUNCHER,
        abi: launcherAbi,
        functionName: 'claimablePreorderMemecoin',
        args: [1n],
        account: CLICK.EOA,
      }),
    ]);

    expect(decimals).toBe(6);
    expect(supply).toBe(1_000n);
    expect(claimable).toBe(1n);
    expect(chain.state.calls.filter((call) => call === 'call:aggregate3')).toHaveLength(1);
    expect(
      chain.state.calls.filter((call) => call === 'call:claimablePreorderMemecoin'),
    ).toHaveLength(1);
    expect(chain.state.calls).toHaveLength(2);
  });
});
