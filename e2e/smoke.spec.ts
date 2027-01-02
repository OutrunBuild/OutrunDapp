import { expect, test } from '@playwright/test';
import { FALLBACK_PAGES, PAGES, ZH_PAGES } from './pages';

// Testnet smoke: every route must come back from the running onchain server with its shell
// rendered and no uncaught client error, and the client must actually hydrate — every other
// assertion here passes on a never-hydrated shell (127.0.0.1 under next dev), so hydration
// gets its own test. Numbers are live chain data, so nothing here pins a value — presentation
// correctness is covered by unit/component tests, and visual acceptance runs manually
// (agent-browser) against the same testnet.

for (const { name, path } of [...PAGES, ...ZH_PAGES]) {
  test(`${name} loads with the product shell`, async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const response = await page.goto(path, { waitUntil: 'domcontentloaded' });
    expect(response?.status(), `${name} HTTP status`).toBeLessThan(400);
    await expect(
      page.locator('.product-topbar, .marketing-header, .restricted-header').first(),
    ).toBeVisible();
    await expect(page.locator('body')).not.toHaveText(/^\s*$/);
    expect(errors, `${name} uncaught client errors`).toEqual([]);
  });
}

// The client committing is what separates a live page from a decorated SSR shell. The observed
// failure mode is silent: scripts load and hydrateRoot even runs, but the tree never commits
// (next dev blocks Origin-bearing requests for origins outside its allowlist, so a 127.0.0.1
// page hangs with the Login placeholder stuck and every assertion above passing on that dead
// DOM). Only the per-node __reactFiber$ key proves a committed tree — the __reactContainer$
// key is stamped on hydrateRoot() even when hydration never lands, so accepting it would be a
// false green. A hydration-mismatch fallback to client render also passes: this test pins
// liveness, not mismatch-freedom.
test('the home page client actually hydrates', async ({ page }) => {
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(
    () => {
      const nodes = [document.body, ...document.body.querySelectorAll('*')];
      return nodes.some((node) => Object.keys(node).some((key) => key.startsWith('__reactFiber$')));
    },
    undefined,
    { timeout: 45_000 },
  );
});

for (const { name, path } of FALLBACK_PAGES) {
  test(`${name} renders the not-found boundary`, async ({ page }) => {
    const response = await page.goto(path, { waitUntil: 'domcontentloaded' });
    // A dynamic not-found boundary may stream a 200 or answer 404; both are legitimate.
    expect([200, 404], `${name} HTTP status`).toContain(response?.status());
    await expect(page.locator('.route-fallback__card[data-tone="danger"]')).toHaveCount(0);
    await expect(page.locator('.route-fallback__card[data-tone="neutral"]')).toBeVisible();
  });
}

test('a discovery card opens its verse detail', async ({ page }) => {
  await page.goto('/memeverse/explore', { waitUntil: 'domcontentloaded' });
  const card = page.locator('.economy-card__identity a').first();
  if ((await card.count()) === 0) {
    // Zero cards is only skippable on a positively observed "no data" answer. The results block
    // also renders a load-failed state when the data ladder cannot answer, and a crashed route
    // swaps the page for the error boundary: both must fail, never skip as "no verse".
    const failed = page.locator(
      '.discovery-results .empty-state[data-tone="danger"] [role="alert"], .route-fallback__card[data-tone="danger"]',
    );
    expect(await failed.allInnerTexts(), 'discovery rendered a load-failed state').toEqual([]);
    await expect(
      page.locator('.discovery-results .empty-state [role="status"]'),
      'no cards and no "no data" answer either (selector drift or unrendered results)',
    ).toBeVisible();
    test.skip(true, 'the default chain has no verse on this testnet run');
    return;
  }
  const href = await card.getAttribute('href');
  expect(href).toBeTruthy();
  const response = await page.goto(href!, { waitUntil: 'domcontentloaded' });
  expect(response?.status()).toBeLessThan(400);
  await expect(page.locator('.product-topbar').first()).toBeVisible();
});

// Section roots have no page of their own and converge on their listing. The redirect response
// is what carries the contract, so it is read with redirects disabled — page.goto follows the
// 307 and would only ever show the target.
for (const [from, to] of [
  ['/memeverse', '/memeverse/explore'],
  ['/zh/memeverse', '/zh/memeverse/explore'],
] as const) {
  test(`${from} redirects to its listing`, async ({ request }) => {
    const response = await request.get(from, { maxRedirects: 0 });
    expect(response.status()).toBe(307);
    const location = response.headers().location;
    expect(new URL(location, 'http://e2e.invalid').pathname).toBe(to);
  });
}

// The detail route is visited on every run, independently of the discovery list: an id no
// chain can register must answer not-found, never crash. The card case above keeps the found
// state, which needs live data.
const ABSENT_VERSE_ID =
  '115792089237316195423570985008687907853269984665640564039457584007913129639935';

test('a verse id that cannot exist answers not-found without crashing', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const response = await page.goto(`/memeverse/${ABSENT_VERSE_ID}`, {
    waitUntil: 'domcontentloaded',
  });
  const status = response?.status();
  // A dynamic not-found boundary may stream a 200 or answer 404; both are legitimate.
  expect([200, 404]).toContain(status);
  await expect(page.locator('.route-fallback__card[data-tone="danger"]')).toHaveCount(0);
  if (status === 200) {
    // The streamed shell answers 200, so only the boundary itself proves the not-found result.
    await expect(page.locator('.route-fallback__card[data-tone="neutral"]')).toBeVisible();
  }
  expect(errors, 'uncaught client errors').toEqual([]);
});
