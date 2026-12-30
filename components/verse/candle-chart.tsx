'use client'

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type {
  CandlestickData,
  HistogramData,
  IChartApi,
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  ISeriesApi,
  ISeriesPrimitive,
  LineData,
  LogicalRange,
  SeriesAttachedParameter,
  SeriesType,
  Time,
  UTCTimestamp,
} from 'lightweight-charts'
import type { Hex } from 'viem'

import type { Candle, CandleContext, CandleProtectionWindow, FineCandles, Locale } from '@/lib/data/site-data'
import { getBrowserReadClient } from '@/lib/web3/browser-rpc'
import { getClientChainConfig } from '@/lib/web3/chains'
import { readSwapSpotOutPerIn, type ContractReader } from '@/lib/web3/execution-reads'
import { hookPoolKey } from '@/lib/web3/pool-quote'

import { fmtPrice } from '../global/amount-format'
import { getCopy } from '../global/copy'
import { formatAmount, formatPercent } from '../global/signal-ui'
import { PriceValue } from '../global/price-value'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { startLivePolling } from './live-poll'

/** Granularity set (granularity modeled on Binance; all selectable — fine
 *  granularity uses samples, coarse granularity is aggregated from 1h) */
const GRANULARITIES = ['1m', '5m', '15m', '1h', '4h', '1d', '1w'] as const
type Granularity = (typeof GRANULARITIES)[number]
const GRANULARITY_STEP_SEC: Record<Granularity, number> = {
  '1m': 60,
  '5m': 300,
  '15m': 900,
  '1h': 3600,
  '4h': 14_400,
  '1d': 86_400,
  '1w': 604_800,
}
/** Number of 1h candles absorbed per aggregated coarse-granularity candle */
const AGGREGATE: Record<'1h' | '4h' | '1d' | '1w', number> = { '1h': 1, '4h': 4, '1d': 24, '1w': 168 }
/** Initial candles fed to the chart; infinite left-scroll: feed more in LOAD_CHUNK increments
 *  as the viewport nears the left edge (standard exchange practice) */
const INITIAL_BARS = 96
const LOAD_CHUNK = 240
const EDGE_BARS = 10
const LIVE_POLL_MS = 10_000
const SERVER_SYNC_MS = 30_000
const FETCH_LIMIT = 300
const TAIL_SYNC_LIMIT = 60
/** MA windows: three lines MA7/MA30/MA60 */
const MA_WINDOWS = [7, 30, 60] as const
/** MA colors: fast=cyan / mid=magenta echo / slow=secondary gray (tokens read at runtime) */
const MA_COLOR_VARS = ['--or-cyan', '--accent-echo', '--color-text-secondary'] as const
const MA_ALPHAS = [0.55, 0.45, 0.9] as const

export function aggregate(candles: Candle[], size: number): Candle[] {
  if (candles.length === 0) return []
  if (size <= 1) return candles.slice()
  const count = Math.ceil(candles.length / size)
  const out: Candle[] = new Array(count)
  let outIdx = count - 1
  for (let end = candles.length; end > 0; end -= size) {
    const start = Math.max(0, end - size)
    let h = candles[start].h
    let l = candles[start].l
    let v = 0
    for (let i = start; i < end; i++) {
      const c = candles[i]
      if (c.h > h) h = c.h
      if (c.l < l) l = c.l
      v += c.v
    }
    out[outIdx--] = {
      t: candles[start].t,
      o: candles[start].o,
      h,
      l,
      c: candles[end - 1].c,
      v,
    }
  }
  return out
}

/** Simple moving average; the first window-1 entries are null */
function movingAverage(values: number[], window: number): Array<number | null> {
  const out: Array<number | null> = new Array(values.length)
  let sum = 0
  for (let i = 0; i < values.length; i++) {
    sum += values[i]
    if (i >= window) sum -= values[i - window]
    out[i] = i >= window - 1 ? sum / window : null
  }
  return out
}

/** The render layer never invents colors — token hex values are read at runtime with alpha added */
function cssVar(name: string): string {
  if (typeof window === 'undefined') return 'transparent'
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || 'transparent'
}

