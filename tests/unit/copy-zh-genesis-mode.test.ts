// zh dictionary: the genesis-mode labels use the glossary's Chinese terms (快速创世 / 普通创世)
// rather than the English short forms — the rest of the zh discovery filter is already Chinese,
// and PRODUCT.md §3 renders one language per page.
import { describe, expect, it } from 'vitest';

import { getCopy } from '../../components/global/copy';

describe('zh genesis-mode labels', () => {
  it('names both modes in Chinese in the discovery filter', () => {
    const copy = getCopy('zh');
    expect(copy.discovery.normalMode).toBe('普通创世');
    expect(copy.discovery.fastGenesis).toBe('快速创世');
  });

  it('names the Fast Genesis badge in Chinese on the verse page', () => {
    expect(getCopy('zh').verse.fastGenesis).toBe('快速创世');
  });
});
