// @vitest-environment jsdom
// The card-header entry: one cross-chain icon, only while something is on its way.
import { createElement } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Locale } from '@/lib/data/site-data';
import { getCopy } from '@/components/global/copy';

const hub = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock('@/components/global/cross-chain-transfers', () => ({
  openTransferWindow: (source: string) => hub.open(source),
}));

import { CrossChainStatusButton } from '@/components/portfolio/cross-chain-status-button';

const A = getCopy('en').portfolio.assets;

/** Iconoir's published `icons/regular/shuffle.svg` (MIT): its four paths, in the file's order. */
const ICONOIR_SHUFFLE = [
  'M22 6.99999C19 6.99999 13.5 6.99999 11.5 12.5C9.5 18 5 18 2 18',
  'M20 5C20 5 21.219 6.21895 22 7C21.219 7.78105 20 9 20 9',
  'M22 18C19 18 13.5 18 11.5 12.5C9.5 6.99999 5 7.00001 2 7',
  'M20 20C20 20 21.219 18.781 22 18C21.219 17.219 20 16 20 16',
];
/** The two shafts as drawn here: the library's endpoints and crossing point, with its long arc
 *  traded for flat → corner (r4) → straight 45° diagonal → corner → flat. */
const SHAFTS = [
  'M22 7H18.66A4 4 0 0 0 15.83 8.17L7.17 16.83A4 4 0 0 1 4.34 18H2',
  'M22 18H18.66A4 4 0 0 1 15.83 16.83L7.17 8.17A4 4 0 0 0 4.34 7H2',
];
const button = (count: number, tone: 'transit' | 'attention' = 'transit') =>
  createElement(CrossChainStatusButton, { locale: 'en' as Locale, count, tone });

afterEach(() => {
  cleanup();
});

describe('CrossChainStatusButton', () => {
  beforeEach(() => hub.open.mockClear());

  it('renders nothing while no transfer is on its way', () => {
    const { container } = render(button(0));
    expect(container.querySelector('button')).toBeNull();
  });
  it('stays available for recent history with a neutral label', () => {
    render(
      createElement(CrossChainStatusButton, {
        locale: 'en' as Locale,
        count: 0,
        tone: 'transit',
        history: true,
      }),
    );
    expect(screen.getByRole('button', { name: A.transferButtonHistory })).toBeTruthy();
  });
  it('says what it is for and how many are on their way', () => {
    render(button(2));
    expect(
      screen.getByRole('button', { name: A.transferButtonLabel.replace('{n}', '2') }),
    ).toBeTruthy();
  });
  it('opens the status window when clicked', () => {
    render(button(1));
    fireEvent.click(screen.getByRole('button'));
    expect(hub.open).toHaveBeenCalledWith('button');
  });
  it('takes the warning tone when a transfer needs attention', () => {
    const { container } = render(button(1, 'attention'));
    expect(container.querySelector('.cc-button')!.getAttribute('data-tone')).toBe('attention');
  });
  it('is still while nothing is on its way, landed history included', () => {
    const { container } = render(
      createElement(CrossChainStatusButton, {
        locale: 'en' as Locale,
        count: 0,
        tone: 'transit',
        history: true,
      }),
    );
    expect(container.querySelector('.cc-button')!.hasAttribute('data-transit')).toBe(false);
  });
  it('moves only while transfers are on their way', () => {
    const { container } = render(button(1));
    expect(container.querySelector('.cc-button')!.hasAttribute('data-transit')).toBe(true);
  });
  it('is built on Iconoir shuffle: its heads verbatim, its shafts straightened', () => {
    const { container } = render(button(1));
    const ours = Array.from(container.querySelectorAll('svg.cc-button__icon path')).map((path) =>
      path.getAttribute('d'),
    );
    // The file's four paths in its order. Not a coordinate of the heads drifts from the library,
    // and the straightened shafts keep its endpoints: (22, 7) → (2, 18) and (22, 18) → (2, 7).
    expect(ours).toEqual([SHAFTS[0], ICONOIR_SHUFFLE[1], SHAFTS[1], ICONOIR_SHUFFLE[3]]);
    expect(SHAFTS[0]).toMatch(/^M22 7H.* 18H2$/);
    expect(SHAFTS[1]).toMatch(/^M22 18H.* 7H2$/);
    expect(container.querySelector('img')).toBeNull(); // 图标里不出现任何链的标志
  });
  it('keeps every stroke solid and gives the motion to two sparks, one per shaft', () => {
    const { container } = render(button(1));
    const svg = container.querySelector<SVGElement>('svg.cc-button__icon')!;
    // The glyph is never cut into dashes: no path carries a class, so no rule can dash it.
    const paths = Array.from(svg.querySelectorAll('path'));
    expect(paths.filter((path) => path.getAttribute('class'))).toEqual([]);
    const sparks = Array.from(svg.querySelectorAll<SVGGElement>('g.cc-button__spark'));
    // Two lights, one per shaft, on the same animation with no delay between them: they set off
    // from the left together and reach their arrowheads together.
    expect(sparks.map((spark) => spark.getAttribute('class'))).toEqual([
      'cc-button__spark',
      'cc-button__spark',
    ]);
    // Each spark rides one of the shafts — its offset path is that shaft's own data
    // (jsdom 31 serializes the path() argument with spaces and double quotes; compare normalized).
    const pathData = (value: string) =>
      value.replace(/^path\((['"])(.*)\1\)$/, '$2').replace(/\s+/g, '');
    for (const [spark, shaft] of [
      [sparks[0]!, paths[0]!],
      [sparks[1]!, paths[2]!],
    ] as const) {
      expect(pathData(spark.style.getPropertyValue('offset-path'))).toBe(
        pathData(shaft.getAttribute('d') ?? ''),
      );
    }
    // Each light is the halo plus the core, by class: the blur and the tone ride those names,
    // so a typo would make the light vanish without a word.
    expect(
      Array.from(sparks[0]!.querySelectorAll('circle')).map((circle) =>
        circle.getAttribute('class'),
      ),
    ).toEqual(['cc-button__spark-halo', 'cc-button__spark-core']);
    expect(sparks[1]!.querySelectorAll('.cc-button__spark-core')).toHaveLength(1);
  });
});
