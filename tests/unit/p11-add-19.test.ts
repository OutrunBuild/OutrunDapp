// add-19: normalizeParams validated `sort` with `params.sort in SORT_DEFINITIONS` on a plain
// object literal, so inherited Object.prototype keys ('toString', 'constructor', '__proto__')
// passed as valid sorts. The later lookup returned an Object.prototype member whose column/kind
// are undefined, emitting `m.undefined::text` / `m.undefined IS NOT NULL`; Postgres rejects
// that with SQLSTATE 42703, which opens the ranked breaker for 30 s. Unknown sort values must
// fall back to DEFAULT_SORT ('createtime') like any other unknown key and keep the breaker closed.
import { describe, expect, it } from 'vitest';

import { createMetricsRepository, type MetricsPool } from '@/lib/data/metrics-repository';

type Call = { text: string; values: readonly unknown[] };

const isRanking = (call: Call) => call.text.includes('AS sort_text');

const ROW = { verse_id: '1', chain_id: 421614, raise_asset: 'UUSD', stage: 'genesis' };

describe('p11 add-19: inherited Object.prototype sort keys', () => {
  it.each(['toString', 'constructor', '__proto__', 'hasOwnProperty'])(
    'prototype-key sort %s falls back to the default order and never emits undefined SQL / opens the breaker',
    async (sort) => {
      const calls: Call[] = [];
      const pool: MetricsPool = {
        async query(text, values = []) {
          const call = { text, values: [...values] };
          calls.push(call);
          if (text.includes('m.undefined') || text.includes('t.undefined')) {
            // What PostgreSQL returns for an unknown column reference.
            throw Object.assign(new Error('column "undefined" does not exist'), {
              code: '42703',
            });
          }
          return { rows: [ROW] };
        },
      };
      const repo = createMetricsRepository({
        pool,
        sourceMode: 'db',
        cursorKey: null,
        expectedChainIds: [421614, 84532, 11155111],
        pageCacheTtlMs: 0,
        loadCards: async () => new Map(),
        livePage: async () => [],
      });

      const result = await repo.getRankedVerseRows({
        chainId: 421614,
        stage: 'genesis',
        sort,
        limit: 24,
      });

      const ranking = calls.filter(isRanking);
      expect(ranking).toHaveLength(1);
      expect(ranking[0]!.text).not.toContain('undefined');
      expect(ranking[0]!.text).toContain('m.created_at IS NOT NULL');
      expect(result.source).toBe('db');

      // The breaker must still be closed: a subsequent valid sort hits the database again.
      const next = await repo.getRankedVerseRows({
        chainId: 421614,
        stage: 'genesis',
        sort: 'createtime',
        limit: 24,
      });
      expect(next.source).toBe('db');
      expect(calls.filter(isRanking)).toHaveLength(2);
    },
  );
});
