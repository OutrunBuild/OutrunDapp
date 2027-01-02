// @vitest-environment node
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  decodeFunctionData,
  encodeAbiParameters,
  encodeEventTopics,
  encodeFunctionResult,
  type Hex,
} from 'viem';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getWallets } from '@wallet-standard/app';

import {
  airdropAccountFixture,
  airdropConfigFixture,
  airdropSolanaAccountFixture,
  jsonResponse,
} from '../support/airdrop-fixtures';

import { getCopy } from '../../components/global/copy';
import { GET as getAirdropConfigRoute } from '../../app/api/airdrop/config/route';
import { GET as getAirdropAccountRoute } from '../../app/api/airdrop/accounts/[evmAddress]/route';
import { GET as getAirdropSolanaAccountRoute } from '../../app/api/airdrop/solana/[solanaAddress]/route';
import { POST as postMerkleAuthorizationRoute } from '../../app/api/airdrop/merkle/authorizations/route';
import { POST as postMerkleClaimRoute } from '../../app/api/airdrop/merkle/claims/route';
import { POST as postSolanaBindingRoute } from '../../app/api/airdrop/solana/bindings/route';
import { POST as postVoucherAuthorizationRoute } from '../../app/api/airdrop/vouchers/authorizations/route';
import { POST as postVoucherClaimRoute } from '../../app/api/airdrop/vouchers/claims/route';
import {
  AirdropClientError,
  buildBindingMessage,
  buildClaimChainIntentTypedData,
  buildVoucherAuthorizationTypedData,
  createDeadline,
  postMerkleClaim,
  randomNonceHex,
} from '../../lib/airdrop/client';
import {
  GENESIS_CREDIT_DISTRIBUTOR_ABI,
  encodeClaimMerkleData,
  encodeClaimVoucherData,
  ensureProviderChain,
  personalSignWithProvider,
  readProviderChainId,
  signTypedDataWithProvider,
  verifyMerkleClaimOnChain,
  verifyMerkleClaimReceipt,
  verifyVoucherClaimOnChain,
  verifyVoucherClaimReceipt,
  waitForProviderReceipt,
  type AirdropEip1193Provider,
  type NormalizedReceipt,
} from '../../lib/airdrop/evm';
import {
  connectPhantomWallet,
  discoverPhantomWallet,
  isPhantomWallet,
  signPhantomMessage,
  type PhantomWallet,
} from '../../lib/airdrop/phantom';
import {
  checkAirdropRateLimit,
  checkAirdropRateLimitAsync,
  checkAirdropRateLimitPairAsync,
  positiveIntFromEnv,
  resetAirdropRateLimit,
} from '../../lib/airdrop/rate-limit';
import { enforceAirdropRateLimit, readAirdropJsonBody } from '../../lib/airdrop/route';
import {
  AirdropServerError,
  airdropErrorResponse,
  authorizeAirdropMerkle,
  authorizeAirdropVoucher,
  bindAirdropSolana,
  getAirdropAccount,
  getAirdropAccountVouchers,
  getAirdropConfig,
  getAirdropSolanaAccount,
  lookupAirdropSolanaBinding,
  loadAirdropServerEnv,
  reportMerkleClaim,
  reportVoucherClaim,
  resetAirdropConfigCache,
} from '../../lib/airdrop/server';
import {
  airdropAccountSchema,
  airdropAccountVouchersRequestSchema,
  airdropConfigSchema,
  airdropSolanaAccountSchema,
  airdropSolanaLookupRequestSchema,
  solanaBindingRequestSchema,
  validateConfigAgainstServer,
  type AirdropConfig,
} from '../../lib/airdrop/types';

const ADDRESS = '0x1111111111111111111111111111111111111111';
const CREDIT = '0x2222222222222222222222222222222222222222';
const ACCOUNT = '0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266';
const OTHER_ACCOUNT = '0x70997970c51812dc3a010c7d01b50e0d17dc79c8';
const VOUCHER_ID = `0x${'ab'.repeat(32)}` as Hex;
const TX_HASH = `0x${'cd'.repeat(32)}` as Hex;
const SIGNATURE = `0x${'11'.repeat(65)}` as Hex;
const SOLANA_SIGNATURE = `0x${'22'.repeat(64)}` as Hex;
const NONCE = `0x${'aa'.repeat(32)}` as Hex;
const TARGET_DEADLINE = 1_800_000_000;
const SOLANA_ADDRESS = 'FAe4sisG95oZ42w7buUn5qEE4TAnfTTFPiguZUHmhiF';
const APP_DOMAIN = 'airdrop-testnet.outrun.local';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const FIXTURE_DIR = path.resolve(ROOT, '../Operation/fixtures/testnet-v1');
function readFixtureJson<T>(relative: string, fallback: T): T {
  const fullPath = path.join(FIXTURE_DIR, relative);
  if (!existsSync(fullPath)) return fallback;
  return JSON.parse(readFileSync(fullPath, 'utf8')) as T;
}
const fixtureMetadata = readFixtureJson<{
  evmTotalWei: string;
  solanaTotalWei: string;
  sepoliaCampaignCapWei: string;
  baseCampaignCapWei: string;
  solanaPoolCapWei: string;
  solanaAddress: string;
}>('metadata.json', {
  evmTotalWei: '160000000000000000000',
  solanaTotalWei: '25000000000000000000',
  sepoliaCampaignCapWei: '160000000000000000000',
  baseCampaignCapWei: '160000000000000000000',
  solanaPoolCapWei: '25000000000000000000',
  solanaAddress: SOLANA_ADDRESS,
});
const fixtureManifest = readFixtureJson<{
  tokenSymbol: string;
  decimals: number;
  merkleRoot: string;
  evmLeafCount: number;
  solanaCount: number;
  solanaTotalAmountWei: string;
}>('global/merkle/claim_manifest.json', {
  tokenSymbol: 'crUUSD',
  decimals: 18,
  merkleRoot: '0x993def790db509780ae3391eee3f8a30e552969b0df7a6ed048ab8d78e54aaa8',
  evmLeafCount: 3,
  solanaCount: 1,
  solanaTotalAmountWei: '25000000000000000000',
});
const fixtureSummary = readFixtureJson<{
  snapshot_utc: string;
  allocated_usd: { evm: number; solana: number };
}>('global/summary.json', {
  snapshot_utc: '2026-12-27T00:00:00Z',
  allocated_usd: { evm: 160, solana: 25 },
});

function configFixture(): Record<string, unknown> {
  return airdropConfigFixture({
    appDomain: APP_DOMAIN,
    distributor: ADDRESS,
    credit: CREDIT,
    ethereumCapWei: fixtureMetadata.sepoliaCampaignCapWei,
    baseCapWei: fixtureMetadata.baseCampaignCapWei,
    solanaCapWei: fixtureMetadata.solanaPoolCapWei,
  });
}

function accountFixture(): Record<string, unknown> {
  return airdropAccountFixture({
    account: ACCOUNT,
    protocols: ['aave_v3'],
    solanaVouchers: [],
  });
}

function claimResponseFixture(): Record<string, unknown> {
  return {
    campaignId: '1',
    account: ACCOUNT,
    chainId: 11155111,
    status: 'claimed',
    txHash: TX_HASH,
    blockNumber: '90',
    amountWei: '10000000000000000000',
  };
}

function solanaAccountFixture(): Record<string, unknown> {
  return airdropSolanaAccountFixture({
    solanaAddress: SOLANA_ADDRESS,
    amountWei: fixtureMetadata.solanaTotalWei,
    protocols: ['jupiter'],
  });
}

function makeDisabledSolanaConfig(): Record<string, unknown> {
  const config = configFixture();
  return {
    ...config,
    solana: {
      ...(config.solana as Record<string, unknown>),
      enabled: false,
      claimChainId: null,
    },
  };
}

function solanaVoucherFixture(claimChainId = 11155111): Record<string, unknown> {
  return {
    solanaAddress: SOLANA_ADDRESS,
    voucherId: VOUCHER_ID,
    amountUsd: '25',
    amountWei: fixtureMetadata.solanaTotalWei,
    tier: 'T4',
    protocols: ['jupiter'],
    claimChainId,
    status: 'unclaimed',
    txHash: null,
  };
}

function stubConfigPayloadFetch(
  getConfig: () => Record<string, unknown>,
  getPayload: () => Record<string, unknown>,
): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/v1/airdrop/config')) return jsonResponse(getConfig());
      return jsonResponse(getPayload());
    }),
  );
}

function merkleAuthorizationFixture(
  input: { account: string; targetChainId: number; deadline: number },
  chain = { distributor: ADDRESS, credit: CREDIT },
): Record<string, unknown> {
  return {
    lock: {
      campaignId: '1',
      account: input.account,
      targetChainId: input.targetChainId,
      lockedAt: '2026-12-27T00:00:00.000Z',
    },
    authorization: {
      mode: 'merkle_signer',
      chainId: input.targetChainId,
      campaignId: '1',
      verifyingContract: chain.distributor,
      credit: chain.credit,
      account: input.account,
      amountUsd: '10',
      amountWei: '10000000000000000000',
      merkleProof: [],
      deadline: input.deadline,
      signature: SIGNATURE,
    },
  };
}

function voucherAuthorizationFixture(
  input: { account: string; deadline: number },
  chain = { distributor: ADDRESS, credit: CREDIT },
): Record<string, unknown> {
  return {
    authorization: {
      mode: 'voucher',
      chainId: 11155111,
      poolId: '1',
      voucherId: VOUCHER_ID,
      verifyingContract: chain.distributor,
      credit: chain.credit,
      account: input.account,
      amountUsd: '25',
      amountWei: fixtureMetadata.solanaTotalWei,
      deadline: input.deadline,
      signature: SIGNATURE,
    },
  };
}

function bindingResponseFixture(): Record<string, unknown> {
  return {
    binding: {
      poolId: '1',
      solanaAddress: SOLANA_ADDRESS,
      evmAddress: ACCOUNT,
      claimChainId: 11155111,
      voucherId: VOUCHER_ID,
      amountUsd: '25',
      amountWei: fixtureMetadata.solanaTotalWei,
      boundAt: '2026-12-27T00:00:00.000Z',
    },
  };
}

function voucherClaimResponseFixture(): Record<string, unknown> {
  return {
    poolId: '1',
    voucherId: VOUCHER_ID,
    account: ACCOUNT,
    chainId: 11155111,
    status: 'claimed',
    txHash: TX_HASH,
    blockNumber: '91',
    amountWei: fixtureMetadata.solanaTotalWei,
  };
}

const MERKLE_AUTH_BODY = {
  campaignId: '1',
  account: ACCOUNT,
  targetChainId: 11155111,
  appDomain: APP_DOMAIN,
  environment: 'testnet',
  nonce: NONCE,
  deadline: TARGET_DEADLINE,
  signature: SIGNATURE,
};
const MERKLE_CLAIM_BODY = {
  campaignId: '1',
  chainId: 11155111,
  account: ACCOUNT,
  txHash: TX_HASH,
};
const SOLANA_BIND_BODY = {
  poolId: '1',
  solanaAddress: SOLANA_ADDRESS,
  evmAddress: ACCOUNT,
  targetChainId: 11155111,
  appDomain: APP_DOMAIN,
  environment: 'testnet',
  nonce: NONCE,
  deadline: TARGET_DEADLINE,
  evmSignature: SIGNATURE,
  solanaSignature: SOLANA_SIGNATURE,
};
const VOUCHER_AUTH_BODY = {
  poolId: '1',
  voucherId: VOUCHER_ID,
  account: ACCOUNT,
  targetChainId: 11155111,
  appDomain: APP_DOMAIN,
  environment: 'testnet',
  nonce: NONCE,
  deadline: TARGET_DEADLINE,
  signature: SIGNATURE,
};
const VOUCHER_CLAIM_BODY = {
  poolId: '1',
  voucherId: VOUCHER_ID,
  account: ACCOUNT,
  chainId: 11155111,
  txHash: TX_HASH,
};
const ACCOUNT_VOUCHERS_BODY = {
  account: ACCOUNT,
  chainId: 11155111,
  appDomain: APP_DOMAIN,
  environment: 'testnet',
  nonce: NONCE,
  deadline: TARGET_DEADLINE,
  signature: SIGNATURE,
};
const SOLANA_LOOKUP_BODY = {
  poolId: '1',
  solanaAddress: SOLANA_ADDRESS,
  appDomain: APP_DOMAIN,
  environment: 'testnet',
  nonce: NONCE,
  deadline: TARGET_DEADLINE,
  solanaSignature: SOLANA_SIGNATURE,
};

