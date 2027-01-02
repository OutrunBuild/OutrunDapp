// e2e shared route table for the testnet smoke + axe suites. The site renders live chain data
// (no sample-data build), so the suites assert structure and accessibility, never pixels or
// pinned numbers: a page must load, keep its shell, and introduce no new axe rule.
export type SmokePage = {
  name: string;
  path: string;
};

export const PAGES: SmokePage[] = [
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

// zh variants are derived from the en table so the two cannot drift: the [locale] segment has
// no per-route locale gate, so every page that serves en serves zh, and both suites iterate
// this one list. `/` maps to the bare `/zh`.
export const ZH_PAGES: SmokePage[] = PAGES.map(({ name, path }) => ({
  name: `zh-${name}`,
  path: path === '/' ? '/zh' : `/zh${path}`,
}));

// Route-level 404 fallback: unmatched paths (the proxy rewrites everything to /en/**) bubble to
// the root app/not-found.tsx boundary. Status is asserted by smoke.spec.
export const FALLBACK_PAGES: SmokePage[] = [
  { name: 'not-found', path: '/not-found-baseline' },
  { name: 'zh-not-found', path: '/zh/not-found-baseline' },
];
