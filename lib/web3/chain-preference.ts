// Last chain the user picked in the header selector, remembered across reloads.
//
// The Privy embedded wallet has no chain of its own: every session rebuild starts at
// the configured `defaultChain` (Sepolia), so without this marker a reload drops
// the user's Base/Arbitrum choice back to the default. External wallets keep their
// chain wallet-side and never need this value.
import { WALLET_CHAINS } from './wallet-chains';

const KEY = 'outrun:wallet-chain';

function isWalletChain(chainId: number): boolean {
  return WALLET_CHAINS.some((chain) => chain.id === chainId);
}

export function readChainPreference(): number | null {
  try {
    const raw = window.localStorage.getItem(KEY);
    const chainId = raw === null ? Number.NaN : Number(raw);
    return Number.isInteger(chainId) && isWalletChain(chainId) ? chainId : null;
  } catch {
    return null;
  }
}

export function rememberChainPreference(chainId: number): void {
  if (!isWalletChain(chainId)) return;
  try {
    window.localStorage.setItem(KEY, String(chainId));
  } catch {
    // Private mode: the choice cannot survive the reload; the current page still works.
  }
}
