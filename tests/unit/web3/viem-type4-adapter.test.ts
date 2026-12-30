// Adapter simulation param tests: the authorizationList field is present if and only if
// non-empty (present-but-empty is rejected as malformed).
import { describe, expect, it } from 'vitest';
import { parseTransaction } from 'viem';
import { arbitrumSepolia } from 'viem/chains';
import type { Hex } from 'viem';

import {
  buildType4Ports as buildPorts,
  resolveType4GasLimit,
} from '../../../lib/web3/viem-type4-adapter';
import type { UnsignedType4 } from '../../../lib/web3/type4-pipeline';

const EOA = '0x1111111111111111111111111111111111111111' as Hex;

const baseTx: UnsignedType4 = {
  to: EOA,
  eoa: EOA,
  chainId: 421614,
  nonce: 7,
  value: 0n,
  data: '0x1234',
  authorizationList: [],
};

describe('simulateType4 params', () => {
  it('omits an empty authorizationList and keeps a non-empty one', async () => {
    const seen: unknown[] = [];
    const provider = {
      request: async (args: { method: string; params?: unknown }) => {
        seen.push(args.params);
        return '0x';
      },
    };
    const ports = buildPorts({
      provider,
      chain: arbitrumSepolia,
      signAuthorization: async () => {
        throw new Error('no signing in this test');
      },
    });
    await ports.simulateType4(baseTx);
    expect(seen).toHaveLength(1);
    expect((seen[0] as unknown[])[0]).not.toHaveProperty('authorizationList');

    const auth = {
      chainId: 421614,
      address: EOA,
      nonce: 8,
      r: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' as Hex,
      s: '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' as Hex,
      yParity: 1,
    };
    await ports.simulateType4({ ...baseTx, authorizationList: [auth] });
    expect(seen).toHaveLength(2);
    const withAuth = (seen[1] as unknown[])[0] as { authorizationList: unknown[] };
    expect(withAuth.authorizationList).toHaveLength(1);
  });

  it('canonicalizes zero-padded signer r/s (Privy returns fixed-width 32-byte hex)', async () => {
    const seen: unknown[] = [];
    const provider = {
      request: async (args: { method: string; params?: unknown }) => {
        seen.push(args.params);
        return '0x';
      },
    };
    const ports = buildPorts({
      provider,
      chain: arbitrumSepolia,
      signAuthorization: async () => {
        throw new Error('no signing in this test');
      },
    });
    await ports.simulateType4({
      ...baseTx,
      authorizationList: [
        {
          chainId: 421614,
          address: EOA,
          nonce: 8,
          // Leading zero digit in both values: geth-family nodes reject non-canonical
          // hex quantities in authorizationList with -32602 and no revert data.
          r: ('0x0' + 'ab'.repeat(31)) as Hex,
          s: ('0x0' + 'cd'.repeat(31)) as Hex,
          yParity: 1,
        },
      ],
    });
    const emitted = (seen[0] as unknown[])[0] as {
      authorizationList: { r: string; s: string }[];
    };
    expect(emitted.authorizationList[0]!.r).toBe('0x' + 'ab'.repeat(31));
    expect(emitted.authorizationList[0]!.s).toBe('0x' + 'cd'.repeat(31));
  });
});

describe('simulateType4 failure classification', () => {
  const failingPorts = (error: unknown) =>
    buildPorts({
      provider: {
        request: async () => {
          throw error;
        },
      },
      chain: arbitrumSepolia,
      signAuthorization: async () => {
        throw new Error('no signing in this test');
      },
    });

  it("carries the classified cause when the node's verdict never arrived", async () => {
    const ports = failingPorts(new Error('fetch failed'));
    await expect(ports.simulateType4(baseTx)).resolves.toEqual({ ok: false, kind: 'network' });
  });

  it('leaves an unclassifiable provider failure as unknown', async () => {
    const ports = failingPorts(
      Object.assign(new Error('Internal JSON-RPC error.'), { code: -32603 }),
    );
    await expect(ports.simulateType4(baseTx)).resolves.toEqual({ ok: false, kind: 'unknown' });
  });

  it('still names a revert the provider wrapped inside its own error', async () => {
    // extractRevertData walks `cause` only: the nested payload is recovered by the
    // classifier's own data read.
    const ports = failingPorts(
      Object.assign(new Error('Internal JSON-RPC error.'), {
        code: -32603,
        data: { data: '0xf7700e63' },
      }),
    );
    await expect(ports.simulateType4(baseTx)).resolves.toEqual({
      ok: false,
      kind: 'claim-too-soon',
    });
  });

  it('keeps a dataless revert a verdict rather than a provider failure', async () => {
    const ports = failingPorts(new Error('execution reverted'));
    const result = await ports.simulateType4(baseTx);
    expect(result).toEqual({ ok: false });
    expect(result).not.toHaveProperty('kind');
  });

  it('keeps a revert with data on the revert channel', async () => {
    const ports = failingPorts(
      Object.assign(new Error('execution reverted'), { data: '0x12345678' }),
    );
    await expect(ports.simulateType4(baseTx)).resolves.toEqual({
      ok: false,
      revertData: '0x12345678',
    });
  });
});

