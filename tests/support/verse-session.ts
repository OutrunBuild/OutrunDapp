// Shared VerseSession fixture for write-session suites. A pure factory typed against the
// production session shape — returns a fresh object (and reader closure) per call so no test
// shares mutable state through it.
import type { Hex } from 'viem';
import type { VerseSession } from '@/lib/web3/execution-reads';

const DEFAULT_CHAIN_ID = 97;
const DEFAULT_MANIFEST_VERSION = 'test';
const DEFAULT_EOA = '0x1111111111111111111111111111111111111111' as Hex;
const DEFAULT_TOKEN = '0x2222222222222222222222222222222222222222' as Hex;

export function verseSessionFixture(
  overrides: {
    chainId?: number;
    manifestVersion?: string;
    token?: Hex;
    uAsset?: Hex;
    governance?: Hex;
    eoa?: Hex;
  } = {},
): VerseSession {
  const token = overrides.token ?? DEFAULT_TOKEN;
  const governance = overrides.governance ?? token;
  return {
    client: {} as VerseSession['client'],
    reader: { read: async () => 18n },
    contracts: {},
    verse: {
      uAsset: overrides.uAsset ?? token,
      memecoin: token,
      pol: token,
      yieldVault: governance,
      governor: governance,
    },
    kernel: token,
    hook: token,
    launcher: token,
    eoa: overrides.eoa ?? DEFAULT_EOA,
    chain: {} as VerseSession['chain'],
    chainId: overrides.chainId ?? DEFAULT_CHAIN_ID,
    manifestVersion: overrides.manifestVersion ?? DEFAULT_MANIFEST_VERSION,
  };
}
