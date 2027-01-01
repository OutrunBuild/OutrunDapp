// The per-chain presence read is the only evidence the Launch status dialog and the verse
// deployment panel accept: a requested target that never received its message must never read as
// registered, and an unreadable chain must degrade to "not yet" rather than a fabricated true.
import { beforeEach, describe, expect, it, vi } from 'vitest';

import sepoliaDeploy from '../../../deployments/testnet/11155111.json';

const chainState = vi.hoisted(() => ({
  read: vi.fn(async (_args: unknown): Promise<unknown> => 0n),
  deployed: new Set<number>([11155111, 84532, 421614]),
}));

vi.mock('@/lib/web3/public-client', () => ({
  getPublicClient: (chainId: number) =>
    chainState.deployed.has(chainId) ? { readContract: chainState.read } : null,
}));

vi.mock('@/lib/web3/chains.server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/web3/chains.server')>();
  return {
    ...actual,
    getChainConfig: (chainId: number) =>
      chainState.deployed.has(chainId)
        ? {
            status: 'ok',
            config: {
              contracts: {
                status: 'deployed',
                addresses: {
                  MemeverseLauncher: '0x00000000000000000000000000000000000000a1',
                  MemeverseRegistrationCenter: '0x00000000000000000000000000000000000000c1',
                },
                abiVersion: sepoliaDeploy.abiVersion,
              },
            },
          }
        : { status: 'not-configured', reason: 'undeployed' },
  };
});

import { readHubSymbolRegistration, readRegistrationSpread } from '@/lib/data/registration-spread';
import { invalidateVerseConfig } from '@/lib/data/onchain-source';

beforeEach(() => {
  chainState.read.mockReset();
  chainState.read.mockResolvedValue(0n);
  chainState.deployed = new Set([11155111, 84532, 421614]);
});

