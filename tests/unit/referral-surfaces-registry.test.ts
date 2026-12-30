// docs/page-briefs/surfaces.json (the single source of truth for the surface list) must
// reflect the implemented referral wiring: the /ref/<code> landing route + swap-side ref
// wiring, and the history table fed by /api/referral-history.
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel: string) => readFileSync(resolve(repoRoot, rel), 'utf8');

type SurfaceEntry = {
  id: string;
  note?: string;
  dataDependencies?: { graph?: string[]; rpc?: string[]; tx?: string[] };
};
const surfaces = JSON.parse(read('docs/page-briefs/surfaces.json')) as { entries: SurfaceEntry[] };
const referral = surfaces.entries.find((entry) => entry.id === 'surface.referral');

describe('surface.referral registry matches the implemented referral wiring', () => {
  it('the implementation the registry describes exists in the tree', () => {
    for (const file of [
      'app/[locale]/ref/[code]/page.tsx',
      'app/api/referral-history/route.ts',
      'lib/data/graph/referral-history.ts',
      'components/referral/referral-account-panel.tsx',
      'components/global/web3-providers.tsx',
      'components/verse/swap-live-quote.ts',
      'lib/web3/execution-reads.ts',
      'components/verse/swap-panel.tsx',
    ]) {
      expect(existsSync(resolve(repoRoot, file)), file).toBe(true);
    }
  });

  it('does not claim the referral history UI still awaits integration', () => {
    expect(referral).toBeTruthy();
    const graph = referral?.dataDependencies?.graph ?? [];
    expect(graph.join('\n')).not.toContain('前端历史表待后续接入');
    expect(graph.join('\n')).toContain('/api/referral-history');
  });

  it('does not claim the /ref route and swap-side ref wiring are out of scope', () => {
    const note = referral?.note ?? '';
    expect(note).not.toMatch(/\/ref\/<code>[^；;]*不在本期/);
    expect(note).not.toContain('swap 侧 ref 接线不在本期');
  });

  it('pages.md §32 no longer says the route, swap wiring, or claim is missing', () => {
    const contract = read('components/design-system/contracts/pages.md');
    expect(contract).not.toContain('/ref/<code>` 落地路由与 swap 侧 ref 接线本期不做');
    expect(contract).not.toContain('Claim=outline **恒禁用**');
    expect(contract).toContain('referral Claim 已接线');
    expect(contract).not.toMatch(/referral Claim[^\n]*未接线/);
  });
});
