// Wallet-available chains: testnets only (§26 chainset). Mainnets stay structurally
// undeployed until their deployment certification round — listing them here makes the
// embedded wallet default to mainnet (mainnet.rpc.privy.systems 400) and breaks switching.
//
// Its own module so chain-preference can validate stored ids without pulling in the
// provider registry (and so tests that mock the registry do not have to mirror it).
import { arbitrumSepolia, baseSepolia, sepolia } from 'viem/chains';

export const WALLET_CHAINS = [arbitrumSepolia, baseSepolia, sepolia] as const;
