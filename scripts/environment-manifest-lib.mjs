// Environment manifest planner: a deployment environment ("mainnet" | "testnet") owns an
// explicit topology + one deployment manifest per chain. Everything below is pure so scripts,
// gates, and unit tests share one validator; no app module imports this file.

import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { getAddress } from 'viem';

import { CAPABILITIES, chainConfigSchema, environmentSchema } from './deployment-schema.mjs';

export const ENVIRONMENTS = ['mainnet', 'testnet'];
export const ENVIRONMENT_CAPABILITIES = ['faucet', 'airdrop'];
const REQUIRED_BINDINGS = ['rpc', 'subgraph'];
const PLACEHOLDER_RE = /\$\{([A-Z][A-Z0-9_]*)\}/g;
const ZERO_ADDRESS = `0x${'0'.repeat(40)}`;

export function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

export function sha256(text) {
  return createHash('sha256').update(text).digest('hex');
}

function assertEnvironment(environment) {
  const parsed = environmentSchema.safeParse(environment);
  if (!parsed.success) throw new Error(`invalid environment: ${String(environment)}`);
  return parsed.data;
}

function resolveTemplate(template, env) {
  const missing = [];
  const value = template.replace(PLACEHOLDER_RE, (_whole, name) => {
    const v = env[name];
    if (typeof v !== 'string' || v.length === 0) {
      missing.push(name);
      return _whole;
    }
    return v;
  });
  return { value, missing };
}

function checksumRecord(record) {
  return Object.fromEntries(Object.entries(record).map(([key, value]) => [getAddress(key), value]));
}

function checksumValues(record) {
  return Object.fromEntries(Object.entries(record).map(([key, value]) => [key, getAddress(value)]));
}

export function loadEnvironmentSources(root, environment) {
  assertEnvironment(environment);
  const topologyPath = join(root, 'environments', environment, 'topology.json');
  const deploymentsDir = join(root, 'deployments', environment);
  if (!existsSync(topologyPath)) {
    throw new Error(`environments/${environment}/topology.json is missing`);
  }
  if (!existsSync(deploymentsDir)) {
    throw new Error(`deployments/${environment}/ is missing`);
  }
  const topology = JSON.parse(readFileSync(topologyPath, 'utf8'));
  const deployments = readdirSync(deploymentsDir)
    .filter((name) => /^\d+\.json$/.test(name))
    .sort((a, b) => Number(a.replace('.json', '')) - Number(b.replace('.json', '')))
    .map((name) => JSON.parse(readFileSync(join(deploymentsDir, name), 'utf8')));
  return { topology, deployments };
}

