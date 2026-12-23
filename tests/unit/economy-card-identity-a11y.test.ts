// Card title links truncate symbol/name visually; their accessible name must contain the
// visible text as well as the full identity (WCAG 2.5.3 label in name). Keeping the full
// identity only in aria-label fails when either visible part is ellipsized.
import { createElement } from 'react';
import { describe, expect, it } from 'vitest';
import { renderToString } from 'react-dom/server';

import { EconomyCard } from '../../components/discovery/economy-card';
import { sampleVerse } from '../support/verse';

function titleAnchor(verse: Parameters<typeof sampleVerse>[0]): string {
  const html = renderToString(
    createElement(EconomyCard, {
      locale: 'en',
      verse: sampleVerse(verse),
      chains: [],
      onOpen: () => undefined,
    }),
  );
  const match = html.match(/<a([^>]*)href="\/memeverse\/1"([^>]*)>/);
  if (!match) throw new Error('card title anchor missing');
  return match[0];
}

describe('EconomyCard title accessible name', () => {
  it('keeps the untruncated title as its visible accessible name', () => {
    const anchor = titleAnchor({ symbol: 'SMPL', name: 'Sample' });
    expect(anchor).not.toContain('aria-label');
  });

  it('includes the visible truncated text and full identity when names truncate', () => {
    const anchor = titleAnchor({ symbol: 'OUTRUN', name: 'Outrun Test Verse' });
    expect(anchor).toContain('aria-label="OUTR… Outrun Test… (OUTRUN Outrun Test Verse)"');
  });

  it('keeps the full identity when only one part truncates', () => {
    const anchor = titleAnchor({ symbol: 'LONGER', name: 'Short' });
    expect(anchor).toContain('aria-label="LONG… Short (LONGER Short)"');
  });
});
