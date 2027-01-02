#!/usr/bin/env node
// generate-deployment-artifacts.mjs — assemble contracts/abi/<version>/manifest.json and
// deployments/<env>/{chainId}.json from explicit inputs:
//   OUTRUN_ENVIRONMENT=testnet|mainnet
//   OUTRUN_DEPLOY_SWEEP         address-keyed chain reads (tx/block/codehash/impl)
//   OUTRUN_ABI_SHA256_FILE      per-ABI-file sha256 lines from export-abi.mjs
//   MEMEVERSE_COMMIT / OUTSTAKE_COMMIT / KERNEL_TAG_COMMIT
// then validate both through scripts/deployment-schema.mjs (fail-closed, nothing is
// written unless the schemas pass). Mainnet generation is refused until certified mainnet
// topology/certification inputs exist (Phase 2); testnet chain set: 11155111/84532/421614.

import { readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getAddress } from 'viem';
import { CURRENT_ABI_VERSION, chainConfigSchema, manifestSchema } from './deployment-schema.mjs';

const REPO = fileURLToPath(new URL('.', import.meta.url)) + '../';
const ENVIRONMENT = process.env.OUTRUN_ENVIRONMENT?.trim();
if (ENVIRONMENT !== 'testnet' && ENVIRONMENT !== 'mainnet') {
  throw new Error('OUTRUN_ENVIRONMENT=mainnet|testnet is required');
}
if (ENVIRONMENT === 'mainnet') {
  throw new Error(
    'mainnet deployment generation requires certified mainnet topology + evidence inputs; not configured',
  );
}
const SWEEP_FILE = process.env.OUTRUN_DEPLOY_SWEEP?.trim();
const ABI_SHA_FILE = process.env.OUTRUN_ABI_SHA256_FILE?.trim();
if (!SWEEP_FILE || !ABI_SHA_FILE) {
  throw new Error('OUTRUN_DEPLOY_SWEEP and OUTRUN_ABI_SHA256_FILE are required explicit inputs');
}
const full = JSON.parse(readFileSync(SWEEP_FILE, 'utf8'));

const COMMITS = {
  memeverse: process.env.MEMEVERSE_COMMIT?.trim(),
  outstake: process.env.OUTSTAKE_COMMIT?.trim(),
  kernel: process.env.KERNEL_TAG_COMMIT?.trim(),
};
for (const [key, value] of Object.entries(COMMITS)) {
  if (!value || !/^[0-9a-f]{40}$/.test(value)) {
    throw new Error(`${key} commit is required (40-char sha)`);
  }
}
const KERNEL = {
  implementation: getAddress('0xd6cedde84be40893d153be9d467cd6ad37875b28'),
  // Measured on the public RPC of each deployed chain.
  codehash: {
    11155111: '0x1cacd781072bcb657a6306afd074049f35d0a9d7f50eccda9b12bdd00c636995',
    84532: '0x0b7b78a4c39a523ebfc23394a547dffd0b9eb0276740e8ce59b6b87287ded3af',
    421614: '0xbf56eb9abfca858cf7aef8c86b97b93fe776547de7793b0dc25d801ae26fc9ac',
  },
  observedBlock: { 11155111: null, 84532: null, 421614: 318790661 },
};
const CHAINS = [
  {
    id: 421614,
    env: 'ARB_SEPOLIA',
    explorer: 'https://sepolia.arbiscan.io',
    layerZeroEid: 40231, // ARBITRUM_SEPOLIA_EID from deployment .env
    safeBlockLag: 24, // engineering default (rollup); tunable
    alchemyHost: 'arb-sepolia.g.alchemy.com',
    infuraHost: 'arbitrum-sepolia.infura.io',
  },
  {
    id: 84532,
    env: 'BASE_SEPOLIA',
    explorer: 'https://sepolia.basescan.org',
    layerZeroEid: 40245, // BASE_SEPOLIA_EID from deployment .env
    safeBlockLag: 12, // engineering default (rollup); tunable
    alchemyHost: 'base-sepolia.g.alchemy.com',
    infuraHost: 'base-sepolia.infura.io',
  },
  {
    id: 11155111,
    env: 'ETHEREUM_SEPOLIA',
    explorer: 'https://sepolia.etherscan.io',
    layerZeroEid: 40161, // ETHEREUM_SEPOLIA_EID from deployment .env
    safeBlockLag: 12, // engineering default; tunable
    alchemyHost: 'eth-sepolia.g.alchemy.com',
    infuraHost: 'sepolia.infura.io',
  },
];
const FEATURES = [
  'swap',
  'genesis',
  'preorder',
  'pol',
  'vault',
  'dao',
  'referral',
  'faucet',
  'psm',
  'usr',
  'cdp',
  'bridge',
  'crossChainStaking',
];
// Permit2 address comes from deployment truth, not memory: every deployed
// MemeverseSwapRouter's `permit2()` immutable (read on-chain, three chains) equals the
// frozen script's CANONICAL_PERMIT2 constant. Empirically that address is the genuine
// Uniswap Permit2 canonical singleton — same address, live (9152 bytes) on Ethereum
// mainnet and all three testnets; Sourcify-verified against official Uniswap source
// (solc 0.8.17, optimizer 1000000 — Uniswap's own build config). Per-chain runtime
// codehash differs BY DESIGN: Permit2's DOMAIN_SEPARATOR immutable hashes chainId.
// Chainlink native/USD aggregators (onchain-observed; absent chain -> the USD rows hide).
// BNB family has no feed in this chain set (no BSC testnet), so UBNB's USD line is hidden.
const NATIVE_USD_FEED = {
  11155111: getAddress('0x694aa1769357215de4fac081bf1f309adc325306'), // ETH/USD
  421614: getAddress('0xd30e2101a97dcbaebcbc04f14c3f624e67a35165'), // ETH/USD (mock)
};

