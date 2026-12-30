// add-16: positiveRetryAfter normalizes every finite positive retryAfter to a positive whole
// second.
import { describe, expect, it } from 'vitest';

import { AirdropClientError } from '../../lib/airdrop/client';
import { normalizeAirdropError } from '../../lib/airdrop/ui-state';

describe('airdrop retry-after normalization', () => {
  it('normalizes every finite positive retryAfter to its ceiling in seconds', () => {
    for (const retryAfter of [Number.MIN_VALUE, 0.1, 3.2, Number.MAX_VALUE]) {
      const normalized = normalizeAirdropError(
        new AirdropClientError('RATE_LIMITED', 429, 'slow down', 'req-1', { retryAfter }),
      );
      expect(normalized.retryAfterSeconds).toBe(Math.ceil(retryAfter));
    }
  });
});
