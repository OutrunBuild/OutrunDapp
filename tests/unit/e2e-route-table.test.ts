// The smoke and axe suites only visit what the route tables list, so a page missing from them
// is never covered. zh is derived from the en table: the [locale] segment has no per-route
// locale gate, so every page that serves en serves zh too.
import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { PAGES, ZH_PAGES } from '../../e2e/pages';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

const EXPECTED_EN = [
  { name: 'home', path: '/' },
  { name: 'explore', path: '/memeverse/explore' },
  { name: 'launch', path: '/memeverse/launch' },
  { name: 'portfolio', path: '/portfolio' },
  { name: 'referral', path: '/referral' },
  { name: 'faucet', path: '/faucet' },
  { name: 'airdrop', path: '/airdrop' },
  { name: 'design-system', path: '/design-system' },
  { name: 'terms', path: '/terms' },
  { name: 'privacy', path: '/privacy' },
  { name: 'risk', path: '/risk' },
  { name: 'restricted', path: '/restricted' },
];

const EXPECTED_ZH = [
  { name: 'zh-home', path: '/zh' },
  { name: 'zh-explore', path: '/zh/memeverse/explore' },
  { name: 'zh-launch', path: '/zh/memeverse/launch' },
  { name: 'zh-portfolio', path: '/zh/portfolio' },
  { name: 'zh-referral', path: '/zh/referral' },
  { name: 'zh-faucet', path: '/zh/faucet' },
  { name: 'zh-airdrop', path: '/zh/airdrop' },
  { name: 'zh-design-system', path: '/zh/design-system' },
  { name: 'zh-terms', path: '/zh/terms' },
  { name: 'zh-privacy', path: '/zh/privacy' },
  { name: 'zh-risk', path: '/zh/risk' },
  { name: 'zh-restricted', path: '/zh/restricted' },
];

// Static pages under app/[locale], mapped to public paths. Dynamic segments are excluded (the
// smoke table covers their concrete seeds elsewhere) and /memeverse is redirect-only.
function listStaticAppRoutes(): string[] {
  const entries = readdirSync(join(ROOT, 'app/[locale]'), { recursive: true }) as string[];
  return entries
    .map((entry) => entry.split('\\').join('/'))
    .filter((entry) => entry === 'page.tsx' || entry.endsWith('/page.tsx'))
    .map((entry) => (entry === 'page.tsx' ? '/' : `/${entry.slice(0, -'/page.tsx'.length)}`))
    .filter((route) => !route.split('/').some((segment) => segment.startsWith('[')))
    .filter((route) => route !== '/memeverse');
}

describe('e2e route table', () => {
  it('lists a zh variant of every en page, and nothing else', () => {
    expect(PAGES).toEqual(EXPECTED_EN);
    expect(ZH_PAGES).toEqual(EXPECTED_ZH);
  });

  it('covers every static page under app/[locale]', () => {
    expect(PAGES.map((page) => page.path).sort()).toEqual(listStaticAppRoutes().sort());
  });
});
