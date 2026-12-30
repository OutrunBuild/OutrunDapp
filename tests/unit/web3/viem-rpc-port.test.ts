// The server RpcPort adapter must fold independent same-chain reads issued in one round into a
// single Multicall3 aggregate3 request while keeping each leg's failure isolated and leaving
// msg.sender-scoped (`from`) calls standalone.
import { describe, expect, it } from 'vitest';
import {
  createPublicClient,
  custom,
  decodeFunctionData,
  encodeErrorResult,
  encodeFunctionResult,
  getAbiItem,
  multicall3Abi,
  parseAbi,
  toFunctionSelector,
  type Abi,
  type AbiFunction,
  type Hex,
} from 'viem';
import { mainnet } from 'viem/chains';

import type { ContractCallSpec } from '../../../lib/web3/rpc-port';
import { createViemRpcPort } from '../../../lib/web3/viem-rpc-port';

const ABI = parseAbi([
  'function alpha() view returns (uint256)',
  'function beta() view returns (uint256)',
  'function gamma(uint256 x) view returns (uint256)',
]);

const address = (byte: number): Hex => `0x${byte.toString(16).padStart(2, '0').repeat(20)}` as Hex;

const ALPHA = address(0xa1);
const BETA = address(0xb2);
const ACCOUNT = address(0xc3);

const selectorOf = (name: 'alpha' | 'beta' | 'gamma'): Hex =>
  toFunctionSelector(getAbiItem({ abi: ABI, name }) as AbiFunction);

const selectorAlpha = selectorOf('alpha');
const selectorBeta = selectorOf('beta');
const selectorGamma = selectorOf('gamma');
const aggregate3Selector = toFunctionSelector(
  getAbiItem({ abi: multicall3Abi, name: 'aggregate3' }) as AbiFunction,
);

const spec = (name: 'alpha' | 'beta', extra: Partial<ContractCallSpec> = {}): ContractCallSpec => ({
  address: name === 'alpha' ? ALPHA : BETA,
  abi: ABI as Abi,
  functionName: name,
  ...extra,
});

const gammaSpec: ContractCallSpec = {
  address: ALPHA,
  abi: ABI as Abi,
  functionName: 'gamma',
  args: [7n],
};

type RouteResult = bigint | 'revert';

function makeHarness(
  options: {
    fail?: ReadonlySet<string>;
    wireDown?: boolean;
  } = {},
) {
  const requests: Array<{
    method: string;
    params: readonly unknown[] | undefined;
    from?: string | undefined;
  }> = [];
  const routeOf = (functionName: 'alpha' | 'beta' | 'gamma'): RouteResult => {
    if (options.fail?.has(functionName)) return 'revert';
    switch (functionName) {
      case 'alpha':
        return 5n;
      case 'beta':
        return 9n;
      case 'gamma':
        return 11n;
    }
  };
  const encodeRoute = (functionName: 'alpha' | 'beta' | 'gamma', result: bigint): Hex =>
    encodeFunctionResult({ abi: ABI, functionName, result });
  const request = async ({
    method,
    params,
  }: {
    method: string;
    params?: readonly unknown[];
  }): Promise<unknown> => {
    const first = params?.[0] as { data?: Hex; from?: string } | undefined;
    requests.push({ method, params, from: first?.from });
    if (options.wireDown) throw new Error('rpc down');
    if (method !== 'eth_call') throw new Error(`unexpected method ${method}`);
    const data = first?.data;
    if (!data) throw new Error('missing eth_call data');
    if (data.startsWith(aggregate3Selector)) {
      const decoded = decodeFunctionData({ abi: multicall3Abi, data });
      const calls = decoded.args[0] as readonly { callData: Hex }[];
      const result = calls.map((inner) => {
        const selector = inner.callData.slice(0, 10) as Hex;
        const functionName =
          selector === selectorAlpha
            ? 'alpha'
            : selector === selectorBeta
              ? 'beta'
              : selector === selectorGamma
                ? 'gamma'
                : null;
        if (!functionName) return { success: false, returnData: '0x' as Hex };
        const routed = routeOf(functionName);
        return routed === 'revert'
          ? { success: false, returnData: '0x' as Hex }
          : { success: true, returnData: encodeRoute(functionName, routed) };
      });
      return encodeFunctionResult({ abi: multicall3Abi, functionName: 'aggregate3', result });
    }
    const selector = data.slice(0, 10) as Hex;
    const functionName =
      selector === selectorAlpha
        ? 'alpha'
        : selector === selectorBeta
          ? 'beta'
          : selector === selectorGamma
            ? 'gamma'
            : null;
    if (!functionName) throw new Error(`unexpected selector ${selector}`);
    const routed = routeOf(functionName);
    if (routed === 'revert') throw new Error('execution reverted');
    // The account-scoped standalone call answers the sender address, proving `from` survived.
    const result = first?.from === ACCOUNT ? 13n : routed;
    return encodeRoute(functionName, result);
  };
  const client = createPublicClient({
    chain: mainnet,
    transport: custom({ request: request as never }, { retryCount: 0 }),
    batch: { multicall: true },
  });
  return { port: createViemRpcPort(client), requests };
}

