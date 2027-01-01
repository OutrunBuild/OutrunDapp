// Create-form validation: the byte gates run on UTF-8 byteLength (not code points — CJK names
// are 3 bytes each against the 31-byte budget), occupancy is exact-match on the raw symbol, and
// the duration is clamped to the chain config's [min,max] window. The same predicate feeds the
// live field errors and the submit handler, so a slip here lets an invalid registration reach
// the wallet and revert on-chain.
import { describe, expect, it } from 'vitest';

import {
  buildCommunities,
  byteLength,
  communitiesInputsOk,
  descIssue,
  durationInRange,
  fill,
  handleOk,
  logoMinEdgeOk,
  registrationInputsOk,
  websiteOk,
  withCommunityPrefix,
  COMMUNITY_PREFIXES,
  DISCORD_INVITE_PATTERN,
  TELEGRAM_HANDLE_PATTERN,
  WEBSITE_MAX_BYTES,
  X_HANDLE_PATTERN,
} from '../../components/create/create-form';

const CONFIG = { minDurationDays: 1, maxDurationDays: 3 };

describe('byteLength (UTF-8 bytes, not code points)', () => {
  it('counts ASCII as one byte per character', () => {
    expect(byteLength('abc')).toBe(3);
  });

  it('counts CJK as three bytes and emoji as four', () => {
    expect(byteLength('中')).toBe(3);
    expect(byteLength('中文')).toBe(6);
    expect(byteLength('😀')).toBe(4);
  });
});

describe('fill (help-copy template)', () => {
  it('substitutes known keys and preserves unknown ones', () => {
    expect(
      fill('Genesis {min}–{max} days, {days}-day lockup, {count} chains', {
        min: '1',
        max: '3',
        days: '365',
        count: '2',
      }),
    ).toBe('Genesis 1–3 days, 365-day lockup, 2 chains');
    expect(fill('{min} of {unknown}', { min: '1' })).toBe('1 of {unknown}');
  });
});

describe('durationInRange (config window clamp)', () => {
  it('accepts integers inside [min,max] and rejects everything else', () => {
    expect(durationInRange(1, CONFIG)).toBe(true);
    expect(durationInRange(2, CONFIG)).toBe(true);
    expect(durationInRange(3, CONFIG)).toBe(true);
    expect(durationInRange(0, CONFIG)).toBe(false);
    expect(durationInRange(4, CONFIG)).toBe(false);
    expect(durationInRange(2.5, CONFIG)).toBe(false);
    expect(durationInRange(Number('x'), CONFIG)).toBe(false); // NaN: not an integer
  });

  it('returns false when the config is missing', () => {
    expect(durationInRange(2, null)).toBe(false);
  });
});

describe('buildCommunities (wire-format join, fixed slot indices)', () => {
  it('joins each tile prefix onto the trimmed tail at its on-chain slot', () => {
    expect(buildCommunities(' https://example.com ', ' outrun ', ' abc123 ', ' outrun ')).toEqual([
      'https://example.com',
      '@outrun',
      'https://discord.gg/abc123',
      '@outrun',
    ]);
  });

  it('keeps the website slot prefix-free and collapses empty slots to empty strings', () => {
    expect(buildCommunities('https://example.com', '', '', '')).toEqual([
      'https://example.com',
      '',
      '',
      '',
    ]);
    expect(buildCommunities('', 'x', ' ', 'y')).toEqual(['', '@x', '', '@y']);
  });

  it('does not double the prefix when the tail already starts with it', () => {
    expect(buildCommunities('https://e.com', '@outrun', 'https://discord.gg/abc', '')).toEqual([
      'https://e.com',
      '@outrun',
      'https://discord.gg/abc',
      '',
    ]);
  });

  it('collapses a bare prefix to an empty slot (focused-but-untouched tiles)', () => {
    expect(
      buildCommunities(
        '',
        COMMUNITY_PREFIXES.x,
        COMMUNITY_PREFIXES.discord,
        COMMUNITY_PREFIXES.telegram,
      ),
    ).toEqual(['', '', '', '']);
    expect(buildCommunities('', ' @ ', ' https://discord.gg/ ', ' @ ')).toEqual(['', '', '', '']);
  });
});