function validateTopology(environment, topology) {
  if (!topology || typeof topology !== 'object' || Array.isArray(topology)) {
    throw new Error('topology must be an object');
  }
  if (topology.environment !== environment) {
    throw new Error(
      `topology environment ${String(topology.environment)} does not match target ${environment}`,
    );
  }
  if (!Array.isArray(topology.chainIds) || topology.chainIds.length === 0) {
    throw new Error('topology chainIds must be a non-empty array');
  }
  for (const id of topology.chainIds) {
    if (!Number.isSafeInteger(id) || id <= 0) throw new Error(`invalid chainId in topology: ${id}`);
  }
  if (new Set(topology.chainIds).size !== topology.chainIds.length) {
    throw new Error('topology chainIds must be unique');
  }
  for (const key of ['hubChainId', 'defaultPageChainId']) {
    if (!topology.chainIds.includes(topology[key])) {
      throw new Error(`topology ${key} ${String(topology[key])} is not in chainIds`);
    }
  }
  if (topology.chainAliases == null || typeof topology.chainAliases !== 'object') {
    throw new Error('topology chainAliases must be an object');
  }
  for (const [from, to] of Object.entries(topology.chainAliases)) {
    if (!/^\d+$/.test(from) || !Number.isSafeInteger(to) || !topology.chainIds.includes(to)) {
      throw new Error(`invalid chainAlias ${from} -> ${String(to)}`);
    }
  }
  if (!Array.isArray(topology.writableChainIds)) {
    throw new Error('topology writableChainIds must be an array');
  }
  for (const id of topology.writableChainIds) {
    if (!topology.chainIds.includes(id)) {
      throw new Error(`writableChainId ${id} is not in chainIds`);
    }
  }
  const capabilities = topology.capabilities ?? [];
  if (!Array.isArray(capabilities)) throw new Error('topology capabilities must be an array');
  for (const cap of capabilities) {
    if (!CAPABILITIES.includes(cap)) throw new Error(`unknown capability: ${String(cap)}`);
  }
  if (environment === 'mainnet') {
    const missing = topology.chainIds.filter((id) => !topology.writableChainIds.includes(id));
    if (missing.length > 0) {
      throw new Error(
        `mainnet publication requires every chain certified writable; missing write capability: ${missing.join(', ')}`,
      );
    }
    for (const cap of capabilities) {
      if (cap === 'faucet' || cap === 'airdrop') {
        throw new Error(`mainnet topology cannot declare testnet-only capability: ${cap}`);
      }
    }
    if (topology.registrationValueHeadroom == null) {
      throw new Error(
        'mainnet topology must pin registrationValueHeadroom from mainnet drift measurements',
      );
    }
    const certification = topology.certification;
    if (!certification || typeof certification !== 'object' || Array.isArray(certification)) {
      throw new Error(
        'mainnet topology requires a certification block (hub source, security review, release gates)',
      );
    }
    const nonEmpty = (value) => typeof value === 'string' && value.trim().length > 0;
    if (!nonEmpty(certification.hubChainIdSource)) {
      throw new Error(
        'mainnet certification must cite hubChainIdSource from Memeverse deployment truth',
      );
    }
    if (!nonEmpty(certification.securityReview)) {
      throw new Error(
        'mainnet certification must record the independent security review reference',
      );
    }
    const gates = certification.gates;
    for (const gate of ['layerZeroNativeDrop', 'privyEmbeddedWallet', 'cspLive']) {
      const entry = gates && typeof gates === 'object' ? gates[gate] : null;
      if (!entry || entry.verified !== true || !nonEmpty(entry.evidence)) {
        throw new Error(`mainnet certification gate ${gate} must be verified with evidence`);
      }
    }
  }
  const requiredBindings = topology.requiredBindings ?? ['rpc'];
  if (!Array.isArray(requiredBindings)) {
    throw new Error('topology requiredBindings must be an array');
  }
  for (const binding of requiredBindings) {
    if (!REQUIRED_BINDINGS.includes(binding)) {
      throw new Error(`unknown required binding: ${String(binding)}`);
    }
  }
  if (environment === 'mainnet') {
    for (const binding of ['rpc', 'subgraph']) {
      if (!requiredBindings.includes(binding)) {
        throw new Error(`mainnet topology must require the ${binding} binding`);
      }
    }
  }
  const graphOrigins = topology.browserGraphOrigins ?? [];
  if (!Array.isArray(graphOrigins)) throw new Error('browserGraphOrigins must be an array');
  for (const origin of graphOrigins) {
    let parsed;
    try {
      parsed = new URL(origin);
    } catch {
      throw new Error(`invalid browserGraphOrigin: ${String(origin)}`);
    }
    if (parsed.origin !== origin)
      throw new Error(`browserGraphOrigin must be an origin: ${origin}`);
  }
  const headroom = topology.registrationValueHeadroom ?? { num: '11', den: '10' };
  if (
    !/^\d+$/.test(String(headroom.num ?? '')) ||
    !/^\d+$/.test(String(headroom.den ?? '')) ||
    BigInt(headroom.num) <= 0n ||
    BigInt(headroom.den) <= 0n
  ) {
    throw new Error('registrationValueHeadroom must be positive integer strings');
  }
  return {
    capabilities,
    requiredBindings,
    browserGraphOrigins: graphOrigins,
    registrationValueHeadroom: { num: String(headroom.num), den: String(headroom.den) },
  };
}

