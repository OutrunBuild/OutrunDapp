import {
  decodeEventLog,
  decodeFunctionResult,
  encodeFunctionData,
  parseAbi,
  stringToHex,
  type Hex,
} from 'viem';

export type AirdropEip1193Provider = {
  request: (args: { method: string; params?: unknown }) => Promise<unknown>;
};

export type AirdropEvmErrorCode =
  | 'wrong-network'
  | 'user-rejected'
  | 'missing-wallet'
  | 'tx-failed'
  | 'tx-reverted'
  | 'verification-failed'
  | 'invalid-signature';

export class AirdropEvmError extends Error {
  readonly code: AirdropEvmErrorCode;

  constructor(code: AirdropEvmErrorCode, message: string) {
    super(message);
    this.name = 'AirdropEvmError';
    this.code = code;
  }
}

export const GENESIS_CREDIT_DISTRIBUTOR_ABI = parseAbi([
  'function claimMerkle(uint256 campaignId,uint256 amount,bytes32[] merkleProof,address to,uint256 deadline,bytes signature)',
  'function claimVoucher(uint256 poolId,bytes32 voucherId,uint256 amount,address to,uint256 deadline,bytes signature)',
  'function claimed(uint256 campaignId,address account) view returns (uint256)',
  'function usedVoucher(uint256 poolId,bytes32 voucherId) view returns (bool)',
  'event MerkleClaimed(uint256 indexed campaignId,address indexed credit,address indexed account,address to,uint256 amount)',
  'event VoucherClaimed(uint256 indexed poolId,bytes32 indexed voucherId,address indexed credit,address account,address to,uint256 amount)',
]);

export interface NormalizedLog {
  address: string;
  topics: readonly Hex[];
  data: Hex;
}

export interface NormalizedReceipt {
  txHash: Hex;
  status: 'success' | 'reverted';
  blockNumber: bigint;
  logs: readonly NormalizedLog[];
}

function asHex(value: unknown): Hex {
  if (typeof value !== 'string' || !/^0x[0-9a-fA-F]+$/.test(value)) {
    throw new AirdropEvmError('tx-failed', 'Provider returned an invalid hex value');
  }
  return value.toLowerCase() as Hex;
}

function asBytesHex(value: unknown): Hex {
  if (typeof value !== 'string' || !/^0x[0-9a-fA-F]*$/.test(value)) {
    throw new AirdropEvmError('tx-failed', 'Provider returned an invalid hex value');
  }
  return value.toLowerCase() as Hex;
}

export function isWalletUserRejection(error: unknown): boolean {
  if (error === null || typeof error !== 'object') return false;
  const record = error as { code?: unknown; message?: unknown; data?: { code?: unknown } };
  if (record.code === 4001 || record.data?.code === 4001) return true;
  return (
    typeof record.message === 'string' &&
    /user rejected|user denied|rejected the request|request cancelled|request canceled/i.test(
      record.message,
    )
  );
}

function mapProviderError(error: unknown): AirdropEvmError {
  if (error instanceof AirdropEvmError) return error;
  if (isWalletUserRejection(error)) {
    return new AirdropEvmError('user-rejected', 'User rejected the wallet request');
  }
  return new AirdropEvmError('tx-failed', 'Wallet request failed');
}

export async function readProviderChainId(provider: AirdropEip1193Provider): Promise<number> {
  const raw = await provider.request({ method: 'eth_chainId' });
  if (typeof raw === 'number' && Number.isSafeInteger(raw)) return raw;
  if (typeof raw === 'string' && /^0x[0-9a-fA-F]+$/.test(raw)) return Number(BigInt(raw));
  throw new AirdropEvmError('wrong-network', 'Wallet returned an invalid chain id');
}

