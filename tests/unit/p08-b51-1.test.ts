// ChainLogoMark declares rest props (callers pass aria-hidden="true"); every accepted
// attribute must reach the rendered img, not just style.
import { createElement, type ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { ChainLogoMark } from '../../components/global/chain-icons';
import { SourceIconMark, TokenIconMark } from '../../components/global/token-icons';

describe('ChainLogoMark prop forwarding', () => {
  it('forwards rest attributes (aria-hidden, className, data-*) onto the img', () => {
    const props: ComponentProps<typeof ChainLogoMark> & { 'data-testid': string } = {
      chainId: 11155111,
      size: 16,
      'aria-hidden': true,
      className: 'chain-mark',
      'data-testid': 'chain-logo',
    };
    const html = renderToStaticMarkup(createElement(ChainLogoMark, props));
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain('class="chain-mark"');
    expect(html).toContain('data-testid="chain-logo"');
    expect(html).toContain('inline-size:16px');
  });
});

describe('TokenIconMark and SourceIconMark prop forwarding', () => {
  const forwarded = {
    'aria-hidden': true,
    className: 'token-mark',
    'data-testid': 'token-icon',
    style: { color: 'red' },
  };
  const asProps = <T extends object>(extra: T) =>
    ({ ...extra, ...forwarded }) as unknown as ComponentProps<typeof TokenIconMark> & {
      symbol: string;
      'data-testid': string;
    };

  it('forwards aria-hidden, className, data-* and merged style through TokenIconMark', () => {
    const html = renderToStaticMarkup(
      createElement(TokenIconMark, asProps({ symbol: 'UUSD', size: 20 })),
    );
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain('class="token-mark"');
    expect(html).toContain('data-testid="token-icon"');
    expect(html).toContain('color:red');
    expect(html).toContain('inline-size:20px');
  });

  it('forwards props through SourceIconMark mapped and fallback paths', () => {
    const mapped = renderToStaticMarkup(
      createElement(SourceIconMark, asProps({ symbol: 'sUSDS', size: 20 })),
    );
    expect(mapped).toContain('aria-hidden="true"');
    expect(mapped).toContain('data-testid="token-icon"');
    expect(mapped).toContain('color:red');
    expect(mapped).toContain('block-size:20px');

    const fallback = renderToStaticMarkup(
      createElement(SourceIconMark, asProps({ symbol: 'USDC', size: 24 })),
    );
    expect(fallback).toContain('aria-hidden="true"');
    expect(fallback).toContain('class="token-mark"');
    expect(fallback).toContain('data-testid="token-icon"');
    expect(fallback).toContain('inline-size:24px');
  });
});