export function buildNetworkManifest(environment, topology, deployments) {
  const env = assertEnvironment(environment);
  const topo = validateTopology(env, topology);
  if (!Array.isArray(deployments)) throw new Error('deployments must be an array');
  const byId = new Map();
  for (const raw of deployments) {
    const parsed = chainConfigSchema.safeParse(raw);
    if (!parsed.success) {
      throw new Error(
        `deployment chain ${String(raw?.chainId)} rejected: ${parsed.error.issues
          .map((i) => `${i.path.join('.')}: ${i.message}`)
          .join('; ')}`,
      );
    }
    const d = parsed.data;
    if (d.environment !== env) {
      throw new Error(
        `deployment chain ${d.chainId} environment ${d.environment} does not match ${env}`,
      );
    }
    if (byId.has(d.chainId)) throw new Error(`duplicate deployment chainId ${d.chainId}`);
    for (const [name, address] of Object.entries(d.contracts)) {
      if (address.toLowerCase() === ZERO_ADDRESS) {
        throw new Error(`zero address in chain ${d.chainId} contracts.${name}`);
      }
    }
    for (const feature of d.features) {
      if (!CAPABILITIES.includes(feature)) {
        throw new Error(`unknown capability feature "${feature}" on chain ${d.chainId}`);
      }
      if (env === 'mainnet' && (feature === 'faucet' || feature === 'airdrop')) {
        throw new Error(
          `mainnet chain ${d.chainId} cannot declare testnet-only feature: ${feature}`,
        );
      }
    }
    if (env === 'mainnet') {
      const serverPlaceholders = new Set(
        [d.rpc.primary, d.rpc.fallback, d.subgraphEndpoint].flatMap((tpl) =>
          [...tpl.matchAll(PLACEHOLDER_RE)].map((m) => m[1]),
        ),
      );
      for (const url of d.browserRpc) {
        const placeholders = [...url.matchAll(PLACEHOLDER_RE)].map((m) => m[1]);
        if (placeholders.length === 0) {
          throw new Error(
            `mainnet browser RPC on chain ${d.chainId} must be a build-time resolved template, not a bare public URL`,
          );
        }
        for (const name of placeholders) {
          if (!/^BROWSER_RPC_[A-Z0-9_]+$/.test(name)) {
            throw new Error(
              `mainnet browser RPC placeholder ${name} must use the BROWSER_RPC_* namespace`,
            );
          }
          if (serverPlaceholders.has(name)) {
            throw new Error(
              `mainnet browser RPC placeholder ${name} must not reuse a server-only RPC variable`,
            );
          }
        }
      }
    }
    byId.set(d.chainId, d);
  }
  const expected = new Set(topology.chainIds);
  for (const id of expected) {
    if (!byId.has(id)) throw new Error(`missing deployment for chain ${id}`);
  }
  for (const id of byId.keys()) {
    if (!expected.has(id)) throw new Error(`deployment chain ${id} is not in the topology`);
  }

  const chains = {};
  for (const chainId of topology.chainIds) {
    const d = byId.get(chainId);
    const writable = topology.writableChainIds.includes(chainId);
    const capabilities = [...new Set([...d.features, 'read', ...(writable ? ['write'] : [])])];
    chains[String(chainId)] = {
      chainId,
      environment: env,
      explorer: d.explorer,
      layerZeroEid: d.layerZeroEid,
      finalityPolicy: d.finalityPolicy,
      contracts: {
        status: 'deployed',
        addresses: checksumValues(d.contracts),
        abiVersion: d.abiVersion,
        deploymentBlock: d.deploymentBlock,
        implementationCodehashes: checksumRecord(d.implementationCodehashes),
      },
      kernel7702Implementation: getAddress(d.kernel7702Implementation),
      kernel7702Codehash: d.kernel7702Codehash,
      nativeUsdFeed: d.nativeUsdFeed ? getAddress(d.nativeUsdFeed) : null,
      eip7702TxType: d.eip7702TxType,
      authorizationPolicy: d.authorizationPolicy,
      gasPaymentPolicy: d.gasPaymentPolicy,
      features: d.features,
      capabilities,
      browserRpc: [...d.browserRpc],
      server: {
        rpc: { primary: d.rpc.primary, fallback: d.rpc.fallback },
        subgraphEndpoint: d.subgraphEndpoint,
      },
    };
  }

  const chainAliases = Object.fromEntries(
    Object.entries(topology.chainAliases).map(([from, to]) => [from, Number(to)]),
  );

  return {
    version: 1,
    environment: env,
    chainIds: [...topology.chainIds],
    hubChainId: topology.hubChainId,
    defaultPageChainId: topology.defaultPageChainId,
    chainAliases,
    writableChainIds: [...topology.writableChainIds],
    capabilities: topo.capabilities,
    requiredBindings: topo.requiredBindings,
    browserGraphOrigins: topo.browserGraphOrigins,
    registrationValueHeadroom: topo.registrationValueHeadroom,
    chains,
  };
}

