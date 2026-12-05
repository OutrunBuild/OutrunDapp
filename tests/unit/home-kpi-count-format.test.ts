// Home KPI band participant slot is a count, not money: the band must render the raw integer
// (`2`), never the money formatter's `<1e3` branch (`2.00`). Rendered through the streaming
// API because HomePage/OutrunShell suspend (same harness as user-data-gate.test.ts), so the
// assertion pins the user-visible DOM instead of a source substring. The two sibling slots
// (verse detail metrics row, discovery economy card) share the same formatter choice; the
// detail page is covered by its own render-level economy-card suite plus this source pin,
// because VersePage awaits eight independent reads that would need the whole data layer mocked.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Writable } from 'node:stream';
import { createElement, type ReactNode } from 'react';
import { renderToPipeableStream } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

const ROOT = join(dirname(new URL(import.meta.url).pathname), '..', '..');

// The three header widgets depend on App Router / wallet context; stub them to finish SSR in
// a node environment (same stubs as user-data-gate.test.ts).
vi.mock('@/components/global/chain-selector-dialog', () => ({
  ChainSelectorDialog: () => createElement('div', { 'data-testid': 'chain-stub' }),
}));
vi.mock('@/components/global/wallet-control', () => ({
  WalletControl: () => createElement('div', { 'data-testid': 'wallet-stub' }),
}));
vi.mock('@/components/global/locale-menu', () => ({
  LocaleMenu: () => createElement('div', { 'data-testid': 'locale-stub' }),
}));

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

function renderAsync(node: ReactNode): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    let html = '';
    const sink = new Writable({
      write(chunk, _enc, cb) {
        html += chunk;
        cb();
      },
    });
    const { pipe } = renderToPipeableStream(node, {
      onAllReady() {
        pipe(sink);
        sink.end(() => resolve(html));
      },
      onError(e) {
        reject(e instanceof Error ? e : new Error(String(e)));
      },
    });
  });
}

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

  it('the detail metrics row formats its participant count with formatCount too', () => {
    const source = readFileSync(join(ROOT, 'components/verse/verse-page.tsx'), 'utf8');
    expect(source).toContain('formatCount(verse.omniParticipantCount)');
    expect(source).not.toContain('formatAmount(verse.omniParticipantCount');
  });
});
