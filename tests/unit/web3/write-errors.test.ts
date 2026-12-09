// One taxonomy for wallet/provider write failures: the shared dialog keys off the same
// kind, so every case here is also the exact user-facing line (copy.ts wallet.errors).
import { describe, expect, it } from 'vitest';
import { ChainMismatchError, encodeErrorResult, type Hex } from 'viem';

import {
  classifyWriteError,
  isSignerUnavailable,
  isUserRejection,
} from '../../../lib/web3/write-errors';

const STANDARD_ERROR_ABI = [
  { type: 'error', name: 'Error', inputs: [{ name: 'message', type: 'string' }] },
] as const;

function withCause(error: Error, cause: unknown): Error {
  (error as Error & { cause?: unknown }).cause = cause;
  return error;
}

describe('classifyWriteError', () => {
  it('classifies an unfunded send from the node message', () => {
    expect(
      classifyWriteError(new Error('insufficient funds for gas * price + value: balance 0')),
    ).toBe('gas');
  });

  it('classifies a wallet-side pending request', () => {
    expect(
      classifyWriteError(Object.assign(new Error('already processing'), { code: -32002 })),
    ).toBe('wallet-pending');
  });

  it('classifies a missing/wrong chain', () => {
    expect(classifyWriteError(Object.assign(new Error('nope'), { code: 4902 }))).toBe(
      'wrong-network',
    );
    expect(classifyWriteError(new Error('Unrecognized chain ID "0xaa36a7"'))).toBe('wrong-network');
  });

  it('classifies viem ChainMismatchError by its stable name, not its wording', () => {
    const mismatch = new ChainMismatchError({
      chain: { id: 421614, name: 'Arbitrum Sepolia' } as never,
      currentChainId: 11155111,
    });
    expect(classifyWriteError(mismatch)).toBe('wrong-network');
    // Cross-package copies may only carry the text.
    expect(
      classifyWriteError(
        new Error(
          'The current chain of the wallet (id: 11155111) does not match the target chain for the transaction (id: 421614 – Arbitrum Sepolia).',
        ),
      ),
    ).toBe('wrong-network');
  });

  it('classifies an unreachable endpoint as a network failure', () => {
    const http = new Error('request failed');
    http.name = 'HttpRequestError';
    expect(classifyWriteError(http)).toBe('network');
    expect(classifyWriteError(new Error('fetch failed'))).toBe('network');
    expect(classifyWriteError(new Error('request timed out'))).toBe('network');
  });

  it('does not invent a network cause for an internal JSON-RPC error', () => {
    expect(
      classifyWriteError(Object.assign(new Error('Internal JSON-RPC error.'), { code: -32603 })),
    ).toBe('unknown');
  });

  it('does not relabel a value-transfer shortfall as a gas shortfall', () => {
    expect(classifyWriteError(new Error('insufficient funds for transfer'))).toBe('unknown');
  });

  it('classifies a bare "execution reverted" without revert data', () => {
    expect(classifyWriteError(new Error('execution reverted'))).toBe('reverted');
  });

  it('decodes Error(string) revert data to the reason class', () => {
    const data = encodeErrorResult({
      abi: STANDARD_ERROR_ABI,
      errorName: 'Error',
      args: ['Not enough balance'],
    });
    expect(classifyWriteError(Object.assign(new Error('reverted'), { data }))).toBe('error-string');
  });

  it('decodes the faucet cooldown even when the node wraps the revert', () => {
    const wrapped = withCause(
      new Error('execution reverted'),
      Object.assign(new Error('rpc error'), { data: '0xf7700e63' as Hex }),
    );
    expect(classifyWriteError(wrapped)).toBe('claim-too-soon');
  });

  it('prefers revert data over transport noise', () => {
    const error = Object.assign(new Error('insufficient funds for gas * price + value'), {
      code: -32000,
      data: '0xf7700e63' as Hex,
    });
    expect(classifyWriteError(error)).toBe('claim-too-soon');
  });

  it('falls back to unknown for an unrecognized failure', () => {
    expect(classifyWriteError(new Error('boom'))).toBe('unknown');
    expect(classifyWriteError(null)).toBe('unknown');
  });
});

describe('isUserRejection', () => {
  it('reads the EIP-1193 code and the cause chain', () => {
    expect(isUserRejection(Object.assign(new Error('nope'), { code: 4001 }))).toBe(true);
    expect(isUserRejection(withCause(new Error('outer'), { code: 4001 }))).toBe(true);
    expect(isUserRejection(new Error('User rejected the request'))).toBe(true);
  });

  it('does not treat other failures as refusals', () => {
    expect(isUserRejection(new Error('execution reverted'))).toBe(false);
    expect(isUserRejection(Object.assign(new Error('boom'), { code: -32603 }))).toBe(false);
  });
});

describe('isSignerUnavailable', () => {
  it('matches the signer-missing texts', () => {
    expect(isSignerUnavailable(new Error('Signing wallet not found.'))).toBe(true);
    expect(isSignerUnavailable(new Error('signer not available'))).toBe(true);
  });

  it('does not claim unrelated failures', () => {
    expect(isSignerUnavailable(new Error('execution reverted'))).toBe(false);
    expect(isSignerUnavailable(Object.assign(new Error('boom'), { code: -32603 }))).toBe(false);
    expect(isSignerUnavailable(new Error('insufficient funds for gas'))).toBe(false);
    expect(isSignerUnavailable(null)).toBe(false);
    expect(isSignerUnavailable(undefined)).toBe(false);
  });
});
