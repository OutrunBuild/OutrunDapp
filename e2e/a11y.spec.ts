import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { mergeBaseline, staleBaselineKeys } from './a11y-baseline';
import type { Baseline, Entry } from './a11y-baseline';
import { FALLBACK_PAGES, PAGES, ZH_PAGES } from './pages';

// axe accessibility regression gate: full WCAG 2.0/2.1
// A+AA scan compared against the e2e/a11y-baseline.json baseline — a new rule
// or node-count increase FAILs; an emptied stock issue prompts baseline
// shrinkage. The intent is a regression gate, not a one-time cleanup; stock
// remediation goes through normal UI tasks.
// Rebuild the baseline (post-remediation shrink / first run):
// UPDATE_A11Y_BASELINE=1 pnpm test:e2e -- e2e/a11y.spec.ts
// Every viewport project scans. axe rules are viewport-invariant but the computed styles they
// read are not: a responsive tier can hide a control's only name source (the ≤54rem chain
// trigger did exactly that), so a desktop-only sweep is blind to that class. Baseline keys are
// `<project>/<page>` — the same page can differ per tier.

const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];
// cwd = repo root where playwright.config.ts lives (do not use import.meta: this
// package has no "type":"module", TS compiles to CJS)
const BASELINE_PATH = join(process.cwd(), 'e2e', 'a11y-baseline.json');
const UPDATE = process.env.UPDATE_A11Y_BASELINE === '1';

function readBaseline(): Baseline {
  try {
    return JSON.parse(readFileSync(BASELINE_PATH, 'utf8')) as Baseline;
  } catch {
    return {};
  }
}

// The verse detail has no static path to put in the route table: verse ids are live chain
// state (there is no sample-data build), and a pinned id decays — goto lands on the not-found
// boundary and the key starts scanning the wrong DOM. Its scan is a dedicated test below that
// discovers a running verse from the explore cards. One entry per locale — the fixed baseline
// name and the goto prefix live together, so the scan loop and the merge/stale accounting
// derive from this one list and the names cannot drift apart. zh serves a different DOM
// (copy/layout variants can introduce violations invisible to the en scan), hence its own
// entry — same rule as the derived ZH_PAGES table.
const VERSE_DETAIL_PAGES = [
  { name: 'verse-detail', localePrefix: '' },
  { name: 'zh-verse-detail', localePrefix: '/zh' },
] as const;

// The full key universe the baseline can hold: the route tables plus the live-discovered verse
// detail keys. Both axe tests merge against this same set, so a rebuild never mistakes a
// covered key for a retired one.
function baselinePageNames(): Set<string> {
  return new Set([
    ...[...PAGES, ...ZH_PAGES, ...FALLBACK_PAGES].map((p) => p.name),
    ...VERSE_DETAIL_PAGES.map((p) => p.name),
  ]);
}

// One page under scan: record the violations under `<project>/<name>` and diff against the
// stored baseline — a new rule or a node-count increase is a regression; an emptied stock
// issue prompts baseline shrinkage.
async function scanPageAgainstBaseline(
  page: Page,
  project: string,
  name: string,
  path: string,
  baseline: Baseline,
  next: Baseline,
  regressions: string[],
): Promise<void> {
  await page.goto(path, { waitUntil: 'networkidle' });
  const results = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  const found: Entry[] = results.violations.map((v) => ({
    id: v.id,
    impact: v.impact ?? '-',
    help: v.help,
    nodes: v.nodes.length,
  }));
  next[`${project}/${name}`] = found;

  const base = baseline[`${project}/${name}`] ?? [];
  for (const f of found) {
    const b = base.find((x) => x.id === f.id);
    if (!b) {
      regressions.push(`${project}/${name}: new rule ${f.id} x${f.nodes} (${f.help})`);
    } else if (f.nodes > b.nodes) {
      regressions.push(
        `${project}/${name}: ${f.id} node count ${b.nodes} -> ${f.nodes} (${f.help})`,
      );
    }
  }
  for (const b of base) {
    if (!found.some((f) => f.id === b.id)) {
      console.log(
        `  improvement: ${project}/${name} ${b.id} cleared to zero — shrink e2e/a11y-baseline.json`,
      );
    }
  }
}

