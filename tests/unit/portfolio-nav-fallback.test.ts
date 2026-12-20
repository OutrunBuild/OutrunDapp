import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { PortfolioNavFallback } from '../../components/global/portfolio-nav-fallback';
import {
  AccountCenterContext,
  type AccountCenter,
} from '../../components/global/use-account-center';

const connected = {
  source: 'real',
  connected: true,
  address: '0x1111111111111111111111111111111111111111',
  reportProviderLimitation: () => undefined,
  dispatchAccount: () => undefined,
  connectAction: () => undefined,
  switchChainAction: async () => false,
  switchChainError: null,
  clearSwitchChainError: () => undefined,
  sessionRestoring: false,
  privyAvailability: 'ready',
} as AccountCenter;

const disconnected = { ...connected, connected: false, address: null };

describe('PortfolioNavFallback', () => {
  it('renders nothing on the server/unconnected tree', () => {
    expect(renderToString(createElement(PortfolioNavFallback, { locale: 'en' }))).toBe('');
    expect(
      renderToString(
        createElement(
          AccountCenterContext.Provider,
          { value: disconnected },
          createElement(PortfolioNavFallback, { locale: 'en' }),
        ),
      ),
    ).toBe('');
  });

  it('restores the desktop and mobile Portfolio link once the client becomes connected', () => {
    const desktop = renderToString(
      createElement(
        AccountCenterContext.Provider,
        { value: connected },
        createElement(PortfolioNavFallback, { locale: 'en', current: 'portfolio' }),
      ),
    );
    expect(desktop).toContain('href="/portfolio"');
    expect(desktop).toContain('aria-current="page"');
    expect(desktop).toContain('product-nav__item');
    const mobile = renderToString(
      createElement(
        AccountCenterContext.Provider,
        { value: connected },
        createElement(PortfolioNavFallback, { locale: 'zh', mobile: true }),
      ),
    );
    expect(mobile).toContain('href="/zh/portfolio"');
    expect(mobile).toContain('资产组合');
  });
});