const PERMIT2 = getAddress('0x000000000022d473030f116ddee9f6b43ac78ba3');
// Bytecode differs per chain (independently deployed instances); measured
// via public RPCs, same sweep as the other codehashes.
const PERMIT2_CODEHASH = {
  11155111: '0x96d9f5c3f0fb0423426b7f970186235b7347027f4e5c19c40c412b7d97fc3751',
  84532: '0xdcde65555316946c298e4c60c6213eb5c3aeab4354d1f3fac5427236bcbb9ebe',
  421614: '0x055d90ff6146107f315c7c306b841138ec59c541a8e4e04df787c38ce400a1e4',
};
const BROWSER_RPC = {
  11155111: ['https://ethereum-sepolia-rpc.publicnode.com', 'https://1rpc.io/sepolia'],
  84532: ['https://base-sepolia-rpc.publicnode.com', 'https://sepolia.base.org'],
  421614: ['https://arbitrum-sepolia-rpc.publicnode.com', 'https://sepolia-rollup.arbitrum.io/rpc'],
};
const POOL_MANAGER = {
  11155111: getAddress('0xe03a1074c86cfedd5c142c4f04f1a1536e203543'), // official
  84532: getAddress('0x05e73354cfdd6745c338b50bcfdfa3aa6fa03408'), // official
  421614: getAddress('0xfb3e0c6f74eb1a21cc1da29aec80d2dfe6c9a317'), // official
};

// ABI-file sha256 lines: "sha256 <hash>  <path>". export-abi's legacy non-sha notices are
// skipped explicitly; any other malformed line, duplicate basename, empty file or set that
// disagrees with the release directory fails closed instead of silently shrinking `abis`.
const abis = {};
const abiPaths = new Map();
for (const line of readFileSync(ABI_SHA_FILE, 'utf8').split('\n')) {
  if (!line.trim()) continue;
  if (/^(?:shared name across repos|flat name collision fallback):/.test(line)) continue;
  const m = line.match(/^sha256 ([0-9a-f]{64})\s+(\S+)$/);
  if (!m) throw new Error(`malformed ABI sha line: ${line}`);
  const path = m[2];
  const name = path
    .split('/')
    .pop()
    ?.replace(/\.json$/, '');
  if (!name) throw new Error(`malformed ABI sha line (no file name): ${line}`);
  if (abiPaths.has(name))
    throw new Error(`duplicate ABI sha name "${name}": ${abiPaths.get(name)} and ${path}`);
  abiPaths.set(name, path);
  abis[name] = m[1];
}
if (abiPaths.size === 0) throw new Error('ABI sha file has no sha256 entries');
const expectedAbis = readdirSync(join(REPO, 'contracts', 'abi', CURRENT_ABI_VERSION))
  .filter((file) => file.endsWith('.json') && file !== 'manifest.json')
  .map((file) => file.replace(/\.json$/, ''))
  .sort();
