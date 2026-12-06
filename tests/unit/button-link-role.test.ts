// Contract: the button primitive must not leave a link-rendered button with button semantics.
// Base UI's useButton injects role="button" for every non-native render target; on an <a href>
// that makes AT announce a button while activation navigates and Space does nothing (the
// anchor's module is the native link). href render targets therefore drop the injected role and
// fall back to the native link role; whole-row hit layers (render={<div />}) keep role="button"
// because there the role is the correct one. A caller-supplied role still wins.
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { Button } from '@/components/ui/button';

function renderAnchor(props: Record<string, unknown> = {}) {
  return renderToString(
    createElement(
      Button,
      { nativeButton: false, render: createElement('a', { href: '/memeverse/explore' }), ...props },
      'Explore Communities',
    ),
  );
}

describe('Button link-rendered role', () => {
  it('drops the injected button role for an href render target', () => {
    const html = renderAnchor();
    expect(html).toContain('<a href="/memeverse/explore"');
    expect(html).not.toContain('role="button"');
  });

  it('renders the link itself as the skinned button, with no wrapper around it', () => {
    const html = renderAnchor();
    expect(html.startsWith('<a ')).toBe(true);
    expect(html).toContain('data-slot="button"');
    expect(html).not.toContain('button-plate');
  });

  it('keeps the button role for non-href render targets (whole-row hit layers)', () => {
    const html = renderToString(
      createElement(
        Button,
        { nativeButton: false, render: createElement('div', { className: 'hit-layer' }) },
        'Row',
      ),
    );
    expect(html).toContain('role="button"');
  });

  it('lets an explicit caller role win over the dropped default', () => {
    const html = renderAnchor({ role: 'link' });
    expect(html).toContain('role="link"');
  });
});
