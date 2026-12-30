import { parseAbi, type Hex } from 'viem';

export const CLAIM_LEVERAGED_YT_EVENT = parseAbi([
  'event ClaimLeveragedYT(uint256 indexed verseId, address indexed user, address indexed to, uint256 amount)',
]);

/** Default inclusive block span per eth_getLogs chunk. Fits under publicnode's 50k cap while
 *  keeping multi-day scans compact; stricter 10k endpoints halve down in two steps. */
export const DEFAULT_LEVERAGED_LOG_CHUNK_SIZE = 40_000n;

/** Floor for adaptive chunk halving when an endpoint rejects a range as too wide. */
export const MIN_LEVERAGED_LOG_CHUNK_SIZE = 1_000n;

/** Hard cap on sequential eth_getLogs attempts per chain scan; hitting it before resolving every
 *  pending verse fails closed (scanOk=false) instead of stalling the browser. */
export const MAX_LEVERAGED_LOG_CHUNKS = 128;

/** Bounded in-memory LRU capacity for confirmed one-shot ClaimLeveragedYT flags. */
export const MAX_LEVERAGED_CLAIM_MEMO_ENTRIES = 1024;

const LOG_RANGE_LIMIT_PATTERN =
  /blocks?\s*range|range\s*(is\s*)?(too\s*(large|wide|big)|exceed|limit)|max(imum)?\s*(block|range|results|logs)|exceed(s|ed)?\s*(max|limit|the\s*limit)|too\s*many\s*(blocks|logs|results)|more\s*than\s*\d+\s*(blocks|results|logs)|response\s*size\s*exceeded|query\s*timeout/i;

const claimedMemo = new Set<string>();

function memoKey(chainId: number, account: string, verseId: string): string {
  return `${chainId}:${account.toLowerCase()}:${verseId}`;
}

export function hasMemoizedLeveragedYtClaim(
  chainId: number,
  account: string,
  verseId: string,
): boolean {
  const key = memoKey(chainId, account, verseId);
  if (!claimedMemo.has(key)) return false;
  claimedMemo.delete(key);
  claimedMemo.add(key);
  return true;
}

export function rememberLeveragedYtClaimed(
  chainId: number,
  account: string,
  verseId: string,
): void {
  const key = memoKey(chainId, account, verseId);
  if (claimedMemo.has(key)) {
    claimedMemo.delete(key);
    claimedMemo.add(key);
    return;
  }
  if (claimedMemo.size >= MAX_LEVERAGED_CLAIM_MEMO_ENTRIES) {
    const oldest = claimedMemo.values().next().value;
    if (oldest !== undefined) claimedMemo.delete(oldest);
  }
  claimedMemo.add(key);
}

export function resetLeveragedClaimMemoForTests(): void {
  claimedMemo.clear();
}

function collectErrorText(error: unknown): string {
  const parts: string[] = [];
  let current: unknown = error;
  for (let depth = 0; depth < 6 && current != null; depth += 1) {
    if (typeof current === 'string') {
      parts.push(current);
      break;
    }
    if (typeof current !== 'object') break;
    const record = current as {
      message?: unknown;
      shortMessage?: unknown;
      details?: unknown;
      cause?: unknown;
    };
    if (typeof record.message === 'string') parts.push(record.message);
    if (typeof record.shortMessage === 'string') parts.push(record.shortMessage);
    if (typeof record.details === 'string') parts.push(record.details);
    current = record.cause;
  }
  return parts.join(' ');
}

export function isLogRangeLimitError(error: unknown): boolean {
  return LOG_RANGE_LIMIT_PATTERN.test(collectErrorText(error));
}

export type LeveragedClaimLogClient = {
  getBlockNumber?: () => Promise<bigint>;
  getLogs: (args: never) => Promise<unknown>;
};

export type LeveragedClaimScanInput = {
  chainId: number;
  account: Hex;
  polend: Hex;
  deploymentBlock: bigint;
  candidateVerseIds: readonly string[];
  client: LeveragedClaimLogClient;
  chunkSize?: bigint;
  minChunkSize?: bigint;
  maxChunks?: number;
};

export type LeveragedClaimScanResult = {
  claimed: ReadonlySet<string>;
  scanOk: boolean;
};

