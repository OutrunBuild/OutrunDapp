// Regression lock for the RUN_NET_REPRO claim-center test itself (b39-7): the gated test
// must fail when the standalone scoped read silently returns 0 while the launcher ledger
// shows a vested, unclaimed preorder position, and must fail loudly (not log-and-pass) on a
// sample that cannot exercise the regression. Runs the real gated file against a local mock
// JSON-RPC that serves the silent-zero signature.
import { describe, expect, it } from 'vitest';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { encodeFunctionResult, parseAbi, toFunctionSelector, toHex } from 'viem';

import {
  preorderSettlementTimestampSlot,
  preorderSettledMemecoinSlot,
  preorderStateEntrySlot,
  preorderTotalFundsSlot,
  preorderVestingDurationSlot,
} from '../../lib/web3/claim-slots';
import { CURRENT_ABI_VERSION } from '../../scripts/deployment-schema.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const launcherAbi = JSON.parse(
  readFileSync(
    `${repoRoot}/contracts/abi/${CURRENT_ABI_VERSION}/MemeverseLauncherUpgradeable.json`,
    'utf8',
  ),
);
const MULTICALL3 = '0xca11bde05977b3631167028862be2a173976ca11';
const MULTICALL3_ABI = parseAbi([
  'function aggregate3((address target, bool allowFailure, bytes callData)[] calls) payable returns ((bool success, bytes returnData)[] returnData)',
]);
const word = (value: bigint) => ('0x' + value.toString(16).padStart(64, '0')) as `0x${string}`;
const CLAIMABLE = toFunctionSelector('claimablePreorderMemecoin(uint256)');
const USER_PREORDER = toFunctionSelector('userPreorderData(uint256,address)');

const VERSE = 1n;
const DURATION = 86_400n;
const TOTAL_FUNDS = 1_000_000n;
const SETTLED_MEMECOIN = 500_000n;
const SETTLEMENT_TIMESTAMP = 1_700_000_000n; // well in the past: fully vested

const slots = new Map<string, string>([
  [toHex(preorderVestingDurationSlot(), { size: 32 }), word(DURATION)],
  [toHex(preorderTotalFundsSlot(VERSE), { size: 32 }), word(TOTAL_FUNDS)],
  [toHex(preorderSettledMemecoinSlot(VERSE), { size: 32 }), word(SETTLED_MEMECOIN)],
  [toHex(preorderSettlementTimestampSlot(VERSE), { size: 32 }), word(SETTLEMENT_TIMESTAMP)],
]);

function handleRpc(parsed: unknown, userFunds: bigint): unknown {
  const one = (rpc: { id: unknown; method: string; params?: unknown[] }) => {
    const { id, method, params } = rpc;
    if (method === 'eth_call') {
      const tx = params?.[0] as { to?: string; data?: string };
      const data = String(tx?.data ?? '');
      if (String(tx?.to ?? '').toLowerCase() === MULTICALL3) {
        return {
          jsonrpc: '2.0',
          id,
          result: encodeFunctionResult({
            abi: MULTICALL3_ABI,
            functionName: 'aggregate3',
            result: [{ success: true, returnData: word(0n) }],
          }),
        };
      }
      if (data.startsWith(CLAIMABLE)) return { jsonrpc: '2.0', id, result: word(0n) };
      if (data.startsWith(USER_PREORDER)) {
        return {
          jsonrpc: '2.0',
          id,
          result: encodeFunctionResult({
            abi: launcherAbi,
            functionName: 'userPreorderData',
            result: [userFunds, 0n, false],
          }),
        };
      }
      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32000, message: `unexpected eth_call ${data}` },
      };
    }
    if (method === 'eth_getStorageAt') {
      const slot = String(params?.[1] ?? '').toLowerCase();
      return { jsonrpc: '2.0', id, result: slots.get(slot) ?? '0x0' };
    }
    if (method === 'eth_chainId') return { jsonrpc: '2.0', id, result: '0x1' };
    return { jsonrpc: '2.0', id, result: '0x0' };
  };
  return Array.isArray(parsed) ? parsed.map(one) : one(parsed as Parameters<typeof one>[0]);
}

async function runGatedSuite(userFunds: bigint): Promise<{
  status: number | null;
  stdout: string;
  stderr: string;
}> {
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      try {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(handleRpc(JSON.parse(body), userFunds)));
      } catch (error) {
        res.writeHead(500, { 'content-type': 'text/plain' });
        res.end(String(error));
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  const env: Record<string, string | undefined> = {
    ...process.env,
    RUN_NET_REPRO: '1',
    CLAIM_NET_RPC: `http://127.0.0.1:${port}`,
    CLAIM_NET_LAUNCHER: '0x00000000000000000000000000000000000000a1',
    CLAIM_NET_ACCOUNT: '0x00000000000000000000000000000000000000cc',
    CLAIM_NET_VERSE: VERSE.toString(),
  };
  for (const key of Object.keys(env)) {
    if (key.startsWith('VITEST')) delete env[key];
  }
  try {
    return await new Promise((resolve, reject) => {
      const child = spawn(
        process.execPath,
        ['node_modules/vitest/vitest.mjs', 'run', 'tests/unit/data/claim-center-net.test.ts'],
        { cwd: repoRoot, env: env as NodeJS.ProcessEnv },
      );
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (chunk) => (stdout += chunk));
      child.stderr.on('data', (chunk) => (stderr += chunk));
      child.on('error', reject);
      child.on('close', (status) => resolve({ status, stdout, stderr }));
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe('p14-b39-7 claim-center scoped-read regression lock', () => {
  it('derives PreorderState field offsets from the shared claim slots', () => {
    expect(preorderTotalFundsSlot(VERSE)).toBe(preorderStateEntrySlot(VERSE));
    expect(preorderSettledMemecoinSlot(VERSE)).toBe(preorderStateEntrySlot(VERSE) + 1n);
    expect(preorderSettlementTimestampSlot(VERSE)).toBe(preorderStateEntrySlot(VERSE) + 2n);
  });

  it('fails when the scoped read returns 0 for a fully-vested unclaimed position', async () => {
    // funds = totalFunds: purchased = settledMemecoin = 500,000, claimed = 0 -> expected 500,000.
    const result = await runGatedSuite(TOTAL_FUNDS);
    const output = `${result.stdout}\n${result.stderr}`;
    expect(result.status, `output:\n${output}`).not.toBe(0);
    expect(output).toMatch(/expected 0n to be 500000n/);
    expect(output).not.toMatch(/sample does not exercise the regression/);
  }, 60_000);

  it('fails loudly on a sample that cannot exercise the regression', async () => {
    const result = await runGatedSuite(0n);
    const output = `${result.stdout}\n${result.stderr}`;
    expect(result.status, `output:\n${output}`).not.toBe(0);
    expect(output).toMatch(/sample does not exercise the regression/);
  }, 60_000);
});
