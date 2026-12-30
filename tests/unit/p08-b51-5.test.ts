// @vitest-environment jsdom
// useCopy keeps the copied state for 1600ms after the latest successful copy and never
// emits an unhandled rejection when the clipboard write is denied.
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useCopy } from '../../components/global/use-copy';

const writeText = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  writeText.mockReset().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText },
    configurable: true,
  });
});

afterEach(() => {
  vi.useRealTimers();
  Reflect.deleteProperty(navigator, 'clipboard');
});

describe('useCopy copy feedback window', () => {
  it('keeps the copied state for 1600ms after the latest successful copy', async () => {
    const { result } = renderHook(() => useCopy());

    await act(async () => {
      result.current.copy('first');
      await Promise.resolve();
    });
    expect(result.current.copied).toBe(true);

    // Second successful copy 1200ms after the first must restart the 1600ms window.
    await act(async () => {
      vi.advanceTimersByTime(1200);
      result.current.copy('second');
      await Promise.resolve();
    });
    expect(result.current.copied).toBe(true);

    // 400ms after the second copy is only 1600ms after the FIRST; the copied state must
    // still be visible (the documented 1600ms reset starts from the latest click).
    await act(async () => {
      vi.advanceTimersByTime(400);
    });
    expect(result.current.copied).toBe(true);

    // 1200ms more (1600ms after the second copy) it resets.
    await act(async () => {
      vi.advanceTimersByTime(1200);
    });
    expect(result.current.copied).toBe(false);
  });

  it('does not leave a rejected clipboard write as an unhandled rejection', async () => {
    vi.useRealTimers();
    writeText.mockRejectedValue(new Error('clipboard denied'));
    const onUnhandled = vi.fn();
    process.on('unhandledRejection', onUnhandled);
    try {
      const { result } = renderHook(() => useCopy());
      await act(async () => {
        result.current.copy('denied');
      });
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(onUnhandled).not.toHaveBeenCalled();
      expect(result.current.copied).toBe(false);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('clears the reset timer when unmounted before it fires', async () => {
    const { result, unmount } = renderHook(() => useCopy());
    await act(async () => {
      result.current.copy('first');
      await Promise.resolve();
    });
    expect(result.current.copied).toBe(true);
    expect(vi.getTimerCount()).toBe(1);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
    await act(async () => {
      vi.advanceTimersByTime(2000);
    });
  });

  it('ignores a clipboard write that resolves after unmount', async () => {
    let finish!: () => void;
    writeText.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const { result, unmount } = renderHook(() => useCopy());
    act(() => {
      result.current.copy('late');
    });
    unmount();
    await act(async () => {
      finish();
      await Promise.resolve();
    });
    expect(vi.getTimerCount()).toBe(0);
  });
});
