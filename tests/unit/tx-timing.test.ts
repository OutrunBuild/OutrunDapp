// @vitest-environment jsdom
// Click-path timing: two measures on the Performance timeline, click → confirm window open and
// window open → network fee landed, so the waits the user feels can be read before/after a change.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Timing = typeof import('../../components/global/tx-timing');

describe('tx timing marks', () => {
  // A fresh module per case: the marks are process state and must not leak between cases.
  let timing: Timing;
  // Re-created per case: a restored spy would silently read the real clock next time.
  let now: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    // The Performance timeline is shared across cases and sorted by start time: start clean.
    for (const entry of performance.getEntriesByType('measure'))
      performance.clearMeasures(entry.name);
    vi.resetModules();
    // Loaded before the click: development starts listening on load.
    timing = await import('../../components/global/tx-timing');
    now = vi.spyOn(performance, 'now').mockReturnValue(1_000);
  });

  afterEach(() => {
    now.mockRestore();
  });

  function pressButton(): void {
    const button = document.createElement('button');
    document.body.append(button);
    button.click();
    button.remove();
  }

  it('measures click → open from the last button activation, and open → fee from the open', () => {
    pressButton();
    now.mockReturnValue(1_412);
    timing.markTxOpen();
    now.mockReturnValue(2_942);
    timing.markTxFee();

    expect(timing.readTxTiming()).toEqual({ clickToOpen: 412, openToFee: 1_530 });
  });

  it('counts a keyboard activation as the click too', () => {
    const button = document.createElement('button');
    document.body.append(button);
    button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    button.remove();
    now.mockReturnValue(1_250);
    timing.markTxOpen();
    now.mockReturnValue(2_000);
    timing.markTxFee();
    expect(timing.readTxTiming()?.clickToOpen).toBe(250);
  });

  it('reports nothing for a window still waiting for its fee', () => {
    pressButton();
    timing.markTxOpen();
    expect(timing.readTxTiming()).toBeNull();
  });

  it('reports the fee wait but no click gap when the window opened without a click', () => {
    now.mockReturnValue(5_000);
    timing.markTxOpen();
    now.mockReturnValue(5_100);
    timing.markTxFee();
    expect(timing.readTxTiming()).toEqual({ clickToOpen: null, openToFee: 100 });
  });

  it("does not read a stale activation as this window's click, and still measures the fee wait", () => {
    pressButton();
    now.mockReturnValue(40_000);
    timing.markTxOpen();
    now.mockReturnValue(41_000);
    timing.markTxFee();
    expect(timing.readTxTiming()).toEqual({ clickToOpen: null, openToFee: 1_000 });
  });

  it('ignores a click that is not a button activation (typing into the amount field)', () => {
    pressButton();
    const field = document.createElement('input');
    document.body.append(field);
    now.mockReturnValue(1_800);
    field.click();
    field.remove();
    now.mockReturnValue(2_000);
    timing.markTxOpen();
    now.mockReturnValue(2_500);
    timing.markTxFee();
    // The last button activation is still the one the window answers.
    expect(timing.readTxTiming()).toEqual({ clickToOpen: 1_000, openToFee: 500 });
  });

  it('records the two waits on the Performance timeline under their names', () => {
    pressButton();
    now.mockReturnValue(1_412);
    timing.markTxOpen();
    now.mockReturnValue(2_942);
    timing.markTxFee();
    const names = performance
      .getEntriesByType('measure')
      .map((entry) => entry.name)
      .filter((name) => name.startsWith('outrun:tx'));
    expect(names).toEqual(['outrun:tx click→open', 'outrun:tx open→fee']);
  });
});
