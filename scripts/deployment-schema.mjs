// deployment-schema.mjs — Zod schemas for the current ABI release's manifest
// (contracts/abi/<abiVersion>/manifest.json, abiVersion = CURRENT_ABI_VERSION below) and
// deployments/<env>/{chainId}.json (deployment-artifact field lists, direct transcription),
// plus the shared EIP-55 helpers backed by viem getAddress (generator emits, validators check).
// Shared by the artifact generator (build-time) and scripts/check-abi-manifest.mjs (CI).

// --- EIP-55 (viem) -------------------------------------------------------------
import { getAddress } from 'viem';

// Exact EIP-55 casing: viem isAddress(address, { strict: true }) accepts all-lowercase,
// so compare against the checksummed form instead.
export function isChecksumAddress(address) {
  try {
    return getAddress(address) === address;
  } catch {
    return false;
  }
}

// --- schemas ------------------------------------------------------------------
import { z } from 'zod';

const checksummedAddress = z
  .string()
  .regex(/^0x[0-9a-fA-F]{40}$/)
  .refine(isChecksumAddress, { message: 'address must be exact EIP-55 checksummed' });

const txHash = z.string().regex(/^0x[0-9a-fA-F]{64}$/);
const sha256Hex = z.string().regex(/^[0-9a-f]{64}$/);
const codehash = z.string().regex(/^0x[0-9a-fA-F]{64}$/);

const instanceDetailSchema = z.object({
  address: checksummedAddress,
  implementation: checksummedAddress.nullable().optional(),
  deploymentTx: txHash.nullable().optional(),
  deploymentBlock: z.number().int().nonnegative().nullable().optional(),
  runtimeCodehash: codehash.nullable().optional(),
});

// Contract-table keys are identifiers consumed downstream (subgraph datasource suffixes,
// frontend multicall loops): `Name`, or `Family.Instance` / `Family.Instance(Suffix)` for
// instance families. Whitespace or stray bracket pairs are generation bugs (e.g. the
// `Family.UBNB) (impl` leak of the v1-rc4 round) and must fail the schema, not ship.
const contractKey = z
  .string()
  .regex(/^[A-Za-z0-9]+(\.[A-Za-z0-9]+)*(\([A-Za-z0-9]+\))?$/, 'malformed contract key');

export const contractEntrySchema = z.object({
  abi: z.string().min(1),
  address: checksummedAddress.nullable(),
  status: z.enum(['deployed', 'undeployed', 'dynamic']),
  implementation: checksummedAddress.nullable().optional(),
  deploymentTx: txHash.nullable().optional(),
  deploymentBlock: z.number().int().nonnegative().nullable().optional(),
  runtimeCodehash: codehash.nullable().optional(),
  instances: z.record(contractKey, instanceDetailSchema).optional(),
  note: z.string().optional(),
});

// ABI release directory name. A release directory is immutable once written: a semantic ABI
// change opens a NEW version directory instead of overwriting the old one, so one version never
// holds two different byte sets. deployments/<env>/*.json name the version they use; a non-current RC
// directory may be pruned once deployments point at the new version (docs/architecture.md §8),
// with rollback from git history. The enum lists every parseable version name; CURRENT_ABI_VERSION
// names the deployed release used for validation and generator output.
export const ABI_VERSIONS = [
  'v1-rc',
  'v1-rc2',
  'v1-rc3',
  'v1-rc4',
  'v1-rc5',
  'v1-rc6',
  'v1-rc7',
  'v1-rc8',
  'v1-rc9',
];
// The release backed by the current deployment tables.
export const CURRENT_ABI_VERSION = 'v1-rc9';

export const manifestSchema = z.object({
  abiVersion: z.enum(ABI_VERSIONS),
  memeverseCommit: z.string().regex(/^[0-9a-f]{40}$/),
  outstakeCommit: z.string().regex(/^[0-9a-f]{40}$/),
  kernelTagCommit: z.string().regex(/^[0-9a-f]{40}$/),
  abis: z.record(z.string(), sha256Hex),
  chains: z.record(
    z.string().regex(/^[0-9]+$/),
    z.object({
      kernel7702: z.object({
        implementation: checksummedAddress,
        runtimeCodehash: codehash,
        observedBlock: z.number().int().nonnegative().nullable(),
      }),
      contracts: z.record(contractKey, contractEntrySchema),
    }),
  ),
});

// Closed capability vocabulary: every surface/chain capability the app can gate on.
export const CAPABILITIES = [
  'read',
  'write',
  'registration',
  'faucet',
  'airdrop',
  'swap',
  'genesis',
  'preorder',
  'pol',
  'vault',
  'dao',
  'referral',
  'psm',
  'usr',
  'cdp',
  'bridge',
  'crossChainStaking',
];
export const capabilitySchema = z.enum(CAPABILITIES);
export const environmentSchema = z.enum(['mainnet', 'testnet']);

export const chainConfigSchema = z.object({
  chainId: z.number().int().positive(),
  environment: environmentSchema,
  rpc: z.object({ primary: z.string().url().min(1), fallback: z.string().url().min(1) }),
  explorer: z.string().url(),
  layerZeroEid: z.number().int().nonnegative(),
  finalityPolicy: z.object({ safeBlockLag: z.number().int().nonnegative() }),
  contracts: z
    .record(contractKey, checksummedAddress)
    .refine((value) => Object.keys(value).length > 0, { message: 'contracts must not be empty' }),
  deploymentBlock: z.number().int().nonnegative(),
  abiVersion: z.enum(ABI_VERSIONS),
  implementationCodehashes: z.record(z.string(), codehash),
  kernel7702Implementation: checksummedAddress,
  kernel7702Codehash: codehash,
  eip7702TxType: z.literal('0x04'),
  authorizationPolicy: z.literal('chain-specific'),
  gasPaymentPolicy: z.literal('user-pays-native'),
  subgraphEndpoint: z.string().min(1),
  nativeUsdFeed: checksummedAddress.optional(),
  features: z.array(z.string()),
  browserRpc: z.array(z.string().url().min(1)).min(1),
});
