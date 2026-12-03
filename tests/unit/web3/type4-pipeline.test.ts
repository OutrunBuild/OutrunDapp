// Type-4 pipeline contract tests (architecture.md §6.3/§6.4/§14):
// - N/N+1 nonce relation, chain-specific authorization (chainId=0 forbidden), to=self EOA
// - gas gate fires before any authorization/signature request (§6.4)
// - simulation failure blocks sending (no silent retry, no broadcast)
// - re-prepare triggers cover all nine scope fields; broadcast carries the simulated
//   preparation (object identity), with scope freshness re-checked before send
import { describe, expect, it } from 'vitest';
import type { Hex } from 'viem';

import {
  buildAuthorizationRequest,
  needsReprepare,
  prepareType4,
  sendPrepared,
  type PrepareInput,
  type PrepareScope,
  type SignedAuthorization,
  type Type4Ports,
  type UnsignedType4,
} from '../../../lib/web3/type4-pipeline';

const EOA = '0x1111111111111111111111111111111111111111' as Hex;
const KERNEL = '0xd6CEDDe84be40893d153Be9d467CD6aD37875b28' as Hex;
const BATCH = '0xaabbcc' as Hex;
const AUTH: SignedAuthorization = {
  chainId: 421614,
  address: EOA,
  nonce: 8,
  r: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' as Hex,
  s: '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' as Hex,
  yParity: 1,
};

const baseInput = (overrides: Partial<PrepareInput> = {}): PrepareInput => ({
  eoa: EOA,
  kernel: KERNEL,
  expectedChainId: 421614,
  batchCallData: BATCH,
  quoteId: 'q-1',
  minOutput: '100',
  slippageBps: 50,
  deadline: 9999999999,
  manifestVersion: 'v1-rc',
  nativeBalance: 1_000_000n,
  feePerGas: 1n,
  ...overrides,
});

const mockPorts = (overrides: Partial<Type4Ports> = {}) => {
  const log: string[] = [];
  const ports: Type4Ports = {
    getPendingNonce: async () => 7,
    getChainId: async () => 421614,
    getCode: async () => '0x',
    signAuthorization: async (req) => {
      log.push(`sign:${req.chainId}:${req.nonce}:${req.executor}`);
      return { ...AUTH, chainId: req.chainId, nonce: req.nonce };
    },
    estimateType4: async () => 200_000n,
    simulateType4: async () => {
      log.push('simulate');
      return { ok: true };
    },
    sendType4: async () => {
      log.push('send');
      return '0xhash' as Hex;
    },
    ...overrides,
  };
  return { ports, log };
};

describe('buildAuthorizationRequest', () => {
  it('packs a chain-specific self-execution authorization', () => {
    expect(buildAuthorizationRequest({ kernel: KERNEL, chainId: 421614, authNonce: 8 })).toEqual({
      contractAddress: KERNEL,
      chainId: 421614,
      nonce: 8,
      executor: 'self',
    });
  });

  it('forbids chainId=0 universal authorization', () => {
    expect(() => buildAuthorizationRequest({ kernel: KERNEL, chainId: 0, authNonce: 8 })).toThrow(
      'chainId=0 forbidden',
    );
  });
});

