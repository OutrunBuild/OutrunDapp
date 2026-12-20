// The per-chain presence read is the only evidence the Launch status dialog and the verse
// deployment panel accept: a requested target that never received its message must never read as
// registered, and an unreadable chain must degrade to "not yet" rather than a fabricated true.
import { beforeEach, describe, expect, it, vi } from 'vitest';

import sepoliaDeploy from '../../../deployments/11155111.json';

const chainState = vi.hoisted(() => ({
  read: vi.fn(async (_args: unknown): Promise<unknown> => 0n),
}));

const DEPLOYED = new Set([11155111, 84532]);

vi.mock('@/lib/web3/public-client', () => ({
  getPublicClient: (chainId: number) =>
    DEPLOYED.has(chainId) ? { readContract: chainState.read } : null,
}));

vi.mock('@/lib/web3/chains', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/web3/chains')>();
  return {
    ...actual,
    getChainConfig: (chainId: number) =>
      DEPLOYED.has(chainId)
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

  it('treats a malformed verse id as not registered everywhere', async () => {
    const spread = await readRegistrationSpread('not-a-number', [11155111]);
    expect(spread).toEqual([{ chainId: 11155111, registered: false }]);
    expect(chainState.read).not.toHaveBeenCalled();
  });
});

describe('readHubSymbolRegistration', () => {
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
