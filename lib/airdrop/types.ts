import { z } from 'zod';

export const AIRDROP_STATUSES = [
  'active',
  'paused',
  'not_started',
  'ended',
  'unavailable',
] as const;
export type AirdropStatus = (typeof AIRDROP_STATUSES)[number];

export const AIRDROP_ERROR_CODES = [
  'INVALID_REQUEST',
  'INVALID_SIGNATURE',
  'INTENT_EXPIRED',
  'INTENT_REPLAY',
  'ELIGIBILITY_NOT_FOUND',
  'CHAIN_NOT_SUPPORTED',
  'CHAIN_LOCK_CONFLICT',
  'SNAPSHOT_NOT_ACTIVE',
  'CAMPAIGN_NOT_ACTIVE',
  'CAMPAIGN_PAUSED',
  'CAMPAIGN_NOT_STARTED',
  'CAMPAIGN_ENDED',
  'LOCKED_CHAIN_DISABLED',
  'NO_ACTIVE_CHAIN',
  'ALREADY_CLAIMED',
  'SOLANA_BINDING_CONFLICT',
  'SOLANA_BINDING_NOT_FOUND',
  'VOUCHER_NOT_FOUND',
  'VOUCHER_ALREADY_USED',
  'VOUCHER_POOL_PAUSED',
  'TX_PENDING',
  'TX_VERIFICATION_FAILED',
  'SIGNER_UNAVAILABLE',
  'RPC_UNAVAILABLE',
  'CONFIG_MISMATCH',
  'RATE_LIMITED',
  'UNAUTHORIZED',
  'NOT_FOUND',
] as const;
export type AirdropErrorCode = (typeof AIRDROP_ERROR_CODES)[number];

export const ACCOUNT_REASON_CODES = [
  'SNAPSHOT_NOT_ACTIVE',
  'ELIGIBILITY_NOT_FOUND',
  'ALREADY_CLAIMED',
  'SIGNER_UNAVAILABLE',
  'CONFIG_MISMATCH',
  'RPC_UNAVAILABLE',
  'LOCKED_CHAIN_DISABLED',
  'CAMPAIGN_PAUSED',
  'CAMPAIGN_NOT_STARTED',
  'CAMPAIGN_ENDED',
  'NO_ACTIVE_CHAIN',
] as const;
export type AccountReasonCode = (typeof ACCOUNT_REASON_CODES)[number];

const evmAddress = z.string().regex(/^0x[0-9a-fA-F]{40}$/, 'invalid EVM address');
const bytes32Hex = z.string().regex(/^0x[0-9a-fA-F]{64}$/, 'invalid bytes32 hex');
const signature65 = z.string().regex(/^0x[0-9a-fA-F]{130}$/, 'invalid 65-byte signature');
const signature64 = z.string().regex(/^0x[0-9a-fA-F]{128}$/, 'invalid 64-byte signature');
const decimalWei = z.string().regex(/^[0-9]{1,78}$/, 'invalid decimal wei amount');
const decimalUsd = z.string().regex(/^[0-9]+(?:\.[0-9]+)?$/, 'invalid decimal USD amount');
const unixSeconds = z.number().int().nonnegative();
const protocolChain = z.enum(['ethereum', 'bsc', 'base']);

export const airdropClaimChainSchema = z.object({
  key: z.enum(['ethereum', 'bsc', 'base']),
  chainId: z.number().int().positive(),
  displayName: z.string().min(1),
  enabled: z.literal(true),
  status: z.enum(AIRDROP_STATUSES),
  distributor: evmAddress,
  credit: evmAddress,
  startTime: unixSeconds,
  endTime: unixSeconds,
  capWei: decimalWei,
});