describe('createViemRpcPort aggregation', () => {
  it('folds call, multicall and probe reads issued in one round into one aggregate3 request', async () => {
    const { port, requests } = makeHarness();

    const [alpha, beta, multi, probed] = await Promise.all([
      port.call(spec('alpha')),
      port.call(spec('beta')),
      port.multicall([spec('alpha'), gammaSpec]),
      port.probe(spec('beta')),
    ]);

    expect([alpha, beta, multi, probed]).toEqual([5n, 9n, [5n, 11n], { ok: true, data: 9n }]);
    expect(requests).toHaveLength(1);
    expect(requests[0]!.method).toBe('eth_call');
    // 1 call + 1 call + 2 multicall legs + 1 probe = 5 inner calls in one outer aggregate3.
    const decoded = decodeFunctionData({
      abi: multicall3Abi,
      data: (requests[0]!.params![0] as { data: Hex }).data,
    });
    expect((decoded.args[0] as readonly unknown[]).length).toBe(5);
  });

  it('isolates a reverting leg: other same-round calls still resolve, multicall rejects', async () => {
    const { port, requests } = makeHarness({ fail: new Set(['beta']) });

    const settled = await Promise.allSettled([port.call(spec('alpha')), port.call(spec('beta'))]);
    expect(settled[0]).toMatchObject({ status: 'fulfilled', value: 5n });
    expect(settled[1]!.status).toBe('rejected');
    expect(requests).toHaveLength(1);

    // Probe converts the same revert into a structured failure.
    await expect(port.probe(spec('beta'))).resolves.toMatchObject({ ok: false });

    // multicall keeps its all-or-nothing contract.
    await expect(port.multicall([spec('alpha'), spec('beta')])).rejects.toThrow();
  });

  it('rejects every leg when the aggregate3 wire request fails', async () => {
    const { port, requests } = makeHarness({ wireDown: true });
    const settled = await Promise.allSettled([
      port.call(spec('alpha')),
      port.multicall([spec('alpha'), gammaSpec]),
      port.probe(spec('beta')),
    ]);
    expect(settled.map((entry) => entry.status)).toEqual(['rejected', 'rejected', 'fulfilled']);
    // probe folds transport failures into ok:false rather than throwing.
    expect(settled[2]).toMatchObject({ value: { ok: false } });
    expect(requests).toHaveLength(1);
  });

  it('keeps account-bearing reads standalone so msg.sender stays the scoped account', async () => {
    const { port, requests } = makeHarness();

    const [plain, scoped] = await Promise.all([
      port.call(spec('alpha')),
      port.call(spec('alpha', { account: ACCOUNT })),
    ]);

    expect(plain).toBe(5n);
    expect(scoped).toBe(13n);
    // One aggregate3 for the batched read plus one standalone eth_call carrying `from`.
    expect(requests).toHaveLength(2);
    const standalone = requests.find(
      (entry) => !(entry.params?.[0] as { data: Hex }).data.startsWith(aggregate3Selector),
    );
    expect(standalone?.from).toBe(ACCOUNT);
    const batched = requests.find((entry) =>
      (entry.params?.[0] as { data: Hex }).data.startsWith(aggregate3Selector),
    );
    const decoded = decodeFunctionData({
      abi: multicall3Abi,
      data: (batched!.params![0] as { data: Hex }).data,
    });
    expect((decoded.args[0] as readonly unknown[]).length).toBe(1);
  });

  it('keeps multicall account legs standalone while preserving order', async () => {
    const { port, requests } = makeHarness();
    const out = await port.multicall([
      spec('alpha'),
      spec('alpha', { account: ACCOUNT }),
      spec('beta'),
    ]);
    expect(out).toEqual([5n, 13n, 9n]);
    expect(
      requests.some((entry) =>
        (entry.params?.[0] as { data: Hex }).data.startsWith(aggregate3Selector),
      ),
    ).toBe(true);
    expect(requests.some((entry) => entry.from === ACCOUNT)).toBe(true);
  });
});

const REVERT_ABI = parseAbi([
  'function claim(address token) view returns (bool)',
  'error ClaimTooSoon()',
  'error Error(string)',
]);

function portRevertingWith(data: Hex) {
  const client = createPublicClient({
    chain: mainnet,
    transport: custom(
      {
        request: async (args: { method: string }) => {
          if (args.method === 'eth_call') {
            throw Object.assign(new Error('execution reverted'), { code: 3, data });
          }
          throw new Error(`unexpected ${args.method}`);
        },
      },
      { retryCount: 0 },
    ),
  });
  return createViemRpcPort(client);
}

const claimSpec: ContractCallSpec = {
  address: address(0x44),
  abi: REVERT_ABI,
  functionName: 'claim',
  args: [address(0x55)],
};

describe('createViemRpcPort probe reasons', () => {
  it('surfaces the decoded name of a named custom error', async () => {
    const data = encodeErrorResult({ abi: REVERT_ABI, errorName: 'ClaimTooSoon' });
    await expect(portRevertingWith(data).probe(claimSpec)).resolves.toEqual({
      ok: false,
      reason: 'ClaimTooSoon',
    });
  });

  it('surfaces the message of a plain revert(string)', async () => {
    const data = encodeErrorResult({
      abi: REVERT_ABI,
      errorName: 'Error',
      args: ['claim window closed'],
    });
    await expect(portRevertingWith(data).probe(claimSpec)).resolves.toEqual({
      ok: false,
      reason: 'claim window closed',
    });
  });
});
