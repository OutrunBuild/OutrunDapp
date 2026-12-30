// Pure chain ID constants (zero viem / deployments imports) safe for root-shell client
// components such as PageChainProvider that only need membership checks. `lib/web3/chains.ts`
// is the single runtime registry built on top of these values.
export const MAINNET_CHAIN_IDS = [1, 8453, 56] as const;
export const TESTNET_CHAIN_IDS = [421614, 84532, 11155111] as const;
export const CHAIN_IDS = [...MAINNET_CHAIN_IDS, ...TESTNET_CHAIN_IDS] as const;
// The only chain carrying MemeverseRegistrationCenter (the Registration Hub) in this set:
// registration and symbol availability resolve against its launcher registry.
export const REGISTRATION_HUB_CHAIN_ID = 11155111;
