// @vitest-environment jsdom
// useVerseExecChain is a pure view-chain mapping: exec chain = the detail page's view chain
// (mainnet ids map to their testnet execution twins), name read from the client chain config.
// There is no wallet-chain verdict here — the page chain is the only chain concept and the
// wallet is aligned at submission time (write-session.ts ensureExecutionChain).
import { describe, expect, it } from 'vitest';
import { renderHook } from '@testing-library/react';

import { useVerseExecChain } from '../../components/verse/view-exec-chain';

describe('useVerseExecChain view-chain mapping', () => {
  it('view spoke id passes through unchanged', () => {
    const { result } = renderHook(() => useVerseExecChain(84532));
    expect(result.current.execChain).toBe(84532);
    expect(result.current.execChainName).toBe('Base Sepolia');
  });

  it('view governance id passes through unchanged', () => {
    const { result } = renderHook(() => useVerseExecChain(11155111));
    expect(result.current.execChain).toBe(11155111);
    expect(result.current.execChainName).toBe('Ethereum Sepolia');
  });

  it('mainnet view ids map to their testnet execution twin', () => {
    const governance = renderHook(() => useVerseExecChain(1));
    expect(governance.result.current.execChain).toBe(11155111);
    expect(governance.result.current.execChainName).toBe('Ethereum Sepolia');

    const spoke = renderHook(() => useVerseExecChain(8453));
    expect(spoke.result.current.execChain).toBe(84532);
    expect(spoke.result.current.execChainName).toBe('Base Sepolia');
  });

  it('unknown ids fall back to the id as the display name', () => {
    const { result } = renderHook(() => useVerseExecChain(999));
    expect(result.current.execChain).toBe(999);
    expect(result.current.execChainName).toBe('999');
  });
});
