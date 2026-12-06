// Shared base vocabulary: Locale/VerseStage/ChainInfo are site-wide terms, not data. This module
// imports nothing, so any layer (client, server, tests) may import it; pages and domain
// components reach data only through lib/data/site-data.ts (AGENTS.md §1.2).
export type ChainInfo = {
  chainId: number;
  name: string;
  env: 'mainnet' | 'testnet';
  nativeSymbol: string;
  sourceRef: string;
};

export type Locale = 'zh' | 'en';
export type VerseStage = 'genesis' | 'locked' | 'unlocked' | 'refund';

// 24h liquidity protection window (protocol constant). Lives in this client-safe module —
// client components import it here; lib/data/onchain-source.ts re-exports it from this
// single source.
export const PROTECTION_WINDOW_MS = 24 * 60 * 60 * 1000;

/** Whether one chain's launcher already holds the registered Verse. */
export type ChainRegistrationState = {
  chainId: number;
  registered: boolean;
};

/** Hub `symbolRegistry` record: the uniqueId the hub derived for a symbol. */
export type HubRegistrationRecord = {
  /** uint256, serialized (server-action boundary) */
  uniqueId: string;
  /** uint64 genesis deadline, serialized */
  endTime: string;
  /** uint192 replication counter, serialized */
  nonce: string;
};
