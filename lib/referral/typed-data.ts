import { getAddress, type Hex } from 'viem';

export const REFERRAL_DOMAIN_NAME = 'OutrunReferral';
export const REFERRAL_DOMAIN_VERSION = '1';
export const REFERRAL_CREATE_ACTION = 'CREATE_REFERRAL_CODE';
export const REFERRAL_DEFAULT_DEADLINE_TTL_SECONDS = 300;

export const CREATE_REFERRAL_CODE_TYPES = {
  EIP712Domain: [
    { name: 'name', type: 'string' },
    { name: 'version', type: 'string' },
    { name: 'chainId', type: 'uint256' },
  ],
  CreateReferralCode: [
    { name: 'appDomain', type: 'string' },
    { name: 'account', type: 'address' },
    { name: 'action', type: 'string' },
    { name: 'nonce', type: 'bytes32' },
    { name: 'deadline', type: 'uint256' },
  ],
} as const;

export type ReferralEip1193Provider = {
  request: (args: { method: string; params?: unknown }) => Promise<unknown>;
};

export type ReferralSignErrorCode = 'user-rejected' | 'wrong-network' | 'sign-failed';

export class ReferralSignError extends Error {
  readonly code: ReferralSignErrorCode;

  constructor(code: ReferralSignErrorCode, message: string) {
    super(message);
    this.name = 'ReferralSignError';
    this.code = code;
  }
}

export function randomBytes32Hex(): Hex {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let hex = '0x';
  for (const b of bytes) {
    hex += b.toString(16).padStart(2, '0');
  }
  return hex as Hex;
}

export function buildCreateReferralCodeTypedData(input: {
  appDomain: string;
  account: string;
  chainId: number;
  nonce: Hex;
  deadline: number;
}) {
  const checksummed = getAddress(input.account);
  return {
    types: CREATE_REFERRAL_CODE_TYPES,
    primaryType: 'CreateReferralCode' as const,
    domain: {
      name: REFERRAL_DOMAIN_NAME,
      version: REFERRAL_DOMAIN_VERSION,
      chainId: input.chainId,
    },
    message: {
      appDomain: input.appDomain,
      account: checksummed,
      action: REFERRAL_CREATE_ACTION,
      nonce: input.nonce,
      deadline: input.deadline,
    },
  };
}

function isUserRejection(error: unknown): boolean {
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

export async function readReferralProviderChainId(
  provider: ReferralEip1193Provider,
): Promise<number> {
  const raw = await provider.request({ method: 'eth_chainId' });
  if (typeof raw === 'number' && Number.isSafeInteger(raw) && raw > 0) return raw;
  if (typeof raw === 'string' && /^0x[0-9a-fA-F]+$/.test(raw)) {
    const parsed = Number(BigInt(raw));
    if (Number.isSafeInteger(parsed) && parsed > 0) return parsed;
  }
  throw new ReferralSignError('wrong-network', 'Wallet returned an invalid chain id');
}

export async function signCreateReferralCode(
  provider: ReferralEip1193Provider,
  input: {
    appDomain: string;
    account: string;
    chainId: number;
    nonce: Hex;
    deadline: number;
  },
): Promise<Hex> {
  const typedData = buildCreateReferralCodeTypedData(input);
  try {
    const raw = await provider.request({
      method: 'eth_signTypedData_v4',
      params: [typedData.message.account, JSON.stringify(typedData)],
    });
    if (typeof raw !== 'string' || !/^0x[0-9a-fA-F]{130}$/.test(raw)) {
      throw new ReferralSignError('sign-failed', 'Wallet returned an invalid signature');
    }
    return raw.toLowerCase() as Hex;
  } catch (error) {
    if (error instanceof ReferralSignError) throw error;
    if (isUserRejection(error)) {
      throw new ReferralSignError('user-rejected', 'User rejected the signature request');
    }
    throw new ReferralSignError('sign-failed', 'Signature request failed');
  }
}
