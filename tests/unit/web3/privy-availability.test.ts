// Privy boot verdict: the SDK's own initialization error decides immediately, the
// boot budget is only the backstop for a boot that never settles either way. A
// failed boot is a degraded mode, never an endless skeleton.
import { describe, expect, it } from 'vitest';

import { resolvePrivyAvailability } from '../../../lib/web3/privy-availability';

const base = { configured: true, ready: false, failed: false, bootWindowClosed: false };

describe('resolvePrivyAvailability', () => {
  it('holds nothing back when the Privy layer is absent (no app id)', () => {
    expect(resolvePrivyAvailability({ ...base, configured: false })).toBe('ready');
  });

  it('reports ready once the SDK settled', () => {
    expect(resolvePrivyAvailability({ ...base, ready: true })).toBe('ready');
  });

  it('degrades on the SDK initialization error without waiting for the budget', () => {
    expect(resolvePrivyAvailability({ ...base, failed: true })).toBe('unavailable');
  });

  it('degrades once the boot budget elapses with no ready and no error', () => {
    expect(resolvePrivyAvailability({ ...base, bootWindowClosed: true })).toBe('unavailable');
  });

  it('stays booting while the SDK may still settle', () => {
    expect(resolvePrivyAvailability(base)).toBe('booting');
  });

  it('never lets the budget override a successful boot', () => {
    expect(resolvePrivyAvailability({ ...base, ready: true, bootWindowClosed: true })).toBe(
      'ready',
    );
  });
});
