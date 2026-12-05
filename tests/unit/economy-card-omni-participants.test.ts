// Discovery card participant slot reads the all-chain count (spec §3.2 field table): the
// per-chain `participantCount` is a viewing-chain number and must never be presented as the
// omnichain total. A null omni count (a chain read failed) degrades the slot instead.
import { createElement } from 'react';
import { describe, expect, it } from 'vitest';
import { renderToString } from 'react-dom/server';

import { EconomyCard } from '../../components/discovery/economy-card';
import { getCopy } from '../../components/global/copy';
import type { Verse } from '@/lib/data/site-data';
import { sampleVerse } from '../support/verse';

const copy = getCopy('en');

function renderCard(verse: Verse): string {
  return renderToString(
    createElement(EconomyCard, {
      locale: 'en',
      verse,
      chains: [],
      onOpen: () => undefined,
    }),
  );
}

describe('EconomyCard participants', () => {
  it('renders the omnichain count, not the chain-local count', () => {
    const locked = sampleVerse({ stage: 'locked', participantCount: 1, omniParticipantCount: 9 });
    const html = renderCard({ ...locked, deployedChainIds: null });
    expect(html).toContain(
      `<span>${copy.discovery.participants}</span><b data-numeric="true">9</b>`,
    );
  });

  it('renders a count above the K tier with the shared count unit language', () => {
    const locked = sampleVerse({ stage: 'locked', omniParticipantCount: 2_004 });
    const html = renderCard({ ...locked, deployedChainIds: null });
    expect(html).toContain(
      `<span>${copy.discovery.participants}</span><b data-numeric="true">2.00 K</b>`,
    );
  });

  it('degrades to the unavailable copy when the omni count is unknown', () => {
    const locked = sampleVerse({
      stage: 'locked',
      participantCount: 1,
      omniParticipantCount: null,
    });
    const html = renderCard({ ...locked, deployedChainIds: null });
    expect(html).toContain(
      `<span>${copy.discovery.participants}</span><b>${copy.discovery.unavailable}</b>`,
    );
  });
});