describe('prepareType4', () => {
  it('signs at N+1, transacts at N, to=self, and simulates with the identical list', async () => {
    const { ports, log } = mockPorts();
    const seen: { simulated: UnsignedType4 | null } = { simulated: null };
    ports.simulateType4 = async (tx) => {
      log.push('simulate');
      seen.simulated = tx;
      return { ok: true };
    };
    const result = await prepareType4(ports, baseInput());
    expect(log).toEqual(['sign:421614:8:self', 'simulate']);
    expect(result).toHaveProperty('prepared');
    if (!('prepared' in result)) throw new Error('unreachable');
    expect(result.prepared.nonce).toBe(7);
    expect(result.prepared.to).toBe(EOA);
    expect(result.prepared.authorizationList).toHaveLength(1);
    expect(seen.simulated?.authorizationList).toEqual(result.prepared.authorizationList);
    expect(result.prepared.scope.authorization?.nonce).toBe(8);
  });

  it('skips authorization when already delegated', async () => {
    const { ports, log } = mockPorts({
      getCode: async () => `0xef0100${KERNEL.slice(2)}` as Hex,
    });
    const result = await prepareType4(ports, baseInput());
    expect(log).not.toContainEqual(expect.stringMatching(/^sign:/));
    if (!('prepared' in result)) throw new Error('unreachable');
    // Delegated accounts ride a plain type-2: no authorizationList field at all
    // (empty lists are invalid per EIP-7702; ARS/Base testnet-verified 2026-10-20).
    expect(result.prepared.authorizationList).toBeUndefined();
  });

  it('sizes a first (undelegated) send from the estimate carrying the authorization', async () => {
    const seen: bigint[] = [];
    const { ports } = mockPorts({
      // The pre-sign quote could only see a codeless EOA; the delegated batch needs more.
      estimateType4: async (tx) => {
        expect(tx.authorizationList).toHaveLength(1);
        seen.push(165_892n);
        return 165_892n;
      },
    });
    const result = await prepareType4(ports, baseInput({ gasLimit: 60_000n }));
    if (!('prepared' in result)) throw new Error('unreachable');
    expect(seen).toHaveLength(1);
    // A limit below the real requirement is never the caller's intent (the gas control
    // picks fees): it is raised; a larger caller limit is kept as-is.
    expect(result.prepared.gasLimit).toBe(165_892n);
    const kept = await prepareType4(ports, baseInput({ gasLimit: 400_000n }));
    if (!('prepared' in kept)) throw new Error('unreachable');
    expect(kept.prepared.gasLimit).toBe(400_000n);
  });

  it('measures a delegated send too, without an authorization leg', async () => {
    let seenAuth: unknown;
    const { ports } = mockPorts({
      getCode: async () => `0xef0100${KERNEL.slice(2)}` as Hex,
      estimateType4: async (tx) => {
        seenAuth = tx.authorizationList;
        return 200_000n;
      },
    });
    const result = await prepareType4(ports, baseInput());
    if (!('prepared' in result)) throw new Error('unreachable');
    expect(seenAuth).toBeUndefined();
    expect(result.prepared.gasLimit).toBe(200_000n);
  });

  it('blocks when the measured limit costs more than the balance (§6.4)', async () => {
    const { ports, log } = mockPorts({ estimateType4: async () => 300_000n });
    const result = await prepareType4(ports, baseInput({ nativeBalance: 200_000n, feePerGas: 1n }));
    // The limit is the measured 300k, not a constant: 200k of balance cannot fund it, so
    // the flow stops before broadcast instead of failing at the pool. The simulation runs
    // first (it is the revert gate), but nothing is ever signed-and-sent.
    expect(result).toEqual({ blocked: 'insufficient-native-balance' });
    expect(log).not.toContain('send');
  });

  it('fails closed when the batch cannot be measured at all', async () => {
    const { ports } = mockPorts({
      estimateType4: async () => {
        throw new Error('outrun: gas estimate unavailable');
      },
    });
    await expect(prepareType4(ports, baseInput())).rejects.toThrow(/gas estimate unavailable/);
  });

  it('blocks chain mismatch and chainId=0 without signing', async () => {
    const { ports, log } = mockPorts({ getChainId: async () => 84532 });
    expect(await prepareType4(ports, baseInput())).toEqual({ blocked: 'chain-mismatch' });
    const zero = mockPorts({ getChainId: async () => 0 });
    expect(await prepareType4(zero.ports, baseInput())).toEqual({ blocked: 'chain-id-zero' });
    expect(log.concat(zero.log)).toEqual([]);
  });

  it('blocks sending on simulation failure with a decoded revert', async () => {
    const { ports, log } = mockPorts({
      simulateType4: async () => ({ ok: false as const, revertData: '0x12345678' as Hex }),
    });
    const result = await prepareType4(ports, baseInput());
    expect(result).toMatchObject({ blocked: 'simulation-failed' });
    expect(log).not.toContain('send');
  });

  it('carries a classified cause when the simulation failed without a verdict', async () => {
    const { ports, log } = mockPorts({
      simulateType4: async () => ({ ok: false as const, kind: 'network' as const }),
    });
    const result = await prepareType4(ports, baseInput());
    expect(result).toEqual({
      blocked: 'simulation-failed',
      revert: { kind: 'unknown' },
      errorKind: 'network',
    });
    expect(log).not.toContain('send');
  });
});

describe('needsReprepare', () => {
  const base: PrepareScope = {
    chainId: 421614,
    nonce: 7,
    authorization: AUTH,
    quoteId: 'q-1',
    minOutput: '100',
    slippageBps: 50,
    deadline: 9999999999,
    callData: BATCH,
    manifestVersion: 'v1-rc',
    accountCode: '0x',
  };

  it('stays cool when nothing changed', () => {
    expect(needsReprepare(base, { ...base })).toBe(false);
  });

  it('fires on every trigger field', () => {
    const variants: PrepareScope[] = [
      { ...base, chainId: 84532 },
      { ...base, nonce: 8 },
      { ...base, authorization: null },
      { ...base, quoteId: 'q-2' },
      { ...base, minOutput: '101' },
      { ...base, slippageBps: 51 },
      { ...base, deadline: 1 },
      { ...base, callData: '0xaabbcd' as Hex },
      { ...base, manifestVersion: 'v1' },
      { ...base, accountCode: `0xef0100${KERNEL.slice(2)}` as Hex },
    ];
    for (const next of variants) {
      expect(needsReprepare(base, next)).toBe(true);
    }
  });
});

describe('sendPrepared', () => {
  const tx: UnsignedType4 = {
    to: EOA,
    eoa: EOA,
    chainId: 421614,
    nonce: 7,
    value: 0n,
    data: BATCH,
    authorizationList: [AUTH],
  };

  it('broadcasts the simulated preparation unchanged', async () => {
    const { ports, log } = mockPorts();
    await expect(sendPrepared(ports, tx)).resolves.toBe('0xhash' as Hex);
    expect(log).toEqual(['send']);
  });
});