/** Validate the committed network manifest's public projection without resolving server/browser
 *  env placeholders: public chain objects must never carry RPC/subgraph server fields. */
export function validateNetworkPublicProjection(network) {
  if (
    !network ||
    typeof network !== 'object' ||
    !network.chains ||
    typeof network.chains !== 'object'
  ) {
    throw new Error('network manifest has no chains map');
  }
  for (const [chainId, entry] of Object.entries(network.chains)) {
    if (!entry || typeof entry !== 'object')
      throw new Error(`chain ${chainId} entry is not an object`);
    if ('rpc' in entry || 'subgraphEndpoint' in entry) {
      throw new Error(`chain ${chainId} public projection carries server fields`);
    }
    if (
      !entry.server ||
      typeof entry.server !== 'object' ||
      !entry.server.rpc ||
      typeof entry.server.rpc.primary !== 'string' ||
      typeof entry.server.rpc.fallback !== 'string' ||
      typeof entry.server.subgraphEndpoint !== 'string'
    ) {
      throw new Error(`chain ${chainId} is missing its server bindings section`);
    }
    if (!Array.isArray(entry.browserRpc) || entry.browserRpc.length === 0) {
      throw new Error(`chain ${chainId} is missing browserRpc endpoints`);
    }
    const publicFields = { ...entry };
    delete publicFields.server;
    delete publicFields.browserRpc;
    const text = JSON.stringify(publicFields);
    if (text.includes('${') || text.includes('subgraphEndpoint') || /"rpc"\s*:/.test(text)) {
      throw new Error(`chain ${chainId} public projection leaked a server template`);
    }
  }
  return true;
}

export function validateNetworkManifest(environment, network, sources) {
  const env = assertEnvironment(environment);
  const built = buildNetworkManifest(env, sources.topology, sources.deployments);
  if (JSON.stringify(network) !== JSON.stringify(built)) {
    throw new Error(
      `environments/${env}/network.json is stale relative to topology.json + deployments/${env}/*.json`,
    );
  }
  return built;
}