export const airdropConfigSchema = z
  .object({
    environment: z.literal('testnet'),
    appDomain: z.string().min(1),
    tokenSymbol: z.literal('crUUSD'),
    decimals: z.literal(18),
    campaignId: z.literal('1'),
    campaignStatus: z.enum(AIRDROP_STATUSES),
    poolId: z.literal('1'),
    claimChains: z.array(airdropClaimChainSchema).min(1),
    solana: z.object({
      enabled: z.boolean(),
      wallet: z.literal('phantom'),
      status: z.enum(AIRDROP_STATUSES),
      claimChainId: z.number().int().positive().nullable(),
      poolId: z.string().regex(/^[0-9]{1,78}$/),
      capWei: decimalWei,
    }),
  })
  .superRefine((value, ctx) => {
    const seen = new Set<number>();
    for (const [index, chain] of value.claimChains.entries()) {
      if (seen.has(chain.chainId)) {
        ctx.addIssue({ code: 'custom', path: ['claimChains', index], message: 'duplicate chain' });
      }
      seen.add(chain.chainId);
      const expectedKey =
        chain.chainId === 11155111 ? 'ethereum' : chain.chainId === 84532 ? 'base' : null;
      if (expectedKey === null || chain.key !== expectedKey) {
        ctx.addIssue({
          code: 'custom',
          path: ['claimChains', index, 'chainId'],
          message: 'chain is not an enabled Season 1 testnet claim chain',
        });
      }
    }
    if (value.solana.enabled && value.solana.claimChainId !== 11155111) {
      ctx.addIssue({
        code: 'custom',
        path: ['solana', 'claimChainId'],
        message: 'Solana vouchers claim on Ethereum Sepolia',
      });
    }
  });
export type AirdropConfig = z.infer<typeof airdropConfigSchema>;
export type AirdropClaimChain = z.infer<typeof airdropClaimChainSchema>;

export const airdropAllocationSchema = z.object({
  amountUsd: decimalUsd,
  amountWei: decimalWei,
  tier: z.string().min(1),
  primaryChain: protocolChain,
  protocols: z.array(z.string()),
});

export const airdropSolanaVoucherSchema = z.object({
  solanaAddress: z.string().min(1),
  voucherId: bytes32Hex,
  amountUsd: decimalUsd,
  amountWei: decimalWei,
  tier: z.string().min(1),
  protocols: z.array(z.string()),
  claimChainId: z.literal(11155111),
  status: z.enum(['unclaimed', 'claimed']),
  txHash: bytes32Hex.nullable(),
});

export const airdropAccountSchema = z
  .object({
    environment: z.literal('testnet'),
    campaignId: z.literal('1'),
    snapshotUtc: z.string().nullable(),
    account: evmAddress,
    eligible: z.boolean(),
    claimable: z.boolean(),
    reasonCode: z.enum(ACCOUNT_REASON_CODES).nullable(),
    allocation: airdropAllocationSchema.nullable(),
    defaultTargetChainId: z.number().int().positive().nullable(),
    lock: z
      .object({
        targetChainId: z.number().int().positive(),
        lockedAt: z.string().min(1),
      })
      .nullable(),
    claimed: z.object({
      status: z.enum(['unclaimed', 'claimed']),
      chainId: z.number().int().positive().nullable(),
      txHash: bytes32Hex.nullable(),
    }),
  })
  .superRefine((value, ctx) => {
    if (value.eligible && value.allocation === null) {
      ctx.addIssue({
        code: 'custom',
        path: ['allocation'],
        message: 'eligible account requires allocation',
      });
    }
    if (!value.eligible && value.allocation !== null) {
      ctx.addIssue({
        code: 'custom',
        path: ['allocation'],
        message: 'ineligible account cannot carry allocation',
      });
    }
    if (value.claimable && value.reasonCode !== null) {
      ctx.addIssue({
        code: 'custom',
        path: ['reasonCode'],
        message: 'claimable account must have null reasonCode',
      });
    }
    if (!value.claimable && (value.reasonCode === null || value.reasonCode.length === 0)) {
      ctx.addIssue({
        code: 'custom',
        path: ['reasonCode'],
        message: 'non-claimable account requires reasonCode',
      });
    }
    if (value.claimed.status === 'unclaimed' && value.claimed.txHash !== null) {
      ctx.addIssue({
        code: 'custom',
        path: ['claimed', 'txHash'],
        message: 'unclaimed account cannot carry txHash',
      });
    }
    if (value.claimed.status === 'unclaimed' && value.claimed.chainId !== null) {
      ctx.addIssue({
        code: 'custom',
        path: ['claimed', 'chainId'],
        message: 'unclaimed account cannot carry chainId',
      });
    }
    if (value.claimed.status === 'claimed' && value.claimed.chainId === null) {
      ctx.addIssue({
        code: 'custom',
        path: ['claimed', 'chainId'],
        message: 'claimed account requires chainId',
      });
    }
  });
