// Wallet-available chains: testnets only (§26 chainset). Mainnets stay structurally
// undeployed until their deployment certification round — listing them here makes the
// embedded wallet default to mainnet (mainnet.rpc.privy.systems 400) and breaks switching.
//
// Its own module so chain-preference can validate stored ids without pulling in the
// provider registry (and so tests that mock the registry do not have to mirror it).
import type { Chain } from 'viem';
import { arbitrumSepolia, baseSepolia, sepolia } from 'viem/chains';

// Every chain surface renders `viemChain.name`, and viem's Sepolia entry says only
// "Sepolia". The site names the chain in full — "Ethereum Sepolia", matching the network
// name used across the deployment docs and the other two entries ("Arbitrum Sepolia" /
// "Base Sepolia") — so pickers, gates and the wallet add-chain prompt all carry that name.
export const ETH_SEPOLIA: Chain = { ...sepolia, name: 'Ethereum Sepolia' };

export const WALLET_CHAINS = [arbitrumSepolia, baseSepolia, ETH_SEPOLIA] as const;
