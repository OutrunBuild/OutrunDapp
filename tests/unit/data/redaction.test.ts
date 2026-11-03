// Provider URLs carry the API key in the path (`https://host/v2/<key>`), and viem puts the full
// URL into every transport error's message/metaMessages/details. Both data surfaces that fold an
// error into a value — the RPC repository's guard and the public client's transport — must
// redact it before the detail is logged or rendered.
import { describe, expect, it } from 'vitest';
import { HttpRequestError, type Transport } from 'viem';

import { buildRpcRepository } from '../../../lib/data/repository';
import { resolveOutrunChain } from '../../../lib/web3/chains';
import { redactingTransport } from '../../../lib/web3/public-client';
import type { RpcPort } from '../../../lib/web3/rpc-port';

const RPC_ENV = {
  ALCHEMY_KEY_ARB_SEPOLIA: 'k',
  INFURA_KEY_ARB_SEPOLIA: 'k',
};

const CHAIN = 421614;
const ADDRESS = '0x1111111111111111111111111111111111111111';
const PROVIDER_URL = 'https://arb-sepolia.g.alchemy.com/v2/SECRET-KEY-123';

function throwingPort(): RpcPort {
  const fail = () => {
    throw new Error(`HTTP request failed.\n\nURL: ${PROVIDER_URL}\n\nDetails: fetch failed`);
  };
  return {
    call: fail,
    multicall: fail,
    probe: fail,
    getBalance: fail,
    getCode: fail,
    getTransactionCount: fail,
    getBlockNumber: fail,
    getTransactionReceipt: fail,
    getLogs: fail,
    getBlockTimestamp: fail,
  } as unknown as RpcPort;
}

describe('RPC error redaction', () => {
  it('the repository detail hides the provider key', async () => {
    const repo = buildRpcRepository(
      () => throwingPort(),
      (chainId) => resolveOutrunChain(chainId, RPC_ENV),
    );

    const result = await repo.getAccountState(CHAIN, ADDRESS);
    expect(result.status).toBe('unavailable');
    if (result.status !== 'unavailable') return;
    expect(result.detail).not.toContain('SECRET-KEY-123');
    expect(result.detail).toContain('<redacted>');
  });

  it('the public-client transport redacts every surfaced error field', async () => {
    const base = (() => ({
      request: async () => {
        throw new HttpRequestError({
          url: PROVIDER_URL,
          details: `connect ECONNREFUSED ${PROVIDER_URL}`,
          cause: new Error(`socket error for ${PROVIDER_URL}`),
        });
      },
    })) as unknown as Transport;

    const transport = redactingTransport(base)({ chain: undefined } as never);

    await expect(transport.request({ method: 'eth_blockNumber' } as never)).rejects.toSatisfy(
      (error: unknown) => {
        const fields = [
          error instanceof Error ? error.message : String(error),
          String((error as { details?: unknown }).details ?? ''),
          String((error as { shortMessage?: unknown }).shortMessage ?? ''),
          ((error as { metaMessages?: unknown[] }).metaMessages ?? []).join('\n'),
          String((error as { url?: unknown }).url ?? ''),
          error instanceof Error && error.cause instanceof Error ? error.cause.message : '',
        ].join('\n');
        expect(fields).not.toContain('SECRET-KEY-123');
        expect(fields).toContain('<redacted>');
        return true;
      },
    );
  });
});