const missingAbis = expectedAbis.filter((name) => !abiPaths.has(name));
const unexpectedAbis = [...abiPaths.keys()].filter((name) => !expectedAbis.includes(name)).sort();
if (missingAbis.length || unexpectedAbis.length)
  throw new Error(
    `ABI sha set does not match contracts/abi/${CURRENT_ABI_VERSION}: missing [${missingAbis.join(', ')}] unexpected [${unexpectedAbis.join(', ')}]`,
  );

function row(chain, displayName) {
  const hit = full[String(chain)].find((e) => e.name === displayName);
  if (!hit) throw new Error(`deploy-full row not found: ${chain} ${displayName}`);
  return hit;
}
function deployedEntry({ abi, row, status = 'deployed', note }) {
  return {
    abi,
    address: getAddress(row.address),
    status,
    ...(row.implementation ? { implementation: getAddress(row.implementation) } : {}),
    ...(row.block != null ? { deploymentBlock: parseInt(row.block, 16) } : {}),
    ...(row.codehash ? { runtimeCodehash: row.codehash } : {}),
    ...(note ? { note } : {}),
  };
}
function undeployedEntry(abi, note) {
  return { abi, address: null, status: 'undeployed', note };
}
function dynamicEntry({ abi, row, note }) {
  return {
    abi,
    address: null,
    status: 'dynamic',
    implementation: getAddress(row.address),
    ...(row.tx ? { deploymentTx: row.tx } : {}),
    ...(row.block != null ? { deploymentBlock: parseInt(row.block, 16) } : {}),
    ...(row.codehash ? { runtimeCodehash: row.codehash } : {}),
    note: note ?? 'per-verse instances are deployed at runtime via MemeverseProxyDeployer',
  };
}
function instancesEntry({ abi, instances, note }) {
  return {
    abi,
    address: null,
    status: 'deployed',
    instances: Object.fromEntries(
      Object.entries(instances).map(([k, r]) => [
        k,
        {
          address: getAddress(r.address),
          ...(r.implementation ? { implementation: getAddress(r.implementation) } : {}),
          ...(r.block != null ? { deploymentBlock: parseInt(r.block, 16) } : {}),
          ...(r.codehash ? { runtimeCodehash: r.codehash } : {}),
        },
      ]),
    ),
    ...(note ? { note } : {}),
  };
}
function instanceRows(chain, prefix) {
  return Object.fromEntries(
    full[String(chain)]
      .filter((e) => e.name.startsWith(`${prefix} (`) && !e.name.endsWith('(impl)'))
      .map((e) => [e.name.slice(e.name.indexOf('(') + 1, -1), e]),
  );
}

