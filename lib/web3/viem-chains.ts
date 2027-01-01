// Static viem chain definitions keyed by chainId. This is chain-identity metadata (names,
// native currency, RPC formatting) only — which chains are active, and every address / RPC
// endpoint, comes from the generated active public environment manifest.
import { arbitrumSepolia, base, baseSepolia, bsc, mainnet, sepolia, type Chain } from 'viem/chains';

// Every chain surface renders `viemChain.name`, and viem's Sepolia entry says only "Sepolia".
// The site names it in full ("Ethereum Sepolia"), matching the network name across the
// deployment docs and the other entries.
export const ETH_SEPOLIA: Chain = { ...sepolia, name: 'Ethereum Sepolia' };

export const VIEM_CHAIN_BY_ID: Readonly<Record<number, Chain>> = {
  1: mainnet,
  8453: base,
  56: bsc,
  421614: arbitrumSepolia,
  84532: baseSepolia,
  11155111: ETH_SEPOLIA,
};

export function viemChainForId(chainId: number): Chain | null {
  return VIEM_CHAIN_BY_ID[chainId] ?? null;
}
