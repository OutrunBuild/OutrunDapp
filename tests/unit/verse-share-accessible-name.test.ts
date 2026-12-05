// @vitest-environment jsdom
// The share dialog's X call-to-action: the visible face says "Share on" and the brand glyph
// is decorative, so the platform name has to ride on the control's accessible name. Without
// it the control is announced as a dangling phrase and assistive-tech users never learn the
// destination (the dialog itself never mentions X). It renders as a branded anchor, so it
// carries the native link role.
import { createElement } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import { VerseShare } from '../../components/verse/verse-share';
import { getCopy } from '../../components/global/copy';
import { sampleVerse } from '../support/verse';

afterEach(cleanup);

const openShareDialog = () =>
  render(createElement(VerseShare, { locale: 'en', verse: sampleVerse() }));

describe('share dialog X button', () => {
  it('notes the destination in its accessible name', () => {
    openShareDialog();
    fireEvent.click(screen.getByRole('button', { name: getCopy('en').verse.shareLabel }));

    const share = screen.getByRole('link', { name: getCopy('en').verse.shareOnXLabel });
    expect(share.textContent).toBe(getCopy('en').verse.shareOnX);
    expect(share.querySelector('svg')!.getAttribute('aria-hidden')).toBe('true');
  });
});
