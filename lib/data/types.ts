// Shared base type source for all three layers: Locale/VerseStage/ChainInfo are site-wide
// shared vocabulary, not sample data. This module must keep zero data-layer dependencies:
// importing samples/** or the sample repository is forbidden (governed by the
// direct-sample-import / illegal-bridge-consumer rules of check-sample-boundary); any other
// layer may import it.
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
// client components import it here; sample-repository and the onchain adapter re-export from
// this single source.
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