describe('sendType4 broadcast', () => {
  const AUTH = {
    chainId: 421614,
    address: EOA,
    nonce: 8,
    r: ('0x0' + 'ab'.repeat(31)) as Hex,
    s: ('0x0' + 'cd'.repeat(31)) as Hex,
    yParity: 1,
  };

  it('assembles a type-4, signs its hash, and broadcasts the raw transaction', async () => {
    const requests: { method: string; params?: unknown }[] = [];
    const provider = {
      request: async (args: { method: string; params?: unknown }) => {
        requests.push(args);
        if (args.method === 'eth_chainId') return '0x66eee'; // 421614
        if (args.method === 'eth_estimateGas') return '0x100000';
        if (args.method === 'eth_gasPrice') return '0x77359400';
        if (args.method === 'secp256k1_sign') return '0x' + 'ab'.repeat(64) + '1c'; // v = 28
        if (args.method === 'eth_sendRawTransaction') {
          return '0xabc0000000000000000000000000000000000000000000000000000000000def';
        }
        throw Object.assign(new Error('The method does not exist.'), { code: -32601 });
      },
    };
    const ports = buildPorts({
      provider,
      chain: arbitrumSepolia,
      signAuthorization: async () => {
        throw new Error('no signing in this test');
      },
    });
    const hash = await ports.sendType4({
      to: EOA,
      eoa: EOA,
      chainId: 421614,
      nonce: 7,
      value: 0n,
      data: '0x1234',
      authorizationList: [AUTH],
    });
    expect(hash).toBe('0xabc0000000000000000000000000000000000000000000000000000000000def');
    // Signing asks for the raw tx hash only (no EIP-191 wrapper).
    const [signedHash] = requests.find((r) => r.method === 'secp256k1_sign')!.params as [string];
    expect(signedHash).toMatch(/^0x[0-9a-fA-F]{64}$/);
    // The broadcast carries the type-4 WITH its authorization: this is the whole point.
    const raw = (
      requests.find((r) => r.method === 'eth_sendRawTransaction')!.params as unknown[]
    )[0] as string;
    const parsed = parseTransaction(raw as Hex);
    expect(parsed.type).toBe('eip7702');
    expect(parsed.nonce).toBe(7);
    expect(parsed.authorizationList?.[0]?.address?.toLowerCase()).toBe(EOA.toLowerCase());
    expect(parsed.authorizationList?.[0]?.nonce).toBe(8);
    // The wallet's own send drops the list and broadcasts an empty type-2 — never use it.
    expect(requests.some((r) => r.method === 'eth_sendTransaction')).toBe(false);
  });

  it('honours caller fee overrides without reading the market price', async () => {
    const requests: { method: string; params?: unknown }[] = [];
    const provider = {
      request: async (args: { method: string; params?: unknown }) => {
        requests.push(args);
        if (args.method === 'secp256k1_sign') return '0x' + 'ab'.repeat(64) + '1c';
        if (args.method === 'eth_sendRawTransaction') {
          return '0xabc0000000000000000000000000000000000000000000000000000000000def';
        }
        throw Object.assign(new Error('The method does not exist.'), { code: -32601 });
      },
    };
    const ports = buildPorts({
      provider,
      chain: arbitrumSepolia,
      signAuthorization: async () => {
        throw new Error('no signing in this test');
      },
    });
    await ports.sendType4({
      to: EOA,
      eoa: EOA,
      chainId: 421614,
      nonce: 7,
      value: 0n,
      data: '0x1234',
      gasLimit: 400_000n,
      maxFeePerGas: 2_000_000_000n,
      maxPriorityFeePerGas: 1_000_000_000n,
      authorizationList: [AUTH],
    });
    const raw = (
      requests.find((r) => r.method === 'eth_sendRawTransaction')!.params as unknown[]
    )[0] as string;
    const parsed = parseTransaction(raw as Hex);
    expect(parsed.gas).toBe(400_000n);
    expect(parsed.maxFeePerGas).toBe(2_000_000_000n);
    expect(parsed.maxPriorityFeePerGas).toBe(1_000_000_000n);
    expect(requests.some((r) => r.method === 'eth_estimateGas')).toBe(false);
    expect(requests.some((r) => r.method === 'eth_gasPrice')).toBe(false);
  });
});