function recordLogs(
  rawLogs: ReadonlyArray<{ args?: { verseId?: bigint } }>,
  chainId: number,
  account: Hex,
  claimed: Set<string>,
  pending: Set<string>,
): void {
  for (const log of rawLogs) {
    const verseId = log.args?.verseId;
    if (verseId == null) continue;
    const id = verseId.toString();
    claimed.add(id);
    rememberLeveragedYtClaimed(chainId, account, id);
    pending.delete(id);
  }
}

/**
 * Resolve one-shot `ClaimLeveragedYT` flags for a chain's locked candidate verses.
 *
 * - Zero candidates (or every candidate already memoized `true`): 0 RPC calls, `scanOk = true`.
 * - Live scan walks bounded block chunks newest-first from `getBlockNumber()` down to
 *   `deploymentBlock`, halting early once every pending verse is found and halving the chunk
 *   size on provider range-limit errors.
 * - Any unrecoverable transport error or chunk-cap exhaustion fails closed (`scanOk = false`)
 *   while preserving verses already confirmed claimed.
 */
export async function scanLeveragedYtClaims(
  input: LeveragedClaimScanInput,
): Promise<LeveragedClaimScanResult> {
  const {
    chainId,
    account,
    polend,
    deploymentBlock,
    candidateVerseIds,
    client,
    chunkSize = DEFAULT_LEVERAGED_LOG_CHUNK_SIZE,
    minChunkSize = MIN_LEVERAGED_LOG_CHUNK_SIZE,
    maxChunks = MAX_LEVERAGED_LOG_CHUNKS,
  } = input;

  const claimed = new Set<string>();
  const pending = new Set<string>();
  for (const verseId of candidateVerseIds) {
    if (hasMemoizedLeveragedYtClaim(chainId, account, verseId)) {
      claimed.add(verseId);
    } else {
      pending.add(verseId);
    }
  }

  if (pending.size === 0) {
    return { claimed, scanOk: true };
  }

  if (typeof client.getBlockNumber !== 'function') {
    try {
      const rawLogs = (await client.getLogs({
        address: polend,
        event: CLAIM_LEVERAGED_YT_EVENT[0],
        args: { user: account },
        fromBlock: deploymentBlock,
        toBlock: 'latest',
      } as never)) as unknown as Array<{ args?: { verseId?: bigint } }>;
      recordLogs(rawLogs, chainId, account, claimed, pending);
      return { claimed, scanOk: true };
    } catch {
      return { claimed, scanOk: false };
    }
  }

  let latestBlock: bigint;
  try {
    latestBlock = await client.getBlockNumber();
  } catch {
    return { claimed, scanOk: false };
  }

  if (latestBlock < deploymentBlock) {
    return { claimed, scanOk: true };
  }

  const effectiveMinChunk = minChunkSize >= 1n ? minChunkSize : 1n;
  let currentChunkSize = chunkSize >= effectiveMinChunk ? chunkSize : effectiveMinChunk;
  let cursor = latestBlock;
  let requests = 0;

  while (cursor >= deploymentBlock && pending.size > 0) {
    if (requests >= maxChunks) {
      return { claimed, scanOk: false };
    }
    const span = currentChunkSize - 1n;
    const fromBlock = cursor > deploymentBlock + span ? cursor - span : deploymentBlock;
    const toBlock = cursor;
    requests += 1;
    try {
      const rawLogs = (await client.getLogs({
        address: polend,
        event: CLAIM_LEVERAGED_YT_EVENT[0],
        args: { user: account },
        fromBlock,
        toBlock,
      } as never)) as unknown as Array<{ args?: { verseId?: bigint } }>;
      recordLogs(rawLogs, chainId, account, claimed, pending);
      if (fromBlock <= deploymentBlock) break;
      cursor = fromBlock - 1n;
    } catch (error) {
      const attemptedBlocks = toBlock - fromBlock + 1n;
      if (attemptedBlocks > effectiveMinChunk && isLogRangeLimitError(error)) {
        const nextSize = attemptedBlocks / 2n;
        currentChunkSize = nextSize < effectiveMinChunk ? effectiveMinChunk : nextSize;
        continue;
      }
      return { claimed, scanOk: false };
    }
  }

  return { claimed, scanOk: true };
}
