// getIndexedBlock's freshness-gate document must be a WRAPPED GraphQL query. The bare form
// (`_meta { block { number } }`) is not a valid document — the gateway rejects it at line 1
// column 1 ("Expected {, query, mutation, subscription or fragment", quoting garbage for the
// offending token), so every gate poll failed and every post-write refresh burned its full
// deadline instead of converging in one or two polls.
import { describe, expect, it, vi } from 'vitest';

import { makeGraphRepo, seedMock } from '../../support/graph-test-harness';
import { buildGraphRepository } from '../../../lib/data/graph/graph-repository';
import type { GraphPort, GraphResponse } from '../../../lib/data/graph/graph-port';

vi.mock('../../../lib/data/persisted-swr', () => seedMock);

class RecordingPort implements GraphPort {
  endpoint: string | null = null;
  document: string | null = null;

  async query<T>(endpoint: string, document: string): Promise<GraphResponse<T>> {
    this.endpoint = endpoint;
    this.document = document;
    return {
      data: {},
      meta: { block: { number: 56279000, hasIndexingErrors: false } },
    } as GraphResponse<T>;
  }
}

const make = (port: GraphPort) => makeGraphRepo(buildGraphRepository, port);

describe('getIndexedBlock meta document', () => {
  it('sends a wrapped `query` document — the gateway rejects bare selection sets', async () => {
    const port = new RecordingPort();
    const repo = make(port);
    const block = await repo.getIndexedBlock(84532);
    expect(block).toBe(56279000);
    expect(port.endpoint).toBe('https://api.thegraph.com/deployments/id/base');
    expect(port.document).toBe('query { _meta { block { number } } }');
  });
});