export type AirdropAccount = z.infer<typeof airdropAccountSchema>;
export type AirdropSolanaVoucher = z.infer<typeof airdropSolanaVoucherSchema>;

export const airdropAccountVouchersRequestSchema = z.object({
  account: evmAddress,
  chainId: z.number().int().positive(),
  appDomain: z.string().min(1),
  environment: z.literal('testnet'),
  nonce: bytes32Hex,
  deadline: unixSeconds,
  signature: signature65,
});

export const airdropAccountVouchersResponseSchema = z
  .object({
    environment: z.literal('testnet'),
    poolId: z.literal('1'),
    account: evmAddress,
    solanaVouchers: z.array(airdropSolanaVoucherSchema),
  })
  .superRefine((value, ctx) => {
    for (const [index, voucher] of value.solanaVouchers.entries()) {
      if (voucher.status === 'unclaimed' && voucher.txHash !== null) {
        ctx.addIssue({
          code: 'custom',
          path: ['solanaVouchers', index, 'txHash'],
          message: 'unclaimed voucher cannot carry txHash',
        });
      }
      if (voucher.status === 'claimed' && voucher.txHash === null) {
        ctx.addIssue({
          code: 'custom',
          path: ['solanaVouchers', index, 'txHash'],
          message: 'claimed voucher requires txHash',
        });
      }
    }
  });
export type AirdropAccountVouchersResponse = z.infer<typeof airdropAccountVouchersResponseSchema>;

export const airdropSolanaAllocationSchema = z.object({
  amountUsd: decimalUsd,
  amountWei: decimalWei,
  tier: z.string().min(1),
  protocols: z.array(z.string()),
});

export const airdropSolanaAccountSchema = z
  .object({
    environment: z.literal('testnet'),
    poolId: z.literal('1'),
    solanaAddress: z.string().min(1),
    eligible: z.boolean(),
    allocation: airdropSolanaAllocationSchema.nullable(),
  })
  .superRefine((value, ctx) => {
    if (value.eligible && value.allocation === null) {
      ctx.addIssue({
        code: 'custom',
        path: ['allocation'],
        message: 'eligible requires allocation',
      });
    }
    if (!value.eligible && value.allocation !== null) {
      ctx.addIssue({
        code: 'custom',
        path: ['allocation'],
        message: 'ineligible carries allocation',
      });
    }
  });
export type AirdropSolanaAccount = z.infer<typeof airdropSolanaAccountSchema>;

export const airdropSolanaLookupRequestSchema = z.object({
  poolId: z.literal('1'),
  solanaAddress: z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/, 'invalid Solana address'),
  appDomain: z.string().min(1),
  environment: z.literal('testnet'),
  nonce: bytes32Hex,
  deadline: unixSeconds,
  solanaSignature: signature64,
});

export const airdropSolanaLookupResponseSchema = z
  .object({
    environment: z.literal('testnet'),
    poolId: z.literal('1'),
    solanaAddress: z.string().min(1),
    bound: z.boolean(),
    binding: z
      .object({
        evmAddress: evmAddress,
        claimChainId: z.literal(11155111),
        boundAt: z.string().min(1),
      })
      .nullable(),
    voucher: z
      .object({
        voucherId: bytes32Hex,
        claimChainId: z.literal(11155111),
        status: z.enum(['unclaimed', 'claimed']),
        txHash: bytes32Hex.nullable(),
      })
      .nullable(),
  })
  .superRefine((value, ctx) => {
    if (value.bound && value.binding === null) {
      ctx.addIssue({ code: 'custom', path: ['binding'], message: 'bound lookup requires binding' });
    }
    if (!value.bound && value.binding !== null) {
      ctx.addIssue({
        code: 'custom',
        path: ['binding'],
        message: 'unbound lookup cannot carry binding',
      });
    }
    if (value.voucher !== null && value.binding === null) {
      ctx.addIssue({ code: 'custom', path: ['voucher'], message: 'voucher requires binding' });
    }
    if (value.voucher?.status === 'claimed' && value.voucher.txHash === null) {
      ctx.addIssue({
        code: 'custom',
        path: ['voucher', 'txHash'],
        message: 'claimed voucher requires txHash',
      });
    }
    if (value.voucher?.status === 'unclaimed' && value.voucher.txHash !== null) {
      ctx.addIssue({
        code: 'custom',
        path: ['voucher', 'txHash'],
        message: 'unclaimed voucher has txHash',
      });
    }
  });