export async function ensureProviderChain(
  provider: AirdropEip1193Provider,
  targetChainId: number,
  switchChain: (chainId: number) => Promise<boolean>,
): Promise<void> {
  const current = await readProviderChainId(provider);
  if (current === targetChainId) return;
  const switched = await switchChain(targetChainId);
  if (!switched) throw new AirdropEvmError('wrong-network', 'Wallet network switch was rejected');
  const after = await readProviderChainId(provider);
  if (after !== targetChainId) {
    throw new AirdropEvmError('wrong-network', 'Wallet is still on the wrong network');
  }
}

export async function signTypedDataWithProvider(
  provider: AirdropEip1193Provider,
  account: string,
  typedData: unknown,
): Promise<Hex> {
  try {
    const raw = await provider.request({
      method: 'eth_signTypedData_v4',
      params: [account, JSON.stringify(typedData)],
    });
    if (typeof raw !== 'string' || !/^0x[0-9a-fA-F]{130}$/.test(raw)) {
      throw new AirdropEvmError(
        'invalid-signature',
        'Wallet returned an invalid typed-data signature',
      );
    }
    return raw.toLowerCase() as Hex;
  } catch (error) {
    throw mapProviderError(error);
  }
}

export async function personalSignWithProvider(
  provider: AirdropEip1193Provider,
  account: string,
  message: string,
): Promise<Hex> {
  try {
    const raw = await provider.request({
      method: 'personal_sign',
      params: [stringToHex(message), account],
    });
    if (typeof raw !== 'string' || !/^0x[0-9a-fA-F]{130}$/.test(raw)) {
      throw new AirdropEvmError(
        'invalid-signature',
        'Wallet returned an invalid personal signature',
      );
    }
    return raw.toLowerCase() as Hex;
  } catch (error) {
    throw mapProviderError(error);
  }
}

export function encodeClaimMerkleData(input: {
  campaignId: string;
  amountWei: string;
  merkleProof: readonly string[];
  to: string;
  deadline: number;
  signature: string;
}): Hex {
  return encodeFunctionData({
    abi: GENESIS_CREDIT_DISTRIBUTOR_ABI,
    functionName: 'claimMerkle',
    args: [
      BigInt(input.campaignId),
      BigInt(input.amountWei),
      input.merkleProof.map((item) => item as Hex),
      input.to as Hex,
      BigInt(input.deadline),
      input.signature as Hex,
    ],
  });
}

export function encodeClaimVoucherData(input: {
  poolId: string;
  voucherId: string;
  amountWei: string;
  to: string;
  deadline: number;
  signature: string;
}): Hex {
  return encodeFunctionData({
    abi: GENESIS_CREDIT_DISTRIBUTOR_ABI,
    functionName: 'claimVoucher',
    args: [
      BigInt(input.poolId),
      input.voucherId as Hex,
      BigInt(input.amountWei),
      input.to as Hex,
      BigInt(input.deadline),
      input.signature as Hex,
    ],
  });
}

export async function sendProviderTransaction(
  provider: AirdropEip1193Provider,
  input: { from: string; to: string; data: Hex },
): Promise<Hex> {
  try {
    const raw = await provider.request({
      method: 'eth_sendTransaction',
      params: [{ from: input.from, to: input.to, data: input.data }],
    });
    if (typeof raw !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(raw)) {
      throw new AirdropEvmError('tx-failed', 'Wallet returned an invalid transaction hash');
    }
    return raw.toLowerCase() as Hex;
  } catch (error) {
    throw mapProviderError(error);
  }
}

function normalizeReceipt(raw: unknown): NormalizedReceipt | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== 'object')
    throw new AirdropEvmError('tx-failed', 'Invalid transaction receipt');
  const record = raw as {
    transactionHash?: unknown;
    status?: unknown;
    blockNumber?: unknown;
    logs?: unknown;
  };
  const txHash = asHex(record.transactionHash);
  const status = record.status === '0x1' || record.status === 'success' ? 'success' : 'reverted';
  const blockNumber =
    typeof record.blockNumber === 'string'
      ? BigInt(record.blockNumber)
      : BigInt(Number(record.blockNumber ?? 0));
  const logsRaw = Array.isArray(record.logs) ? record.logs : [];
  const logs: NormalizedLog[] = logsRaw.map((item) => {
    const log = item as { address?: unknown; topics?: unknown; data?: unknown };
    if (
      typeof log.address !== 'string' ||
      !Array.isArray(log.topics) ||
      typeof log.data !== 'string'
    ) {
      throw new AirdropEvmError('verification-failed', 'Invalid transaction log');
    }
    return {
      address: log.address.toLowerCase(),
      topics: log.topics.map((topic) => asHex(topic)),
      data: asBytesHex(log.data),
    };
  });
  return { txHash, status, blockNumber, logs };
}

