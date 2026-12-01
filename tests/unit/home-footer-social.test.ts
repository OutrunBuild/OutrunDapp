// F-070 guard: the footer's social slot must not ship platform-root placeholder destinations
// while the official X/Discord/Telegram accounts are unpinned (Q) — visitors belong on the
// real GitHub repository or nowhere. A source scan pins the invariant without mounting the
// RSC page (SiteFooter is a module-private sync child of HomePage).
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const HOME_PAGE = join(ROOT, 'components/home/home-page.tsx');

// Exact root href only: a real account link ("https://x.com/outrun") must keep passing once
// the accounts are pinned, so this cannot be a bare substring match on the domain.
const PLATFORM_ROOT_HREF = /["']https:\/\/(?:x\.com|discord\.com|t\.me)\/?["']/;

describe('SiteFooter social links', () => {
  const source = readFileSync(HOME_PAGE, 'utf8');

  it('ships no platform-root placeholder destinations', () => {
    expect(source).not.toMatch(PLATFORM_ROOT_HREF);
  });

  it('keeps the social slot on the real GitHub repository', () => {
    const socialNav = source.slice(source.indexOf('site-footer__social'));
    expect(socialNav).toContain('OUTRUN_GITHUB_URL');
  });
});
