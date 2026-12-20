// @vitest-environment jsdom
import { act, render } from '@testing-library/react';
import { createElement } from 'react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../components/global/web3-wallet-island', () => ({
  Web3WalletIsland: () => createElement('div', { 'data-testid': 'island-stub' }),
}));

import {
  preloadWalletIsland,
  useWalletIslandComponent,
  useWalletIslandStatus,
} from '../../components/global/wallet-island-loader';

function Probe({ onValue }: { onValue: (value: string) => void }): null {
  const status = useWalletIslandStatus();
  const Component = useWalletIslandComponent();
  onValue(`${status}:${Component ? 'component' : 'none'}`);
  return null;
}

describe('wallet island loader', () => {
  it('loads the island chunk once and publishes it to subscribers', async () => {
    let value = '';
    render(createElement(Probe, { onValue: (next) => (value = next) }));
    expect(value).toBe('idle:none');

    const first = preloadWalletIsland();
    const second = preloadWalletIsland();
    expect(second).toBe(first);
    const module = await act(async () => await first);
    expect(typeof module.Web3WalletIsland).toBe('function');
    expect(value).toBe('ready:component');
  });
});
