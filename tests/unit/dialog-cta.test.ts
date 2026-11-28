// @vitest-environment jsdom
// The action button while the write is being prepared: between the click and the review card
// there are several chain reads (chain alignment, allowance, gas). That wait used to be
// invisible — the button only went grey — so the dialog looked frozen. The button now says
// it is working, in place, the instant it is clicked.
import { createElement } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DialogCta } from '../../components/global/action-dialogs';
import { getCopy } from '../../components/global/copy';

afterEach(cleanup);

const props = (busy: boolean) => ({
  locale: 'en' as const,
  connected: true,
  onConnect: vi.fn(),
  onAction: vi.fn(),
  label: 'Mint',
  disabled: false,
  busy,
});

describe('DialogCta while the write is being prepared', () => {
  it('says so in place: a spinner, the preparing label, busy and disabled to assistive tech', () => {
    render(createElement(DialogCta, props(true)));
    const button = screen.getByRole('button');
    expect(button.getAttribute('aria-busy')).toBe('true');
    expect(button.getAttribute('aria-disabled')).toBe('true');
    expect(button.querySelector('[role="status"]')!.textContent).toBe(
      getCopy('en').common.preparing,
    );
    expect(button.querySelector('.swap-panel__pending-spinner')).toBeTruthy();
  });

  it('keeps the action in its name, so assistive tech says which button is busy', () => {
    render(createElement(DialogCta, props(true)));
    const button = screen.getByRole('button');
    // The visible face says "preparing"; the action rides along, visually hidden.
    expect(button.querySelector('.sr-only')!.textContent).toBe('Mint');
    expect(button.querySelector('.sr-only')!.className).toContain('sr-only');
  });

  it('takes no click, yet does not switch itself off like an unusable form', () => {
    const onAction = vi.fn();
    render(createElement(DialogCta, { ...props(true), onAction }));
    const button = screen.getByRole('button') as HTMLButtonElement;
    fireEvent.click(button);
    expect(onAction).not.toHaveBeenCalled();
    // Not the native disabled attribute: the skin stays lit so the button reads as working.
    expect(button.disabled).toBe(false);
  });

  it('is the plain action again once nothing is being prepared', () => {
    const onAction = vi.fn();
    render(createElement(DialogCta, { ...props(false), onAction }));
    const button = screen.getByRole('button');
    expect(button.getAttribute('aria-busy')).toBeNull();
    expect(button.getAttribute('aria-disabled')).toBeNull();
    expect(button.textContent).toBe('Mint');
    expect(button.querySelector('.swap-panel__pending-spinner')).toBeNull();
    fireEvent.click(button);
    expect(onAction).toHaveBeenCalledTimes(1);
  });

  it('is natively disabled, not busy, when the form itself is not ready', () => {
    // Only the preparing stretch keeps the button lit; an invalid form still switches it off.
    render(createElement(DialogCta, { ...props(false), disabled: true }));
    const button = screen.getByRole('button') as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.getAttribute('aria-busy')).toBeNull();
  });
});