describe('withCommunityPrefix (prefix-in-value input snap)', () => {
  it('attaches the prefix to plain tails and keeps already-prefixed values as-is', () => {
    expect(withCommunityPrefix('@', 'outrun')).toBe('@outrun');
    expect(withCommunityPrefix('@', '@outrun')).toBe('@outrun');
    expect(withCommunityPrefix('https://discord.gg/', 'abc')).toBe('https://discord.gg/abc');
    expect(withCommunityPrefix('https://discord.gg/', 'https://discord.gg/abc')).toBe(
      'https://discord.gg/abc',
    );
  });

  it('re-arms the full prefix when a delete lands inside it (caret parks after it)', () => {
    expect(withCommunityPrefix('@', '@')).toBe('@');
    expect(withCommunityPrefix('https://discord.gg/', 'https://discord.gg/')).toBe(
      'https://discord.gg/',
    );
    expect(withCommunityPrefix('https://discord.gg/', 'https://discord.g')).toBe(
      'https://discord.gg/',
    );
  });

  it('lets an explicit select-all delete reach empty', () => {
    expect(withCommunityPrefix('@', '')).toBe('');
    expect(withCommunityPrefix('https://discord.gg/', '')).toBe('');
  });
});

describe('websiteOk / handleOk / communitiesInputsOk (submit-time link gates)', () => {
  it('accepts https-only parseable websites inside the byte budget', () => {
    expect(websiteOk('')).toBe(true); // optional field
    expect(websiteOk('https://outrun.xyz')).toBe(true);
    expect(websiteOk('  https://outrun.xyz/path?q=1  ')).toBe(true);
    expect(websiteOk('http://outrun.xyz')).toBe(false); // http: rejected by decision
    expect(websiteOk('javascript:alert(1)')).toBe(false);
    expect(websiteOk('outrun.xyz')).toBe(false); // unparseable: no scheme
    expect(websiteOk(`https://o/${'x'.repeat(WEBSITE_MAX_BYTES)}`)).toBe(false);
  });

  it('validates the tail after the wire prefix and leaves empty slots valid', () => {
    expect(handleOk('@', '', X_HANDLE_PATTERN)).toBe(true);
    expect(handleOk('@', '@', X_HANDLE_PATTERN)).toBe(true); // armed, nothing typed
    expect(handleOk('@', '@outrun', X_HANDLE_PATTERN)).toBe(true);
    expect(handleOk('@', '@out run', X_HANDLE_PATTERN)).toBe(false);
    expect(handleOk('@', '@o', X_HANDLE_PATTERN)).toBe(false); // platform minimum 4
    expect(
      handleOk('https://discord.gg/', 'https://discord.gg/abc_ID-9', DISCORD_INVITE_PATTERN),
    ).toBe(true);
    expect(handleOk('https://discord.gg/', 'https://discord.gg/ab.c', DISCORD_INVITE_PATTERN)).toBe(
      false,
    );
    expect(handleOk('@', '@' + 'a'.repeat(32), TELEGRAM_HANDLE_PATTERN)).toBe(true);
    expect(handleOk('@', '@' + 'a'.repeat(33), TELEGRAM_HANDLE_PATTERN)).toBe(false);
  });

  it('gates submission only when a filled slot breaks its format', () => {
    expect(communitiesInputsOk('', '', '', '')).toBe(true);
    expect(
      communitiesInputsOk('https://e.com', '@outrun', 'https://discord.gg/abc', '@outreach'),
    ).toBe(true);
    expect(communitiesInputsOk('http://e.com', '', '', '')).toBe(false);
    expect(communitiesInputsOk('', '@bad name', '', '')).toBe(false);
  });
});