function makeJsonPost(pathname: string, body: unknown, ip = '203.0.113.10'): Request {
  return new Request(`http://localhost${pathname}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json; charset=utf-8', 'x-forwarded-for': ip },
    body: JSON.stringify(body),
  });
}

function upstreamFetchMock(): ReturnType<typeof vi.fn> {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith('/v1/airdrop/config')) return jsonResponse(configFixture());
    if (url.includes('/v1/airdrop/accounts/')) return jsonResponse(accountFixture());
    if (url.endsWith('/v1/airdrop/solana/bindings')) return jsonResponse(bindingResponseFixture());
    if (url.includes('/v1/airdrop/solana/')) return jsonResponse(solanaAccountFixture());
    if (url.endsWith('/v1/airdrop/merkle/authorizations')) {
      const body = JSON.parse(String(init?.body)) as {
        account: string;
        targetChainId: number;
        deadline: number;
      };
      return jsonResponse(
        merkleAuthorizationFixture({
          account: body.account,
          targetChainId: body.targetChainId,
          deadline: body.deadline,
        }),
      );
    }
    if (url.endsWith('/v1/airdrop/merkle/claims')) return jsonResponse(claimResponseFixture());
    if (url.endsWith('/v1/airdrop/vouchers/authorizations')) {
      const body = JSON.parse(String(init?.body)) as { account: string; deadline: number };
      return jsonResponse(
        voucherAuthorizationFixture({ account: body.account, deadline: body.deadline }),
      );
    }
    if (url.endsWith('/v1/airdrop/vouchers/claims'))
      return jsonResponse(voucherClaimResponseFixture());
    throw new Error(`unexpected url ${url}`);
  });
}

function parsedConfig(): AirdropConfig {
  return airdropConfigSchema.parse(configFixture());
}

describe('req.airdrop.config-validation', () => {
  it('validates strict config/accounts response fields', () => {
    expect(airdropConfigSchema.safeParse(configFixture()).success).toBe(true);
    expect(
      airdropConfigSchema.safeParse({ ...configFixture(), tokenSymbol: 'cUUSD' }).success,
    ).toBe(false);
    expect(airdropConfigSchema.safeParse({ ...configFixture(), decimals: 6 }).success).toBe(false);
    expect(
      airdropConfigSchema.safeParse({ ...configFixture(), campaignStatus: 'later' }).success,
    ).toBe(false);
    const badCap = configFixture();
    (badCap.claimChains as Array<Record<string, unknown>>)[0]!.capWei = '0x10';
    expect(airdropConfigSchema.safeParse(badCap).success).toBe(false);
    expect(airdropAccountSchema.safeParse(accountFixture()).success).toBe(true);
    expect(
      airdropAccountSchema.safeParse({
        ...accountFixture(),
        claimable: true,
        reasonCode: 'ALREADY_CLAIMED',
      }).success,
    ).toBe(false);
    expect(
      airdropAccountSchema.safeParse({ ...accountFixture(), claimable: false, reasonCode: null })
        .success,
    ).toBe(false);
    expect(
      airdropAccountSchema.safeParse({
        ...accountFixture(),
        claimable: false,
        reasonCode: 'UNKNOWN',
      }).success,
    ).toBe(false);
    expect(
      airdropAccountSchema.safeParse({ ...accountFixture(), eligible: true, allocation: null })
        .success,
    ).toBe(false);
    expect(
      airdropAccountSchema.safeParse({
        ...accountFixture(),
        eligible: false,
        allocation: null,
        claimable: false,
        reasonCode: 'ELIGIBILITY_NOT_FOUND',
      }).success,
    ).toBe(true);
    expect(
      airdropAccountSchema.safeParse({
        ...accountFixture(),
        claimed: { status: 'claimed', chainId: null, txHash: null },
      }).success,
    ).toBe(false);
    const stripped = airdropAccountSchema.parse(accountFixture());
    expect(stripped).not.toHaveProperty('solanaVouchers');
    const strippedSolana = airdropSolanaAccountSchema.parse({
      ...solanaAccountFixture(),
      bound: true,
      binding: {
        evmAddress: ACCOUNT,
        claimChainId: 11155111,
        boundAt: '2026-12-27T00:00:00.000Z',
      },
      voucher: {
        voucherId: VOUCHER_ID,
        claimChainId: 11155111,
        status: 'unclaimed',
        txHash: null,
      },
    });
    expect(strippedSolana).not.toHaveProperty('bound');
    expect(strippedSolana).not.toHaveProperty('binding');
    expect(strippedSolana).not.toHaveProperty('voucher');
    expect(strippedSolana).not.toHaveProperty('claimChainId');
    expect(Object.keys(strippedSolana).sort()).toEqual([
      'allocation',
      'eligible',
      'environment',
      'poolId',
      'solanaAddress',
    ]);
  });

  it('rejects a config whose appDomain/environment differs from the server config', () => {
    const config = parsedConfig();
    expect(
      validateConfigAgainstServer(config, {
        appDomain: config.appDomain,
        environment: config.environment,
      }),
    ).toEqual(config);
    expect(() =>
      validateConfigAgainstServer(config, {
        appDomain: 'other.outrun.local',
        environment: 'testnet',
      }),
    ).toThrow('config-mismatch');
  });

  it('matches the shared read-only testnet-v1 fixture values', () => {
    expect(fixtureMetadata.solanaAddress).toBe(SOLANA_ADDRESS);
    expect(fixtureManifest.tokenSymbol).toBe('crUUSD');
    expect(fixtureManifest.decimals).toBe(18);
    expect(fixtureManifest.merkleRoot).toMatch(/^0x[0-9a-f]{64}$/);
    expect(fixtureManifest.evmLeafCount).toBe(3);
    expect(fixtureManifest.solanaCount).toBe(1);
    expect(fixtureManifest.solanaTotalAmountWei).toBe(fixtureMetadata.solanaTotalWei);
    expect(fixtureSummary.allocated_usd).toEqual({ evm: 160, solana: 25 });
    expect(BigInt(fixtureMetadata.evmTotalWei) + BigInt(fixtureMetadata.solanaTotalWei)).toBe(
      185n * 10n ** 18n,
    );
    const config = parsedConfig();
    expect(config.claimChains[0]?.capWei).toBe(fixtureMetadata.sepoliaCampaignCapWei);
    expect(config.claimChains[1]?.capWei).toBe(fixtureMetadata.baseCampaignCapWei);
    expect(config.solana.capWei).toBe(fixtureMetadata.solanaPoolCapWei);
  });
});

describe('req.airdrop.rate-limit', () => {
  it('uses shared Redis commands and fails closed for writes when Redis is unavailable', async () => {
    const previousUrl = process.env.AIRDROP_RATE_LIMIT_REDIS_REST_URL;
    const previousToken = process.env.AIRDROP_RATE_LIMIT_REDIS_REST_TOKEN;
    process.env.AIRDROP_RATE_LIMIT_REDIS_REST_URL = 'https://redis.example.test';
    process.env.AIRDROP_RATE_LIMIT_REDIS_REST_TOKEN = 'redis-token-for-test';
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ result: [1, 0] }))
      .mockRejectedValueOnce(new Error('redis unavailable'));
    vi.stubGlobal('fetch', fetchMock);
    resetAirdropRateLimit();
    try {
      await expect(checkAirdropRateLimitAsync('airdrop:ip:203.0.113.1')).resolves.toEqual({
        allowed: true,
        retryAfterSeconds: 0,
      });
      const command = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as unknown[];
      expect(command[0]).toBe('EVAL');
      expect(command[3]).toBe('outrun:dapp:rl:{airdrop}:airdrop:ip:203.0.113.1');

      const request = new Request('http://localhost/api/airdrop/merkle/claims', {
        headers: { 'x-forwarded-for': '203.0.113.1' },
      });
      await expect(
        enforceAirdropRateLimit(request, { isWrite: true, requestId: 'req-redis-down' }),
      ).rejects.toMatchObject({ code: 'RPC_UNAVAILABLE', status: 503 });
      await expect(
        enforceAirdropRateLimit(request, { isWrite: false, requestId: 'req-read' }),
      ).resolves.toBeUndefined();

      process.env.AIRDROP_RATE_LIMIT_REDIS_REST_URL = 'http://redis.example.test';
      await expect(checkAirdropRateLimitAsync('airdrop:ip:203.0.113.1')).rejects.toThrow(
        /HTTPS unless it targets loopback/,
      );
    } finally {
      if (previousUrl === undefined) delete process.env.AIRDROP_RATE_LIMIT_REDIS_REST_URL;
      else process.env.AIRDROP_RATE_LIMIT_REDIS_REST_URL = previousUrl;
      if (previousToken === undefined) delete process.env.AIRDROP_RATE_LIMIT_REDIS_REST_TOKEN;
      else process.env.AIRDROP_RATE_LIMIT_REDIS_REST_TOKEN = previousToken;
      resetAirdropRateLimit();
    }
  });

  it('checks IP and global in one EVAL and uses the 1200/min global default', async () => {
    const previousUrl = process.env.AIRDROP_RATE_LIMIT_REDIS_REST_URL;
    const previousToken = process.env.AIRDROP_RATE_LIMIT_REDIS_REST_TOKEN;
    const previousMax = process.env.AIRDROP_PROXY_RATE_LIMIT_MAX;
    const previousGlobalMax = process.env.AIRDROP_PROXY_GLOBAL_RATE_LIMIT_MAX;
    process.env.AIRDROP_RATE_LIMIT_REDIS_REST_URL = 'https://redis.example.test';
    process.env.AIRDROP_RATE_LIMIT_REDIS_REST_TOKEN = 'redis-token-for-test';
    delete process.env.AIRDROP_PROXY_RATE_LIMIT_MAX;
    delete process.env.AIRDROP_PROXY_GLOBAL_RATE_LIMIT_MAX;
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ result: [1, 0] }));
    vi.stubGlobal('fetch', fetchMock);
    resetAirdropRateLimit();
    try {
      await checkAirdropRateLimitPairAsync('airdrop:ip:203.0.113.2', 'airdrop:global:read');
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const command = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as unknown[];
      expect(command[0]).toBe('EVAL');
      expect(command[2]).toBe(2);
      expect(command[3]).toBe('outrun:dapp:rl:{airdrop}:airdrop:ip:203.0.113.2');
      expect(command[4]).toBe('outrun:dapp:rl:{airdrop}:airdrop:global:read');
      expect(command.slice(5)).toEqual(['60', '1200', '60000']);
      fetchMock.mockClear();
      await enforceAirdropRateLimit(
        new Request('http://localhost/api/airdrop/config', {
          headers: { 'x-forwarded-for': '203.0.113.3' },
        }),
      );
      expect(fetchMock).toHaveBeenCalledTimes(1);
      fetchMock.mockResolvedValueOnce(jsonResponse({ result: [0, 17] }));
      await expectRateLimited(() =>
        enforceAirdropRateLimit(
          new Request('http://localhost/api/airdrop/config', {
            headers: { 'x-forwarded-for': '203.0.113.4' },
          }),
        ),
      );
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      resetAirdropRateLimit();
      if (previousUrl === undefined) delete process.env.AIRDROP_RATE_LIMIT_REDIS_REST_URL;
      else process.env.AIRDROP_RATE_LIMIT_REDIS_REST_URL = previousUrl;
      if (previousToken === undefined) delete process.env.AIRDROP_RATE_LIMIT_REDIS_REST_TOKEN;
      else process.env.AIRDROP_RATE_LIMIT_REDIS_REST_TOKEN = previousToken;
      if (previousMax === undefined) delete process.env.AIRDROP_PROXY_RATE_LIMIT_MAX;
      else process.env.AIRDROP_PROXY_RATE_LIMIT_MAX = previousMax;
      if (previousGlobalMax === undefined) delete process.env.AIRDROP_PROXY_GLOBAL_RATE_LIMIT_MAX;
      else process.env.AIRDROP_PROXY_GLOBAL_RATE_LIMIT_MAX = previousGlobalMax;
    }
  });
});

describe('req.airdrop.chain-scope', () => {
  it('only allows the enabled Season 1 testnet chains in config and UI copy', () => {
    const config = parsedConfig();
    expect(config.claimChains.map((chain) => chain.chainId)).toEqual([11155111, 84532]);
    expect(config.claimChains.some((chain) => chain.chainId === 421614)).toBe(false);
    const withArbitrum = configFixture();
    (withArbitrum.claimChains as Array<Record<string, unknown>>).push({
      key: 'ethereum',
      chainId: 421614,
      displayName: 'Arbitrum Sepolia',
      enabled: true,
      status: 'active',
      distributor: ADDRESS,
      credit: CREDIT,
      startTime: 0,
      endTime: 0,
      capWei: '1',
    });
    expect(airdropConfigSchema.safeParse(withArbitrum).success).toBe(false);
    expect(() =>
      validateConfigAgainstServer(
        {
          ...config,
          claimChains: [...config.claimChains, { ...config.claimChains[0], chainId: 421614 }],
        } as AirdropConfig,
        { appDomain: config.appDomain, environment: config.environment },
      ),
    ).toThrow('config-mismatch');
    for (const locale of ['en', 'zh'] as const) {
      const airdropCopy = JSON.stringify(getCopy(locale).airdrop);
      expect(airdropCopy).toContain('crUUSD');
      for (const forbidden of [
        'cUUSD',
        'Arbitrum',
        '421614',
        'BSC',
        '97',
        'Mainnet',
        '主网',
        '30 天',
        '60 天',
        'bridge',
        '桥接',
      ]) {
        expect(airdropCopy, `${locale} airdrop copy must not include ${forbidden}`).not.toContain(
          forbidden,
        );
      }
    }
  });
});

describe('req.airdrop.merkle-flow', () => {
  it('builds exact EIP-712 payloads, random nonces, deadlines and claim calldata', () => {
    const nonce = randomNonceHex();
    expect(nonce).toMatch(/^0x[0-9a-f]{64}$/);
    expect(nonce).not.toBe(randomNonceHex());
    const now = 1_800_000_000;
    const deadline = createDeadline(now);
    expect(deadline).toBeGreaterThan(now);
    expect(deadline).toBeLessThanOrEqual(now + 900);
    const typed = buildClaimChainIntentTypedData({
      appDomain: APP_DOMAIN,
      environment: 'testnet',
      campaignId: '1',
      account: ACCOUNT,
      targetChainId: 11155111,
      nonce,
      deadline,
    });
    expect(typed.domain).toEqual({ name: 'OutrunAirdrop', version: '1', chainId: 11155111 });
    expect(typed.primaryType).toBe('ClaimChainIntent');
    expect(typed.message).toMatchObject({
      appDomain: APP_DOMAIN,
      environment: 'testnet',
      campaignId: '1',
      account: ACCOUNT,
      targetChainId: '11155111',
      nonce,
      deadline: String(deadline),
    });
    expect(typed.message).not.toHaveProperty('to');
    const voucherTyped = buildVoucherAuthorizationTypedData({
      appDomain: APP_DOMAIN,
      environment: 'testnet',
      poolId: '1',
      voucherId: VOUCHER_ID,
      account: ACCOUNT,
      targetChainId: 11155111,
      nonce,
      deadline,
    });
    expect(voucherTyped.primaryType).toBe('VoucherAuthorizationIntent');
    expect(voucherTyped.message).toMatchObject({ poolId: '1', voucherId: VOUCHER_ID });

    const data = encodeClaimMerkleData({
      campaignId: '1',
      amountWei: '10000000000000000000',
      merkleProof: [VOUCHER_ID],
      to: ACCOUNT,
      deadline,
      signature: SIGNATURE,
    });
    const decoded = decodeFunctionData({ abi: GENESIS_CREDIT_DISTRIBUTOR_ABI, data });
    expect(decoded.functionName).toBe('claimMerkle');
    expect(decoded.args).toEqual([
      1n,
      10_000_000_000_000_000_000n,
      [VOUCHER_ID],
      expect.stringMatching(new RegExp(`^${ACCOUNT}$`, 'i')),
      BigInt(deadline),
      SIGNATURE,
    ]);

    const voucherData = encodeClaimVoucherData({
      poolId: '1',
      voucherId: VOUCHER_ID,
      amountWei: '25000000000000000000',
      to: ACCOUNT,
      deadline,
      signature: SIGNATURE,
    });
    const decodedVoucher = decodeFunctionData({
      abi: GENESIS_CREDIT_DISTRIBUTOR_ABI,
      data: voucherData,
    });
    expect(decodedVoucher.functionName).toBe('claimVoucher');
    expect(decodedVoucher.args).toEqual([
      1n,
      VOUCHER_ID,
      25_000_000_000_000_000_000n,
      expect.stringMatching(new RegExp(`^${ACCOUNT}$`, 'i')),
      BigInt(deadline),
      SIGNATURE,
    ]);
  });

  it('verifies MerkleClaimed logs and claimed readback through the wallet provider', async () => {
    const amount = 10_000_000_000_000_000_000n;
    const topics = encodeEventTopics({
      abi: GENESIS_CREDIT_DISTRIBUTOR_ABI,
      eventName: 'MerkleClaimed',
      args: { campaignId: 1n, credit: CREDIT, account: ACCOUNT },
    });
    const data = encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], [ACCOUNT, amount]);
    const receipt: NormalizedReceipt = {
      txHash: TX_HASH,
      status: 'success',
      blockNumber: 90n,
      logs: [{ address: ADDRESS, topics: topics as readonly Hex[], data }],
    };
    expect(
      verifyMerkleClaimReceipt(receipt, {
        distributor: ADDRESS,
        credit: CREDIT,
        campaignId: '1',
        account: ACCOUNT,
        amountWei: amount.toString(),
      }),
    ).toBe(true);
    expect(
      verifyMerkleClaimReceipt(receipt, {
        distributor: ADDRESS,
        credit: CREDIT,
        campaignId: '1',
        account: OTHER_ACCOUNT,
        amountWei: amount.toString(),
      }),
    ).toBe(false);

    const provider: AirdropEip1193Provider = {
      request: async ({ method }) => {
        if (method === 'eth_getTransactionReceipt')
          return {
            transactionHash: TX_HASH,
            status: '0x1',
            blockNumber: '0x5a',
            logs: [
              {
                address: ADDRESS,
                topics,
                data,
              },
            ],
          };
        if (method === 'eth_call') {
          return encodeFunctionResult({
            abi: GENESIS_CREDIT_DISTRIBUTOR_ABI,
            functionName: 'claimed',
            result: amount,
          });
        }
        throw new Error(`unexpected method ${method}`);
      },
    };
    const verified = await verifyMerkleClaimOnChain(provider, {
      distributor: ADDRESS,
      credit: CREDIT,
      campaignId: '1',
      account: ACCOUNT,
      amountWei: amount.toString(),
      txHash: TX_HASH,
    });
    expect(verified.status).toBe('success');
  });

  it('accepts zero-data logs in receipts and keeps empty topics invalid', async () => {
    const amount = 10_000_000_000_000_000_000n;
    const topics = encodeEventTopics({
      abi: GENESIS_CREDIT_DISTRIBUTOR_ABI,
      eventName: 'MerkleClaimed',
      args: { campaignId: 1n, credit: CREDIT, account: ACCOUNT },
    });
    const data = encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], [ACCOUNT, amount]);
    const zeroDataLog = {
      address: '0x9999999999999999999999999999999999999999',
      topics: [`0x${'aa'.repeat(32)}`],
      data: '0x',
    };
    const provider: AirdropEip1193Provider = {
      request: async ({ method }) => {
        if (method === 'eth_getTransactionReceipt')
          return {
            transactionHash: TX_HASH,
            status: '0x1',
            blockNumber: '0x5a',
            logs: [zeroDataLog, { address: ADDRESS, topics, data }],
          };
        if (method === 'eth_call') {
          return encodeFunctionResult({
            abi: GENESIS_CREDIT_DISTRIBUTOR_ABI,
            functionName: 'claimed',
            result: amount,
          });
        }
        throw new Error(`unexpected method ${method}`);
      },
    };
    const verified = await verifyMerkleClaimOnChain(provider, {
      distributor: ADDRESS,
      credit: CREDIT,
      campaignId: '1',
      account: ACCOUNT,
      amountWei: amount.toString(),
      txHash: TX_HASH,
    });
    expect(verified.logs[0]?.data).toBe('0x');

    const badTopicsProvider: AirdropEip1193Provider = {
      request: async () => ({
        transactionHash: TX_HASH,
        status: '0x1',
        blockNumber: '0x5a',
        logs: [{ address: ADDRESS, topics: ['0x'], data: '0x' }],
      }),
    };
    await expect(waitForProviderReceipt(badTopicsProvider, TX_HASH)).rejects.toMatchObject({
      code: 'tx-failed',
    });
  });

  it('waits for receipts, fails closed on timeout and maps wallet rejections', async () => {
    let polls = 0;
    const provider: AirdropEip1193Provider = {
      request: async ({ method }) => {
        if (method !== 'eth_getTransactionReceipt') throw new Error('unexpected');
        polls += 1;
        return polls >= 2
          ? { transactionHash: TX_HASH, status: '0x1', blockNumber: '0x1', logs: [] }
          : null;
      },
    };
    const receipt = await waitForProviderReceipt(provider, TX_HASH, {
      timeoutMs: 1000,
      intervalMs: 1,
      sleep: async () => {},
      now: () => 0,
    });
    expect(receipt.blockNumber).toBe(1n);
    await expect(
      waitForProviderReceipt({ request: async () => null }, TX_HASH, {
        timeoutMs: 0,
        now: () => 0,
      }),
    ).rejects.toMatchObject({ code: 'tx-failed' });
    await expect(
      waitForProviderReceipt(
        {
          request: async () => ({
            transactionHash: TX_HASH,
            status: '0x0',
            blockNumber: '0x1',
            logs: [],
          }),
        },
        TX_HASH,
      ),
    ).rejects.toMatchObject({ code: 'tx-reverted' });

    const signingProvider: AirdropEip1193Provider = {
      request: async ({ method }) => {
        if (method === 'eth_chainId') return '0x14a34';
        throw Object.assign(new Error('User rejected the request'), { code: 4001 });
      },
    };
    expect(await readProviderChainId(signingProvider)).toBe(84532);
    await expect(personalSignWithProvider(signingProvider, ACCOUNT, 'hello')).rejects.toMatchObject(
      {
        code: 'user-rejected',
      },
    );
    await expect(signTypedDataWithProvider(signingProvider, ACCOUNT, {})).rejects.toMatchObject({
      code: 'user-rejected',
    });
    await expect(
      ensureProviderChain(signingProvider, 11155111, async () => false),
    ).rejects.toMatchObject({ code: 'wrong-network' });
    let switched = false;
    await ensureProviderChain(
      {
        request: async ({ method }) =>
          method === 'eth_chainId' ? (switched ? '0xaa36a7' : '0x14a34') : null,
      },
      11155111,
      async () => {
        switched = true;
        return true;
      },
    );
    expect(switched).toBe(true);
  });
});

describe('req.airdrop.solana-binding', () => {
  it('builds the exact binding text and verifies VoucherClaimed/usedVoucher', async () => {
    const nonce = randomNonceHex();
    const message = buildBindingMessage({
      appDomain: APP_DOMAIN,
      environment: 'testnet',
      poolId: '1',
      solanaAddress: SOLANA_ADDRESS,
      evmAddress: ACCOUNT.toUpperCase(),
      targetChainId: 11155111,
      nonce,
      deadline: 1_800_000_000,
    });
    expect(message).toBe(
      [
        'OutrunAirdropBinding',
        'version=1',
        'appDomain=airdrop-testnet.outrun.local',
        'environment=testnet',
        'poolId=1',
        'solanaAddress=FAe4sisG95oZ42w7buUn5qEE4TAnfTTFPiguZUHmhiF',
        `evmAddress=${ACCOUNT}`,
        'targetChainId=11155111',
        `nonce=${nonce}`,
        'deadline=1800000000',
      ].join('\n'),
    );
    expect(message.endsWith('\n')).toBe(false);

    const amount = 25_000_000_000_000_000_000n;
    const topics = encodeEventTopics({
      abi: GENESIS_CREDIT_DISTRIBUTOR_ABI,
      eventName: 'VoucherClaimed',
      args: { poolId: 1n, voucherId: VOUCHER_ID, credit: CREDIT },
    });
    const data = encodeAbiParameters(
      [{ type: 'address' }, { type: 'address' }, { type: 'uint256' }],
      [ACCOUNT, ACCOUNT, amount],
    );
    const receipt: NormalizedReceipt = {
      txHash: TX_HASH,
      status: 'success',
      blockNumber: 95n,
      logs: [{ address: ADDRESS, topics: topics as readonly Hex[], data }],
    };
    expect(
      verifyVoucherClaimReceipt(receipt, {
        distributor: ADDRESS,
        credit: CREDIT,
        poolId: '1',
        voucherId: VOUCHER_ID,
        account: ACCOUNT,
        amountWei: amount.toString(),
      }),
    ).toBe(true);
    expect(
      verifyVoucherClaimReceipt(receipt, {
        distributor: ADDRESS,
        credit: CREDIT,
        poolId: '1',
        voucherId: VOUCHER_ID,
        account: OTHER_ACCOUNT,
        amountWei: amount.toString(),
      }),
    ).toBe(false);
    const provider: AirdropEip1193Provider = {
      request: async ({ method }) => {
        if (method === 'eth_getTransactionReceipt') {
          return {
            transactionHash: TX_HASH,
            status: '0x1',
            blockNumber: '0x5f',
            logs: receipt.logs,
          };
        }
        if (method === 'eth_call') {
          return encodeFunctionResult({
            abi: GENESIS_CREDIT_DISTRIBUTOR_ABI,
            functionName: 'usedVoucher',
            result: true,
          });
        }
        throw new Error('unexpected');
      },
    };
    const verified = await verifyVoucherClaimOnChain(provider, {
      distributor: ADDRESS,
      credit: CREDIT,
      poolId: '1',
      voucherId: VOUCHER_ID,
      account: ACCOUNT,
      amountWei: amount.toString(),
      txHash: TX_HASH,
    });
    expect(verified.status).toBe('success');
  });

  it('discovers only Phantom through the official Wallet Standard registry and signs with its account', async () => {
    const originalWindow = (globalThis as { window?: unknown }).window;
    const target = new EventTarget();
    Object.defineProperty(globalThis, 'window', { value: target, configurable: true });
    try {
      const phantom: PhantomWallet = {
        name: 'Phantom',
        chains: ['solana:mainnet'],
        accounts: [{ address: SOLANA_ADDRESS }],
        features: {
          'standard:connect': {
            connect: async () => ({
              accounts: [{ address: SOLANA_ADDRESS }],
            }),
          },
          'solana:signMessage': {
            signMessage: async () => ({ signature: new Uint8Array(64).fill(7) }),
          },
        },
      };
      expect(isPhantomWallet(phantom)).toBe(true);
      expect(isPhantomWallet({ ...phantom, name: 'Phantom Wallet' })).toBe(false);
      expect(isPhantomWallet({ ...phantom, chains: ['ethereum:mainnet'] })).toBe(false);
      expect(isPhantomWallet({ ...phantom, features: {} })).toBe(false);

      const registry = getWallets();
      const register = (wallet: unknown) => registry.register(wallet as never);

      // Pre-injected wallet: already registered before discovery starts.
      const unregisterPre = register(phantom);
      try {
        const preinjected = await discoverPhantomWallet({
          timeoutMs: 10,
          wait: () => new Promise(() => {}),
        });
        expect(preinjected?.name).toBe('Phantom');
      } finally {
        unregisterPre();
      }

      // Post-registered wallet: discovery subscribes and resolves on register.
      const discovery = discoverPhantomWallet({ timeoutMs: 10, wait: () => new Promise(() => {}) });
      const unregisterPost = register(phantom);
      try {
        const wallet = await discovery;
        expect(wallet?.name).toBe('Phantom');
        const account = await connectPhantomWallet(wallet!);
        expect(account.address).toBe(SOLANA_ADDRESS);
        const signature = await signPhantomMessage(wallet!, account, 'hello');
        expect(signature).toMatch(/^0x[0-9a-f]{128}$/);
        expect(signature).toBe(`0x${'07'.repeat(64)}`);
      } finally {
        unregisterPost();
      }

      // Non-Phantom wallets are ignored; the timeout resolves null.
      const nonPhantom = { ...phantom, name: 'Other Wallet' };
      const unregisterOther = register(nonPhantom);
      try {
        const none = await discoverPhantomWallet({
          timeoutMs: 1,
          wait: async () => {},
        });
        expect(none).toBeNull();
      } finally {
        unregisterOther();
      }

      // Empty standard:connect accounts reject instead of falling back to wallet.accounts.
      const emptyConnectWallet: PhantomWallet = {
        ...phantom,
        features: {
          ...phantom.features,
          'standard:connect': { connect: async () => ({ accounts: [] }) },
        },
      };
      await expect(connectPhantomWallet(emptyConnectWallet)).rejects.toThrow(
        'phantom-not-connected',
      );
    } finally {
      Object.defineProperty(globalThis, 'window', {
        value: originalWindow,
        configurable: true,
      });
    }
  });
});

async function expectRateLimited(fn: () => Promise<void>) {
  let caught: unknown;
  try {
    await fn();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(AirdropServerError);
  const serverError = caught as AirdropServerError;
  expect(serverError).toMatchObject({ code: 'RATE_LIMITED', status: 429 });
  const retryAfter = serverError.details.retryAfter;
  expect(Number.isSafeInteger(retryAfter)).toBe(true);
  expect(retryAfter as number).toBeGreaterThan(0);
  expect(airdropErrorResponse(serverError).headers?.['retry-after']).toBe(String(retryAfter));
}

describe('req.airdrop.server-boundary', () => {
  const envKeys = [
    'AIRDROP_API_URL',
    'AIRDROP_API_TOKEN',
    'AIRDROP_APP_DOMAIN',
    'AIRDROP_ENVIRONMENT',
    'BACKEND_CF_ACCESS_CLIENT_ID',
    'BACKEND_CF_ACCESS_CLIENT_SECRET',
    'AIRDROP_PROXY_RATE_LIMIT_MAX',
    'AIRDROP_PROXY_RATE_WINDOW_MS',
    'AIRDROP_PROXY_GLOBAL_RATE_LIMIT_MAX',
    'AIRDROP_TRUSTED_PROXY_HOPS',
  ] as const;
  let saved: Record<string, string | undefined>;

  beforeEach(() => {
    saved = {};
    for (const key of envKeys) saved[key] = process.env[key];
    process.env.AIRDROP_API_URL = 'http://127.0.0.1:4177';
    process.env.AIRDROP_API_TOKEN = 'x'.repeat(40);
    process.env.AIRDROP_APP_DOMAIN = APP_DOMAIN;
    process.env.AIRDROP_ENVIRONMENT = 'testnet';
    delete process.env.AIRDROP_PROXY_RATE_LIMIT_MAX;
    delete process.env.AIRDROP_PROXY_RATE_WINDOW_MS;
    delete process.env.AIRDROP_PROXY_GLOBAL_RATE_LIMIT_MAX;
    delete process.env.AIRDROP_TRUSTED_PROXY_HOPS;
    delete process.env.BACKEND_CF_ACCESS_CLIENT_ID;
    delete process.env.BACKEND_CF_ACCESS_CLIENT_SECRET;
    resetAirdropRateLimit();
    resetAirdropConfigCache();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    for (const key of envKeys) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    resetAirdropRateLimit();
    resetAirdropConfigCache();
  });

  it('requires HTTPS for non-loopback Airdrop API URLs in production', () => {
    vi.stubEnv('NODE_ENV', 'production');
    try {
      process.env.AIRDROP_API_URL = 'http://claim.internal:4177';
      expect(() => loadAirdropServerEnv()).toThrow(/must use HTTPS in production/);
      process.env.AIRDROP_API_URL = 'https://claim.internal:4177';
      expect(loadAirdropServerEnv().baseUrl).toBe('https://claim.internal:4177');
      process.env.AIRDROP_API_URL = 'http://127.0.0.1:4177';
      expect(loadAirdropServerEnv().baseUrl).toBe('http://127.0.0.1:4177');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('proxies with a server-only bearer token and validates returned config/account responses', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const headers = init?.headers as Record<string, string>;
      expect(headers.authorization).toBe(`Bearer ${process.env.AIRDROP_API_TOKEN}`);
      expect(headers['CF-Access-Client-Id']).toBeUndefined();
      expect(headers['CF-Access-Client-Secret']).toBeUndefined();
      if (url.endsWith('/v1/airdrop/config')) {
        return new Response(JSON.stringify(configFixture()), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(JSON.stringify(accountFixture()), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);
    const config = await getAirdropConfig();
    expect(config.claimChains.map((chain) => chain.chainId)).toEqual([11155111, 84532]);
    const account = await getAirdropAccount(ACCOUNT);
    expect(account.claimable).toBe(true);
    expect(JSON.stringify(config)).not.toContain(process.env.AIRDROP_API_TOKEN);

    const response = await getAirdropConfigRoute(
      new Request('http://localhost/api/airdrop/config', {
        headers: { 'x-forwarded-for': '203.0.113.10' },
      }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('access-control-allow-origin')).toBeNull();
    const body = (await response.json()) as AirdropConfig;
    expect(body.tokenSymbol).toBe('crUUSD');
  });

  it('sends Cloudflare Access service token headers when configured and rejects an incomplete pair', async () => {
    process.env.BACKEND_CF_ACCESS_CLIENT_ID = 'cf-access-id';
    process.env.BACKEND_CF_ACCESS_CLIENT_SECRET = 'cf-access-secret';
    const seen: Record<string, string>[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        seen.push(init?.headers as Record<string, string>);
        if (String(input).endsWith('/v1/airdrop/config')) {
          return new Response(JSON.stringify(configFixture()), { status: 200 });
        }
        return new Response(JSON.stringify(accountFixture()), { status: 200 });
      }),
    );
    await getAirdropConfig();
    expect(seen[0]?.['CF-Access-Client-Id']).toBe('cf-access-id');
    expect(seen[0]?.['CF-Access-Client-Secret']).toBe('cf-access-secret');
    expect(seen[0]?.authorization).toBe(`Bearer ${process.env.AIRDROP_API_TOKEN}`);

    delete process.env.BACKEND_CF_ACCESS_CLIENT_SECRET;
    expect(() => loadAirdropServerEnv()).toThrow(/Cloudflare Access credentials are incomplete/);
  });

  it('fails closed on config mismatch, invalid schemas, upstream errors and missing env', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ ...configFixture(), appDomain: 'other.domain' }), {
            status: 200,
          }),
      ),
    );
    await expect(getAirdropConfig()).rejects.toMatchObject({
      code: 'CONFIG_MISMATCH',
      status: 503,
    });

    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ ...configFixture(), tokenSymbol: 'cUUSD' }), {
            status: 200,
          }),
      ),
    );
    await expect(getAirdropConfig()).rejects.toMatchObject({
      code: 'CONFIG_MISMATCH',
      status: 503,
    });

    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              error: { code: 'RATE_LIMITED', message: 'slow down', details: { retryAfter: 3 } },
              requestId: 'req-123',
            }),
            { status: 429 },
          ),
      ),
    );
    const upstreamError = await getAirdropAccount(ACCOUNT).catch((error: unknown) => error);
    expect(upstreamError).toBeInstanceOf(AirdropServerError);
    expect(upstreamError).toMatchObject({
      code: 'RATE_LIMITED',
      status: 429,
      requestId: 'req-123',
    });
    const envelope = airdropErrorResponse(upstreamError);
    expect(envelope.status).toBe(429);
    expect(envelope.headers?.['retry-after']).toBe('3');
    expect(JSON.stringify(envelope.body)).not.toContain(process.env.AIRDROP_API_TOKEN!);
    expect(JSON.stringify(envelope.body)).not.toContain('127.0.0.1:4177');

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Promise.reject(new Error('connect ECONNREFUSED http://127.0.0.1:4177'))),
    );
    const networkError = await getAirdropConfig().catch((error: unknown) => error);
    expect(networkError).toMatchObject({ code: 'RPC_UNAVAILABLE', status: 503 });
    expect((networkError as Error).message).not.toContain('127.0.0.1:4177');
    expect((networkError as Error).message).not.toContain(process.env.AIRDROP_API_TOKEN!);

    delete process.env.AIRDROP_API_TOKEN;
    await expect(getAirdropConfig()).rejects.toMatchObject({
      code: 'CONFIG_MISMATCH',
      status: 503,
    });
  });

  it('accepts Solana allocation responses without an EVM primaryChain field', async () => {
    const solanaAddress = SOLANA_ADDRESS;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith('/v1/airdrop/config')) {
          return new Response(JSON.stringify(configFixture()), { status: 200 });
        }
        return new Response(
          JSON.stringify({
            environment: 'testnet',
            poolId: '1',
            solanaAddress,
            eligible: true,
            allocation: {
              amountUsd: '25',
              amountWei: '25000000000000000000',
              tier: 'T4',
              protocols: ['jupiter'],
            },
          }),
          { status: 200 },
        );
      }),
    );
    const account = await getAirdropSolanaAccount(solanaAddress);
    expect(account.eligible).toBe(true);
    expect(account.allocation?.amountUsd).toBe('25');
  });

  it('rejects claim report responses that disagree with the request', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/v1/airdrop/config')) {
        return new Response(JSON.stringify(configFixture()), { status: 200 });
      }
      if (url.endsWith('/v1/airdrop/merkle/claims')) {
        return new Response(
          JSON.stringify({
            ...claimResponseFixture(),
            txHash: `0x${'ee'.repeat(32)}`,
          }),
          { status: 200 },
        );
      }
      throw new Error('unexpected url');
    });
    vi.stubGlobal('fetch', fetchMock);
    await expect(
      reportMerkleClaim({
        campaignId: '1',
        chainId: 11155111,
        account: ACCOUNT,
        txHash: TX_HASH,
      }),
    ).rejects.toMatchObject({ code: 'CONFIG_MISMATCH', status: 503 });
  });

  it('handles 202 TX_PENDING on server and client and narrows unknown error codes', async () => {
    const pendingEnvelope = {
      error: {
        code: 'TX_PENDING',
        message: 'Transaction is pending',
        details: { txHash: TX_HASH, retryAfter: 2 },
      },
      requestId: 'req-pending-1',
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse(pendingEnvelope, 202)),
    );
    const serverPending = await reportMerkleClaim(MERKLE_CLAIM_BODY).catch(
      (error: unknown) => error,
    );
    expect(serverPending).toBeInstanceOf(AirdropServerError);
    expect(serverPending).toMatchObject({
      code: 'TX_PENDING',
      status: 202,
      requestId: 'req-pending-1',
      details: { txHash: TX_HASH, retryAfter: 2 },
    });

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ error: 'not-an-envelope', requestId: 'x' }, 202)),
    );
    await expect(
      reportMerkleClaim(MERKLE_CLAIM_BODY, { requestId: 'req-correlated-1' }),
    ).rejects.toMatchObject({
      code: 'RPC_UNAVAILABLE',
      status: 503,
      requestId: 'req-correlated-1',
    });

    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse(
          {
            error: { code: 'INTERNAL_ERROR', message: 'upstream failed', details: { flag: true } },
            requestId: 'req-internal',
          },
          409,
        ),
      ),
    );
    await expect(reportMerkleClaim(MERKLE_CLAIM_BODY)).rejects.toMatchObject({
      code: 'INTERNAL_ERROR',
      status: 409,
      requestId: 'req-internal',
      details: { flag: true },
    });

    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse(
          { error: { code: 'SOMETHING_NEW', message: 'unknown', details: {} }, requestId: 'r2' },
          418,
        ),
      ),
    );
    await expect(reportMerkleClaim(MERKLE_CLAIM_BODY)).rejects.toMatchObject({
      code: 'RPC_UNAVAILABLE',
      status: 418,
      requestId: 'r2',
    });

    const unexpected = airdropErrorResponse(new Error('secret stack'));
    expect(unexpected.status).toBe(500);
    expect(unexpected.body).toMatchObject({ error: { code: 'INTERNAL_ERROR' } });

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse(pendingEnvelope, 202)),
    );
    const clientPending = await postMerkleClaim(MERKLE_CLAIM_BODY).catch((error: unknown) => error);
    expect(clientPending).toBeInstanceOf(AirdropClientError);
    expect(clientPending).toMatchObject({
      code: 'TX_PENDING',
      status: 202,
      requestId: 'req-pending-1',
      details: { txHash: TX_HASH, retryAfter: 2 },
    });

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse(claimResponseFixture(), 201)),
    );
    await expect(postMerkleClaim(MERKLE_CLAIM_BODY)).rejects.toMatchObject({
      code: 'RPC_UNAVAILABLE',
      status: 201,
    });

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        status: 200,
        text: async () => {
          throw new TypeError('body stream failed');
        },
      })),
    );
    await expect(postMerkleClaim(MERKLE_CLAIM_BODY)).rejects.toMatchObject({
      code: 'RPC_UNAVAILABLE',
      status: 503,
    });

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse(claimResponseFixture(), 200)),
    );
    await expect(postMerkleClaim(MERKLE_CLAIM_BODY)).resolves.toMatchObject({
      status: 'claimed',
      txHash: TX_HASH,
    });
  });

  it('maps a hanging upstream body timeout to 503 RPC_UNAVAILABLE', async () => {
    const controller = new AbortController();
    const timeoutSpy = vi
      .spyOn(AbortSignal, 'timeout')
      .mockReturnValue(controller.signal as AbortSignal);
    const fetchMock = vi.fn(async () => {
      setTimeout(() => controller.abort(), 0);
      return {
        status: 200,
        text: () =>
          new Promise<string>((_resolve, reject) => {
            controller.signal.addEventListener('abort', () =>
              reject(new DOMException('Aborted', 'AbortError')),
            );
          }),
      } as unknown as Response;
    });
    vi.stubGlobal('fetch', fetchMock);
    await expect(getAirdropConfig()).rejects.toMatchObject({
      code: 'RPC_UNAVAILABLE',
      status: 503,
    });
    expect(timeoutSpy).toHaveBeenCalledWith(15_000);
  });

  it('caches config for five seconds with single-flight and resets cleanly', async () => {
    let configCalls = 0;
    let now = 1_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const configGateControl: { release?: () => void } = {};
    const configGate = new Promise<void>((resolve) => {
      configGateControl.release = resolve;
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith('/v1/airdrop/config')) {
          configCalls += 1;
          await configGate;
          return jsonResponse(configFixture());
        }
        return jsonResponse(accountFixture());
      }),
    );
    const first = getAirdropAccount(ACCOUNT);
    const second = getAirdropAccount(ACCOUNT);
    await Promise.resolve();
    configGateControl.release?.();
    await Promise.all([first, second]);
    expect(configCalls).toBe(1);

    await getAirdropAccount(ACCOUNT);
    expect(configCalls).toBe(1);

    const cachedRoute = await getAirdropConfigRoute(
      new Request('http://localhost/api/airdrop/config', {
        headers: { 'x-forwarded-for': '203.0.113.10' },
      }),
    );
    expect(cachedRoute.status).toBe(200);
    expect(configCalls).toBe(1);

    resetAirdropConfigCache();
    const [routeOne, routeTwo] = await Promise.all([
      getAirdropConfigRoute(
        new Request('http://localhost/api/airdrop/config', {
          headers: { 'x-forwarded-for': '203.0.113.11' },
        }),
      ),
      getAirdropConfigRoute(
        new Request('http://localhost/api/airdrop/config', {
          headers: { 'x-forwarded-for': '203.0.113.12' },
        }),
      ),
    ]);
    expect(routeOne.status).toBe(200);
    expect(routeTwo.status).toBe(200);
    expect(configCalls).toBe(2);

    now += 5_001;
    const expiredRoute = await getAirdropConfigRoute(
      new Request('http://localhost/api/airdrop/config', {
        headers: { 'x-forwarded-for': '203.0.113.13' },
      }),
    );
    expect(expiredRoute.status).toBe(200);
    expect(configCalls).toBe(3);
  });

  it('does not cache failed config fetches', async () => {
    let configCalls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith('/v1/airdrop/config')) {
          configCalls += 1;
          if (configCalls === 1) {
            return jsonResponse(
              { error: { code: 'RPC_UNAVAILABLE', message: 'down', details: {} }, requestId: 'r' },
              503,
            );
          }
          return jsonResponse(configFixture());
        }
        return jsonResponse(accountFixture());
      }),
    );
    await expect(getAirdropAccount(ACCOUNT)).rejects.toMatchObject({ code: 'RPC_UNAVAILABLE' });
    await expect(getAirdropAccount(ACCOUNT)).resolves.toMatchObject({ account: ACCOUNT });
    expect(configCalls).toBe(2);
  });

  it('overlaps upstream read and cold config fetch in one RTT for account, vouchers and solana lookup', async () => {
    const cases = [
      {
        name: 'getAirdropAccount',
        primaryPath: `/v1/airdrop/accounts/${ACCOUNT.toLowerCase()}`,
        primaryBody: accountFixture(),
        run: () => getAirdropAccount(ACCOUNT),
        expected: { account: ACCOUNT },
      },
      {
        name: 'getAirdropAccountVouchers',
        primaryPath: '/v1/airdrop/accounts/vouchers',
        primaryBody: {
          environment: 'testnet',
          poolId: '1',
          account: ACCOUNT,
          solanaVouchers: [solanaVoucherFixture()],
        },
        run: () => getAirdropAccountVouchers(ACCOUNT_VOUCHERS_BODY),
        expected: { account: ACCOUNT },
      },
      {
        name: 'lookupAirdropSolanaBinding',
        primaryPath: '/v1/airdrop/solana/lookup',
        primaryBody: {
          environment: 'testnet',
          poolId: '1',
          solanaAddress: SOLANA_ADDRESS,
          bound: true,
          binding: {
            evmAddress: ACCOUNT,
            claimChainId: 11155111,
            boundAt: '2026-12-27T00:00:00.000Z',
          },
          voucher: {
            voucherId: VOUCHER_ID,
            claimChainId: 11155111,
            status: 'unclaimed',
            txHash: null,
          },
        },
        run: () => lookupAirdropSolanaBinding(SOLANA_LOOKUP_BODY),
        expected: { solanaAddress: SOLANA_ADDRESS, bound: true },
      },
    ];

    for (const testCase of cases) {
      resetAirdropConfigCache();
      let inFlight = 0;
      let maxInFlight = 0;
      const startedPaths: string[] = [];
      const primaryGate: { release?: () => void } = {};
      const configGate: { release?: () => void } = {};
      const primaryReady = new Promise<void>((resolve) => {
        primaryGate.release = resolve;
      });
      const configReady = new Promise<void>((resolve) => {
        configGate.release = resolve;
      });

      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL) => {
          const pathname = new URL(String(input)).pathname;
          startedPaths.push(pathname);
          inFlight += 1;
          maxInFlight = Math.max(maxInFlight, inFlight);
          try {
            if (pathname === '/v1/airdrop/config') {
              await configReady;
              return jsonResponse(configFixture());
            }
            if (pathname === testCase.primaryPath) {
              await primaryReady;
              return jsonResponse(testCase.primaryBody);
            }
            throw new Error(`unexpected path ${pathname}`);
          } finally {
            inFlight -= 1;
          }
        }),
      );

      const pending = testCase.run();
      await Promise.resolve();
      expect(startedPaths, testCase.name).toEqual(
        expect.arrayContaining([testCase.primaryPath, '/v1/airdrop/config']),
      );
      expect(maxInFlight, testCase.name).toBe(2);

      configGate.release?.();
      primaryGate.release?.();
      await expect(pending, testCase.name).resolves.toMatchObject(testCase.expected);
    }
  });

  it('preserves primary upstream error and mismatch precedence over earlier config rejection', async () => {
    const cases = [
      {
        name: 'getAirdropAccount',
        primaryPath: `/v1/airdrop/accounts/${ACCOUNT.toLowerCase()}`,
        mismatchBody: { ...accountFixture(), account: OTHER_ACCOUNT },
        run: () => getAirdropAccount(ACCOUNT),
      },
      {
        name: 'getAirdropAccountVouchers',
        primaryPath: '/v1/airdrop/accounts/vouchers',
        mismatchBody: {
          environment: 'testnet',
          poolId: '1',
          account: OTHER_ACCOUNT,
          solanaVouchers: [solanaVoucherFixture()],
        },
        run: () => getAirdropAccountVouchers(ACCOUNT_VOUCHERS_BODY),
      },
      {
        name: 'lookupAirdropSolanaBinding',
        primaryPath: '/v1/airdrop/solana/lookup',
        mismatchBody: {
          environment: 'testnet',
          poolId: '1',
          solanaAddress: '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d',
          bound: false,
          binding: null,
          voucher: null,
        },
        run: () => lookupAirdropSolanaBinding(SOLANA_LOOKUP_BODY),
      },
    ];

    for (const testCase of cases) {
      resetAirdropConfigCache();
      const primaryGate: { release?: () => void } = {};
      const primaryReady = new Promise<void>((resolve) => {
        primaryGate.release = resolve;
      });
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL) => {
          const pathname = new URL(String(input)).pathname;
          if (pathname === '/v1/airdrop/config') {
            return jsonResponse(
              {
                error: { code: 'RPC_UNAVAILABLE', message: 'config down', details: {} },
                requestId: 'req-cfg-503',
              },
              503,
            );
          }
          if (pathname === testCase.primaryPath) {
            await primaryReady;
            return jsonResponse(
              {
                error: { code: 'RATE_LIMITED', message: 'slow down', details: { retryAfter: 7 } },
                requestId: 'req-primary-429',
              },
              429,
            );
          }
          throw new Error(`unexpected path ${pathname}`);
        }),
      );
      const pendingError = testCase.run().catch((error: unknown) => error);
      await new Promise((resolve) => setTimeout(resolve, 0));
      primaryGate.release?.();
      await expect(pendingError, `${testCase.name} primary 429`).resolves.toMatchObject({
        code: 'RATE_LIMITED',
        status: 429,
        requestId: 'req-primary-429',
        details: { retryAfter: 7 },
      });

      resetAirdropConfigCache();
      const mismatchGate: { release?: () => void } = {};
      const mismatchReady = new Promise<void>((resolve) => {
        mismatchGate.release = resolve;
      });
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL) => {
          const pathname = new URL(String(input)).pathname;
          if (pathname === '/v1/airdrop/config') {
            return jsonResponse(
              {
                error: { code: 'RPC_UNAVAILABLE', message: 'config down', details: {} },
                requestId: 'req-cfg-503',
              },
              503,
            );
          }
          if (pathname === testCase.primaryPath) {
            await mismatchReady;
            return jsonResponse(testCase.mismatchBody);
          }
          throw new Error(`unexpected path ${pathname}`);
        }),
      );
      const pendingMismatch = testCase.run().catch((error: unknown) => error);
      await new Promise((resolve) => setTimeout(resolve, 0));
      mismatchGate.release?.();
      await expect(pendingMismatch, `${testCase.name} mismatch`).resolves.toMatchObject({
        code: 'CONFIG_MISMATCH',
        status: 503,
      });
    }
  });

  it('validates context and target chain from config before merkle authorization POST', async () => {
    const narrowConfig = configFixture();
    (narrowConfig.claimChains as unknown[]).pop();
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/v1/airdrop/config')) return jsonResponse(narrowConfig);
      throw new Error(`unexpected upstream POST ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    await expect(
      authorizeAirdropMerkle({ ...MERKLE_AUTH_BODY, targetChainId: 84532 }),
    ).rejects.toMatchObject({ code: 'CHAIN_NOT_SUPPORTED', status: 422 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('/v1/airdrop/config');

    resetAirdropConfigCache();
    const reuseFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/v1/airdrop/config')) {
        return jsonResponse(configFixture());
      }
      if (url.endsWith('/v1/airdrop/merkle/authorizations')) {
        const body = JSON.parse(String(init?.body)) as {
          account: string;
          targetChainId: number;
          deadline: number;
        };
        return jsonResponse(
          merkleAuthorizationFixture({
            account: body.account,
            targetChainId: body.targetChainId,
            deadline: body.deadline,
          }),
        );
      }
      throw new Error(`unexpected url ${url}`);
    });
    vi.stubGlobal('fetch', reuseFetch);
    await expect(authorizeAirdropMerkle(MERKLE_AUTH_BODY)).resolves.toMatchObject({
      lock: { targetChainId: 11155111 },
    });
    const configCalls = reuseFetch.mock.calls.filter(([input]) =>
      String(input).endsWith('/v1/airdrop/config'),
    );
    expect(configCalls).toHaveLength(1);

    resetAirdropConfigCache();
    const failingConfigFetch = vi.fn(async () => {
      throw new Error('network down');
    });
    vi.stubGlobal('fetch', failingConfigFetch);
    await expect(authorizeAirdropMerkle(MERKLE_AUTH_BODY)).rejects.toMatchObject({
      code: 'RPC_UNAVAILABLE',
      status: 503,
    });
    expect(failingConfigFetch).toHaveBeenCalledTimes(1);
  });

  it('reports claims on chains absent from config without fetching config', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/v1/airdrop/merkle/claims')) {
        return jsonResponse({ ...claimResponseFixture(), chainId: 421614 });
      }
      if (url.endsWith('/v1/airdrop/vouchers/claims')) {
        return jsonResponse({ ...voucherClaimResponseFixture(), chainId: 421614 });
      }
      throw new Error(`unexpected url ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    await expect(
      reportMerkleClaim({ ...MERKLE_CLAIM_BODY, chainId: 421614 }),
    ).resolves.toMatchObject({ chainId: 421614 });
    await expect(
      reportVoucherClaim({ ...VOUCHER_CLAIM_BODY, chainId: 421614 }),
    ).resolves.toMatchObject({ chainId: 421614 });
    expect(fetchMock.mock.calls.every(([input]) => !String(input).includes('/config'))).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('rejects malformed rate-limit env values and isolates caller buckets', async () => {
    expect(positiveIntFromEnv(undefined, 120)).toBe(120);
    expect(positiveIntFromEnv('abc', 120)).toBe(120);
    expect(positiveIntFromEnv('0', 120)).toBe(120);
    expect(positiveIntFromEnv('-1', 120)).toBe(120);
    expect(positiveIntFromEnv('1.5', 120)).toBe(120);
    expect(positiveIntFromEnv(' 10 ', 120)).toBe(120);
    expect(positiveIntFromEnv('10', 120)).toBe(10);

    process.env.AIRDROP_PROXY_RATE_LIMIT_MAX = 'abc';
    resetAirdropRateLimit();
    for (let index = 0; index < 60; index += 1) {
      expect(checkAirdropRateLimit('env-fallback').allowed).toBe(true);
    }
    expect(checkAirdropRateLimit('env-fallback').allowed).toBe(false);

    process.env.AIRDROP_PROXY_RATE_LIMIT_MAX = '0';
    resetAirdropRateLimit();
    expect(checkAirdropRateLimit('zero-fallback').allowed).toBe(true);
    process.env.AIRDROP_PROXY_RATE_LIMIT_MAX = '-1';
    resetAirdropRateLimit();
    expect(checkAirdropRateLimit('negative-fallback').allowed).toBe(true);
    delete process.env.AIRDROP_PROXY_RATE_LIMIT_MAX;

    resetAirdropRateLimit();
    expect(checkAirdropRateLimit('option-zero', { max: 0 }).allowed).toBe(true);
    expect(checkAirdropRateLimit('option-nan', { max: Number.NaN }).allowed).toBe(true);
    expect(checkAirdropRateLimit('option-negative', { max: -5, windowMs: -1 }).allowed).toBe(true);
    expect(checkAirdropRateLimit('option-window', { max: 1, windowMs: Number.NaN }).allowed).toBe(
      true,
    );

    // Capacity eviction keeps Map recency aligned with bucket start time: a bucket reset after
    // its window moves to the tail, and a later flood clears the expired prefix instead of
    // paying an O(N) scan per new key.
    resetAirdropRateLimit();
    let nowMs = 1_700_000_000_000;
    for (let index = 0; index < 10_000; index += 1) {
      expect(
        checkAirdropRateLimit(`ip:${index}`, { now: () => nowMs, windowMs: 60_000, max: 1 })
          .allowed,
      ).toBe(true);
    }
    nowMs += 60_000;
    expect(
      checkAirdropRateLimit('ip:0', { now: () => nowMs, windowMs: 60_000, max: 1 }).allowed,
    ).toBe(true);
    expect(
      checkAirdropRateLimit('ip:0', { now: () => nowMs, windowMs: 60_000, max: 1 }).allowed,
    ).toBe(false);
    expect(
      checkAirdropRateLimit('ip:new', { now: () => nowMs, windowMs: 60_000, max: 1 }).allowed,
    ).toBe(true);
    expect(
      checkAirdropRateLimit('ip:1', { now: () => nowMs, windowMs: 60_000, max: 1 }).allowed,
    ).toBe(true);
    resetAirdropRateLimit();

    const request = (forwarded?: string, realIp?: string) =>
      new Request('http://localhost/api/airdrop/config', {
        headers: {
          ...(forwarded === undefined ? {} : { 'x-forwarded-for': forwarded }),
          ...(realIp === undefined ? {} : { 'x-real-ip': realIp }),
        },
      });
    process.env.AIRDROP_PROXY_RATE_LIMIT_MAX = '1';
    resetAirdropRateLimit();
    await enforceAirdropRateLimit(request('1.1.1.1, 203.0.113.5'));
    await expectRateLimited(() => enforceAirdropRateLimit(request('2.2.2.2, 203.0.113.5')));

    resetAirdropRateLimit();
    await enforceAirdropRateLimit(request('198.51.100.1, 203.0.113.9'));
    await expectRateLimited(() => enforceAirdropRateLimit(request('198.51.100.2, 203.0.113.9')));
    await enforceAirdropRateLimit(request(undefined, '203.0.113.20'));
    await expectRateLimited(() => enforceAirdropRateLimit(request(undefined, '203.0.113.20')));

    process.env.AIRDROP_TRUSTED_PROXY_HOPS = '2';
    resetAirdropRateLimit();
    await enforceAirdropRateLimit(request('203.0.113.30, 10.0.0.1'));
    await expectRateLimited(() => enforceAirdropRateLimit(request('203.0.113.30, 10.0.0.2')));
    delete process.env.AIRDROP_TRUSTED_PROXY_HOPS;

    process.env.AIRDROP_PROXY_RATE_LIMIT_MAX = '100';
    process.env.AIRDROP_PROXY_GLOBAL_RATE_LIMIT_MAX = '1';
    resetAirdropRateLimit();
    await enforceAirdropRateLimit(request('203.0.113.40'));
    await expectRateLimited(() => enforceAirdropRateLimit(request('203.0.113.41')));

    resetAirdropRateLimit();
    await enforceAirdropRateLimit(request('203.0.113.42'), { isWrite: false });
    await enforceAirdropRateLimit(request('203.0.113.43'), { isWrite: true });
    await expectRateLimited(() =>
      enforceAirdropRateLimit(request('203.0.113.44'), { isWrite: true }),
    );
  });

  it('returns 429 RATE_LIMITED with retry-after header and isolates callers per route', async () => {
    process.env.AIRDROP_PROXY_RATE_LIMIT_MAX = '1';
    vi.stubGlobal('fetch', upstreamFetchMock());
    const call = (ip: string) =>
      getAirdropConfigRoute(
        new Request('http://localhost/api/airdrop/config', {
          headers: { 'x-forwarded-for': ip },
        }),
      );
    const first = await call('203.0.113.60');
    expect(first.status).toBe(200);
    const second = await call('203.0.113.60');
    expect(second.status).toBe(429);
    expect(second.headers.get('retry-after')).toMatch(/^[1-9][0-9]*$/);
    const body = (await second.json()) as {
      error: { code: string; details: { retryAfter: number } };
    };
    expect(body.error.code).toBe('RATE_LIMITED');
    expect(Number.isSafeInteger(body.error.details.retryAfter)).toBe(true);
    expect(body.error.details.retryAfter).toBeGreaterThan(0);
    const other = await call('203.0.113.61');
    expect(other.status).toBe(200);
  });

  it('validates body content type and enforces the 64KB cap on headers and chunks', async () => {
    await expect(
      readAirdropJsonBody(
        new Request('http://localhost/api/airdrop/merkle/claims', {
          method: 'POST',
          headers: { 'content-type': 'text/plain' },
          body: '{}',
        }),
      ),
    ).rejects.toMatchObject({ code: 'INVALID_REQUEST', status: 400 });
    await expect(
      readAirdropJsonBody(
        new Request('http://localhost/api/airdrop/merkle/claims', {
          method: 'POST',
          headers: { 'content-type': 'application/json; charset=utf-8' },
          body: JSON.stringify({ hello: 'world' }),
        }),
      ),
    ).resolves.toEqual({ hello: 'world' });
    await expect(
      readAirdropJsonBody(
        new Request('http://localhost/api/airdrop/merkle/claims', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'content-length': String(64 * 1024 + 1),
          },
          body: '{}',
        }),
      ),
    ).rejects.toMatchObject({ code: 'INVALID_REQUEST', status: 400 });

    const chunk = new Uint8Array(32 * 1024).fill(0x61);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(chunk);
        controller.enqueue(chunk);
        controller.enqueue(chunk);
        controller.close();
      },
    });
    const chunked = new Request('http://localhost/api/airdrop/merkle/claims', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: stream,
      duplex: 'half',
    } as RequestInit);
    await expect(readAirdropJsonBody(chunked)).rejects.toMatchObject({
      code: 'INVALID_REQUEST',
      status: 400,
    });
  });

  it('wires all eight /api/airdrop routes to the server handlers', async () => {
    const routes: Array<{
      method: string;
      invoke: (ip: string) => Promise<Response>;
      expectedKey: string;
    }> = [
      {
        method: 'GET',
        expectedKey: 'tokenSymbol',
        invoke: (ip) =>
          getAirdropConfigRoute(
            new Request('http://localhost/api/airdrop/config', {
              headers: { 'x-forwarded-for': ip },
            }),
          ),
      },
      {
        method: 'GET',
        expectedKey: 'account',
        invoke: (ip) =>
          getAirdropAccountRoute(
            new Request(`http://localhost/api/airdrop/accounts/${ACCOUNT}`, {
              headers: { 'x-forwarded-for': ip },
            }),
            { params: Promise.resolve({ evmAddress: ACCOUNT }) },
          ),
      },
      {
        method: 'GET',
        expectedKey: 'solanaAddress',
        invoke: (ip) =>
          getAirdropSolanaAccountRoute(
            new Request(`http://localhost/api/airdrop/solana/${SOLANA_ADDRESS}`, {
              headers: { 'x-forwarded-for': ip },
            }),
            { params: Promise.resolve({ solanaAddress: SOLANA_ADDRESS }) },
          ),
      },
      {
        method: 'POST',
        expectedKey: 'lock',
        invoke: (ip) =>
          postMerkleAuthorizationRoute(
            makeJsonPost('/api/airdrop/merkle/authorizations', MERKLE_AUTH_BODY, ip),
          ),
      },
      {
        method: 'POST',
        expectedKey: 'status',
        invoke: (ip) =>
          postMerkleClaimRoute(makeJsonPost('/api/airdrop/merkle/claims', MERKLE_CLAIM_BODY, ip)),
      },
      {
        method: 'POST',
        expectedKey: 'binding',
        invoke: (ip) =>
          postSolanaBindingRoute(
            makeJsonPost('/api/airdrop/solana/bindings', SOLANA_BIND_BODY, ip),
          ),
      },
      {
        method: 'POST',
        expectedKey: 'authorization',
        invoke: (ip) =>
          postVoucherAuthorizationRoute(
            makeJsonPost('/api/airdrop/vouchers/authorizations', VOUCHER_AUTH_BODY, ip),
          ),
      },
      {
        method: 'POST',
        expectedKey: 'status',
        invoke: (ip) =>
          postVoucherClaimRoute(
            makeJsonPost('/api/airdrop/vouchers/claims', VOUCHER_CLAIM_BODY, ip),
          ),
      },
    ];
    let index = 0;
    for (const route of routes) {
      resetAirdropRateLimit();
      resetAirdropConfigCache();
      vi.stubGlobal('fetch', upstreamFetchMock());
      const response = await route.invoke(`203.0.113.${100 + index}`);
      index += 1;
      expect(response.status, `${route.method} route ${route.expectedKey}`).toBe(200);
      expect(response.headers.get('cache-control')).toBe('no-store');
      const body = (await response.json()) as Record<string, unknown>;
      expect(body, `${route.method} route ${route.expectedKey}`).toHaveProperty(route.expectedKey);
    }

    const postPaths = [
      ['/api/airdrop/merkle/authorizations', MERKLE_AUTH_BODY],
      ['/api/airdrop/merkle/claims', MERKLE_CLAIM_BODY],
      ['/api/airdrop/solana/bindings', SOLANA_BIND_BODY],
      ['/api/airdrop/vouchers/authorizations', VOUCHER_AUTH_BODY],
      ['/api/airdrop/vouchers/claims', VOUCHER_CLAIM_BODY],
    ] as const;
    const postHandlers = [
      postMerkleAuthorizationRoute,
      postMerkleClaimRoute,
      postSolanaBindingRoute,
      postVoucherAuthorizationRoute,
      postVoucherClaimRoute,
    ];
    for (const [pathname, body] of postPaths) {
      const handler = postHandlers[postPaths.findIndex(([path]) => path === pathname)];
      resetAirdropRateLimit();
      const response = await handler!(
        new Request(`http://localhost${pathname}`, {
          method: 'POST',
          headers: { 'content-type': 'text/plain', 'x-forwarded-for': '203.0.113.200' },
          body: JSON.stringify(body),
        }),
      );
      expect(response.status).toBe(400);
      const payload = (await response.json()) as { error: { code: string } };
      expect(payload.error.code).toBe('INVALID_REQUEST');
    }
  });

  it('shares one caller quota across dynamic address routes per IP', async () => {
    process.env.AIRDROP_PROXY_RATE_LIMIT_MAX = '1';
    const OTHER_SOLANA = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d';
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith('/v1/airdrop/config')) return jsonResponse(configFixture());
        if (url.includes('/v1/airdrop/accounts/')) {
          const address = decodeURIComponent(url.split('/v1/airdrop/accounts/')[1] ?? '');
          return jsonResponse({ ...accountFixture(), account: address });
        }
        if (url.includes('/v1/airdrop/solana/')) {
          const address = decodeURIComponent(url.split('/v1/airdrop/solana/')[1] ?? '');
          return jsonResponse({ ...solanaAccountFixture(), solanaAddress: address });
        }
        throw new Error(`unexpected ${url}`);
      }),
    );
    resetAirdropRateLimit();
    resetAirdropConfigCache();
    const requestAccount = (address: string, ip: string) =>
      getAirdropAccountRoute(
        new Request(`http://localhost/api/airdrop/accounts/${address}`, {
          headers: { 'x-forwarded-for': ip },
        }),
        { params: Promise.resolve({ evmAddress: address }) },
      );
    expect((await requestAccount(ACCOUNT, '203.0.113.70')).status).toBe(200);
    expect((await requestAccount(OTHER_ACCOUNT, '203.0.113.70')).status).toBe(429);

    resetAirdropRateLimit();
    resetAirdropConfigCache();
    const requestSolana = (address: string, ip: string) =>
      getAirdropSolanaAccountRoute(
        new Request(`http://localhost/api/airdrop/solana/${address}`, {
          headers: { 'x-forwarded-for': ip },
        }),
        { params: Promise.resolve({ solanaAddress: address }) },
      );
    expect((await requestSolana(SOLANA_ADDRESS, '203.0.113.71')).status).toBe(200);
    expect((await requestSolana(OTHER_SOLANA, '203.0.113.71')).status).toBe(429);
  });

  it('checks the scoped bucket before the global bucket', async () => {
    process.env.AIRDROP_PROXY_RATE_LIMIT_MAX = '1';
    process.env.AIRDROP_PROXY_GLOBAL_RATE_LIMIT_MAX = '2';
    resetAirdropRateLimit();
    const request = (ip: string) =>
      new Request('http://localhost/api/airdrop/config', {
        headers: { 'x-forwarded-for': ip },
      });
    await enforceAirdropRateLimit(request('203.0.113.80'));
    for (let index = 0; index < 5; index += 1) {
      await expectRateLimited(() => enforceAirdropRateLimit(request('203.0.113.80')));
    }
    // Scoped rejections above must not touch the global bucket, so a second caller still fits.
    await enforceAirdropRateLimit(request('203.0.113.81'));
    await expectRateLimited(() => enforceAirdropRateLimit(request('203.0.113.82')));
  });

  it('never exposes Solana binding fields from the public eligibility endpoint', async () => {
    const bindingMismatch = {
      ...solanaAccountFixture(),
      bound: true,
      claimChainId: 84532,
    };
    let solanaPayload: Record<string, unknown> = bindingMismatch;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith('/v1/airdrop/config')) return jsonResponse(configFixture());
        return jsonResponse(solanaPayload);
      }),
    );
    {
      const publicAccount = await getAirdropSolanaAccount(SOLANA_ADDRESS);
      expect(publicAccount).not.toHaveProperty('bound');
      expect(publicAccount).not.toHaveProperty('binding');
      expect(publicAccount).not.toHaveProperty('voucher');
      expect(publicAccount).not.toHaveProperty('claimChainId');
    }

    resetAirdropConfigCache();
    solanaPayload = {
      ...solanaAccountFixture(),
      binding: {
        evmAddress: ACCOUNT,
        claimChainId: 11155111,
        boundAt: '2026-12-27T00:00:00.000Z',
      },
      voucher: {
        voucherId: VOUCHER_ID,
        claimChainId: 84532,
        status: 'unclaimed',
        txHash: null,
      },
    };
    {
      const publicAccount = await getAirdropSolanaAccount(SOLANA_ADDRESS);
      expect(publicAccount).not.toHaveProperty('bound');
      expect(publicAccount).not.toHaveProperty('binding');
      expect(publicAccount).not.toHaveProperty('voucher');
      expect(publicAccount).not.toHaveProperty('claimChainId');
    }

    resetAirdropConfigCache();
    solanaPayload = {
      ...solanaPayload,
      voucher: {
        voucherId: VOUCHER_ID,
        claimChainId: 11155111,
        status: 'unclaimed',
        txHash: null,
      },
    };
    {
      const publicAccount = await getAirdropSolanaAccount(SOLANA_ADDRESS);
      expect(publicAccount).not.toHaveProperty('bound');
      expect(publicAccount).not.toHaveProperty('binding');
      expect(publicAccount).not.toHaveProperty('voucher');
      expect(publicAccount).not.toHaveProperty('claimChainId');
    }
  });

  it('keeps tracked voucher bindings readable when Solana vouchers are disabled', async () => {
    const disabledConfig = makeDisabledSolanaConfig();
    const voucher = solanaVoucherFixture();
    let payload: Record<string, unknown> = {};
    let activeConfig: Record<string, unknown> = disabledConfig;
    stubConfigPayloadFetch(
      () => activeConfig,
      () => payload,
    );

    payload = {
      ...accountFixture(),
      solanaVouchers: [voucher],
    };
    await expect(getAirdropAccount(ACCOUNT)).resolves.not.toHaveProperty('solanaVouchers');

    resetAirdropConfigCache();
    payload = {
      ...solanaAccountFixture(),
      binding: {
        evmAddress: ACCOUNT,
        claimChainId: 11155111,
        boundAt: '2026-12-27T00:00:00.000Z',
      },
      voucher: {
        voucherId: VOUCHER_ID,
        claimChainId: 11155111,
        status: 'unclaimed',
        txHash: null,
      },
    };
    {
      const publicAccount = await getAirdropSolanaAccount(SOLANA_ADDRESS);
      expect(publicAccount).not.toHaveProperty('bound');
      expect(publicAccount).not.toHaveProperty('binding');
      expect(publicAccount).not.toHaveProperty('voucher');
      expect(publicAccount).not.toHaveProperty('claimChainId');
    }

    resetAirdropConfigCache();
    activeConfig = configFixture();
    payload = {
      ...accountFixture(),
      solanaVouchers: [{ ...voucher, claimChainId: 84532 }],
    };
    await expect(getAirdropAccount(ACCOUNT)).resolves.not.toHaveProperty('solanaVouchers');
  });

  it('never exposes binding or voucher chain fields from the public Solana endpoint', async () => {
    const disabledConfig = makeDisabledSolanaConfig();
    const voucher = solanaVoucherFixture();
    let payload: Record<string, unknown> = {};
    stubConfigPayloadFetch(
      () => disabledConfig,
      () => payload,
    );

    for (const claimChainId of [84532, 137]) {
      payload = { ...accountFixture(), solanaVouchers: [{ ...voucher, claimChainId }] };
      await expect(getAirdropAccount(ACCOUNT)).resolves.not.toHaveProperty('solanaVouchers');

      payload = {
        ...solanaAccountFixture(),
        binding: {
          evmAddress: ACCOUNT,
          claimChainId,
          boundAt: '2026-12-27T00:00:00.000Z',
        },
      };
      {
        const publicAccount = await getAirdropSolanaAccount(SOLANA_ADDRESS);
        expect(publicAccount).not.toHaveProperty('bound');
        expect(publicAccount).not.toHaveProperty('binding');
        expect(publicAccount).not.toHaveProperty('voucher');
        expect(publicAccount).not.toHaveProperty('claimChainId');
      }

      payload = {
        ...solanaAccountFixture(),
        binding: {
          evmAddress: ACCOUNT,
          claimChainId: 11155111,
          boundAt: '2026-12-27T00:00:00.000Z',
        },
        voucher: {
          voucherId: VOUCHER_ID,
          claimChainId,
          status: 'unclaimed',
          txHash: null,
        },
      };
      {
        const publicAccount = await getAirdropSolanaAccount(SOLANA_ADDRESS);
        expect(publicAccount).not.toHaveProperty('bound');
        expect(publicAccount).not.toHaveProperty('binding');
        expect(publicAccount).not.toHaveProperty('voucher');
        expect(publicAccount).not.toHaveProperty('claimChainId');
      }
    }

    payload = { ...accountFixture(), solanaVouchers: [voucher] };
    await expect(getAirdropAccount(ACCOUNT)).resolves.not.toHaveProperty('solanaVouchers');

    payload = {
      ...solanaAccountFixture(),
      binding: {
        evmAddress: ACCOUNT,
        claimChainId: 11155111,
        boundAt: '2026-12-27T00:00:00.000Z',
      },
      voucher: {
        voucherId: VOUCHER_ID,
        claimChainId: 11155111,
        status: 'unclaimed',
        txHash: null,
      },
    };
    {
      const publicAccount = await getAirdropSolanaAccount(SOLANA_ADDRESS);
      expect(publicAccount).not.toHaveProperty('bound');
      expect(publicAccount).not.toHaveProperty('binding');
      expect(publicAccount).not.toHaveProperty('voucher');
      expect(publicAccount).not.toHaveProperty('claimChainId');
    }
  });

  it('requires a Base58 Solana address on binding requests', () => {
    expect(solanaBindingRequestSchema.safeParse(SOLANA_BIND_BODY).success).toBe(true);
    expect(
      solanaBindingRequestSchema.safeParse({ ...SOLANA_BIND_BODY, solanaAddress: 'not-base58' })
        .success,
    ).toBe(false);
    expect(
      solanaBindingRequestSchema.safeParse({
        ...SOLANA_BIND_BODY,
        solanaAddress: '0OIl'.repeat(8),
      }).success,
    ).toBe(false);
  });

  it('serves private voucher and Solana binding lookups only through signed request schemas', async () => {
    expect(airdropAccountVouchersRequestSchema.safeParse(ACCOUNT_VOUCHERS_BODY).success).toBe(true);
    expect(airdropSolanaLookupRequestSchema.safeParse(SOLANA_LOOKUP_BODY).success).toBe(true);
    const voucher = {
      solanaAddress: SOLANA_ADDRESS,
      voucherId: VOUCHER_ID,
      amountUsd: '25',
      amountWei: fixtureMetadata.solanaTotalWei,
      tier: 'T4',
      protocols: ['jupiter'],
      claimChainId: 11155111,
      status: 'unclaimed',
      txHash: null,
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith('/v1/airdrop/config')) return jsonResponse(configFixture());
        if (url.endsWith('/v1/airdrop/accounts/vouchers')) {
          return jsonResponse({
            environment: 'testnet',
            poolId: '1',
            account: ACCOUNT,
            solanaVouchers: [voucher],
          });
        }
        if (url.endsWith('/v1/airdrop/solana/lookup')) {
          return jsonResponse({
            environment: 'testnet',
            poolId: '1',
            solanaAddress: SOLANA_ADDRESS,
            bound: true,
            binding: {
              evmAddress: ACCOUNT,
              claimChainId: 11155111,
              boundAt: '2026-12-27T00:00:00.000Z',
            },
            voucher: {
              voucherId: VOUCHER_ID,
              claimChainId: 11155111,
              status: 'unclaimed',
              txHash: null,
            },
          });
        }
        throw new Error(`unexpected url ${url}`);
      }),
    );
    resetAirdropConfigCache();
    await expect(getAirdropAccountVouchers(ACCOUNT_VOUCHERS_BODY)).resolves.toMatchObject({
      account: ACCOUNT,
      solanaVouchers: [{ voucherId: VOUCHER_ID, claimChainId: 11155111 }],
    });
    resetAirdropConfigCache();
    await expect(lookupAirdropSolanaBinding(SOLANA_LOOKUP_BODY)).resolves.toMatchObject({
      bound: true,
      binding: { claimChainId: 11155111 },
      voucher: { voucherId: VOUCHER_ID },
    });
  });

  it('rejects Solana binding and voucher authorization responses that disagree with requests', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('/v1/airdrop/config')) return jsonResponse(configFixture());
        if (url.endsWith('/v1/airdrop/solana/bindings')) {
          return jsonResponse({
            ...bindingResponseFixture(),
            binding: {
              ...(bindingResponseFixture().binding as Record<string, unknown>),
              solanaAddress: '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d',
            },
          });
        }
        if (url.endsWith('/v1/airdrop/vouchers/authorizations')) {
          const body = JSON.parse(String(init?.body)) as { deadline: number };
          return jsonResponse(
            voucherAuthorizationFixture({ account: ACCOUNT, deadline: body.deadline + 1 }),
          );
        }
        throw new Error(`unexpected ${url}`);
      }),
    );
    resetAirdropConfigCache();
    await expect(bindAirdropSolana(SOLANA_BIND_BODY)).rejects.toMatchObject({
      code: 'CONFIG_MISMATCH',
      status: 503,
    });
    await expect(authorizeAirdropVoucher(VOUCHER_AUTH_BODY)).rejects.toMatchObject({
      code: 'CONFIG_MISMATCH',
      status: 503,
    });
  });

  it('keeps Airdrop API env/token references out of client modules', () => {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
    for (const file of [
      'lib/airdrop/client.ts',
      'lib/airdrop/evm.ts',
      'lib/airdrop/phantom.ts',
      'components/airdrop/airdrop-client.tsx',
    ]) {
      const text = readFileSync(path.join(root, file), 'utf8');
      expect(text, file).not.toContain('AIRDROP_API_URL');
      expect(text, file).not.toContain('AIRDROP_API_TOKEN');
      expect(text, file).not.toContain('AIRDROP_APP_DOMAIN');
    }
  });
});