export type AirdropSolanaLookupResponse = z.infer<typeof airdropSolanaLookupResponseSchema>;

export const merkleAuthorizationSchema = z.object({
  lock: z.object({
    campaignId: z.literal('1'),
    account: evmAddress,
    targetChainId: z.number().int().positive(),
    lockedAt: z.string().min(1),
  }),
  authorization: z.object({
    mode: z.literal('merkle_signer'),
    chainId: z.number().int().positive(),
    campaignId: z.literal('1'),
    verifyingContract: evmAddress,
    credit: evmAddress,
    account: evmAddress,
    amountUsd: decimalUsd,
    amountWei: decimalWei,
    merkleProof: z.array(bytes32Hex),
    deadline: unixSeconds,
    signature: signature65,
  }),
});
export type MerkleAuthorizationResponse = z.infer<typeof merkleAuthorizationSchema>;

export const voucherAuthorizationSchema = z.object({
  authorization: z.object({
    mode: z.literal('voucher'),
    chainId: z.number().int().positive(),
    poolId: z.literal('1'),
    voucherId: bytes32Hex,
    verifyingContract: evmAddress,
    credit: evmAddress,
    account: evmAddress,
    amountUsd: decimalUsd,
    amountWei: decimalWei,
    deadline: unixSeconds,
    signature: signature65,
  }),
});
export type VoucherAuthorizationResponse = z.infer<typeof voucherAuthorizationSchema>;

export const solanaBindingResponseSchema = z.object({
  binding: z.object({
    poolId: z.literal('1'),
    solanaAddress: z.string().min(1),
    evmAddress: evmAddress,
    claimChainId: z.number().int().positive(),
    voucherId: bytes32Hex,
    amountUsd: decimalUsd,
    amountWei: decimalWei,
    boundAt: z.string().min(1),
  }),
});
export type SolanaBindingResponse = z.infer<typeof solanaBindingResponseSchema>;

export const merkleClaimResponseSchema = z.object({
  campaignId: z.literal('1'),
  account: evmAddress,
  chainId: z.number().int().positive(),
  status: z.literal('claimed'),
  txHash: bytes32Hex,
  blockNumber: z.string().regex(/^[0-9]+$/),
  amountWei: decimalWei,
});
export type MerkleClaimResponse = z.infer<typeof merkleClaimResponseSchema>;

export const voucherClaimResponseSchema = z.object({
  poolId: z.literal('1'),
  voucherId: bytes32Hex,
  account: evmAddress,
  chainId: z.number().int().positive(),
  status: z.literal('claimed'),
  txHash: bytes32Hex,
  blockNumber: z.string().regex(/^[0-9]+$/),
  amountWei: decimalWei,
});
export type VoucherClaimResponse = z.infer<typeof voucherClaimResponseSchema>;

export const merkleAuthorizationRequestSchema = z.object({
  campaignId: z.literal('1'),
  account: evmAddress,
  targetChainId: z.number().int().positive(),
  appDomain: z.string().min(1),
  environment: z.literal('testnet'),
  nonce: bytes32Hex,
  deadline: unixSeconds,
  signature: signature65,
});

export const merkleClaimRequestSchema = z.object({
  campaignId: z.literal('1'),
  chainId: z.number().int().positive(),
  account: evmAddress,
  txHash: bytes32Hex,
});

export const solanaBindingRequestSchema = z.object({
  poolId: z.literal('1'),
  solanaAddress: z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/, 'invalid Solana address'),
  evmAddress: evmAddress,
  targetChainId: z.number().int().positive(),
  appDomain: z.string().min(1),
  environment: z.literal('testnet'),
  nonce: bytes32Hex,
  deadline: unixSeconds,
  evmSignature: signature65,
  solanaSignature: signature64,
});

