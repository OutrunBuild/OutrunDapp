// Kernel encoder contract tests (architecture.md §6.3):
// - encodeKernelExecute always encodes the default atomic batch mode
// - execute(bytes32,bytes) encoding round-trips through the frozen Kernel ABI
// - session order is approval? → begin → Router → end
// - nested reverts decode to single-line headlines without interpolated values
import { describe, expect, it } from 'vitest';
import { decodeErrorResult, decodeFunctionData, encodeErrorResult, type Hex } from 'viem';

import { faucetAbi, kernelAbi } from '../../../lib/web3/abis';
import {
  buildSessionBatch,
  CALLTYPE_BATCH,
  decodeNestedRevert,
  encodeBatchExecutions,
  encodeKernelExecute,
  EXEC_MODE_DEFAULT,
  EXECTYPE_DEFAULT,
  type BatchExecution,
} from '../../../lib/web3/kernel';

const TARGET = '0x2222222222222222222222222222222222222222' as Hex;
const calls: BatchExecution[] = [
  { target: TARGET, value: 0n, callData: '0x1234' },
  { target: TARGET, value: 100n, callData: '0x' },
];

describe('execution mode', () => {
  it('pins CALLTYPE_BATCH / EXECTYPE_DEFAULT and the packed default mode', () => {
    expect(CALLTYPE_BATCH).toBe('0x01');
    expect(EXECTYPE_DEFAULT).toBe('0x00');
    expect(EXEC_MODE_DEFAULT).toHaveLength(66);
    expect(EXEC_MODE_DEFAULT.startsWith('0x0100')).toBe(true);
  });
});

describe('execute encoding', () => {
  it('snapshots the batch encoding bytes', () => {
    expect(encodeBatchExecutions(calls)).toMatchSnapshot();
  });

  it('round-trips execute(bytes32,bytes) through the frozen Kernel ABI', () => {
    const data = encodeKernelExecute(calls);
    const decoded = decodeFunctionData({ abi: kernelAbi, data });
    expect(decoded.functionName).toBe('execute');
    expect(decoded.args?.[0]).toBe(EXEC_MODE_DEFAULT);
    expect(decoded.args?.[1]).toBe(encodeBatchExecutions(calls));
  });
});

describe('buildSessionBatch', () => {
  const begin = { target: TARGET, value: 0n, callData: '0x01' } as BatchExecution;
  const router = { target: TARGET, value: 0n, callData: '0x02' } as BatchExecution;
  const end = { target: TARGET, value: 0n, callData: '0x03' } as BatchExecution;

  it('orders approval? → begin → Router → end', () => {
    const approval = { target: TARGET, value: 0n, callData: '0x00' } as BatchExecution;
    expect(
      buildSessionBatch({
        approval,
        beginAccountSession: begin,
        routerAction: router,
        endAccountSession: end,
      }),
    ).toEqual([approval, begin, router, end]);
    expect(
      buildSessionBatch({
        beginAccountSession: begin,
        routerAction: router,
        endAccountSession: end,
      }),
    ).toEqual([begin, router, end]);
  });

  it('orders multiple approvals before begin (two-sided liquidity)', () => {
    const first = { target: TARGET, value: 0n, callData: '0x00' } as BatchExecution;
    const second = { target: TARGET, value: 0n, callData: '0x01' } as BatchExecution;
    expect(
      buildSessionBatch({
        approval: first,
        approvals: [second],
        beginAccountSession: begin,
        routerAction: router,
        endAccountSession: end,
      }),
    ).toEqual([first, second, begin, router, end]);
  });

  it('omits the guards entirely when begin/end are absent (non-swap paths)', () => {
    expect(
      buildSessionBatch({
        approval: { target: TARGET, value: 0n, callData: '0x00' } as BatchExecution,
        routerAction: router,
      }),
    ).toEqual([{ target: TARGET, value: 0n, callData: '0x00' }, router]);
  });

  it('keeps postSessionActions inside the session and postActions after end', () => {
    const call = (tag: string) => ({ target: TARGET, value: 0n, callData: tag }) as BatchExecution;
    expect(
      buildSessionBatch({
        approvals: [call('0x01')],
        beginAccountSession: call('0x02'),
        sessionActions: [call('0x03')],
        routerAction: call('0x04'),
        postSessionActions: [call('0x05')],
        endAccountSession: call('0x06'),
        postActions: [call('0x07')],
      }).map((entry) => entry.callData),
    ).toEqual(['0x01', '0x02', '0x03', '0x04', '0x05', '0x06', '0x07']);
  });
});

describe('decodeNestedRevert', () => {
  it('maps ExecutionReverted to the batch class', () => {
    const data = encodeErrorResult({ abi: kernelAbi, errorName: 'ExecutionReverted', args: [] });
    expect(decodeNestedRevert(data)).toEqual({ kind: 'batch-reverted' });
  });

  it('maps Error(string) and Panic to their classes', () => {
    const reason = encodeErrorResult({
      abi: [{ type: 'error', name: 'Error', inputs: [{ name: 'message', type: 'string' }] }],
      errorName: 'Error',
      args: ['amount exceeds balance'],
    });
    expect(decodeNestedRevert(reason)).toEqual({ kind: 'error-string' });
    const panic = encodeErrorResult({
      abi: [{ type: 'error', name: 'Panic', inputs: [{ name: 'code', type: 'uint256' }] }],
      errorName: 'Panic',
      args: [1n],
    });
    expect(decodeNestedRevert(panic)).toEqual({ kind: 'panic' });
  });

  it('viem decodes Error/Panic against the Kernel ABI without a standard-revert fallback', () => {
    // The Kernel ABI declares neither Error nor Panic; viem's builtin matching is what
    // routes them in decodeNestedRevert's kernel decode, so pin that assumption.
    const reason = encodeErrorResult({
      abi: [{ type: 'error', name: 'Error', inputs: [{ name: 'message', type: 'string' }] }],
      errorName: 'Error',
      args: ['nope'],
    });
    expect(decodeErrorResult({ abi: kernelAbi, data: reason }).errorName).toBe('Error');
    const panic = encodeErrorResult({
      abi: [{ type: 'error', name: 'Panic', inputs: [{ name: 'code', type: 'uint256' }] }],
      errorName: 'Panic',
      args: [1n],
    });
    expect(decodeErrorResult({ abi: kernelAbi, data: panic }).errorName).toBe('Panic');
  });

  it('maps Faucet ClaimTooSoon to the claim-too-soon class', () => {
    const data = encodeErrorResult({ abi: faucetAbi, errorName: 'ClaimTooSoon' });
    expect(decodeNestedRevert(data)).toEqual({ kind: 'claim-too-soon' });
  });

  it('reports a SafeERC20 transfer failure without guessing whose balance failed', () => {
    // The same error covers a user balance/allowance shortfall (mint pulls from the user)
    // and a pool reserve shortfall (redeem pays out of the pool): the selector cannot say
    // which, so the class must stay generic.
    const data = encodeErrorResult({
      abi: [
        {
          type: 'error',
          name: 'SafeERC20FailedOperation',
          inputs: [{ name: 'token', type: 'address' }],
        },
      ],
      errorName: 'SafeERC20FailedOperation',
      args: ['0x1111111111111111111111111111111111111111'],
    });
    expect(decodeNestedRevert(data)).toEqual({ kind: 'token-transfer-failed' });
  });

  it('degrades unknown data to unknown', () => {
    expect(decodeNestedRevert('0x12345678')).toEqual({ kind: 'unknown' });
    expect(decodeNestedRevert(null)).toEqual({ kind: 'unknown' });
  });
});