function withAlpha(hex: string, alpha: number): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim())
  if (!m) return hex
  const n = parseInt(m[1], 16)
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`
}

const toTime = (iso: string) => (Date.parse(iso) / 1000) as UTCTimestamp

/** Compute an adaptive price tick floor so ultra-low memecoin prices do not collapse to 0. */
export function computeMinMove(candles: readonly Candle[]): number {
  let minPrice = Infinity
  for (const candle of candles) {
    if (candle.l > 0 && candle.l < minPrice) minPrice = candle.l
    else if (candle.c > 0 && candle.c < minPrice) minPrice = candle.c
  }
  if (!Number.isFinite(minPrice) || minPrice <= 0) return 0.000001
  const exponent = Math.floor(Math.log10(minPrice))
  return Math.pow(10, Math.min(-2, exponent - 3))
}

export function mergeCandlesAsc(older: readonly Candle[], newer: readonly Candle[]): Candle[] {
  if (older.length === 0) return newer.slice()
  if (newer.length === 0) return older.slice()
  const byTs = new Map<number, Candle>()
  for (const candle of older) byTs.set(Date.parse(candle.t), candle)
  for (const candle of newer) byTs.set(Date.parse(candle.t), candle)
  return [...byTs.entries()].sort((a, b) => a[0] - b[0]).map(([, candle]) => candle)
}

function buildCandlesUrl(
  context: CandleContext,
  granularity: Granularity,
  limit: number,
  beforeSec?: number,
): string {
  const params = new URLSearchParams({ tf: granularity, limit: String(limit) })
  if (beforeSec != null) params.set('before', String(beforeSec))
  return `/api/verses/${context.chainId}/${context.verseId}/candles?${params.toString()}`
}

/**
 * Resolve pixel `[left, right]` bounds for a `[start, end)` Unix-second interval on a discrete
 * Lightweight Charts time scale. When `timeToCoordinate` returns `null` (because no candle exists
 * inside the protection window or timestamps are unaligned), linearly interpolate between the
 * bracketing bar coordinates instead of collapsing to chart edges.
 */
export function resolveTimeRangeX(
  timestamps: readonly number[],
  timeToCoord: (ts: number) => number | null,
  start: number,
  end: number,
  visFrom: number,
  visTo: number,
  mediaWidth: number,
): { left: number; right: number; startExact: number | null; endExact: number | null } | null {
  if (
    !Number.isFinite(visFrom) ||
    !Number.isFinite(visTo) ||
    mediaWidth <= 0 ||
    end <= start ||
    end < visFrom ||
    start > visTo
  ) {
    return null
  }

  const resolveEdge = (target: number): { coord: number; exact: number | null } | null => {
    const exact = timeToCoord(target)
    if (exact != null) return { coord: exact, exact }
    if (target <= visFrom) return { coord: 0, exact: null }
    if (target >= visTo) return { coord: mediaWidth, exact: null }
    if (timestamps.length === 0) return null
    let lo = 0
    let hi = timestamps.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (timestamps[mid] <= target) lo = mid + 1
      else hi = mid
    }
    const prevTs = lo > 0 ? timestamps[lo - 1] : null
    const nextTs = lo < timestamps.length ? timestamps[lo] : null
    const prevX = prevTs != null ? timeToCoord(prevTs) : null
    const nextX = nextTs != null ? timeToCoord(nextTs) : null
    if (prevTs != null && nextTs != null && prevX != null && nextX != null && nextTs > prevTs) {
      const ratio = (target - prevTs) / (nextTs - prevTs)
      return { coord: prevX + (nextX - prevX) * ratio, exact: null }
    }
    if (prevX != null) return { coord: prevX, exact: null }
    if (nextX != null) return { coord: nextX, exact: null }
    return null
  }

  const leftEdge = resolveEdge(start)
  const rightEdge = resolveEdge(end)
  if (!leftEdge || !rightEdge) return null
  const left = Math.max(0, Math.min(leftEdge.coord, rightEdge.coord))
  const right = Math.min(mediaWidth, Math.max(leftEdge.coord, rightEdge.coord))
  if (right - left <= 1) return null
  return {
    left,
    right,
    startExact: leftEdge.exact,
    endExact: rightEdge.exact,
  }
}

type GranularityLoadStatus = 'loading' | 'ready' | 'error'

type CachedGranularity = {
  candles: Candle[]
  hasMore: boolean
  status: GranularityLoadStatus
}

type CandleCache = Partial<Record<Granularity, CachedGranularity>>

/** Vertical shaded band marking the 24h liquidity protection window when public swaps are paused. */
class ProtectionWindowPrimitive implements ISeriesPrimitive<Time> {
  private chart: IChartApi | null = null
  private readonly window: CandleProtectionWindow
  private readonly label: string
  private readonly getTimestamps: () => readonly number[]

  constructor(
    window: CandleProtectionWindow,
    label: string,
    getTimestamps: () => readonly number[],
  ) {
    this.window = window
    this.label = label
    this.getTimestamps = getTimestamps
  }

  attached(param: SeriesAttachedParameter<Time, SeriesType>): void {
    this.chart = param.chart
  }

  detached(): void {
    this.chart = null
  }

  paneViews(): readonly IPrimitivePaneView[] {
    const chart = this.chart
    if (!chart) return []
    const { start, end } = this.window
    const label = this.label
    const getTimestamps = this.getTimestamps
    const renderer: IPrimitivePaneRenderer = {
      draw() {},
      drawBackground(target) {
        const timeScale = chart.timeScale()
        const visibleRange = timeScale.getVisibleRange()
        if (!visibleRange) return
        const visFrom = Number(visibleRange.from)
        const visTo = Number(visibleRange.to)
        const timestamps = getTimestamps()
        const timeToCoord = (ts: number) => timeScale.timeToCoordinate(ts as UTCTimestamp)
        target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
          const bounds = resolveTimeRangeX(
            timestamps,
            timeToCoord,
            start,
            end,
            visFrom,
            visTo,
            mediaSize.width,
          )
          if (!bounds) return
          const { left, right } = bounds
          const width = right - left
          const warningColor = cssVar('--color-warning')
          ctx.save()
          ctx.fillStyle = withAlpha(warningColor, 0.12)
          ctx.fillRect(left, 0, width, mediaSize.height)
          ctx.strokeStyle = withAlpha(warningColor, 0.45)
          ctx.lineWidth = 1
          ctx.setLineDash([4, 4])
          if (left > 0 && left < mediaSize.width) {
            ctx.beginPath()
            ctx.moveTo(left, 0)
            ctx.lineTo(left, mediaSize.height)
            ctx.stroke()
          }
          if (right > 0 && right < mediaSize.width) {
            ctx.beginPath()
            ctx.moveTo(right, 0)
            ctx.lineTo(right, mediaSize.height)
            ctx.stroke()
          }
          if (width >= 72) {
            ctx.setLineDash([])
            ctx.fillStyle = withAlpha(warningColor, 0.85)
            ctx.font = `11px ${cssVar('--font-data')}`
            ctx.textAlign = 'center'
            ctx.textBaseline = 'top'
            ctx.fillText(label, left + width / 2, 34, width - 8)
          }
          ctx.restore()
        })
      },
    }
    return [{ renderer: () => renderer }]
  }
}

/** Main-pool candlestick chart (Lightweight Charts; match the
 *  DexScreener look — volume bars + OHLC/Vol hover readout + MA fast/slow lines;
 *  header=price+CA passed in from RSC, on the same row as the granularity buttons) */
export function CandleChart({
  candles,
  fineCandles,
  candleContext,
  locale,
  pairLabel,
  header,
}: {
  candles: Candle[]
  fineCandles: FineCandles | null
  candleContext?: CandleContext
  locale: Locale
  pairLabel: string
  header?: ReactNode
}) {
  const copy = getCopy(locale).verseDesk
  const initialGranularity: Granularity = candleContext?.defaultGranularity ?? '1h'
  const [granularity, setGranularity] = useState<Granularity>(initialGranularity)
  const [limit, setLimit] = useState(INITIAL_BARS)
  const [hoverIdx, setHoverIdx] = useState<number | null>(null)
  const [cache, setCache] = useState<CandleCache>(() => {
    if (!candleContext) return {}
    const initialSeries =
      initialGranularity === '1m' || initialGranularity === '5m' || initialGranularity === '15m'
        ? (fineCandles?.[initialGranularity] ?? [])
        : candles
    return {
      [initialGranularity]: {
        candles: initialSeries,
        hasMore: candleContext.hasMore,
        status: 'ready',
      },
    }
  })
  const [liveTail, setLiveTail] = useState<{ granularity: Granularity; candle: Candle } | null>(
    null,
  )
  /** True only once the lib is in place and the chart is built: re-triggers the three effects
   *  that consume chart refs (feed/infinite left-scroll/crosshair) — on their first run the
   *  chart is mostly not built yet, and ?. silently no-ops without self-healing */
  const [chartReady, setChartReady] = useState(false)
  /** Viewport to restore after incremental feeding (prevents visual jump from setData prepending) */
  const restoreRangeRef = useRef<{ from: number; to: number } | null>(null)
  const firstDataRef = useRef(true)
  const prevGranularityRef = useRef(granularity)
  const containerRef = useRef<HTMLDivElement>(null)
  const chartRef = useRef<IChartApi | null>(null)
  const candleSeriesRef = useRef<ISeriesApi<'Candlestick'> | null>(null)
  const volumeSeriesRef = useRef<ISeriesApi<'Histogram'> | null>(null)
  const maRefs = useRef<Array<ISeriesApi<'Line'> | null>>([])
  const fetchingOlderRef = useRef(false)
  const olderAbortRef = useRef<AbortController | null>(null)
  const cacheRef = useRef(cache)
  cacheRef.current = cache
  const activeGranularityRef = useRef(granularity)
  activeGranularityRef.current = granularity
  const liveTailRef = useRef<{ granularity: Granularity; candle: Candle } | null>(null)
  const lastStableSeriesRef = useRef<Candle[]>([])
  const timestampsRef = useRef<number[]>([])

  const baseSeries = useMemo(() => {
    if (candleContext) {
      const entry = cache[granularity]
      if (entry && entry.status === 'ready') return entry.candles
      // While switching to an uncached granularity, keep the last rendered series visible so
      // the chart instance stays mounted without destroying and recreating the canvas.
      if (entry?.status === 'loading' || entry === undefined) {
        return lastStableSeriesRef.current
      }
      return []
    }
    if (granularity === '1m' || granularity === '5m' || granularity === '15m') {
      return fineCandles ? fineCandles[granularity].slice(-limit) : []
    }
    const size = AGGREGATE[granularity]
    return aggregate(candles.slice(-limit * size), size)
  }, [candleContext, cache, candles, fineCandles, granularity, limit])

  if (
    !candleContext ||
    cache[granularity]?.status === 'ready'
  ) {
    lastStableSeriesRef.current = baseSeries
  }

  const series = baseSeries
  const isLoadingGranularity =
    candleContext != null &&
    cache[granularity]?.status !== 'ready' &&
    cache[granularity]?.status !== 'error'

  /** Total candles loadable at the current granularity (the data layer backfills ~1 year of 1h history;
   *  fine granularity = sample size) */
  const totalBars = useMemo(() => {
    if (candleContext) return series.length
    if (granularity === '1m' || granularity === '5m' || granularity === '15m') {
      return fineCandles ? fineCandles[granularity].length : 0
    }
    const size = AGGREGATE[granularity]
    return Math.ceil(candles.length / size)
  }, [candleContext, candles, fineCandles, granularity, series.length])

  const serverHasMore = candleContext ? (cache[granularity]?.hasMore ?? false) : false

  // Server-backed fetch on granularity switch when that granularity is not yet cached.
  useEffect(() => {
    if (!candleContext) return
    if (cacheRef.current[granularity]?.status === 'ready') return
    const controller = new AbortController()
    setCache((prev) =>
      prev[granularity]?.status === 'ready'
        ? prev
        : {
            ...prev,
            [granularity]: {
              candles: prev[granularity]?.candles ?? [],
              hasMore: prev[granularity]?.hasMore ?? false,
              status: 'loading',
            },
          },
    )
    const url = buildCandlesUrl(candleContext, granularity, FETCH_LIMIT)
    fetch(url, { signal: controller.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { candles?: Candle[]; hasMore?: boolean } | null) => {
        if (controller.signal.aborted) return
        if (!data || !Array.isArray(data.candles)) {
          setCache((prev) => ({
            ...prev,
            [granularity]: { candles: [], hasMore: false, status: 'error' },
          }))
          return
        }
        setCache((prev) => ({
          ...prev,
          [granularity]: {
            candles: data.candles ?? [],
            hasMore: Boolean(data.hasMore),
            status: 'ready',
          },
        }))
      })
      .catch(() => {
        if (controller.signal.aborted) return
        setCache((prev) => ({
          ...prev,
          [granularity]: { candles: [], hasMore: false, status: 'error' },
        }))
      })
    return () => controller.abort()
  }, [candleContext, granularity])

  // Clear live tail and cancel any in-flight older-page fetch when switching granularity.
  useEffect(() => {
    liveTailRef.current = null
    setLiveTail(null)
    olderAbortRef.current?.abort()
    olderAbortRef.current = null
    fetchingOlderRef.current = false
  }, [granularity])

  /** Criterion for the holder being in the DOM (plot branch = series non-empty): late-arriving
   *  data / granularity empty-state round trips rebuild the chart via init effect deps */
  const hasData = series.length > 0

  // Reset the initial viewport on granularity switch
  useEffect(() => {
    setLimit(INITIAL_BARS)
  }, [granularity])

  const timeIndex = useMemo(
    () => new Map(series.map((candle, i) => [toTime(candle.t) as number, i])),
    [series],
  )
  timestampsRef.current = useMemo(
    () => series.map((candle) => toTime(candle.t) as number),
    [series],
  )
  const maValues = useMemo(
    () => MA_WINDOWS.map((window) => movingAverage(series.map((c) => c.c), window)),
    [series],
  )

  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    // lightweight-charts (~74KB gzip) is imported only when the effect runs, keeping it out of
    // the route's eager chunk so hydration/interaction is not blocked by it (doing dynamic at
    // the RSC import site without ssr:false cannot split it out: SSR renders the real content
    // and the boundary hydrates together with the root; an ssr:false wrapper would lose the SSR
    // shell and cause placeholder jumping).
    // Repeat imports hit the module cache; rebuilding the chart on locale change costs nothing extra
    let cancelled = false
    let teardownChart = () => {}
    import('lightweight-charts').then(
      ({ createChart, CandlestickSeries, ColorType, HistogramSeries, LineSeries }) => {
        if (cancelled || containerRef.current !== el) return
        const chart = createChart(el, {
          autoSize: true,
          // Time axis ticks follow the page locale (the library default follows the browser
          // locale, which can render zh-formatted date labels on the en page)
          localization: { locale: locale === 'zh' ? 'zh-CN' : 'en-US' },
          layout: {
            background: { type: ColorType.Solid, color: 'transparent' },
            textColor: cssVar('--color-text-secondary'),
            fontFamily: cssVar('--font-data'),
            attributionLogo: false,
          },
          grid: {
            vertLines: { color: cssVar('--grid-cyan-inner') },
            horzLines: { color: cssVar('--grid-cyan-inner') },
          },
          // top 0.10: leave headroom at the top for the hover readout row (the readout row sat
          // too close to the candles)
          rightPriceScale: { borderVisible: false, scaleMargins: { top: 0.1, bottom: 0.22 } },
          timeScale: { borderVisible: false, timeVisible: true, secondsVisible: false },
          crosshair: {
            vertLine: {
              color: withAlpha(cssVar('--or-cyan'), 0.35),
              labelBackgroundColor: cssVar('--color-surface-raised'),
            },
            horzLine: {
              color: withAlpha(cssVar('--or-cyan'), 0.35),
              labelBackgroundColor: cssVar('--color-surface-raised'),
            },
          },
        })
        const up = cssVar('--color-success')
        const down = cssVar('--color-danger')
        const candleSeries = chart.addSeries(CandlestickSeries, {
          upColor: up,
          downColor: down,
          wickUpColor: up,
          wickDownColor: down,
          borderVisible: false,
          priceFormat: { type: 'custom', formatter: fmtPrice, minMove: 0.000001 },
        })
        const volumeSeries = chart.addSeries(HistogramSeries, {
          priceScaleId: 'vol',
          priceFormat: { type: 'volume' },
          lastValueVisible: false,
          priceLineVisible: false,
        })
        chart.priceScale('vol').applyOptions({ scaleMargins: { top: 0.8, bottom: 0 } })
        const maSeries = MA_WINDOWS.map((_, i) =>
          chart.addSeries(LineSeries, {
            color: withAlpha(cssVar(MA_COLOR_VARS[i]), MA_ALPHAS[i]),
            lineWidth: 1,
            priceLineVisible: false,
            lastValueVisible: false,
            crosshairMarkerVisible: false,
          }),
        )
        chartRef.current = chart
        candleSeriesRef.current = candleSeries
        volumeSeriesRef.current = volumeSeries
        maRefs.current = maSeries
        setChartReady(true)
        teardownChart = () => {
          chart.remove()
          chartRef.current = null
          candleSeriesRef.current = null
          volumeSeriesRef.current = null
          maRefs.current = []
        }
      },
    ).catch((error) => {
      // Chunk invalidation / weak-network stream cut: leave no unhandled rejection; the chart
      // area stays in its empty state
      console.error('candle-chart: lightweight-charts failed to load', error)
    })
    return () => {
      cancelled = true
      teardownChart()
      setChartReady(false)
    }
  }, [locale, hasData])

  useEffect(() => {
    // Skip the whole run when the chart is not in place (async lib load / locale rebuild
    // window): consumption of flags like firstDataRef/restoreRangeRef does not go through ?.;
    // an idle run would prematurely consume "first-mount fitContent / viewport restore"
    const chart = chartRef.current
    const candleSeries = candleSeriesRef.current
    const volumeSeries = volumeSeriesRef.current
    const maSeries = maRefs.current
    if (!chart || !candleSeries || !volumeSeries) return
    candleSeries.applyOptions({
      priceFormat: { type: 'custom', formatter: fmtPrice, minMove: computeMinMove(series) },
    })
    candleSeries.setData(
      series.map<CandlestickData<UTCTimestamp>>((candle) => ({
        time: toTime(candle.t),
        open: candle.o,
        high: candle.h,
        low: candle.l,
        close: candle.c,
      })),
    )
    const upColor = withAlpha(cssVar('--color-success'), 0.35)
    const downColor = withAlpha(cssVar('--color-danger'), 0.35)
    volumeSeries.setData(
      series.map<HistogramData<UTCTimestamp>>((candle) => ({
        time: toTime(candle.t),
        value: candle.v,
        color: candle.c >= candle.o ? upColor : downColor,
      })),
    )
    const toLine = (values: Array<number | null>) =>
      values
        .map<LineData<UTCTimestamp> | null>((value, i) =>
          value == null ? null : { time: toTime(series[i].t), value },
        )
        .filter((point): point is LineData<UTCTimestamp> => point != null)
    maValues.forEach((values, i) => maSeries[i]?.setData(toLine(values)))
    setHoverIdx(null)
    // Incremental prepend: restore the original viewport (shifted right by added bars);
    // granularity switch / first mount: fitContent
    if (restoreRangeRef.current) {
      chart.timeScale().setVisibleLogicalRange(restoreRangeRef.current)
      restoreRangeRef.current = null
    } else if (prevGranularityRef.current !== granularity || firstDataRef.current) {
      prevGranularityRef.current = granularity
      firstDataRef.current = false
      chart.timeScale().fitContent()
    }
  }, [series, maValues, granularity, chartReady])

  // Attach protection-window shaded vertical band when a verse has entered the 24h unlock window.
  useEffect(() => {
    const candleSeries = candleSeriesRef.current
    const protectionWindow = candleContext?.protectionWindow
    if (!candleSeries || !protectionWindow || !chartReady) return
    const primitive = new ProtectionWindowPrimitive(
      protectionWindow,
      copy.protectionPaused,
      () => timestampsRef.current,
    )
    candleSeries.attachPrimitive(primitive)
    return () => {
      candleSeries.detachPrimitive(primitive)
    }
  }, [candleContext?.protectionWindow, copy.protectionPaused, chartReady])

  const loadOlderFromServer = useCallback(
    (range: LogicalRange) => {
      if (!candleContext || fetchingOlderRef.current) return
      const activeEntry = cacheRef.current[granularity]
      if (!activeEntry || activeEntry.status !== 'ready' || activeEntry.candles.length === 0) return
      const oldestTs = Math.floor(Date.parse(activeEntry.candles[0].t) / 1000)
      if (!Number.isFinite(oldestTs) || oldestTs <= 0) return
      const requestGranularity = granularity
      const controller = new AbortController()
      olderAbortRef.current?.abort()
      olderAbortRef.current = controller
      fetchingOlderRef.current = true
      const url = buildCandlesUrl(candleContext, requestGranularity, LOAD_CHUNK, oldestTs)
      fetch(url, { signal: controller.signal })
        .then((res) => (res.ok ? res.json() : null))
        .then((data: { candles?: Candle[]; hasMore?: boolean } | null) => {
          if (controller.signal.aborted || activeGranularityRef.current !== requestGranularity) {
            return
          }
          if (!data || !Array.isArray(data.candles)) return
          const incoming = data.candles
          setCache((prev) => {
            const current = prev[requestGranularity]?.candles ?? []
            const merged = mergeCandlesAsc(incoming, current)
            const added = merged.length - current.length
            if (added > 0 && activeGranularityRef.current === requestGranularity) {
              restoreRangeRef.current = {
                from: range.from + added,
                to: range.to + added,
              }
            }
            return {
              ...prev,
              [requestGranularity]: {
                candles: merged,
                hasMore: Boolean(data.hasMore),
                status: 'ready',
              },
            }
          })
        })
        .catch(() => {})
        .finally(() => {
          if (olderAbortRef.current === controller) {
            olderAbortRef.current = null
            fetchingOlderRef.current = false
          }
        })
    },
    [candleContext, granularity],
  )

  // Infinite left-scroll: feed another batch when the viewport is within EDGE_BARS bars of the
  // left edge, until all bars (server or local) are loaded
  useEffect(() => {
    const chart = chartRef.current
    if (!chart || series.length === 0) return
    const canLoadMore = candleContext ? serverHasMore : series.length < totalBars
    if (!canLoadMore) return
    const timeScale = chart.timeScale()
    const handler = (range: LogicalRange | null) => {
      if (!range || range.from > EDGE_BARS) return
      if (candleContext) {
        loadOlderFromServer(range)
        return
      }
      const added = Math.min(LOAD_CHUNK, totalBars - series.length)
      restoreRangeRef.current = { from: range.from + added, to: range.to + added }
      setLimit((prev) => prev + LOAD_CHUNK)
    }
    timeScale.subscribeVisibleLogicalRangeChange(handler)
    return () => timeScale.unsubscribeVisibleLogicalRangeChange(handler)
  }, [candleContext, serverHasMore, loadOlderFromServer, series, totalBars, chartReady])

  // 10s incremental live spot tick via `series.update()` (never triggers full setData or wipes hover).
  useEffect(() => {
    if (!candleContext?.livePool || !chartReady) return
    if (cacheRef.current[granularity]?.status !== 'ready') return
    if (series.length === 0) return
    if (
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    ) {
      return
    }
    const client = getBrowserReadClient(candleContext.chainId)
    const resolved = getClientChainConfig(candleContext.chainId)
    if (!client || resolved.status !== 'ok' || resolved.config.contracts.status !== 'deployed') {
      return
    }
    const contracts = resolved.config.contracts.addresses
    const router = contracts.MemeverseSwapRouter as Hex | undefined
    const hook = contracts.MemeverseUniswapHook as Hex | undefined
    if (!router || !hook) return
    const { memecoin, uAsset, memecoinDecimals, uAssetDecimals } = candleContext.livePool
    const key = hookPoolKey(memecoin as Hex, uAsset as Hex, hook)
    const reader: ContractReader = {
      read: (params) => client.readContract(params) as Promise<unknown>,
    }
    const stepSec = GRANULARITY_STEP_SEC[granularity]
    const pw = candleContext.protectionWindow
    return startLivePolling({
      intervalMs: LIVE_POLL_MS,
      initialDelayMs: LIVE_POLL_MS,
      task: async () => {
        const nowSec = Math.floor(Date.now() / 1000)
        if (pw && nowSec >= pw.start && nowSec < pw.end) return
        const spot = await readSwapSpotOutPerIn(
          reader,
          router,
          hook,
          key,
          memecoin as Hex,
          memecoinDecimals,
          uAssetDecimals,
        )
        if (spot == null || !Number.isFinite(spot) || spot <= 0) return
        if (activeGranularityRef.current !== granularity) return
        const bucketSec = Math.floor(nowSec / stepSec) * stepSec
        const bucketIso = new Date(bucketSec * 1000).toISOString()
        const currentBars = cacheRef.current[granularity]?.candles ?? []
        const prevLast =
          liveTailRef.current && liveTailRef.current.granularity === granularity
            ? liveTailRef.current.candle
            : currentBars[currentBars.length - 1]
        if (!prevLast) return
        const prevTs = Math.floor(Date.parse(prevLast.t) / 1000)
        if (bucketSec < prevTs) return
        const updated: Candle =
          bucketSec === prevTs
            ? {
                t: prevLast.t,
                o: prevLast.o,
                h: Math.max(prevLast.h, spot),
                l: Math.min(prevLast.l, spot),
                c: spot,
                v: prevLast.v,
              }
            : {
                t: bucketIso,
                o: prevLast.c,
                h: Math.max(prevLast.c, spot),
                l: Math.min(prevLast.c, spot),
                c: spot,
                v: 0,
              }
        liveTailRef.current = { granularity, candle: updated }
        const barTime = toTime(updated.t)
        candleSeriesRef.current?.update({
          time: barTime,
          open: updated.o,
          high: updated.h,
          low: updated.l,
          close: updated.c,
        })
        const upColor = withAlpha(cssVar('--color-success'), 0.35)
        const downColor = withAlpha(cssVar('--color-danger'), 0.35)
        volumeSeriesRef.current?.update({
          time: barTime,
          value: updated.v,
          color: updated.c >= updated.o ? upColor : downColor,
        })
        setLiveTail({ granularity, candle: updated })
      },
    })
  }, [candleContext, chartReady, granularity, series.length])

  // 30s authoritative tail sync from server so newly closed buckets & real volumes merge cleanly.
  useEffect(() => {
    if (!candleContext || !chartReady) return
    if (
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    ) {
      return
    }
    const requestGranularity = granularity
    return startLivePolling({
      intervalMs: SERVER_SYNC_MS,
      initialDelayMs: SERVER_SYNC_MS,
      task: async () => {
        if (activeGranularityRef.current !== requestGranularity) return
        if (cacheRef.current[requestGranularity]?.status !== 'ready') return
        const url = buildCandlesUrl(candleContext, requestGranularity, TAIL_SYNC_LIMIT)
        const res = await fetch(url).catch(() => null)
        if (!res || !res.ok || activeGranularityRef.current !== requestGranularity) return
        const data = (await res.json().catch(() => null)) as { candles?: Candle[] } | null
        if (!data || !Array.isArray(data.candles) || data.candles.length === 0) return
        setCache((prev) => {
          const existing = prev[requestGranularity]
          if (!existing || existing.status !== 'ready') return prev
          return {
            ...prev,
            [requestGranularity]: {
              ...existing,
              candles: mergeCandlesAsc(existing.candles, data.candles!),
            },
          }
        })
      },
    })
  }, [candleContext, chartReady, granularity])

  useEffect(() => {
    const chart = chartRef.current
    if (!chart) return
    const handler = (param: Parameters<Parameters<IChartApi['subscribeCrosshairMove']>[0]>[0]) => {
      if (param.time == null) {
        setHoverIdx(null)
        return
      }
      setHoverIdx(timeIndex.get(param.time as number) ?? null)
    }
    chart.subscribeCrosshairMove(handler)
    return () => chart.unsubscribeCrosshairMove(handler)
  }, [timeIndex, chartReady])

  const tailFallback =
    liveTail && liveTail.granularity === granularity
      ? liveTail.candle
      : (series[series.length - 1] ?? null)
  const active = hoverIdx != null ? (series[hoverIdx] ?? tailFallback) : tailFallback
  const activeMas = active
    ? maValues.map((values) => values[hoverIdx ?? series.length - 1] ?? null)
    : []
  const trend = active ? (active.c >= active.o ? 'up' : 'down') : 'up'
  const change = active ? ((active.c - active.o) / active.o) * 100 : 0

  return (
    <div className="candle-chart">
      <div className="candle-chart__bar">
        {header}
        <ToggleGroup
          className="candle-chart__granularity"
          value={[granularity]}
          onValueChange={(value) => {
            if (value[0]) setGranularity(value[0] as Granularity)
          }}
          aria-label={copy.granularity}
        >
          {GRANULARITIES.map((item) => (
            <ToggleGroupItem key={item} value={item}>
              {item}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>
      {series.length > 0 && active ? (
        <div className="candle-chart__plot" aria-busy={isLoadingGranularity || undefined}>
          <div className="candle-chart__legend" data-numeric>
            <span>
              {copy.ohlc.open} <i><PriceValue price={active.o} /></i>
            </span>
            <span>
              {copy.ohlc.high} <i><PriceValue price={active.h} /></i>
            </span>
            <span>
              {copy.ohlc.low} <i><PriceValue price={active.l} /></i>
            </span>
            <span>
              {copy.ohlc.close} <i data-trend={trend}><PriceValue price={active.c} /></i>
            </span>
            <i data-trend={trend}>
              {change >= 0 ? '+' : ''}
              {formatPercent(change, locale)}%
            </i>
            <span>
              {copy.vol} <i>{formatAmount(active.v, locale, true)}</i>
            </span>
            {MA_WINDOWS.map((window, i) =>
              activeMas[i] != null ? (
                <span key={window} className={`candle-chart__ma candle-chart__ma--${i}`}>
                  MA{window} <i><PriceValue price={activeMas[i]} /></i>
                </span>
              ) : null,
            )}
          </div>
          <div
            className="candle-chart__holder"
            ref={containerRef}
            role="img"
            aria-label={`${pairLabel} ${copy.chartAlt}`}
          />
        </div>
      ) : (
        <div className="candle-chart__empty">{copy.syncing}</div>
      )}
    </div>
  )
}
