// Header widget mocks for node SSR suites: the real widgets need App Router / wallet context
// and are never the subject of the layout or page tree under test. Factories stay lazy so the
// top-level `vi.mock(...)` calls keep Vitest's hoisting intact.
import { createElement } from 'react';

type StubChain = { chainId: number; env: string };

export function chainSelectorMock(onChains?: (chains: StubChain[]) => void) {
  return {
    ChainSelectorDialog: (props: { chains?: StubChain[] }) => {
      onChains?.(props.chains ?? []);
      return createElement('div', { 'data-testid': 'chain-stub' });
    },
  };
}

export function walletControlMock() {
  return {
    WalletControl: () => createElement('div', { 'data-testid': 'wallet-stub' }),
  };
}

export function localeMenuMock() {
  return {
    LocaleMenu: () => createElement('div', { 'data-testid': 'locale-stub' }),
  };
}