describe('readRegistrationSpread', () => {
  it('maps the launcher answer to per-chain presence (revert = not landed)', async () => {
    chainState.read.mockImplementation(async () => {
      // getStageByVerseId reverts InvalidVerseId when the verse never landed on that chain
      throw new Error('InvalidVerseId');
    });

    const spread = await readRegistrationSpread('42', [11155111, 84532]);
    expect(spread).toEqual([
      { chainId: 11155111, registered: false },
      { chainId: 84532, registered: false },
    ]);

    chainState.read.mockResolvedValue(0);
    const landed = await readRegistrationSpread('42', [11155111, 84532]);
    expect(landed).toEqual([
      { chainId: 11155111, registered: true },
      { chainId: 84532, registered: true },
    ]);
  });

  it('dedupes repeated targets and preserves caller order with duplicates', async () => {
    chainState.read.mockResolvedValue(0);
    const spread = await readRegistrationSpread(
      '77',
      [11155111, 11155111, 84532, 421614, 84532, 1],
    );
    // Caller order + duplicates preserved; deployed chains are read once, unconfigured chain 1
    // answers registered:false — rows still answer instead of the whole spread voiding to [].
    expect(spread).toEqual([
      { chainId: 11155111, registered: true },
      { chainId: 11155111, registered: true },
      { chainId: 84532, registered: true },
      { chainId: 421614, registered: true },
      { chainId: 84532, registered: true },
      { chainId: 1, registered: false },
    ]);
  });

  it('never lets an undeployed chain starve a later deployed chain of a read slot', async () => {
    chainState.read.mockResolvedValue(0);
    const spread = await readRegistrationSpread('104', [97, 84532, 11155111, 421614]);
    expect(spread).toEqual([
      { chainId: 97, registered: false },
      { chainId: 84532, registered: true },
      { chainId: 11155111, registered: true },
      { chainId: 421614, registered: true },
    ]);
    expect(chainState.read).toHaveBeenCalledTimes(3);
  });

  it('bounds reads across configured chains only', async () => {
    chainState.read.mockResolvedValue(0);
    chainState.deployed = new Set([11155111, 84532, 421614, 97, 98, 99, 100]);
    const spread = await readRegistrationSpread('105', [11155111, 84532, 421614, 97, 98, 99, 100]);
    expect(spread.map((row) => row.registered)).toEqual([
      true,
      true,
      true,
      false,
      false,
      false,
      false,
    ]);
    expect(chainState.read).toHaveBeenCalledTimes(3);
  });

  it('caches a landed chain on the 30s config tier and retries unlanded chains', async () => {
    chainState.read.mockResolvedValue(0);
    await expect(readRegistrationSpread('101', [11155111])).resolves.toEqual([
      { chainId: 11155111, registered: true },
    ]);
    await expect(readRegistrationSpread('101', [11155111])).resolves.toEqual([
      { chainId: 11155111, registered: true },
    ]);
    expect(chainState.read).toHaveBeenCalledTimes(1);

    chainState.read.mockReset();
    chainState.read.mockRejectedValue(new Error('InvalidVerseId'));
    await expect(readRegistrationSpread('102', [11155111])).resolves.toEqual([
      { chainId: 11155111, registered: false },
    ]);
    await expect(readRegistrationSpread('102', [11155111])).resolves.toEqual([
      { chainId: 11155111, registered: false },
    ]);
    expect(chainState.read).toHaveBeenCalledTimes(2);
  });

  it('drops the cached landing on post-write verse invalidation', async () => {
    chainState.read.mockResolvedValue(0);
    await expect(readRegistrationSpread('103', [84532])).resolves.toEqual([
      { chainId: 84532, registered: true },
    ]);
    expect(chainState.read).toHaveBeenCalledTimes(1);

    invalidateVerseConfig('103');
    await expect(readRegistrationSpread('103', [84532])).resolves.toEqual([
      { chainId: 84532, registered: true },
    ]);
    expect(chainState.read).toHaveBeenCalledTimes(2);
  });

  it('reads an unconfigured chain as not registered instead of throwing', async () => {
    const spread = await readRegistrationSpread('7', [11155111, 1]);
    expect(spread).toEqual([
      { chainId: 11155111, registered: true },
      { chainId: 1, registered: false },
    ]);
  });

  it('validates input and preserves caller order without re-reading duplicate chains', async () => {
    await expect(readRegistrationSpread('7', null as never)).resolves.toEqual([]);
    // 50 copies of one chain: the unique-chain bound reads it once and answers per row —
    // duplicates alone must not void the spread (the old raw-length guard did).
    const repeated = await readRegistrationSpread('7', Array(50).fill(11155111));
    expect(repeated).toHaveLength(50);
    expect(repeated.every((row) => row.chainId === 11155111)).toBe(true);
    await expect(readRegistrationSpread((2n ** 256n).toString(), [11155111])).resolves.toEqual([
      { chainId: 11155111, registered: false },
    ]);
    expect(chainState.read).not.toHaveBeenCalled();
    const landed = { chainId: 11155111, registered: true };
    await expect(readRegistrationSpread('901', [11155111, 11155111])).resolves.toEqual([
      landed,
      landed,
    ]);
    expect(chainState.read).toHaveBeenCalledOnce();
  });

  it('treats a malformed verse id as not registered everywhere', async () => {
    const spread = await readRegistrationSpread('not-a-number', [11155111]);
    expect(spread).toEqual([{ chainId: 11155111, registered: false }]);
    expect(chainState.read).not.toHaveBeenCalled();
  });
});

describe('readHubSymbolRegistration', () => {
  it('uses the registration byte limit, not a character limit', async () => {
    await expect(readHubSymbolRegistration('')).resolves.toBeNull();
    await expect(readHubSymbolRegistration('星'.repeat(11))).resolves.toBeNull();
    expect(chainState.read).not.toHaveBeenCalled();
    chainState.read.mockResolvedValue([9n, 1234n, 2n]);
    expect(await readHubSymbolRegistration('星'.repeat(10) + 'A')).not.toBeNull();
    expect(chainState.read).toHaveBeenCalledOnce();
  });

  it('serializes the hub record (uniqueId / endTime / nonce)', async () => {
    chainState.read.mockResolvedValue([9n, 1234n, 2n]);
    await expect(readHubSymbolRegistration('MOON')).resolves.toEqual({
      uniqueId: '9',
      endTime: '1234',
      nonce: '2',
    });
  });

  it('degrades to null when the hub read fails', async () => {
    chainState.read.mockRejectedValue(new Error('rpc down'));
    await expect(readHubSymbolRegistration('MOON')).resolves.toBeNull();
  });
});
