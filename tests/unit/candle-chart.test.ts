// @vitest-environment jsdom
import { createElement } from 'react';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CandleChart } from '../../components/verse/candle-chart';
import type { Candle, CandleContext } from '../../lib/data/domain';

type LogicalRange = { from: number; to: number };
type LogicalRangeHandler = (range: LogicalRange | null) => void;

const chartMocks = vi.hoisted(() => {
  const rangeListeners = new Set<LogicalRangeHandler>();
  const pollingTasks: Array<{ intervalMs: number; task: () => Promise<void> | void }> = [];

  const candleSeries = {
    setData: vi.fn(),
    update: vi.fn(),
    applyOptions: vi.fn(),
    attachPrimitive: vi.fn(),
    detachPrimitive: vi.fn(),
  };
  const volumeSeries = {
    setData: vi.fn(),
    update: vi.fn(),
  };
  const maSeries = {
    setData: vi.fn(),
  };
  const timeScale = {
    fitContent: vi.fn(),
    setVisibleLogicalRange: vi.fn(),
    subscribeVisibleLogicalRangeChange: vi.fn((cb: LogicalRangeHandler) => {
      rangeListeners.add(cb);
    }),
    unsubscribeVisibleLogicalRangeChange: vi.fn((cb: LogicalRangeHandler) => {
      rangeListeners.delete(cb);
    }),
  };
  const chart = {
    addSeries: vi.fn((type: string) => {
      if (type === 'CandlestickSeries') return candleSeries;
      if (type === 'HistogramSeries') return volumeSeries;
      return maSeries;
    }),
    priceScale: vi.fn(() => ({ applyOptions: vi.fn() })),
    timeScale: vi.fn(() => timeScale),
    subscribeCrosshairMove: vi.fn(),
    unsubscribeCrosshairMove: vi.fn(),
    remove: vi.fn(),
  };
  const createChart = vi.fn(() => chart);
  const readSwapSpotOutPerIn = vi.fn<() => Promise<number | null>>();

  return {
    rangeListeners,
    pollingTasks,
    candleSeries,
    volumeSeries,
    maSeries,
    timeScale,
    chart,
    createChart,
    readSwapSpotOutPerIn,
  };
});

vi.mock('lightweight-charts', () => ({
  createChart: chartMocks.createChart,
  CandlestickSeries: 'CandlestickSeries',
  HistogramSeries: 'HistogramSeries',
  LineSeries: 'LineSeries',
  ColorType: { Solid: 'solid' },
}));

vi.mock('@/lib/web3/browser-rpc', () => ({
  getBrowserReadClient: () => ({ readContract: vi.fn() }),
}));

vi.mock('@/lib/web3/chains', () => ({
  getClientChainConfig: () => ({
    status: 'ok',
    config: {
      contracts: {
        status: 'deployed',
        addresses: {
          MemeverseSwapRouter: '0x0000000000000000000000000000000000000001',
          MemeverseUniswapHook: '0x0000000000000000000000000000000000000002',
        },
      },
    },
  }),
}));

vi.mock('@/components/verse/live-poll', () => ({
  startLivePolling: (opts: { intervalMs: number; task: () => Promise<void> | void }) => {
    chartMocks.pollingTasks.push(opts);
    return () => {
      const idx = chartMocks.pollingTasks.indexOf(opts);
      if (idx >= 0) chartMocks.pollingTasks.splice(idx, 1);
    };
  },
}));

vi.mock('@/lib/web3/pool-quote', () => ({
  hookPoolKey: () => ({
    currency0: '0x0000000000000000000000000000000000000010',
    currency1: '0x0000000000000000000000000000000000000020',
    fee: 3000,
    tickSpacing: 60,
    hooks: '0x0000000000000000000000000000000000000002',
  }),
}));

vi.mock('@/lib/web3/execution-reads', () => ({
  readSwapSpotOutPerIn: (...args: unknown[]) => chartMocks.readSwapSpotOutPerIn(...(args as [])),
}));

function makeCandle(epochSec: number, price: number): Candle {
  return {
    t: new Date(epochSec * 1000).toISOString(),
    o: price,
    h: price * 1.05,
    l: price * 0.95,
    c: price * 1.02,
    v: 100,
  };
}

function baseContext(overrides: Partial<CandleContext> = {}): CandleContext {
  return {
    chainId: 84532,
    verseId: '42',
    defaultGranularity: '1m',
    hasMore: true,
    indexedThroughTs: 1_740_000_120,
    protectionWindow: null,
    livePool: {
      memecoin: '0x0000000000000000000000000000000000000010',
      uAsset: '0x0000000000000000000000000000000000000020',
      memecoinDecimals: 18,
      uAssetDecimals: 18,
    },
    ...overrides,
  };
}