export const voucherAuthorizationRequestSchema = z.object({
  poolId: z.literal('1'),
  voucherId: bytes32Hex,
  account: evmAddress,
  targetChainId: z.number().int().positive(),
  appDomain: z.string().min(1),
  environment: z.literal('testnet'),
  nonce: bytes32Hex,
  deadline: unixSeconds,
  signature: signature65,
});

export const voucherClaimRequestSchema = z.object({
  poolId: z.literal('1'),
  voucherId: bytes32Hex,
  account: evmAddress,
  chainId: z.number().int().positive(),
  txHash: bytes32Hex,
});

export const airdropErrorEnvelopeSchema = z.object({
  error: z.object({
    code: z.string().min(1),
    message: z.string(),
    details: z.record(z.string(), z.unknown()).optional().default({}),
  }),
  requestId: z.string().min(1),
});

/** Server-validated config must agree with the Claim API deployment domain/environment. */
export function validateConfigAgainstServer(
  config: AirdropConfig,
  server: { appDomain: string; environment: string },
): AirdropConfig {
  if (config.appDomain !== server.appDomain || config.environment !== server.environment) {
    throw new Error('config-mismatch');
  }
  if (config.poolId !== '1' || (config.solana.enabled && config.solana.poolId !== '1')) {
    throw new Error('config-mismatch');
  }
  for (const chain of config.claimChains) {
    if (chain.chainId === 421614 || chain.chainId === 97) throw new Error('config-mismatch');
    if (chain.chainId === 11155111 && chain.key !== 'ethereum') throw new Error('config-mismatch');
    if (chain.chainId === 84532 && chain.key !== 'base') throw new Error('config-mismatch');
  }
  if (config.solana.enabled) {
    if (config.solana.wallet !== 'phantom') throw new Error('config-mismatch');
    if (config.solana.claimChainId !== 11155111) throw new Error('config-mismatch');
    if (!config.claimChains.some((chain) => chain.chainId === config.solana.claimChainId)) {
      throw new Error('config-mismatch');
    }
  } else if (config.solana.claimChainId !== null) {
    throw new Error('config-mismatch');
  }
  return config;
}

/** Validate an authorization response against the config target chain (distributor/credit match). */
export function validateMerkleAuthorizationAgainstConfig(
  response: MerkleAuthorizationResponse,
  config: AirdropConfig,
  expected: { account: string; targetChainId: number; deadline: number },
): MerkleAuthorizationResponse {
  const chain = config.claimChains.find((item) => item.chainId === expected.targetChainId);
  if (!chain) throw new Error('chain-not-supported');
  const authorization = response.authorization;
  if (
    authorization.chainId !== chain.chainId ||
    authorization.verifyingContract.toLowerCase() !== chain.distributor.toLowerCase() ||
    authorization.credit.toLowerCase() !== chain.credit.toLowerCase() ||
    authorization.account.toLowerCase() !== expected.account.toLowerCase() ||
    authorization.deadline !== expected.deadline ||
    response.lock.targetChainId !== chain.chainId ||
    response.lock.account.toLowerCase() !== expected.account.toLowerCase()
  ) {
    throw new Error('authorization-mismatch');
  }
  return response;
}

export function validateVoucherAuthorizationAgainstConfig(
  response: VoucherAuthorizationResponse,
  config: AirdropConfig,
  expected: { account: string; voucherId: string; deadline: number },
): VoucherAuthorizationResponse {
  const chainId = config.solana.claimChainId;
  const chain = config.claimChains.find((item) => item.chainId === chainId);
  if (!chain) throw new Error('chain-not-supported');
  const authorization = response.authorization;
  if (
    authorization.chainId !== chain.chainId ||
    authorization.verifyingContract.toLowerCase() !== chain.distributor.toLowerCase() ||
    authorization.credit.toLowerCase() !== chain.credit.toLowerCase() ||
    authorization.account.toLowerCase() !== expected.account.toLowerCase() ||
    authorization.voucherId.toLowerCase() !== expected.voucherId.toLowerCase() ||
    authorization.deadline !== expected.deadline ||
    authorization.poolId !== '1'
  ) {
    throw new Error('authorization-mismatch');
  }
  return response;
}

export function isAirdropErrorCode(value: string): value is AirdropErrorCode {
  return (AIRDROP_ERROR_CODES as readonly string[]).includes(value);
}