// Per-chain contract maps. Keys = canonical manifest names.
function manifestContracts(chain) {
  const isSep = chain === 11155111;
  const isBase = chain === 84532;
  const c = {
    MemeverseLauncher: deployedEntry({
      abi: 'MemeverseLauncherUpgradeable',
      row: row(chain, 'MemeverseLauncher'),
    }),
    MemeverseRegistrarOmnichain: isSep
      ? undeployedEntry(
          'MemeverseRegistrarOmnichainUpgradeable',
          'center chain (11155111) uses MemeverseRegistrarAtLocal; user entry there is MemeverseRegistrationCenter',
        )
      : deployedEntry({
          abi: 'MemeverseRegistrarOmnichainUpgradeable',
          row: row(chain, 'MemeverseRegistrarAtLocal'),
          note: 'same CREATE3 address hosts the Omnichain registrar form on remote chains',
        }),
    MemeverseFeePreviewReader: deployedEntry({
      abi: 'MemeverseFeePreviewReader',
      row: row(chain, 'MemeverseFeePreviewReader'),
    }),
    POLend: deployedEntry({ abi: 'POLendUpgradeable', row: row(chain, 'POLend') }),
    POLSplitter: deployedEntry({ abi: 'POLSplitterUpgradeable', row: row(chain, 'POLSplitter') }),
    MemeverseSwapRouter: deployedEntry({
      abi: 'MemeverseSwapRouter',
      row: row(chain, 'MemeverseSwapRouter'),
    }),
    MemeverseYTFlashSwapRouter: deployedEntry({
      abi: 'MemeverseYTFlashSwapRouter',
      row: row(chain, 'MemeverseYTFlashSwapRouter'),
    }),
    MemeverseExitHelper: deployedEntry({
      abi: 'MemeverseExitHelper',
      row: row(chain, 'MemeverseExitHelper'),
    }),
    MemeverseUniswapHookLens: deployedEntry({
      abi: 'MemeverseUniswapHookLens',
      row: row(chain, 'MemeverseUniswapHookLens'),
    }),
    MemeverseUniswapHook: deployedEntry({
      abi: 'MemeverseUniswapHookUpgradeable',
      row: row(chain, 'MemeverseUniswapHook'),
    }),
    MemeverseReferralRegistry: deployedEntry({
      abi: 'MemeverseReferralRegistryUpgradeable',
      row: row(chain, 'MemeverseReferralRegistry'),
    }),
    Permit2: {
      abi: 'Permit2',
      address: PERMIT2,
      status: 'deployed',
      runtimeCodehash: PERMIT2_CODEHASH[chain],
      note: 'address = MemeverseSwapRouter.permit2() immutable on all three chains (frozen script CANONICAL_PERMIT2); Uniswap canonical Permit2 singleton — same address live on Ethereum mainnet; per-chain codehash differs by design (chainId inside the DOMAIN_SEPARATOR immutable)',
    },
    Memecoin: dynamicEntry({ abi: 'Memecoin', row: row(chain, 'Memecoin') }),
    MemePol: dynamicEntry({ abi: 'MemePol', row: row(chain, 'MemePol') }),
    UniswapLP: dynamicEntry({ abi: 'UniswapLP', row: row(chain, 'UniswapLP') }),
    MemecoinYieldVault: dynamicEntry({
      abi: 'MemecoinYieldVault',
      row: row(chain, 'MemecoinYieldVault'),
    }),
    MemecoinDaoGovernor: dynamicEntry({
      abi: 'MemecoinDaoGovernorUpgradeable',
      row: row(chain, 'MemecoinDaoGovernorUpgradeable'),
    }),
    GovernanceCycleIncentivizer: dynamicEntry({
      abi: 'GovernanceCycleIncentivizerUpgradeable',
      row: row(chain, 'GovernanceCycleIncentivizerUpgradeable'),
    }),
    PrincipalToken: deployedEntry({
      abi: 'PrincipalToken',
      row: row(chain, 'PrincipalToken'),
      note: 'genesis-pair instance; per-verse pairs deploy dynamically via POLSplitter',
    }),
    YieldToken: deployedEntry({
      abi: 'YieldToken',
      row: row(chain, 'YieldToken'),
      note: 'genesis-pair instance; per-verse pairs deploy dynamically via POLSplitter',
    }),
    OmnichainMemecoinStaker: deployedEntry({
      abi: 'OmnichainMemecoinStakerUpgradeable',
      row: row(chain, 'OmnichainMemecoinStaker'),
    }),
    MemeverseOmnichainInteroperation: deployedEntry({
      abi: 'MemeverseOmnichainInteroperation',
      row: row(chain, 'MemeverseOmnichainInteroperation'),
    }),
    MemeverseProxyDeployer: deployedEntry({
      abi: 'MemeverseProxyDeployer',
      row: row(chain, 'MemeverseProxyDeployer'),
    }),
    OutrunRouter: deployedEntry({ abi: 'OutrunRouter', row: row(chain, 'OutrunRouter') }),
    OutrunStakingPosition: instancesEntry({
      abi: 'OutrunStakingPositionUpgradeable',
      instances: instanceRows(chain, 'OutrunStakingPosition'),
    }),
    OutrunPSM: instancesEntry({
      abi: 'OutrunPSMUpgradeable',
      instances: instanceRows(chain, 'OutrunPSM'),
    }),
    OutrunUSRVault: instancesEntry({
      abi: 'OutrunUSRVaultUpgradeable',
      instances: instanceRows(chain, 'OutrunUSRVault'),
    }),
    UAsset: instancesEntry({
      abi: 'OutrunUniversalAssetsUpgradeable',
      instances: {
        UETH: row(chain, 'UETH'),
        UUSD: row(chain, 'UUSD'),
        UBNB: row(chain, 'UBNB'),
      },
    }),
    Faucet: deployedEntry({ abi: 'Faucet', row: row(chain, 'Faucet') }),
    MockUSDC: deployedEntry({ abi: 'MockUSDC', row: row(chain, 'MockUSDC') }),
    MockSUSDS: deployedEntry({ abi: 'MockSUSDS', row: row(chain, 'MockSUSDS') }),
    MockAUSDC: deployedEntry({ abi: 'MockAUSDC', row: row(chain, 'MockAUSDC') }),
    MockOutrunAUSDCSY: deployedEntry({
      abi: 'MockOutrunAUSDCSYUpgradeable',
      row: row(chain, 'MockOutrunAUSDCSY'),
    }),
    MockOutrunSUSDSSY: deployedEntry({
      abi: 'MockOutrunSUSDSSYUpgradeable',
      row: row(chain, 'MockOutrunSUSDSSY'),
    }),
    OutrunWstETHSY: isSep
      ? deployedEntry({ abi: 'OutrunWstETHSYUpgradeable', row: row(chain, 'OutrunWstETHSY') })
      : undeployedEntry('OutrunWstETHSYUpgradeable', 'Ethereum Sepolia only'),
    OutrunStakedUSDeSY: isSep
      ? deployedEntry({
          abi: 'OutrunStakedUSDeSYUpgradeable',
          row: row(chain, 'OutrunStakedUSDeSY'),
        })
      : undeployedEntry('OutrunStakedUSDeSYUpgradeable', 'Ethereum Sepolia only'),
    OutrunSlisBNBSY: undeployedEntry(
      'OutrunSlisBNBSYUpgradeable',
      'BSC Testnet only; chain not in the current set',
    ),
    OutrunAaveV3SY: isBase
      ? deployedEntry({ abi: 'OutrunAaveV3SYUpgradeable', row: row(chain, 'OutrunAaveV3SY') })
      : undeployedEntry('OutrunAaveV3SYUpgradeable', 'Base Sepolia only'),
  };
  if (isSep) {
    c.MemeverseRegistrationCenter = deployedEntry({
      abi: 'MemeverseRegistrationCenterUpgradeable',
      row: row(chain, 'MemeverseRegistrationCenter'),
    });
  }
  // Season 1 crUUSD is a single GenesisCredit token on Ethereum Sepolia and Base Sepolia
  // (same CREATE3 address on both), bound to UUSD via POLend.setCredit. Arbitrum has no
  // credit deployment in this generation. The deployment key keeps the per-family
  // `GenesisCredit.<uAsset>` shape the frontend ledger and participation routes consume.
  if (isSep || isBase) {
    c.GenesisCredit = instancesEntry({
      abi: 'GenesisCredit',
      instances: {
        UUSD: row(chain, 'GenesisCredit'),
      },
      note: 'Season 1 crUUSD (sink-only GenesisCredit) bound to UUSD on Ethereum Sepolia and Base Sepolia',
    });
    c.GenesisCreditDistributor = deployedEntry({
      abi: 'GenesisCreditDistributor',
      row: row(chain, 'GenesisCreditDistributor'),
      note: 'Season 1 Mint-on-claim distributor (Merkle campaigns / Voucher pools)',
    });
  } else {
    c.GenesisCredit = undeployedEntry(
      'GenesisCredit',
      'Season 1 crUUSD is deployed on Ethereum Sepolia and Base Sepolia only',
    );
    c.GenesisCreditDistributor = undeployedEntry(
      'GenesisCreditDistributor',
      'Season 1 claim distributor is deployed on Ethereum Sepolia and Base Sepolia only',
    );
  }
  return c;
}