describe('CandleChart', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    chartMocks.rangeListeners.clear();
    chartMocks.pollingTasks.length = 0;
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('fetches new granularity while keeping chart mounted and reuses cache on return', async () => {
    const nowAligned = Math.floor(Date.now() / 60_000) * 60;
    const initial1m = [makeCandle(nowAligned - 60, 1.0), makeCandle(nowAligned, 1.1)];
    const fetched1h = [makeCandle(nowAligned - 3600, 0.9), makeCandle(nowAligned, 1.2)];

    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ candles: fetched1h, hasMore: false }),
    });
    vi.stubGlobal('fetch', fetchMock);

    const { getByRole } = render(
      createElement(CandleChart, {
        candles: [],
        fineCandles: { '1m': initial1m, '5m': [], '15m': [] },
        candleContext: baseContext(),
        locale: 'en',
        pairLabel: 'TEST / UETH',
      }),
    );

    await waitFor(() => expect(chartMocks.createChart).toHaveBeenCalledTimes(1));
    expect(fetchMock).not.toHaveBeenCalled();

    fireEvent.click(getByRole('button', { name: '1h' }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(
      '/api/verses/84532/42/candles?tf=1h&limit=300',
    );
    expect(chartMocks.createChart).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(chartMocks.candleSeries.setData).toHaveBeenLastCalledWith(
        expect.arrayContaining([
          expect.objectContaining({ open: 0.9 }),
          expect.objectContaining({ open: 1.2 }),
        ]),
      ),
    );

    fireEvent.click(getByRole('button', { name: '1m' }));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('loads older candles on left scroll and aborts stale pagination on granularity switch', async () => {
    const t0 = 1_740_000_000;
    const initial1m = [makeCandle(t0 + 60, 1.0), makeCandle(t0 + 120, 1.1)];
    const older1m = [makeCandle(t0, 0.8)];

    const pending: { resolve?: (value: unknown) => void } = {};
    let capturedSignal: AbortSignal | undefined;
    const fetchMock = vi.fn((url: string, init?: RequestInit) => {
      if (url.includes('before=')) {
        capturedSignal = init?.signal ?? undefined;
        return new Promise((resolve) => {
          pending.resolve = resolve;
        });
      }
      return Promise.resolve({
        ok: true,
        json: async () => ({ candles: [makeCandle(t0, 2.0)], hasMore: false }),
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const { getByRole } = render(
      createElement(CandleChart, {
        candles: [],
        fineCandles: { '1m': initial1m, '5m': [], '15m': [] },
        candleContext: baseContext(),
        locale: 'en',
        pairLabel: 'TEST / UETH',
      }),
    );

    await waitFor(() => expect(chartMocks.rangeListeners.size).toBe(1));
    const listener = [...chartMocks.rangeListeners][0]!;
    listener({ from: 2, to: 50 });

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(
      `/api/verses/84532/42/candles?tf=1m&limit=240&before=${t0 + 60}`,
    );
    expect(capturedSignal?.aborted).toBe(false);

    fireEvent.click(getByRole('button', { name: '1h' }));
    await waitFor(() => expect(capturedSignal?.aborted).toBe(true));

    pending.resolve?.({
      ok: true,
      json: async () => ({ candles: older1m, hasMore: false }),
    });
    await waitFor(() =>
      expect(chartMocks.candleSeries.setData).toHaveBeenLastCalledWith([
        expect.objectContaining({ open: 2.0 }),
      ]),
    );
  });

  it('attaches ProtectionWindowPrimitive and applies 10s live spot tick via series.update()', async () => {
    const nowSec = Math.floor(Date.now() / 60_000) * 60;
    const initial1m = [makeCandle(nowSec - 60, 1.0), makeCandle(nowSec, 1.0)];
    chartMocks.readSwapSpotOutPerIn.mockResolvedValue(1.25);

    const { unmount } = render(
      createElement(CandleChart, {
        candles: [],
        fineCandles: { '1m': initial1m, '5m': [], '15m': [] },
        candleContext: baseContext({
          hasMore: false,
          protectionWindow: { start: nowSec - 7200, end: nowSec - 3600 },
        }),
        locale: 'en',
        pairLabel: 'TEST / UETH',
      }),
    );

    await waitFor(() => expect(chartMocks.candleSeries.attachPrimitive).toHaveBeenCalledTimes(1));
    const setDataCountBeforeTick = chartMocks.candleSeries.setData.mock.calls.length;

    const livePoll = chartMocks.pollingTasks.find((t) => t.intervalMs === 10_000);
    expect(livePoll).toBeDefined();
    await act(async () => {
      await livePoll!.task();
    });

    expect(chartMocks.candleSeries.update).toHaveBeenCalledWith(
      expect.objectContaining({ close: 1.25, high: 1.25 }),
    );
    expect(chartMocks.candleSeries.setData.mock.calls.length).toBe(setDataCountBeforeTick);

    unmount();
    expect(chartMocks.candleSeries.detachPrimitive).toHaveBeenCalledTimes(1);
  });
});
