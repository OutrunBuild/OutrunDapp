// DOM price readout contract: the styled subscript run must never emit Unicode subscript
// codepoints (no self-hosted face carries U+2080–2089), and assistive tech must get the
// expanded decimal instead of the styled run's misleading textContent (0.0₄42 reads as
// "0.042").
import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { PriceValue } from '../../components/global/price-value';

const render = (price: number) => renderToString(createElement(PriceValue, { price }));

describe('PriceValue', () => {
  it('subscript price: no Unicode subscripts, sr-only carries the expanded decimal', () => {
    const html = render(0.000042);
    expect(html).not.toMatch(/[\u2080-\u2089]/);
    expect(html).toContain('sr-only');
    expect(html).toContain('0.000042');
    expect(html).toContain('price-sub');
    expect(html).toContain('aria-hidden="true"');
  });

  it('zero count is preserved for larger runs (0.0000042 -> 0.0 + 5 subscript)', () => {
    const html = render(0.0000042);
    expect(html).toContain('0.0000042');
    expect(html).toMatch(/price-sub[^>]*>5</);
  });

  it('plain tier renders one text run without duplication', () => {
    expect(render(1.2)).toBe('1.20');
    expect(render(0.0042)).toBe('0.0042');
    expect(render(0)).toBe('0.00');
  });
});
