// Environment manifest types shared by the generated active manifests, the client-safe
// registry and the server-only resolver. Pure types only — no runtime imports.

export type Environment = 'mainnet' | 'testnet';

export type Capability =
  | 'read'
  | 'write'
  | 'registration'
  | 'faucet'
  | 'airdrop'
  | 'swap'
  | 'genesis'
  | 'preorder'
  | 'pol'
  | 'vault'
  | 'dao'
  | 'referral'
  | 'psm'
  | 'usr'
  | 'cdp'
  | 'bridge'
  | 'crossChainStaking';

export type PublicContracts = {
  status: 'deployed';
  addresses: Record<string, string>;
  abiVersion: string;
  deploymentBlock: number;
  implementationCodehashes: Record<string, string>;
};

export type PublicChainManifest = {
  chainId: number;
  environment: Environment;
  explorer: string;
  layerZeroEid: number;
  finalityPolicy: { safeBlockLag: number };
  contracts: PublicContracts;
  kernel7702Implementation: string;
  kernel7702Codehash: string;
  nativeUsdFeed: string | null;
  eip7702TxType: '0x04';
  authorizationPolicy: 'chain-specific';
  gasPaymentPolicy: 'user-pays-native';
  features: readonly string[];
  capabilities: readonly Capability[];
  browserRpc: readonly string[];
};

export type PublicManifest = {
  environment: Environment;
  digest: string;
  chainIds: readonly number[];
  hubChainId: number;
  defaultPageChainId: number;
  chainAliases: Readonly<Record<string, number>>;
  writableChainIds: readonly number[];
  capabilities: readonly Capability[];
  browserGraphOrigins: readonly string[];
  registrationValueHeadroom: { readonly num: string; readonly den: string };
  chains: Readonly<Record<string, PublicChainManifest>>;
};

export type ServerChainManifest = {
  rpc: { primary: string; fallback: string };
  subgraphEndpoint: string;
};

export type ServerManifest = {
  environment: Environment;
  digest: string;
  requiredBindings: readonly ('rpc' | 'subgraph')[];
  chains: Readonly<Record<string, ServerChainManifest>>;
};

export type EnvLookup = Record<string, string | undefined>;

export type DeployedContracts = {
  status: 'deployed';
  addresses: Record<string, string>;
  abiVersion: string;
  deploymentBlock: number;
  implementationCodehashes: Record<string, string>;
};

export type OutrunChainConfig = {
  chainId: number;
  environment: Environment;
  viemChain: import('viem').Chain;
  explorer: string;
  layerZeroEid: number;
  finalityPolicy: { safeBlockLag: number } | null;
  contracts: DeployedContracts;
  kernel7702Implementation: string;
  kernel7702Codehash: string;
  nativeUsdFeed: string | null;
  eip7702TxType: '0x04';
  authorizationPolicy: 'chain-specific';
  gasPaymentPolicy: 'user-pays-native';
  /** Resolved Alchemy primary + Infura fallback; null on the client (no server env lookup). */
  rpc: { primary: string; fallback: string } | null;
  /** Subgraph endpoint; null on the client and when the runtime env is unprovisioned. */
  subgraphEndpoint: string | null;
  features: readonly string[];
  capabilities: readonly Capability[];
  /** Browser read-channel endpoints (public manifest only, build-time resolved). */
  browserRpc: readonly string[];
};

export type ResolvedChain =
  { status: 'ok'; config: OutrunChainConfig } | { status: 'not-configured'; reason: string };