async function getProviderReceipt(
  provider: AirdropEip1193Provider,
  txHash: Hex,
): Promise<NormalizedReceipt | null> {
  const raw = await provider.request({ method: 'eth_getTransactionReceipt', params: [txHash] });
  return normalizeReceipt(raw);
}

export interface WaitForReceiptOptions {
  timeoutMs?: number;
  intervalMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

const RECEIPT_REQUEST_TIMEOUT_MS = 8_000;

async function requestReceiptWithTimeout(
  provider: AirdropEip1193Provider,
  txHash: Hex,
): Promise<NormalizedReceipt | null> {
  const call = getProviderReceipt(provider, txHash);
  // A late rejection after the per-call timeout wins the race must stay handled.
  void call.catch(() => null);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), RECEIPT_REQUEST_TIMEOUT_MS);
  });
  try {
    return await Promise.race([call, timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export async function waitForProviderReceipt(
  provider: AirdropEip1193Provider,
  txHash: Hex,
  options: WaitForReceiptOptions = {},
): Promise<NormalizedReceipt> {
  const timeoutMs = options.timeoutMs ?? 180_000;
  const intervalMs = options.intervalMs ?? 1500;
  const sleep =
    options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const now = options.now ?? (() => Date.now());
  const deadline = now() + timeoutMs;
  while (true) {
    const receipt = await requestReceiptWithTimeout(provider, txHash);
    if (receipt !== null) {
      if (receipt.status === 'reverted') {
        throw new AirdropEvmError('tx-reverted', 'Transaction reverted on-chain');
      }
      return receipt;
    }
    if (now() >= deadline) {
      throw new AirdropEvmError('tx-failed', 'Transaction confirmation timed out');
    }
    await sleep(intervalMs);
  }
}

function decodeNamedEvent(
  log: NormalizedLog,
  eventName: 'MerkleClaimed' | 'VoucherClaimed',
): Record<string, unknown> | null {
  try {
    const decoded = decodeEventLog({
      abi: GENESIS_CREDIT_DISTRIBUTOR_ABI,
      eventName,
      topics: log.topics as never,
      data: log.data,
    });
    return decoded.args as unknown as Record<string, unknown>;
  } catch {
    return null;
  }
}

export function verifyMerkleClaimReceipt(
  receipt: NormalizedReceipt,
  input: {
    distributor: string;
    credit: string;
    campaignId: string;
    account: string;
    amountWei: string;
  },
): boolean {
  if (receipt.status !== 'success') return false;
  const account = input.account.toLowerCase();
  const credit = input.credit.toLowerCase();
  const distributor = input.distributor.toLowerCase();
  const amount = BigInt(input.amountWei);
  const campaignId = BigInt(input.campaignId);
  return receipt.logs.some((log) => {
    if (log.address !== distributor) return false;
    const args = decodeNamedEvent(log, 'MerkleClaimed');
    if (args === null) return false;
    return (
      BigInt(String(args.campaignId)) === campaignId &&
      String(args.credit).toLowerCase() === credit &&
      String(args.account).toLowerCase() === account &&
      String(args.to).toLowerCase() === account &&
      BigInt(String(args.amount)) === amount
    );
  });
}

export function verifyVoucherClaimReceipt(
  receipt: NormalizedReceipt,
  input: {
    distributor: string;
    credit: string;
    poolId: string;
    voucherId: string;
    account: string;
    amountWei: string;
  },
): boolean {
  if (receipt.status !== 'success') return false;
  const account = input.account.toLowerCase();
  const credit = input.credit.toLowerCase();
  const distributor = input.distributor.toLowerCase();
  const voucherId = input.voucherId.toLowerCase();
  const amount = BigInt(input.amountWei);
  const poolId = BigInt(input.poolId);
  return receipt.logs.some((log) => {
    if (log.address !== distributor) return false;
    const args = decodeNamedEvent(log, 'VoucherClaimed');
    if (args === null) return false;
    return (
      BigInt(String(args.poolId)) === poolId &&
      String(args.voucherId).toLowerCase() === voucherId &&
      String(args.credit).toLowerCase() === credit &&
      String(args.account).toLowerCase() === account &&
      String(args.to).toLowerCase() === account &&
      BigInt(String(args.amount)) === amount
    );
  });
}

async function providerCall(provider: AirdropEip1193Provider, to: string, data: Hex): Promise<Hex> {
  try {
    const raw = await provider.request({ method: 'eth_call', params: [{ to, data }, 'latest'] });
    if (typeof raw !== 'string' || !/^0x[0-9a-fA-F]*$/.test(raw)) {
      throw new AirdropEvmError('verification-failed', 'Invalid eth_call response');
    }
    return raw as Hex;
  } catch (error) {
    if (error instanceof AirdropEvmError) throw error;
    throw new AirdropEvmError('verification-failed', 'On-chain readback failed');
  }
}

export async function verifyMerkleClaimOnChain(
  provider: AirdropEip1193Provider,
  input: {
    distributor: string;
    credit: string;
    campaignId: string;
    account: string;
    amountWei: string;
    txHash: Hex;
  },
): Promise<NormalizedReceipt> {
  const receipt = await waitForProviderReceipt(provider, input.txHash);
  if (!verifyMerkleClaimReceipt(receipt, input)) {
    throw new AirdropEvmError('verification-failed', 'MerkleClaimed event was not verified');
  }
  const data = encodeFunctionData({
    abi: GENESIS_CREDIT_DISTRIBUTOR_ABI,
    functionName: 'claimed',
    args: [BigInt(input.campaignId), input.account as Hex],
  });
  const raw = await providerCall(provider, input.distributor, data);
  let claimed: bigint;
  try {
    claimed = decodeFunctionResult({
      abi: GENESIS_CREDIT_DISTRIBUTOR_ABI,
      functionName: 'claimed',
      data: raw,
    }) as bigint;
  } catch {
    throw new AirdropEvmError('verification-failed', 'claimed readback failed');
  }
  if (claimed !== BigInt(input.amountWei)) {
    throw new AirdropEvmError('verification-failed', 'claimed readback does not match allocation');
  }
  return receipt;
}

export async function verifyVoucherClaimOnChain(
  provider: AirdropEip1193Provider,
  input: {
    distributor: string;
    credit: string;
    poolId: string;
    voucherId: string;
    account: string;
    amountWei: string;
    txHash: Hex;
  },
): Promise<NormalizedReceipt> {
  const receipt = await waitForProviderReceipt(provider, input.txHash);
  if (!verifyVoucherClaimReceipt(receipt, input)) {
    throw new AirdropEvmError('verification-failed', 'VoucherClaimed event was not verified');
  }
  const data = encodeFunctionData({
    abi: GENESIS_CREDIT_DISTRIBUTOR_ABI,
    functionName: 'usedVoucher',
    args: [BigInt(input.poolId), input.voucherId as Hex],
  });
  const raw = await providerCall(provider, input.distributor, data);
  let used: boolean;
  try {
    used = decodeFunctionResult({
      abi: GENESIS_CREDIT_DISTRIBUTOR_ABI,
      functionName: 'usedVoucher',
      data: raw,
    }) as boolean;
  } catch {
    throw new AirdropEvmError('verification-failed', 'usedVoucher readback failed');
  }
  if (!used) throw new AirdropEvmError('verification-failed', 'usedVoucher readback is false');
  return receipt;
}
