// Graph seed admission policy: per-verse/page documents stay memory-only; only the explicit
// bounded chain-level allowlist reaches the disk seed. The legacy per-verse key is pruned by
// the first persistable write's keep predicate, so a deploy does not keep shipping the old
// unbounded key space.
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { buildGraphRepository } from '../../../lib/data/graph/graph-repository';
import type { GraphPort, GraphResponse } from '../../../lib/data/graph/graph-port';
import { readSeed, writeSeed } from '../../../lib/data/persisted-swr';
import { resolveOutrunChain } from '../../../lib/web3/chains';

const ENV = {
  ALCHEMY_KEY_ARB_SEPOLIA: 'k',
  INFURA_KEY_ARB_SEPOLIA: 'k',
  SUBGRAPH_ENDPOINT_ARB_SEPOLIA: 'https://api.thegraph.com/deployments/id/arb',
};

const CHAIN = 421614;
const NS = 'test-graph-seed-policy';
const FILE = join(tmpdir(), 'outrun-dapp-swr', `${NS}.json`);
const ENDPOINT = ENV.SUBGRAPH_ENDPOINT_ARB_SEPOLIA;

const legacyDetailKey = `${ENDPOINT}|query VerseDetail($id: BigInt!)|{"id":"1"}`;

class StubPort implements GraphPort {
  documents: string[] = [];

  async query<T>(_endpoint: string, document: string): Promise<GraphResponse<T>> {
    this.documents.push(document);
    return {
      data: { verses: [] } as unknown as T,
      meta: { block: { number: 1, hasIndexingErrors: false } },
    };
  }
}

const make = (port: GraphPort) =>
  buildGraphRepository(
    port,
    (chainId) => resolveOutrunChain(chainId, ENV),
    60_000,
    () => 0,
    NS,
  );

afterEach(() => {
  rmSync(FILE, { force: true });
});

describe('graph seed admission policy', () => {
  it('never persists a per-verse detail key', async () => {
    const port = new StubPort();
    const repo = make(port);

    const result = await repo.getVerseDetail(CHAIN, 1n);

    expect(result.status).toBe('ok');
    expect(port.documents.some((document) => document.startsWith('query VerseDetail('))).toBe(true);
    expect(existsSync(FILE)).toBe(false);
  });

  it('persists the chain-level aggregate and prunes the legacy per-verse key', async () => {
    writeSeed(NS, legacyDetailKey, Date.now(), { status: 'ok', data: { verses: [] } });
    const port = new StubPort();
    const repo = make(port);

    const result = await repo.getVerseSummaries(CHAIN);

    expect(result.status).toBe('ok');
    expect(readSeed(NS, legacyDetailKey)).toBeNull();
    const parsed = JSON.parse(readFileSync(FILE, 'utf8')) as Record<string, unknown>;
    const keys = Object.keys(parsed);
    expect(keys.some((key) => key.includes('|query VerseAggregates'))).toBe(true);
    expect(keys.some((key) => key.includes('|query VerseDetail('))).toBe(false);
  });
});
