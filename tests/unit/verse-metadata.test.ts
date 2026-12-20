// Metadata title path: generateMetadata reads just the canonical verse name through the
// lightweight title read (no second full loadVerse), preserving null/unknown behavior and the
// exact on-chain name (including non-Latin strings) for the root layout to render.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  readVerseTitle: vi.fn(),
}));

vi.mock('@/lib/data/verse-reads', () => ({
  readVerseTitle: mocks.readVerseTitle,
}));

import { getVerseTitle } from '../../components/verse/verse-metadata';

beforeEach(() => {
  mocks.readVerseTitle.mockReset();
});

describe('getVerseTitle', () => {
  it('delegates the raw verse id to the lightweight title read', async () => {
    mocks.readVerseTitle.mockResolvedValue('Osmosis Kitty');
    await expect(getVerseTitle('42')).resolves.toBe('Osmosis Kitty');
    expect(mocks.readVerseTitle).toHaveBeenCalledWith('42');
  });

  it('preserves the exact title string for non-Latin names', async () => {
    mocks.readVerseTitle.mockResolvedValue('星际猫');
    await expect(getVerseTitle('7')).resolves.toBe('星际猫');
  });

  it('returns null for an unknown verse so the route keeps the default title', async () => {
    mocks.readVerseTitle.mockResolvedValue(null);
    await expect(getVerseTitle('404')).resolves.toBeNull();
  });
});