describe('logoMinEdgeOk (input floor; the crop station handles the upper end by construction)', () => {
  it('accepts the floor itself and anything larger, any aspect ratio', () => {
    expect(logoMinEdgeOk(96, 96)).toBe(true);
    expect(logoMinEdgeOk(200, 200)).toBe(true);
    expect(logoMinEdgeOk(96, 512)).toBe(true);
    expect(logoMinEdgeOk(4096, 4096)).toBe(true);
  });

  it('rejects either edge under 96 — including the 1×512 degenerate case', () => {
    expect(logoMinEdgeOk(95, 400)).toBe(false);
    expect(logoMinEdgeOk(400, 95)).toBe(false);
    expect(logoMinEdgeOk(1, 512)).toBe(false);
  });
});

describe('registrationInputsOk (submit gate)', () => {
  const base = {
    logoUri: 'https://cdn.example.com/token-logos/a.webp',
    name: 'Moon Verse',
    symbol: 'MOON',
    desc: 'A memeverse',
    occupiedSymbols: [] as string[],
    duration: 2,
    config: CONFIG,
  };

  it('accepts a complete valid registration shape', () => {
    expect(registrationInputsOk(base)).toBe(true);
  });

  it('rejects on each gate independently', () => {
    expect(registrationInputsOk({ ...base, logoUri: null })).toBe(false);
    expect(registrationInputsOk({ ...base, name: '' })).toBe(false);
    expect(registrationInputsOk({ ...base, symbol: '' })).toBe(false);
    expect(registrationInputsOk({ ...base, desc: '' })).toBe(false);
    expect(registrationInputsOk({ ...base, occupiedSymbols: ['MOON'] })).toBe(false);
    expect(registrationInputsOk({ ...base, duration: 4 })).toBe(false);
  });

  it('enforces the byte budget against CJK input (31 bytes name/symbol, 255 desc)', () => {
    // 11 CJK chars = 33 bytes > 31; 10 + one ASCII byte = 31 exactly
    expect(registrationInputsOk({ ...base, name: '中'.repeat(11) })).toBe(false);
    expect(registrationInputsOk({ ...base, name: '中'.repeat(10) + 'a' })).toBe(true);
    // 85 CJK chars = 255 bytes exactly (budget edge); 86 = 258 bytes is over
    expect(registrationInputsOk({ ...base, desc: '中'.repeat(85) })).toBe(true);
    expect(registrationInputsOk({ ...base, desc: '中'.repeat(86) })).toBe(false);
  });

  it('rejects a description padded with blank lines', () => {
    // 255 breaks stay inside the byte budget yet paint nothing, so the submit gate has to reject
    // the padding itself — the predicate covers it, and this pins the wiring
    expect(registrationInputsOk({ ...base, desc: '\n'.repeat(255) })).toBe(false);
    expect(registrationInputsOk({ ...base, desc: 'First paragraph\n\n\nSecond paragraph' })).toBe(
      false,
    );
    expect(registrationInputsOk({ ...base, desc: '   \n\t ' })).toBe(false);
  });
});

describe('descIssue (description content gate)', () => {
  it('flags a value with nothing visible in it as empty', () => {
    expect(descIssue('')).toBe('empty');
    expect(descIssue('   \n\t ')).toBe('empty');
    expect(descIssue('\n'.repeat(255))).toBe('empty');
    // invisible fillers a paste can carry: zero-width space/joiners and the Hangul filler
    expect(descIssue('\u200b'.repeat(40))).toBe('empty');
    expect(descIssue('\u3164'.repeat(10))).toBe('empty');
    // an invisible filler between real characters is not content of its own and stays publishable
    expect(descIssue('a\u200bb')).toBeNull();
  });

  it('flags blank-line runs, including the ones padded with invisible characters', () => {
    expect(descIssue('First paragraph\n\nSecond paragraph')).toBeNull();
    expect(descIssue('First paragraph\n\n\nSecond paragraph')).toBe('blank-lines');
    // an ideographic space or NBSP line is still a blank line (Chinese IME, pasted documents)
    expect(descIssue('a\n\u3000\n\u3000\nb')).toBe('blank-lines');
    expect(descIssue('a\n\u00a0\n\u00a0\nb')).toBe('blank-lines');
    // a zero-width character masking a blank line does not save it
    expect(descIssue('a\n\u200b\n\u200b\nb')).toBe('blank-lines');
  });
});
