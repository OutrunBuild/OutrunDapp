// add-17: voucher claim flows reduce through the DISPATCH and RESET actions.
import { describe, expect, it } from 'vitest';

import { voucherFlowsReducer, type VoucherClaimRecord } from '../../lib/airdrop/ui-state';

const VOUCHER: VoucherClaimRecord = {
  voucherId: '0xvoucher',
  account: '0xabc',
  chainId: 11155111,
  txHash: null,
  distributor: '0xdist',
  credit: '0xcredit',
  poolId: '1',
  amountWei: '2500',
};

describe('airdrop voucher flows reducer', () => {
  it('applies DISPATCH and clears the map on RESET', () => {
    const flows = voucherFlowsReducer(
      {},
      {
        type: 'DISPATCH',
        voucherId: 'a',
        event: { type: 'START_SIGNING', claim: { ...VOUCHER, voucherId: 'a' } },
      },
    );
    expect(flows.a?.phase).toBe('signing');
    expect(voucherFlowsReducer(flows, { type: 'RESET' })).toEqual({});
  });
});