export function deriveActiveManifests(network, envLookup = {}, options = {}) {
  const env = assertEnvironment(network?.environment);
  if (!network.chains || typeof network.chains !== 'object') {
    throw new Error(`network manifest for ${env} has no chains`);
  }
  const requiredBindings = network.requiredBindings ?? ['rpc'];
  const strictBindings = options.requireMainnetBindings === true || env === 'mainnet';

  const publicChains = {};
  const serverChains = {};
  for (const chainId of network.chainIds) {
    const entry = network.chains[String(chainId)];
    if (!entry) throw new Error(`network manifest is missing chain ${chainId}`);
    const { server, ...publicFields } = entry;
    const serverTemplate = `${server?.rpc?.primary ?? ''} ${server?.rpc?.fallback ?? ''} ${server?.subgraphEndpoint ?? ''}`;
    const serverNames = [...serverTemplate.matchAll(PLACEHOLDER_RE)].map((m) => m[1]);
    const serverValues = new Set(
      serverNames
        .map((name) => envLookup[name])
        .filter((value) => typeof value === 'string' && value.length > 0),
    );
    const browserRpc = entry.browserRpc.map((template) => {
      const resolved = resolveTemplate(template, envLookup);
      if (resolved.missing.length > 0) {
        throw new Error(
          `chain ${chainId} browser RPC is missing env: ${[...new Set(resolved.missing)].join(', ')}`,
        );
      }
      for (const name of [...template.matchAll(PLACEHOLDER_RE)].map((m) => m[1])) {
        const value = envLookup[name];
        if (typeof value === 'string' && serverValues.has(value)) {
          throw new Error(
            `chain ${chainId} browser RPC must not reuse a server-only RPC credential value`,
          );
        }
      }
      let parsed;
      try {
        parsed = new URL(resolved.value);
      } catch {
        throw new Error(`chain ${chainId} browser RPC is not a valid URL: ${resolved.value}`);
      }
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        throw new Error(`chain ${chainId} browser RPC must be an http(s) URL`);
      }
      return resolved.value;
    });
    publicChains[String(chainId)] = { ...publicFields, browserRpc };

    const subgraph = resolveTemplate(server?.subgraphEndpoint ?? '', envLookup);
    const subgraphMissing = subgraph.missing.length > 0;
    if (strictBindings && requiredBindings.includes('subgraph') && subgraphMissing) {
      throw new Error(
        `chain ${chainId} subgraph binding is missing env: ${[...new Set(subgraph.missing)].join(', ')}`,
      );
    }
    if (strictBindings && requiredBindings.includes('rpc')) {
      const primary = resolveTemplate(server?.rpc?.primary ?? '', envLookup);
      const fallback = resolveTemplate(server?.rpc?.fallback ?? '', envLookup);
      const missing = [...new Set([...primary.missing, ...fallback.missing])];
      if (missing.length > 0) {
        throw new Error(`chain ${chainId} rpc binding is missing env: ${missing.join(', ')}`);
      }
    }
    serverChains[String(chainId)] = {
      rpc: { primary: server.rpc.primary, fallback: server.rpc.fallback },
      subgraphEndpoint: server.subgraphEndpoint,
    };
  }

  const publicManifest = {
    environment: env,
    chainIds: [...network.chainIds],
    hubChainId: network.hubChainId,
    defaultPageChainId: network.defaultPageChainId,
    chainAliases: network.chainAliases,
    writableChainIds: network.writableChainIds,
    capabilities: network.capabilities,
    browserGraphOrigins: network.browserGraphOrigins,
    registrationValueHeadroom: network.registrationValueHeadroom,
    chains: publicChains,
  };
  const serverManifest = {
    environment: env,
    requiredBindings,
    chains: serverChains,
  };
  const digest = sha256(stableStringify({ public: publicManifest, server: serverManifest }));
  return {
    environment: env,
    digest,
    publicManifest: { ...publicManifest, digest },
    serverManifest: { ...serverManifest, digest },
  };
}

export function serializeActiveManifests(active) {
  const publicTs = `// GENERATED by scripts/sync-environment.mjs — do not edit by hand.
export const ACTIVE_ENVIRONMENT = ${JSON.stringify(active.environment)} as const;
export const MANIFEST_DIGEST = ${JSON.stringify(active.digest)} as const;
export const PUBLIC_MANIFEST = ${JSON.stringify(active.publicManifest, null, 2)} as const;
`;
  const serverTs = `// GENERATED by scripts/sync-environment.mjs — do not edit by hand.
import type { ServerManifest } from '../../lib/web3/manifest-types';
export const MANIFEST_DIGEST = ${JSON.stringify(active.digest)} as const;
export const SERVER_MANIFEST: ServerManifest = ${JSON.stringify(active.serverManifest, null, 2)};
`;
  return { publicTs, serverTs };
}