describe('resolveType4GasLimit', () => {
  // 1,354-char Kernel session batch calldata (approve + mint), the shape a first faucet
  // swap sends on an undelegated embedded wallet.
  const BATCH = ('0x' + '11'.repeat(676)) as Hex;
  const AUTH = {
    chainId: 421614,
    address: EOA,
    nonce: 8,
    r: ('0x' + 'ab'.repeat(32)) as Hex,
    s: ('0x' + 'cd'.repeat(32)) as Hex,
    yParity: 1,
  } as const;
  const recorder = (estimate: string, seen: unknown[][]) => ({
    request: async (args: { method: string; params?: unknown }) => {
      if (args.method === 'eth_estimateGas') {
        seen.push(args.params as unknown[]);
        return estimate;
      }
      throw new Error(`unexpected ${args.method}`);
    },
  });

  it('sizes an undelegated batch from the estimate carrying the authorizationList', async () => {
    const seen: unknown[][] = [];
    const limit = await resolveType4GasLimit({
      provider: recorder('0x28804', seen), // 165,892: the node executed the delegated batch
      chain: arbitrumSepolia,
      eoa: EOA,
      to: EOA,
      data: BATCH,
      authorizationList: [AUTH],
      authorizationCount: 1,
    });
    expect(limit).toBe(199_070n); // 165,892 x 1.2
    const tx = (seen[0] as unknown[])[0] as { authorizationList?: { chainId: string | number }[] };
    expect(tx.authorizationList).toHaveLength(1);
    // The tuple must be bound to the chain the node is executing on (EIP-7702 ignores a
    // mismatched chainId silently), so the fixture cannot drift from arbitrumSepolia.
    expect(BigInt(tx.authorizationList?.[0]?.chainId ?? 0)).toBe(BigInt(arbitrumSepolia.id));
  });

  /** Embedded-wallet transport: estimateGas drops the list (intrinsic only), eth_call
   *  keeps it. The call is the only honest measurement there. */
  const providerStrippingEstimate = (threshold: bigint) => ({
    request: async (args: { method: string; params?: unknown }) => {
      if (args.method === 'eth_estimateGas') return '0xdb02'; // 56,066 = intrinsic only
      if (args.method === 'eth_call') {
        const gas = BigInt((args.params as [{ gas: string }])[0].gas);
        if (gas >= threshold) return '0x';
        // Dateless revert = inner frame ran dry (EIP-150 63/64).
        throw new Error('execution reverted');
      }
      throw new Error(`unexpected ${args.method}`);
    },
  });

  it('measures by execution when the transport drops the list (dateless reverts = gas short)', async () => {
    // The exact production failure: estimateGas answers intrinsic, and a mid-bisection
    // a dateless revert is treated as "this bound is too small", not thrown.
    const limit = await resolveType4GasLimit({
      provider: providerStrippingEstimate(250_000n),
      chain: arbitrumSepolia,
      eoa: EOA,
      to: EOA,
      data: BATCH,
      authorizationList: [AUTH],
      authorizationCount: 1,
    });
    // ~250k measured, then buffered: never the intrinsic answer it was handed.
    expect(limit).toBeGreaterThanOrEqual(250_000n);
    expect(limit).toBeLessThan(350_000n);
  });

  it('never outgrows a revert that carries data (the batch itself is broken)', async () => {
    await expect(
      resolveType4GasLimit({
        provider: {
          request: async (args: { method: string; params?: unknown }) => {
            if (args.method === 'eth_estimateGas') return '0xdb02';
            if (args.method === 'eth_call') {
              throw Object.assign(new Error('execution reverted'), {
                data: '0x1234567812345678',
              });
            }
            throw new Error(`unexpected ${args.method}`);
          },
        },
        chain: arbitrumSepolia,
        eoa: EOA,
        to: EOA,
        data: BATCH,
        authorizationList: [AUTH],
        authorizationCount: 1,
      }),
    ).rejects.toThrow(/execution reverted/);
  });

  it('fails closed when no gas value executes the batch', async () => {
    await expect(
      resolveType4GasLimit({
        provider: {
          request: async (args: { method: string; params?: unknown }) => {
            if (args.method === 'eth_estimateGas') return '0xdb02';
            if (args.method === 'eth_call') return '0x'; // executes nothing at any gas
            throw new Error(`unexpected ${args.method}`);
          },
        },
        chain: arbitrumSepolia,
        eoa: EOA,
        to: EOA,
        data: BATCH,
        authorizationList: [AUTH],
        authorizationCount: 1,
      }),
    ).rejects.toThrow(/could not be measured/);
  });

  it('fails closed when the estimate fails and no list is available to measure with', async () => {
    await expect(
      resolveType4GasLimit({
        provider: {
          request: async (args: { method: string; params?: unknown }) => {
            if (args.method === 'eth_estimateGas') throw new Error('invalid params');
            throw new Error(`unexpected ${args.method}`);
          },
        },
        chain: arbitrumSepolia,
        eoa: EOA,
        to: EOA,
        data: BATCH,
        authorizationCount: 1,
      }),
    ).rejects.toThrow(/gas estimate unavailable/);
  });

  it('keeps the intrinsic floor when no authorization rides along (pre-sign gate)', async () => {
    const seen: unknown[][] = [];
    const limit = await resolveType4GasLimit({
      provider: recorder('0x7a9a', seen), // 31,390 — a codeless EOA answers intrinsic only
      chain: arbitrumSepolia,
      eoa: EOA,
      to: EOA,
      data: BATCH,
      authorizationCount: 1,
    });
    expect(limit).toBe(76_816n); // 21,000 + 25,000 auth + 10,816 calldata + 20,000
    const tx = (seen[0] as unknown[])[0] as { authorizationList?: unknown[] };
    expect(tx.authorizationList).toBeUndefined();
  });

  it('charges zero calldata bytes 4 gas so a valid node estimate is trusted', async () => {
    const zeroHeavy = ('0x' + '00'.repeat(1000)) as Hex;
    const limit = await resolveType4GasLimit({
      provider: recorder('0x11170', []), // 70,000 > EIP-2028 intrinsic 54,000
      chain: arbitrumSepolia,
      eoa: EOA,
      to: EOA,
      data: zeroHeavy,
      authorizationList: [AUTH],
      authorizationCount: 1,
    });
    expect(limit).toBe(84_000n); // 70,000 x 1.2
  });

  it('derives the intrinsic floor from 4/16 per calldata byte', async () => {
    const zeroHeavy = ('0x' + '00'.repeat(1000)) as Hex;
    const limit = await resolveType4GasLimit({
      provider: recorder('0x7908', []), // 31,000 — intrinsic only
      chain: arbitrumSepolia,
      eoa: EOA,
      to: EOA,
      data: zeroHeavy,
      authorizationCount: 1,
    });
    expect(limit).toBe(70_000n); // 21,000 + 25,000 auth + 4*1,000 calldata + 20,000
  });

  it('mixes 4 and 16 per calldata byte', async () => {
    const mixed = ('0x00' + 'ff'.repeat(999)) as Hex;
    const limit = await resolveType4GasLimit({
      provider: recorder('0x7908', []), // 31,000 — intrinsic only
      chain: arbitrumSepolia,
      eoa: EOA,
      to: EOA,
      data: mixed,
      authorizationCount: 1,
    });
    expect(limit).toBe(81_988n); // 21,000 + 25,000 auth + 4 + 15,984 calldata + 20,000
  });
});