// Full-page sweep (route table × axe scan): needs more than the 60s default.
test('axe: no new WCAG A/AA violations (baseline comparison)', async ({ page }, testInfo) => {
  test.setTimeout(240_000);

  const project = testInfo.project.name;
  // The resolved project list stays complete under `--project=`: the runner filters what it runs
  // without touching it, so a partial rebuild never mistakes skipped projects for retired ones.
  const projects = new Set(testInfo.config.projects.map((p) => p.name));
  const pages = baselinePageNames();
  const baseline = readBaseline();
  const next: Baseline = {};
  const regressions: string[] = [];

  // zh variant pages enter the scan: zh is
  // a different DOM — copy/layout variants can introduce violations invisible to
  // the en scan.
  // Disconnected default state only: the suite runs against the live testnet server with no
  // injected wallet, so the scan sees exactly what a first-time visitor gets.
  for (const { name, path } of [...PAGES, ...ZH_PAGES, ...FALLBACK_PAGES]) {
    await scanPageAgainstBaseline(page, project, name, path, baseline, next, regressions);
  }

  if (UPDATE) {
    writeFileSync(
      BASELINE_PATH,
      `${JSON.stringify(mergeBaseline(baseline, next, projects, pages), null, 2)}\n`,
    );
    console.log('a11y baseline rewritten: e2e/a11y-baseline.json');
  } else if (project === testInfo.config.projects[0]?.name) {
    // Without a rebuild a stale key would sit in the file and read as stock on a tier or page
    // that is no longer scanned. The file is the same for every project, so only the first one
    // reports it and a full run prints the list once.
    for (const key of staleBaselineKeys(baseline, projects, pages)) {
      console.log(
        `  stale: ${key} matches no project or page — rebuild with UPDATE_A11Y_BASELINE=1`,
      );
    }
  }
  expect(
    regressions,
    `accessibility regressions (remediate stock via UI tasks and shrink the baseline):\n${regressions.join('\n')}`,
  ).toEqual([]);
});

// The verse detail (trade desk, participation, DAO, claim center) is the site's deepest
// interactive surface. It has no route-table entry to piggyback on — verse ids are live chain
// state, and a pinned id would decay into silently scanning the not-found DOM under a fixed
// key. Discovery mirrors the smoke suite's positively-observed card rule instead: follow a
// live explore-card link, or skip loudly on an observed "no verse" answer. Every viewport
// project scans; baseline keys are the fixed VERSE_DETAIL_PAGES names.
test('axe: verse detail (live-discovered) carries no new WCAG A/AA violations', async ({
  page,
}, testInfo) => {
  test.setTimeout(240_000);

  const project = testInfo.project.name;
  const projects = new Set(testInfo.config.projects.map((p) => p.name));
  await page.goto('/memeverse/explore', { waitUntil: 'domcontentloaded' });
  const card = page.locator('.economy-card__identity a').first();
  if ((await card.count()) === 0) {
    // Zero cards is only skippable on a positively observed "no data" answer; a load-failed
    // state or a crashed route must fail, never skip as "no verse" (contract as smoke.spec).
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
  expect(href, 'discovery card href').toBeTruthy();
  expect(href?.startsWith('/memeverse/'), 'card href points at the verse detail route').toBe(true);

  const baseline = readBaseline();
  const next: Baseline = {};
  const regressions: string[] = [];
  for (const { name, localePrefix } of VERSE_DETAIL_PAGES) {
    await scanPageAgainstBaseline(
      page,
      project,
      name,
      `${localePrefix}${href}`,
      baseline,
      next,
      regressions,
    );
    // The scan must have seen the verse detail itself, never the root not-found boundary that
    // an inconsistent discovery row (the db fallback keeps stale rows) would land on — smoke's
    // absent-id case pins that boundary to this card class, streamed-200 and 404 alike.
    await expect(page.locator('.route-fallback__card')).toHaveCount(0);
  }

  if (UPDATE) {
    writeFileSync(
      BASELINE_PATH,
      `${JSON.stringify(mergeBaseline(baseline, next, projects, baselinePageNames()), null, 2)}\n`,
    );
    console.log('a11y baseline rewritten: e2e/a11y-baseline.json');
  }
  expect(
    regressions,
    `verse detail accessibility regressions (remediate stock via UI tasks and shrink the baseline):\n${regressions.join('\n')}`,
  ).toEqual([]);
});
