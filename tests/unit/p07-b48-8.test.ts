// WCAG 2.5.3 label-in-name. CopyAddress renders the truncated/full address as its visible
// text, but aria-label="Copy address" replaces the accessible name and contains none of
// that visible text (and two CopyAddress buttons on one page share the same name). The repo
// enforces the same rule in tests/unit/economy-card-identity-a11y.test.ts and applies it to
// tx-hash-link.tsx (`aria-label={`${title} ${formatHex(txHash)}`}`).
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { CopyAddress } from '../../components/global/copy-address';

const ADDRESS = '0x1111222233334444555566667777888899990000';

function buttonHtml(full: boolean): string {
  return renderToStaticMarkup(createElement(CopyAddress, { locale: 'en', value: ADDRESS, full }));
}

/** The visible address span (data-numeric) — the text WCAG 2.5.3 requires in the name. */
function visibleText(html: string): string {
  const match = html.match(/<span[^>]*data-numeric="true"[^>]*>([^<]*)<\/span>/);
  if (!match) throw new Error('CopyAddress has no visible address span');
  return match[1]!;
}

/** Accessible name: aria-label when present, otherwise the button's text content. */
function accessibleName(html: string): string {
  const label = html.match(/aria-label="([^"]*)"/);
  if (label) return label[1]!;
  return html
    .replace(/<[^>]+>/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

describe('CopyAddress accessible name (WCAG 2.5.3 label in name)', () => {
  it('contains the visible truncated address text', () => {
    const html = buttonHtml(false);
    expect(visibleText(html)).toBe('0x1111…0000');
    expect(accessibleName(html)).toContain(visibleText(html));
  });

  it('contains the visible full address text', () => {
    const html = buttonHtml(true);
    expect(visibleText(html)).toBe(ADDRESS);
    expect(accessibleName(html)).toContain(ADDRESS);
  });
});
