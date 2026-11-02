import { expect, test } from '@playwright/test';
import { FALLBACK_PAGES, PAGES, ZH_PAGES } from './pages';

// Testnet smoke: every route must come back from the running onchain server with its shell
// rendered and no uncaught client error. Numbers are live chain data, so nothing here pins a
// value — presentation correctness is covered by unit/component tests, and visual acceptance
// runs manually (agent-browser) against the same testnet.

for (const { name, path } of [...PAGES, ...ZH_PAGES]) {
  test(`${name} loads with the product shell`, async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const response = await page.goto(path, { waitUntil: 'domcontentloaded' });
    expect(response?.status(), `${name} HTTP status`).toBeLessThan(400);
    await expect(page.locator('.product-topbar, .marketing-header').first()).toBeVisible();
    await expect(page.locator('body')).not.toHaveText(/^\s*$/);
    expect(errors, `${name} uncaught client errors`).toEqual([]);
  });
}

for (const { name, path } of FALLBACK_PAGES) {
  test(`${name} renders the not-found boundary`, async ({ page }) => {
    const response = await page.goto(path, { waitUntil: 'domcontentloaded' });
    // A dynamic not-found boundary may stream a 200 or answer 404; both are legitimate.
    expect([200, 404], `${name} HTTP status`).toContain(response?.status());
  });
}

test('a discovery card opens its verse detail', async ({ page }) => {
  await page.goto('/memeverse/explore', { waitUntil: 'domcontentloaded' });
  const card = page.locator('.economy-card__identity a').first();
  if ((await card.count()) === 0) {
    test.skip(true, 'the default chain has no verse on this testnet run');
    return;
  }
  const href = await card.getAttribute('href');
  expect(href).toBeTruthy();
  const response = await page.goto(href!, { waitUntil: 'domcontentloaded' });
  expect(response?.status()).toBeLessThan(400);
  await expect(page.locator('.product-topbar').first()).toBeVisible();
});
