import { describe, expect, it } from 'vitest';

import { EVM_ADDRESS_RE, isEvmAddress } from '../../../lib/web3/evm-address';

const VALID = '0x' + 'a'.repeat(40);
const VALID_MIXED = '0xd6CEDDe84be40893d153Be9d467CD6aD37875b28';

describe('EVM address predicate', () => {
  it('accepts 42-character 0x-prefixed hex strings', () => {
    expect(isEvmAddress(VALID)).toBe(true);
    expect(isEvmAddress(VALID_MIXED)).toBe(true);
    expect(EVM_ADDRESS_RE.test(VALID_MIXED)).toBe(true);
  });

  it('rejects wrong length, missing prefix, non-hex, and non-string values', () => {
    for (const value of [
      '',
      '0x' + 'a'.repeat(39),
      '0x' + 'a'.repeat(41),
      'a'.repeat(42),
      '0x' + 'g'.repeat(40),
      null,
      undefined,
      42,
      {},
    ]) {
      expect(isEvmAddress(value)).toBe(false);
    }
  });
});
