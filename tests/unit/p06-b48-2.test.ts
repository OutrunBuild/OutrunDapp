// /faucet must not render a blank document when the page's data read fails. AGENTS.md §4:
// missing data never produces a blank screen; state-coverage-matrix.md marks state.data.error
// as rendered on /faucet (state-catalog: explanation + retry). getFaucet() returns null on any
// RPC/config failure (lib/data/onchain-source.ts unwrap), and FaucetPage throws the explicit
// unavailable error into app/error.tsx (RouteFallback: explanation + retry) instead of returning
// null before OutrunShell.
import { createElement, type ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/data/site-data', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/data/site-data')>();
  return {
    ...actual,
    getFaucet: async () => null,
    getDisplayAccount: async () => ({ address: null }),
    getChains: async () => [],
    getConnectedAccount: async () => null,
  };
});

// The shell's header widgets depend on router/wallet context; the page-level failure
// surface is what this test pins.
vi.mock('@/components/global/app-shell', () => ({
  OutrunShell: ({ children }: { children: ReactNode }) =>
    createElement('div', { 'data-testid': 'outrun-shell' }, children),
}));
vi.mock('@/components/global/chain-selector-dialog', () => ({ ChainSelectorDialog: () => null }));
vi.mock('@/components/global/wallet-control', () => ({ WalletControl: () => null }));
vi.mock('@/components/global/locale-menu', () => ({ LocaleMenu: () => null }));
vi.mock('@/components/faucet/faucet-claims', () => ({ FaucetClaims: () => null }));

import { FaucetPage } from '../../components/faucet/faucet-page';

describe('FaucetPage data failure', () => {
  it('throws the explicit unavailable error into the route error boundary', async () => {
    await expect(FaucetPage({ locale: 'en' })).rejects.toThrow('outrun: faucet data unavailable');
  });
});
