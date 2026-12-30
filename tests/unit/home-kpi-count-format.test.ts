// Home KPI band participant slot is a count, not money: the band must render the raw integer
// (`2`), never the money formatter's `<1e3` branch (`2.00`). Rendered through the streaming
// API because HomePage/OutrunShell suspend (same harness as user-data-gate.test.ts), so the
// assertion pins the user-visible DOM instead of a source substring. The two sibling slots
// (verse detail metrics row, discovery economy card) share the same formatter choice; the
// detail page is pinned at render level by verse-page-fanout.test.ts and the discovery card
// by its economy-card suite.
import { describe, expect, it, vi } from 'vitest';

import {
  chainSelectorMock,
  localeMenuMock,
  walletControlMock,
} from '../support/header-widget-stubs';
import { renderAsync } from '../support/render-async';

// The three header widgets depend on App Router / wallet context; stub them to finish SSR in
// a node environment (same stubs as user-data-gate.test.ts).
vi.mock('@/components/global/chain-selector-dialog', () => chainSelectorMock());
vi.mock('@/components/global/wallet-control', () => walletControlMock());
vi.mock('@/components/global/locale-menu', () => localeMenuMock());

// Band values are driven per case; only participantCount varies between them.
const metrics = vi.hoisted(() => ({
  tvlUsd: 200 as number | null,
  deployedVerseCount: 0 as number | null,
  participantCount: 2 as number | null,
}));
vi.mock('@/lib/data/site-data', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/data/site-data')>();
  return {
    ...actual,
    getHomeMetrics: async () => ({ ...metrics }),
    getDisplayAccount: async () => ({ address: '' }),
    getChains: async () => [],
  };
});

import { HomePage } from '../../components/home/home-page';

function participantsCell(html: string, label: string): string {
  const start = html.indexOf(`<span>${label}</span>`);
  expect(start).toBeGreaterThan(-1);
  return html.slice(start, start + 200);
}

describe('Home KPI band participant slot', () => {
  it('renders a single-digit participant count as a bare integer (en + zh)', async () => {
    metrics.participantCount = 2;
    for (const locale of ['en', 'zh'] as const) {
      const html = await renderAsync(await HomePage({ locale }));
      const label = locale === 'en' ? 'Participants' : '参与用户数';
      const cell = participantsCell(html, label);
      expect(cell).toContain('>2<');
      expect(cell).not.toContain('>2.00<');
    }
  });

  it('still renders the unavailable copy when every chain read fails', async () => {
    metrics.participantCount = null;
    try {
      const html = await renderAsync(await HomePage({ locale: 'en' }));
      expect(participantsCell(html, 'Participants')).toContain('Not available');
    } finally {
      metrics.participantCount = 2;
    }
  });
});
