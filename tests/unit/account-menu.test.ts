// @vitest-environment jsdom
import { createElement } from 'react';
import { describe, expect, it } from 'vitest';
import { renderToString } from 'react-dom/server';

import { AccountPlaceholder } from '../../components/global/account-placeholder';

describe('AccountPlaceholder structure-faithful skeleton', () => {
  it('renders icon + label-slot breathing bar, not a lone centered icon', () => {
    const html = renderToString(createElement(AccountPlaceholder, { label: 'Connect Wallet' }));
    // Skeleton keeps structure: the interim button mirrors the real
    // icon + label cluster — the placeholder bar exists next to the icon.
    expect(html).toContain('wallet-control__placeholder-bar');
    // Degrade: the accent chrome is pinned gray while restoring.
    expect(html).toContain('data-restoring');
    // The bar is decorative; the accessible name stays on the button.
    expect(html).toContain('aria-label="Connect Wallet"');
    expect(html).toContain('data-icon="inline-start"');
  });
});
