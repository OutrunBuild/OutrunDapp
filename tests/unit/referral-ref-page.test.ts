import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  lookup: vi.fn(),
  // Plain function (not vi.fn) so a rejected promise is only observed by the page's own catch.
  impl: { current: null as null | (() => Promise<unknown>) },
}));

class RedirectSignal extends Error {
  constructor(readonly target: string) {
    super('NEXT_REDIRECT');
  }
}

vi.mock('next/navigation', () => ({
  redirect: (target: string) => {
    throw new RedirectSignal(target);
  },
}));
vi.mock('@/lib/locale', () => ({ getDisplayLocale: async () => 'en' }));
vi.mock('@/lib/referral/server', () => ({
  lookupReferralCode: (...args: unknown[]) => {
    mocks.lookup(...args);
    return mocks.impl.current!();
  },
}));

import ReferralRedirectPage from '@/app/[locale]/ref/[code]/page';

const ACCOUNT = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';

async function redirectTarget(code: string): Promise<string> {
  try {
    await ReferralRedirectPage({ params: Promise.resolve({ code }) });
  } catch (error) {
    if (error instanceof RedirectSignal) return error.target;
    throw error;
  }
  throw new Error('expected redirect');
}

describe('/ref/[code] landing redirect', () => {
  beforeEach(() => mocks.lookup.mockReset());
  const resolveWith = (value: unknown) => (mocks.impl.current = async () => value);

  it('keeps the short code (no address) in the URL when the code exists', async () => {
    resolveWith({ code: 'QNW1RREX', address: ACCOUNT });
    const target = await redirectTarget('qnw1rrex');
    expect(target).toBe('/?ref=QNW1RREX');
    expect(target).not.toContain('0x');
  });

  it('falls back to home when the code is unknown or the upstream fails', async () => {
    resolveWith(null);
    expect(await redirectTarget('QNW1RREX')).toBe('/');
    mocks.impl.current = async () => {
      throw new Error('upstream down');
    };
    expect(await redirectTarget('QNW1RREX')).toBe('/');
  });

  it('does not honour wallet-address links: they fall back to home without calling the backend', async () => {
    resolveWith(null);
    expect(await redirectTarget(ACCOUNT)).toBe('/');
    expect(await redirectTarget(ACCOUNT.toLowerCase())).toBe('/');
    expect(mocks.lookup).not.toHaveBeenCalled();
  });
});
