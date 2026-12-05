import { describe, expect, it } from 'vitest';

import { mergeBridgeBalances } from '../../components/portfolio/portfolio-dialogs';

describe('mergeBridgeBalances', () => {
  const chains = [
    { chainId: 11155111, name: 'Ethereum Sepolia' },
    { chainId: 84532, name: 'Base Sepolia' },
    { chainId: 421614, name: 'Arbitrum Sepolia' },
  ];

  it('base legs always win over live reads', () => {
    const base = [{ chainId: 11155111, name: 'Ethereum Sepolia', amount: 5 }];
    const merged = mergeBridgeBalances(base, chains, { 11155111: 99, 84532: 2 });
    expect(merged.find((row) => row.chainId === 11155111)?.amount).toBe(5);
    expect(merged.find((row) => row.chainId === 84532)?.amount).toBe(2);
  });

  it('a null live read adds no leg (the dialog keeps its -- slot); zero adds a real row', () => {
    const merged = mergeBridgeBalances([], chains, { 84532: null, 421614: 0 });
    expect(merged.map((row) => row.chainId)).toEqual([421614]);
    expect(merged[0].amount).toBe(0);
  });

  it('chains absent from the live map add no leg (probe still in flight)', () => {
    expect(mergeBridgeBalances([], chains, {})).toEqual([]);
  });
});
