// ProgressMeter null slot: a ratio is only rendered when both the percent and its threshold
// are known. An unknown threshold (multicall failed, RPC degraded) renders the shared
// unavailable copy and no bar — never a fabricated "0%" or a "0 / 0" row (AGENTS §1.2).
import { createElement } from 'react';
import { describe, expect, it } from 'vitest';
import { renderToString } from 'react-dom/server';

import { getCopy } from '../../components/global/copy';
import { ProgressMeter } from '../../components/global/signal-ui';

const copy = getCopy('en');

function renderMeter(value: number | null, threshold: number | null): string {
  return renderToString(
    createElement(ProgressMeter, {
      label: 'Standard funds',
      value,
      amount: 625,
      threshold,
      unit: 'UUSD',
      locale: 'en',
    }),
  );
}

describe('ProgressMeter null slot', () => {
  it('renders the unavailable copy without a bar when the ratio is unknown', () => {
    const html = renderMeter(null, null);

    expect(html).toContain('Standard funds');
    expect(html).toContain(copy.verse.unavailable);
    expect(html).not.toContain('%');
    expect(html).not.toContain('role="progressbar"');
  });

  it('keeps the percent and the amount row for a known ratio', () => {
    const html = renderMeter(62.5, 1_000);

    expect(html).toContain('62.5%');
    expect(html).toContain('role="progressbar"');
    expect(html).toContain('625');
    expect(html).toContain('1,000');
    expect(html).not.toContain(copy.verse.unavailable);
  });
});