const manifest = {
  abiVersion: CURRENT_ABI_VERSION,
  memeverseCommit: COMMITS.memeverse,
  outstakeCommit: COMMITS.outstake,
  kernelTagCommit: COMMITS.kernel,
  abis,
  chains: Object.fromEntries(
    CHAINS.map(({ id }) => [
      String(id),
      {
        kernel7702: {
          implementation: KERNEL.implementation,
          runtimeCodehash: KERNEL.codehash[id],
          observedBlock: KERNEL.observedBlock[id],
        },
        contracts: manifestContracts(id),
      },
    ]),
  ),
};
manifestSchema.parse(manifest);

// Build and schema-validate every artifact before the first write: a late collectImpl or schema
// failure must not leave earlier deployments/*.json overwritten against a stale manifest.
const pendingWrites = [];
for (const { id, env, explorer, layerZeroEid, safeBlockLag, alchemyHost, infuraHost } of CHAINS) {
  const contracts = {};
  const mc = manifest.chains[String(id)].contracts;
  for (const [name, entry] of Object.entries(mc)) {
    if (entry.status === 'deployed') {
      if (entry.instances) {
        for (const [k, detail] of Object.entries(entry.instances))
          contracts[`${name}.${k}`] = detail.address;
      } else {
        contracts[name] = entry.address;
      }
    }
  }
  // Trusted infra beyond the ABI list: Uniswap v4 PoolManager.
  contracts.UniswapV4PoolManager = POOL_MANAGER[id];

  // Keyed by checksummed implementation address: raw impl rows share names across
  // instances (three rows all named OutrunPSMUpgradeable), a name key would collide.
  // Membership is derived from the manifest's own implementation records (single source):
  // singleton impls + instance impls + dynamic templates.
  const rowByAddress = new Map(full[String(id)].map((e) => [e.address.toLowerCase(), e]));
  const implementationCodehashes = {};
  const collectImpl = (label, impl) => {
    const r = rowByAddress.get(impl.toLowerCase());
    if (!r?.codehash) throw new Error(`implementation row without codehash: ${label} ${impl}`);
    implementationCodehashes[getAddress(impl)] = r.codehash;
  };
  for (const [name, entry] of Object.entries(mc)) {
    if (entry.implementation) collectImpl(name, entry.implementation);
    for (const [inst, detail] of Object.entries(entry.instances ?? {})) {
      if (detail.implementation) collectImpl(`${name}.${inst}`, detail.implementation);
    }
  }

  const deploymentBlock = Math.min(
    ...full[String(id)].map((e) => parseInt(e.block, 16)).filter((b) => Number.isInteger(b)),
  );

  const config = {
    chainId: id,
    environment: ENVIRONMENT,
    rpc: {
      primary: `https://${alchemyHost}/v2/\${ALCHEMY_KEY_${env}}`,
      fallback: `https://${infuraHost}/v3/\${INFURA_KEY_${env}}`,
    },
    explorer,
    layerZeroEid,
    finalityPolicy: { safeBlockLag },
    contracts,
    deploymentBlock,
    abiVersion: CURRENT_ABI_VERSION,
    implementationCodehashes,
    kernel7702Implementation: KERNEL.implementation,
    kernel7702Codehash: KERNEL.codehash[id],
    eip7702TxType: '0x04',
    authorizationPolicy: 'chain-specific',
    gasPaymentPolicy: 'user-pays-native',
    subgraphEndpoint: `\${SUBGRAPH_ENDPOINT_${env}}`,
    ...(NATIVE_USD_FEED[id] ? { nativeUsdFeed: NATIVE_USD_FEED[id] } : {}),
    features: FEATURES,
    browserRpc: BROWSER_RPC[id],
  };
  chainConfigSchema.parse(config);
  pendingWrites.push([
    join(REPO, 'deployments', ENVIRONMENT, `${id}.json`),
    JSON.stringify(config, null, 2) + '\n',
  ]);
}
pendingWrites.push([
  join(REPO, `contracts/abi/${CURRENT_ABI_VERSION}/manifest.json`),
  JSON.stringify(manifest, null, 2) + '\n',
]);

// Write each file through a sibling temp file so a failed write cannot leave a truncated
// artifact behind; all validation has already passed before the first rename.
for (const [target, content] of pendingWrites) {
  const tmp = `${target}.tmp`;
  writeFileSync(tmp, content);
  renameSync(tmp, target);
}
console.log(
  `wrote contracts/abi/${CURRENT_ABI_VERSION}/manifest.json + deployments/${ENVIRONMENT}/{11155111,84532,421614}.json (schema-validated)`,
);
