// Wallet-available chains derive from the active environment manifest chainIds. The viem chain
// definitions are identity metadata (names, native currency); which chains are listed comes
// from the build-time environment, never a hardcoded network list. Privy stays enabled in every
// environment (Preview included); each environment owns its own Privy App ID.
import type { Chain } from 'viem';

import { activeChainIds } from './environment';
import { viemChainForId } from './viem-chains';

export { ETH_SEPOLIA } from './viem-chains';

export const WALLET_CHAINS: readonly Chain[] = activeChainIds().map((chainId) => {
  const chain = viemChainForId(chainId);
  if (!chain) throw new Error(`outrun: active manifest chain ${chainId} has no viem chain`);
  return chain;
});

export function walletChainById(chainId: number): Chain | null {
  return WALLET_CHAINS.find((chain) => chain.id === chainId) ?? null;
}
