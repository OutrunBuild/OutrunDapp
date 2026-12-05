// The card's media slot is its null form: no Verse media source exists, so the framed slot
// must render empty. A per-id URL could only 404, and an <img> whose failure fires before
// hydration leaves the browser's broken-image glyph in the slot (React attaches error
// listeners to existing SSR nodes at hydration, and media events are never replayed).
import { createElement } from 'react';
import { describe, expect, it } from 'vitest';
import { renderToString } from 'react-dom/server';

import { EconomyCard } from '../../components/discovery/economy-card';
import { sampleVerse } from '../support/verse';

function renderCard(): string {
  return renderToString(
    createElement(EconomyCard, {
      locale: 'en',
      verse: sampleVerse(),
      chains: [],
      onOpen: () => undefined,
    }),
  );
}

describe('EconomyCard media slot renders its null form', () => {
  it('emits no media element and no per-verse asset request', () => {
    const html = renderCard();
    expect(html).toContain('economy-card__media-frame');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('/verses/');
  });
});
