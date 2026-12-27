"use client";

// FX TRADE VANTAGE-SMOOTH V5.1: low-latency canvas interaction + stable RENKO anchors.

import React from "react";
import {
  type IChartApi,
  type ISeriesApi,
  type CandlestickData,
  type UTCTimestamp,
} from "lightweight-charts";

export type DrawTool =
  | "SELECT"
  | "HLINE"
  | "VLINE"
  | "TREND"
  | "RAY"
  | "HORIZONTAL_RAY"
  | "RECT"
  | "FIBO"
  | "BRUSH"
  | "PATH"
  | "LONG"
  | "SHORT"
  | "TEXT";

type Point = { t: UTCTimestamp; p: number; logical?: number };

function formatChartDateTime(time: UTCTimestamp) {
  try {
    return new Intl.DateTimeFormat(undefined, {
      day: "2-digit",
      month: "2-digit",
      year: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(new Date(Number(time) * 1000));
  } catch {
    return "";
  }
}

type FiboLevel = {
  description?: string;
  id: string;
  value: number;
  enabled: boolean;
  color: string;
};

// Use a new preset key so the older custom settings remain untouched.
const FIBO_LEVELS_STORAGE_KEY = "fibo_levels_retracement_pro_v1";
const FIBO_DEFAULT_COLOR = "#cbd5e1"; // Light neutral lines for the dark FX TRADE chart.
const DEFAULT_FIBO_LEVELS: FiboLevel[] = [
  { id: "0", value: 0, enabled: true, color: FIBO_DEFAULT_COLOR },
  { id: "382", value: 0.382, enabled: true, color: FIBO_DEFAULT_COLOR, description: "entry ZONE" },
  { id: "618", value: 0.618, enabled: true, color: FIBO_DEFAULT_COLOR, description: "BIGGER ZONE" },
  { id: "750", value: 0.75, enabled: true, color: FIBO_DEFAULT_COLOR, description: "closed zone" },
  { id: "860", value: 0.86, enabled: true, color: FIBO_DEFAULT_COLOR },
  { id: "1000", value: 1, enabled: true, color: FIBO_DEFAULT_COLOR },
  { id: "1272", value: 1.272, enabled: true, color: FIBO_DEFAULT_COLOR },
  { id: "1618", value: 1.618, enabled: true, color: FIBO_DEFAULT_COLOR },
];
// Retracement: first anchor = 100%, second = 0%, extensions beyond the first.
function fiboLevelPrice(a: Point, b: Point, level: number) {
  return b.p + (a.p - b.p) * level;
}
function formatFiboLevel(value: number) {
  return (value * 100).toLocaleString("en-US", {
    useGrouping: false, minimumFractionDigits: 1, maximumFractionDigits: 6,
  });
}
function parseFiboValue(value: string): number | null {
  const normalized = value.trim().replace(",", ".");
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(normalized)) return null;
  const n = Number(normalized);
  return Number.isFinite(n) ? n : null;
}

type BaseObj = {
  id: string;
  type: DrawTool;
  color: string;
  visible: boolean;
  createdAt: number;
};

type HLineObj = BaseObj & { type: "HLINE"; price: number };
type VLineObj = BaseObj & { type: "VLINE"; t: UTCTimestamp };

type TwoPointObj = BaseObj & {
  type: "TREND" | "RAY" | "HORIZONTAL_RAY" | "RECT" | "FIBO";
  a: Point;
  b: Point;
};

type PositionObj = BaseObj & { type: "LONG" | "SHORT"; a: Point; b: Point; sl: number };

type PathObj = BaseObj & {
  type: "PATH" | "BRUSH";
  points: Point[];
};

type TextObj = BaseObj & { type: "TEXT"; anchor: Point; text: string; fontSize: number };
type TextEditorDraft = { id: string | null; anchor: Point; text: string; color: string; fontSize: number };
type AnyObj = HLineObj | VLineObj | TwoPointObj | PathObj | PositionObj | TextObj;

const TEXT_MAX_LENGTH = 240;
const TEXT_SIZES = [12, 14, 16, 18, 20, 24] as const;
const TEXT_COLORS = ["#e0f2fe", "#38bdf8", "#34d399", "#f87171", "#fbbf24", "#c4b5fd"] as const;
function noteFontSize(size: number) {
  return Number.isFinite(size) ? Math.min(24, Math.max(12, Math.round(size))) : 14;
}
function noteLines(text: string) {
  return text.slice(0, TEXT_MAX_LENGTH).replace(/\r\n?/g, "\n").split("\n").slice(0, 5);
}

export type TradeLevelsCanvas = {
  side?: "BUY" | "SELL";
  entry: number;
  sl: number;
  tps?: number[];
  tp?: number;
  zones?: Array<{ label: "ENTRY" | "SL" | "TP1" | "TP2" | "TP3"; from: number; to: number }>;
};

export type TradeZoneCanvasSpec = {
  anchorTime: UTCTimestamp;
  levels: TradeLevelsCanvas;
  widthPx?: number;
  gapPx?: number;
  precision?: number;
} | null;

function getStorageKey(symbol: string) {
  // Drawings are shared by instrument, not by timeframe.
  // A EURUSD line drawn on M1 is therefore visible on M5/M15/M30/H1/H4/D1.
  return `drawings_${symbol}_ALL_TF`;
}

const SHARED_DRAWING_TIMEFRAMES = ["M1", "M5", "M15", "M30", "H1", "H4", "D1", "default"] as const;

const TWO_POINT_TOOLS: DrawTool[] = [
  "TREND",
  "RAY",
  "HORIZONTAL_RAY",
  "RECT",
  "FIBO",
  "LONG",
  "SHORT",
];

export default function DrawingsLayer({
  wrapRef,
  chartRef,
  candleSeriesRef,
  getCandles,
  getDisplayCandles,
  activeDrawTool,
  onDrawToolChange,
  symbol,
  timeframe,
  tradeZoneSpec,
  onManualPanStart,
}: {
  wrapRef: React.RefObject<HTMLDivElement | null>;
  chartRef: React.RefObject<IChartApi | null>;
  candleSeriesRef: React.RefObject<ISeriesApi<"Candlestick"> | null>;
  getCandles: () => CandlestickData[];
  getDisplayCandles?: () => CandlestickData[];
  activeDrawTool: DrawTool;
  onDrawToolChange?: (t: DrawTool) => void;
  symbol: string;
  timeframe: string;
  tradeZoneSpec?: TradeZoneCanvasSpec;
  onManualPanStart?: () => void;
}) {
  const canvasRef = React.useRef<HTMLCanvasElement | null>(null);
  // V5.7 DIRECT DRAG: dedicated compositor canvas for the actively moved object.
  const dragOverlayCanvasRef = React.useRef<HTMLCanvasElement | null>(null);

const [objs, setObjs] = React.useState<AnyObj[]>([]);
  // VANTAGE-SMOOTH: the canvas renders from refs during pointer movement.
  // React state is committed only when an interaction finishes, avoiding a full
  // component render on every mouse pixel.
  const objsRef = React.useRef<AnyObj[]>([]);
  const dragDirtyRef = React.useRef(false);
  React.useEffect(() => { objsRef.current = objs; }, [objs]);
  const storageReadyRef = React.useRef(false);

  // PERFORMANCE: cache candles used by coordinate conversion / hit-testing.
  // getCandles() can otherwise be called many times inside one mouse frame.
  const candlesCacheRef = React.useRef<CandlestickData[]>([]);
  React.useEffect(() => {
    candlesCacheRef.current = getCandles();
  });

  const [draft, setDraft] = React.useState<Point | null>(null);
  const [preview, setPreview] = React.useState<Point | null>(null);
  const previewRef = React.useRef<Point | null>(null);
  React.useEffect(() => { previewRef.current = preview; }, [preview]);
  const [selectedId, setSelectedId] = React.useState<string | null>(null);
  const [fiboEditorId, setFiboEditorId] = React.useState<string | null>(null);
  const [textEditor, setTextEditor] = React.useState<TextEditorDraft | null>(null);
  const [textError, setTextError] = React.useState("");
  const [fiboInputValues, setFiboInputValues] = React.useState<Record<string, string>>({});
  // First anchor can be completed by a second click or a drag-and-release.
  const fiboStartRef = React.useRef<{ point: Point; x: number; y: number } | null>(null);
  const [hoverId, setHoverId] = React.useState<string | null>(null);
  const hoverIdRef = React.useRef<string | null>(null);
  const setHoverIdFast = React.useCallback((next: string | null) => {
    if (hoverIdRef.current === next) return;
    hoverIdRef.current = next;
    setHoverId(next);
  }, []);
const [fiboLevels, setFiboLevels] =

  React.useState<FiboLevel[]>(() => {
  try {
    const saved = localStorage.getItem(FIBO_LEVELS_STORAGE_KEY);

    const parsed: unknown = saved ? JSON.parse(saved) : null;
    return Array.isArray(parsed) && parsed.every((level) =>
      level && typeof level.id === "string" && Number.isFinite(level.value) &&
      typeof level.enabled === "boolean" && typeof level.color === "string")
      ? parsed as FiboLevel[]
      : DEFAULT_FIBO_LEVELS;
  } catch {
    return DEFAULT_FIBO_LEVELS;
  }
});
React.useEffect(() => {
  storageReadyRef.current = false;
  try {
    const key = getStorageKey(symbol);
    const raw = localStorage.getItem(key);

    if (raw) {
      { const parsed = JSON.parse(raw) as AnyObj[]; objsRef.current = parsed; setObjs(parsed); }
    } else {
      // One-time migration: merge drawings previously saved separately on each TF.
      const merged: AnyObj[] = [];
      const seen = new Set<string>();
      for (const tfKey of SHARED_DRAWING_TIMEFRAMES) {
        const legacy = localStorage.getItem(`drawings_${symbol}_${tfKey}`);
        if (!legacy) continue;
        try {
          const parsed = JSON.parse(legacy) as AnyObj[];
          for (const obj of parsed) {
            if (!obj?.id || seen.has(obj.id)) continue;
            seen.add(obj.id);
            merged.push(obj);
          }
        } catch {}
      }
      setObjs(merged);
      if (merged.length) localStorage.setItem(key, JSON.stringify(merged));
    }
  } catch {
    setObjs([]);
  } finally {
    requestAnimationFrame(() => { storageReadyRef.current = true; });
  }
}, [symbol]);
  React.useEffect(() => {
  try { localStorage.setItem(FIBO_LEVELS_STORAGE_KEY, JSON.stringify(fiboLevels)); } catch {}
}, [fiboLevels]);
  const dragRef = React.useRef<{
    id: string | null;
    last: Point | null;
    mode: "move" | "a" | "b" | "sl";
    startClientX: number;
    startClientY: number;
    startObj: AnyObj | null;
  }>({
    id: null,
    last: null,
    mode: "move",
    startClientX: 0,
    startClientY: 0,
    startObj: null,
  });

  const drawingPathRef = React.useRef<Point[]>([]);
  // V5.2 BRUSH: screen-space sampling keeps freehand strokes light and smooth.
  const lastBrushScreenRef = React.useRef<{ x: number; y: number } | null>(null);
  // V5.3: lightweight screen-space preview while moving an existing drawing.
  const fastDragPreviewRef = React.useRef<{ id: string; dx: number; dy: number } | null>(null);
  // V5.4: cache the static overlay once at drag start. During BOX/BRUSH/PATH move
  // we only blit this bitmap + draw the moving object, avoiding a full redraw of
  // every drawing/trade-zone on each animation frame.
  const fastDragStaticCanvasRef = React.useRef<HTMLCanvasElement | null>(null);
  // V5.5: selected drawing is rasterized once on pointerdown and then moved as a bitmap.
  // No logical/price coordinate conversion is performed while the pointer is moving.
  const fastDragMovingCanvasRef = React.useRef<HTMLCanvasElement | null>(null);
  const isMouseDownRef = React.useRef(false);

  // SELECT mode:
  // - drag on drawing => move/edit drawing
  // - drag on empty chart => pan chart horizontally AND vertically
  // V5.9: Vertical pan needs a canvas redraw; horizontal pan is covered by the
  // Lightweight Charts visible-range subscription.
  const panVerticalDirtyRef = React.useRef(false);
  // V6.0: cache canvas geometry for a full pan gesture; avoid layout reads every frame.
  const panCanvasRectRef = React.useRef<{ left: number; top: number; width: number; height: number } | null>(null);
  const chartPanRef = React.useRef<{
    active: boolean;
    lastClientX: number;
    lastClientY: number;
    priceMin: number | null;
    priceMax: number | null;
    startClientX?: number;
    startScrollPosition?: number;
    startBarSpacing?: number;
    startPriceMin?: number;
    startPriceMax?: number;
    startClientY?: number;
  }>({
    active: false,
    lastClientX: 0,
    lastClientY: 0,
    priceMin: null,
    priceMax: null,
  });

  React.useEffect(() => {
    if (!storageReadyRef.current) return;
    const timer = window.setTimeout(() => {
      try {
        const key = getStorageKey(symbol);
        localStorage.setItem(key, JSON.stringify(objs));
      } catch {}
    }, 250);
    return () => window.clearTimeout(timer);
  }, [objs, symbol]);

  const resize = React.useCallback(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap) return;

    const dpr = window.devicePixelRatio || 1;

    canvas.width = wrap.clientWidth * dpr;
    canvas.height = wrap.clientHeight * dpr;

    canvas.style.width = `${wrap.clientWidth}px`;
    canvas.style.height = `${wrap.clientHeight}px`;
    // Keep the overlay on its own compositor layer during drawing/dragging.
    canvas.style.willChange = "transform";
    canvas.style.transform = "translateZ(0)";

    const ctx = canvas.getContext("2d");
    ctx?.setTransform(dpr, 0, 0, dpr, 0, 0);

    const dragCanvas = dragOverlayCanvasRef.current;
    if (dragCanvas) {
      dragCanvas.width = wrap.clientWidth * dpr;
      dragCanvas.height = wrap.clientHeight * dpr;
      dragCanvas.style.width = `${wrap.clientWidth}px`;
      dragCanvas.style.height = `${wrap.clientHeight}px`;
      dragCanvas.style.willChange = "transform";
      dragCanvas.style.transform = "translate3d(0px,0px,0)";
      dragCanvas.getContext("2d")?.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
  }, [wrapRef]);

  // Stable X -> logical conversion for the whole chart pane, including empty
  // future-space to the right of the newest tick. lightweight-charts can return
  // null there in some pan/zoom states, so fall back to the visible logical range.
  const xToLogicalFuture = React.useCallback((x: number): number | null => {
    const chart = chartRef.current;
    const canvas = canvasRef.current;
    if (!chart || !canvas) return null;

    const ts = chart.timeScale();
    const direct = ts.coordinateToLogical(x);
    if (direct != null && Number.isFinite(Number(direct))) return Number(direct);

    const range = ts.getVisibleLogicalRange();
    if (!range) return null;

    // Prefer the actual time-scale width (plot pane without the price axis).
    // Fall back to the overlay width only if the API does not expose width().
    const apiWidth = Number((ts as any).width?.());
    const paneWidth = Number.isFinite(apiWidth) && apiWidth > 0
      ? apiWidth
      : Math.max(1, canvas.clientWidth);
    const clampedX = Math.max(0, Math.min(x, paneWidth));
    const ratio = clampedX / paneWidth;
    return Number(range.from) + (Number(range.to) - Number(range.from)) * ratio;
  }, [chartRef]);

  const candleStepSeconds = React.useCallback(() => {
    const candles = getDisplayCandles?.() ?? candlesCacheRef.current;
    if (candles.length < 2) return 60;
    const diffs: number[] = [];
    const start = Math.max(1, candles.length - 60);
    for (let i = start; i < candles.length; i++) {
      const diff = Number(candles[i].time) - Number(candles[i - 1].time);
      if (diff > 0 && Number.isFinite(diff)) diffs.push(diff);
    }
    diffs.sort((a, b) => a - b);
    return diffs.length ? diffs[Math.floor(diffs.length / 2)] : 60;
  }, [getDisplayCandles]);

  const pointToData = React.useCallback(
    (x: number, y: number): Point | null => {
      const series = candleSeriesRef.current;
      const candles = getDisplayCandles?.() ?? candlesCacheRef.current;
      if (!series || !candles.length) return null;

      const logicalNum = xToLogicalFuture(x);
      const price = series.coordinateToPrice(y);
      if (logicalNum == null || price == null || !Number.isFinite(Number(price))) return null;

      // Use the chart's actual X coordinates, not array indexes: other series
      // can contribute timestamps to the shared logical scale.
      const ts = chartRef.current?.timeScale();
      if (!ts) return null;
      const at = (i: number) => ts.timeToCoordinate(candles[i].time);
      const last = candles.length - 1;
      const firstX = at(0), lastX = at(last);
      if (firstX == null || lastX == null) return null;
      const spacing = Math.max(0.001, ts.options().barSpacing);
      let time: number;
      if (x < firstX) time = Number(candles[0].time) + (x - firstX) / spacing * candleStepSeconds();
      else if (x > lastX) time = Number(candles[last].time) + (x - lastX) / spacing * candleStepSeconds();
      else {
        let lo = 0, hi = last;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          const mx = at(mid);
          if (mx == null) return null;
          if (mx < x) lo = mid + 1; else hi = mid;
        }
        const i0 = Math.max(0, lo - 1), i1 = lo;
        const x0 = at(i0), x1 = at(i1);
        if (x0 == null || x1 == null) return null;
        const t0 = Number(candles[i0].time), t1 = Number(candles[i1].time);
        time = x1 === x0 ? t1 : t0 + (x - x0) / (x1 - x0) * (t1 - t0);
      }
      return { t: time as UTCTimestamp, p: Number(price), logical: logicalNum };
    },
    [chartRef, candleSeriesRef, xToLogicalFuture, candleStepSeconds, getDisplayCandles]
  );

  const screenToData = React.useCallback(
    (x: number, y: number): Point | null => {
      return pointToData(x, y);
    },
    [pointToData]
  );

  // Convert an absolute market time to X even when the current timeframe
  // does not contain that exact candle. Example: a point created at 10:17 on
  // M1 must still exist between the 10:15 and 10:20 candles on M5.
  const marketTimeToX = React.useCallback(
    (time: UTCTimestamp): number | null => {
      const chart = chartRef.current;
      const canvas = canvasRef.current;
      if (!chart || !canvas) return null;

      const ts = chart.timeScale();
      const exact = ts.timeToCoordinate(time as any);
      if (exact != null && Number.isFinite(Number(exact))) return Number(exact);

      const candles = getDisplayCandles?.() ?? candlesCacheRef.current;
      if (!candles.length) return null;
      const target = Number(time);
      const lastIndex = candles.length - 1;
      const firstTime = Number(candles[0].time);
      const lastTime = Number(candles[lastIndex].time);
      const at = (i: number) => ts.timeToCoordinate(candles[i].time);
      const firstX = at(0), lastX = at(lastIndex);
      if (firstX == null || lastX == null) return null;
      const spacing = Math.max(0.001, ts.options().barSpacing);
      if (target > lastTime) return lastX + (target - lastTime) / candleStepSeconds() * spacing;
      if (target < firstTime) return firstX + (target - firstTime) / candleStepSeconds() * spacing;
      let lo = 0, hi = lastIndex;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (Number(candles[mid].time) < target) lo = mid + 1; else hi = mid;
      }
      const i0 = Math.max(0, lo - 1), i1 = lo;
      const x0 = at(i0), x1 = at(i1);
      if (x0 == null || x1 == null) return null;
      const t0 = Number(candles[i0].time), t1 = Number(candles[i1].time);
      return t0 === t1 ? x1 : x0 + (target - t0) / (t1 - t0) * (x1 - x0);
    },
    [chartRef, candleStepSeconds, getDisplayCandles]
  );

  const dataToPoint = React.useCallback(
    (p: Point | null) => {
      const series = candleSeriesRef.current;
      if (!series || !p) return null;

      const chart = chartRef.current;
      const logicalX = Number(p.logical);
      let x: number | null = null;

      // Logical bar indices change whenever the timeframe changes.
      // A saved drawing must therefore be projected from absolute market time.
      // Keep logical anchors only as a fallback for legacy drawings without time.
      if (!Number.isFinite(Number(p.t)) && chart && Number.isFinite(logicalX)) {
        const direct = chart.timeScale().logicalToCoordinate(logicalX as any);
        if (direct != null && Number.isFinite(Number(direct))) x = Number(direct);
      }
      // Backward compatibility for drawings saved before logical anchors existed.
      if (x == null) x = marketTimeToX(p.t);
      const y = series.priceToCoordinate(p.p);

      if (x == null || y == null) return null;

      return {
        x: Number(x),
        y: Number(y),
      };
    },
    [candleSeriesRef, marketTimeToX]
  );

  const getTextLayout = React.useCallback((ctx: CanvasRenderingContext2D, o: TextObj) => {
    const anchor = dataToPoint(o.anchor);
    if (!anchor || !Number.isFinite(anchor.x) || !Number.isFinite(anchor.y) || typeof o.text !== "string") return null;
    const size = noteFontSize(o.fontSize);
    const lines = noteLines(o.text);
    const font = `600 ${size}px Arial, sans-serif`;
    const lineHeight = Math.ceil(size * 1.3);
    ctx.save();
    ctx.font = font;
    const width = Math.max(8, ...lines.map(line => ctx.measureText(line).width));
    ctx.restore();
    return { x: anchor.x + 4, y: anchor.y - size / 2, width, height: lineHeight * lines.length, lines, font, lineHeight };
  }, [dataToPoint]);

  function distance(
    a: { x: number; y: number },
    b: { x: number; y: number }
  ) {
    return Math.hypot(a.x - b.x, a.y - b.y);
  }

  function distToSegment(
    p: { x: number; y: number },
    a: { x: number; y: number },
    b: { x: number; y: number }
  ) {
    const dx = b.x - a.x;
    const dy = b.y - a.y;

    if (dx === 0 && dy === 0) return distance(p, a);

    const t = Math.max(
      0,
      Math.min(
        1,
        ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy)
      )
    );

    return distance(p, {
      x: a.x + t * dx,
      y: a.y + t * dy,
    });
  }

  function findHitHandle(x: number, y: number) {
    const mouse = { x, y };

    const hitObjs = objsRef.current;
    for (let i = hitObjs.length - 1; i >= 0; i--) {
      const o = hitObjs[i];

      if (
        o.type === "TREND" ||
        o.type === "RAY" ||
        o.type === "HORIZONTAL_RAY" ||
        o.type === "RECT" ||
        o.type === "FIBO" ||
        o.type === "LONG" ||
        o.type === "SHORT"
      ) {
        const a = dataToPoint(o.a);
        const b = dataToPoint(o.b);

        if (!a || !b) continue;

        if ((o.type === "LONG" || o.type === "SHORT")) {
          const sy = candleSeriesRef.current?.priceToCoordinate(o.sl);
          if (sy != null && Math.abs(y-Number(sy)) < 9 && x >= Math.min(a.x,b.x)-10 && x <= Math.max(a.x,b.x)+10) {
            return { id:o.id, mode:"sl" as const };
          }
        }

        if (distance(mouse, a) < 10) {
          return { id: o.id, mode: "a" as const };
        }

        if (distance(mouse, b) < 10) {
          return { id: o.id, mode: "b" as const };
        }
      }
    }

    return null;
  }

  function findHitObject(x: number, y: number) {
    const mouse = { x, y };

    const hitObjs = objsRef.current;
    for (let i = hitObjs.length - 1; i >= 0; i--) {
      const o = hitObjs[i];

      if (o.type === "TEXT") {
        const ctx = canvasRef.current?.getContext("2d");
        const box = o.visible && ctx ? getTextLayout(ctx, o) : null;
        if (box && x >= box.x - 6 && x <= box.x + box.width + 6 &&
          y >= box.y - 6 && y <= box.y + box.height + 6) return o.id;
        continue;
      }

      if (o.type === "HLINE") {
        const yy = candleSeriesRef.current?.priceToCoordinate(o.price);
        if (yy != null && Math.abs(y - Number(yy)) < 8) return o.id;
      }

      if (o.type === "VLINE") {
        const xx = marketTimeToX(o.t);
        if (xx != null && Math.abs(x - Number(xx)) < 8) return o.id;
      }

      if (
        o.type === "TREND" ||
        o.type === "RAY" ||
        o.type === "HORIZONTAL_RAY" ||
        o.type === "RECT" ||
        o.type === "FIBO" ||
        o.type === "LONG" ||
        o.type === "SHORT"
      ) {
        const a = dataToPoint(o.a);
        const b = dataToPoint(o.b);

        if (!a || !b) continue;

        if (o.type === "RECT") {
          const left = Math.min(a.x, b.x);
          const right = Math.max(a.x, b.x);
          const top = Math.min(a.y, b.y);
          const bottom = Math.max(a.y, b.y);

          if (
            x >= left - 6 &&
            x <= right + 6 &&
            y >= top - 6 &&
            y <= bottom + 6
          ) {
            return o.id;
          }
        } else if (o.type === "RAY") {
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const len = Math.max(1, Math.hypot(dx, dy));
          const rayEnd = {
            x: a.x + (dx / len) * 5000,
            y: a.y + (dy / len) * 5000,
          };
          if (distToSegment(mouse, a, rayEnd) < 10) return o.id;
        } else if (o.type === "HORIZONTAL_RAY") {
          const rayEnd = { x: (canvasRef.current?.clientWidth ?? 0) + 2000, y: a.y };
          if (distToSegment(mouse, a, rayEnd) < 10) return o.id;
        } else if (o.type === "FIBO") {
          const x1 = Math.min(a.x, b.x);
          const x2 = Math.max(a.x, b.x);
          const insideX = x >= x1 - 10 && x <= x2 + 10;
          if (insideX) {
            for (const level of fiboLevels.filter((level) => level.enabled)) {
              const yy = candleSeriesRef.current?.priceToCoordinate(fiboLevelPrice(o.a, o.b, level.value));
              if (yy != null && Math.abs(y - Number(yy)) < 10) return o.id;
            }
          }
          // The red anchor line remains selectable even if all levels are disabled.
          if (distToSegment(mouse, a, b) < 10) return o.id;
        } else {
          if (distToSegment(mouse, a, b) < 10) return o.id;
        }
      }

      if (o.type === "PATH" || o.type === "BRUSH") {
        const pts = o.points
          .map(dataToPoint)
          .filter(Boolean) as Array<{ x: number; y: number }>;

        for (let j = 1; j < pts.length; j++) {
          if (distToSegment(mouse, pts[j - 1], pts[j]) < 8) return o.id;
        }
      }
    }

    return null;
  }

  const drawObject = React.useCallback(
    (ctx: CanvasRenderingContext2D, o: AnyObj, selected = false) => {
      if (!o.visible) return;

      const canvas = canvasRef.current;
      if (!canvas) return;

      ctx.save();

      ctx.strokeStyle = selected ? "#60a5fa" : o.color;
      ctx.fillStyle = selected
        ? "rgba(96,165,250,0.12)"
        : "rgba(59,130,246,0.10)";
      ctx.lineWidth = selected ? 3 : 2;
      ctx.setLineDash([]);

      if (o.type === "TEXT") {
        const box = getTextLayout(ctx, o);
        if (box) {
          ctx.font = box.font;
          ctx.textBaseline = "top";
          ctx.textAlign = "left";
          ctx.lineJoin = "round";
          ctx.strokeStyle = "rgba(5,15,28,0.95)";
          ctx.lineWidth = 3;
          ctx.fillStyle = /^#[0-9a-f]{6}$/i.test(o.color) ? o.color : TEXT_COLORS[0];
          box.lines.forEach((line, i) => {
            const y = box.y + i * box.lineHeight;
            ctx.strokeText(line, box.x, y);
            ctx.fillText(line, box.x, y);
          });
          if (selected) {
            ctx.lineWidth = 1;
            ctx.strokeStyle = "#60a5fa";
            ctx.setLineDash([4, 3]);
            ctx.strokeRect(box.x - 3, box.y - 3, box.width + 6, box.height + 6);
          }
        }
        ctx.restore();
        return;
      }

      if (o.type === "HLINE") {
        const y = candleSeriesRef.current?.priceToCoordinate(o.price);
        if (y == null) {
          ctx.restore();
          return;
        }

        ctx.beginPath();
        ctx.moveTo(0, Number(y));
        ctx.lineTo(canvas.clientWidth, Number(y));
        ctx.stroke();

        // HLINE: show selected price on the right edge.
        const priceText = Number(o.price).toFixed(
          Math.abs(o.price) >= 1000 ? 2 : Math.abs(o.price) >= 100 ? 3 : 5
        );
        ctx.save();
        ctx.font = "700 11px Inter, Arial";
        ctx.textBaseline = "middle";
        const padX = 7;
        const labelH = 22;
        const labelW = Math.ceil(ctx.measureText(priceText).width) + padX * 2;
        const labelX = Math.max(0, canvas.clientWidth - labelW);
        const labelY = Math.max(labelH / 2, Math.min(canvas.clientHeight - labelH / 2, Number(y)));
        ctx.fillStyle = selected ? "#2563eb" : o.color;
        ctx.fillRect(labelX, labelY - labelH / 2, labelW, labelH);
        ctx.fillStyle = "#ffffff";
        ctx.fillText(priceText, labelX + padX, labelY);
        ctx.restore();
      }

      if (o.type === "VLINE") {
        const x = marketTimeToX(o.t);
        if (x == null) {
          ctx.restore();
          return;
        }

        ctx.beginPath();
        ctx.moveTo(Number(x), 0);
        ctx.lineTo(Number(x), canvas.clientHeight);
        ctx.stroke();

        // VLINE: use the same local-time formatter as the chart axis/crosshair.
        // No manual timezone offset: the stored anchor remains the absolute UTCTimestamp.
        const timeText = formatChartDateTime(o.t);

        ctx.save();
        ctx.font = "700 11px Inter, Arial";
        ctx.textBaseline = "middle";
        const padX = 7;
        const labelH = 22;
        const labelW = Math.ceil(ctx.measureText(timeText).width) + padX * 2;
        const labelX = Math.max(0, Math.min(canvas.clientWidth - labelW, Number(x) - labelW / 2));
        const labelY = Math.max(0, canvas.clientHeight - labelH);
        ctx.fillStyle = selected ? "#2563eb" : o.color;
        ctx.fillRect(labelX, labelY, labelW, labelH);
        ctx.fillStyle = "#ffffff";
        ctx.fillText(timeText, labelX + padX, labelY + labelH / 2);
        ctx.restore();
      }

      if (
        o.type === "TREND" ||
        o.type === "RAY" ||
        o.type === "HORIZONTAL_RAY" ||
        o.type === "RECT" ||
        o.type === "FIBO" ||
        o.type === "LONG" ||
        o.type === "SHORT"
      ) {
        const a = dataToPoint(o.a);
        const b = dataToPoint(o.b);

        if (!a || !b) {
          ctx.restore();
          return;
        }

        if (o.type === "LONG" || o.type === "SHORT") {
          const entry = o.a.p;
          const target = o.b.p;
          const stop = o.sl;
          const sy = candleSeriesRef.current?.priceToCoordinate(stop);
          if (sy != null) {
            const left = Math.min(a.x, b.x);
            const width = Math.max(24, Math.abs(b.x - a.x));
            const entryY = a.y;
            const targetY = b.y;
            const stopY = Number(sy);
            const isLong = o.type === "LONG";
            const valid = isLong ? target > entry && stop < entry : target < entry && stop > entry;
            const risk = Math.abs(entry - stop);
            const rr = risk > 0 ? Math.abs(target - entry) / risk : 0;
            ctx.fillStyle = "rgba(16,185,129,0.23)";
            ctx.fillRect(left, Math.min(entryY,targetY), width, Math.abs(targetY-entryY));
            ctx.fillStyle = "rgba(244,63,94,0.23)";
            ctx.fillRect(left, Math.min(entryY,stopY), width, Math.abs(stopY-entryY));
            const line = (y: number, color: string) => {
              ctx.beginPath(); ctx.strokeStyle = color; ctx.lineWidth = 1.5;
              ctx.moveTo(left,y); ctx.lineTo(left+width,y); ctx.stroke();
            };
            line(targetY,"#10b981"); line(entryY,"#cbd5e1"); line(stopY,"#f43f5e");
            ctx.font = "bold 11px Arial";
            const label = (txt: string,y:number,bg:string) => {
              const w = ctx.measureText(txt).width + 14;
              const x = Math.max(0,Math.min(canvas.clientWidth-w,left+width-w));
              ctx.fillStyle=bg; ctx.fillRect(x,y-11,w,21);
              ctx.fillStyle="#fff"; ctx.fillText(txt,x+7,y+4);
            };
            const precision = Math.abs(entry)>=100 ? 2 : 5;
            label(`TP ${target.toFixed(precision)}`,targetY,"#047857");
            label(`ENTRY ${entry.toFixed(precision)}  RR ${rr.toFixed(2)}${valid ? "" : " !"}`,entryY,"#334155");
            label(`SL ${stop.toFixed(precision)}`,stopY,"#be123c");
            if (selected) {
              for (const yy of [targetY,entryY,stopY]) {
                ctx.beginPath(); ctx.arc(left,yy,5,0,Math.PI*2);
                ctx.fillStyle="#60a5fa";ctx.fill();
              }
            }
          }
        }

        if (o.type === "TREND") {
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.stroke();
        }

        if (o.type === "RAY") {
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const len = Math.max(1, Math.sqrt(dx * dx + dy * dy));
          const ux = dx / len;
          const uy = dy / len;

          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(a.x + ux * 5000, a.y + uy * 5000);
          ctx.stroke();
        }

        if (o.type === "HORIZONTAL_RAY") {
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(canvas.clientWidth + 2000, a.y);
          ctx.stroke();
        }

        if (o.type === "RECT") {
          const x = Math.min(a.x, b.x);
          const y = Math.min(a.y, b.y);
          const w = Math.abs(b.x - a.x);
          const h = Math.abs(b.y - a.y);

          ctx.fillRect(x, y, w, h);
          ctx.strokeRect(x, y, w, h);
        }

if (o.type === "FIBO") {
  const x1 = Math.min(a.x, b.x);
  const x2 = Math.max(a.x, b.x);
  const scaleWidth = Number(chartRef.current?.timeScale().width());
  const plotWidth = Number.isFinite(scaleWidth) && scaleWidth > 0
    ? Math.min(scaleWidth, canvas.clientWidth)
    : canvas.clientWidth;

  // Horizontal levels and labels stay inside the plot, away from the price axis.
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, plotWidth, canvas.clientHeight);
  ctx.clip();
  ctx.font = "11px Inter, Arial";
  ctx.textBaseline = "bottom";
  ctx.textAlign = "right";
  ctx.lineWidth = 1;
  ctx.setLineDash([]);

  fiboLevels
    .filter((level) => level.enabled)
    .forEach((level) => {
      const price = fiboLevelPrice(o.a, o.b, level.value);
      const coord = candleSeriesRef.current?.priceToCoordinate(price);
      if (coord == null || !Number.isFinite(Number(coord))) return;
      const yy = Number(coord);

      ctx.strokeStyle = level.color;
      ctx.beginPath();
      ctx.moveTo(x1, yy);
      ctx.lineTo(x2, yy);
      ctx.stroke();

      ctx.fillStyle = level.color;
      const description = level.description?.trim();
      const label = formatFiboLevel(level.value) + (description ? " " + description : "");
      const labelRight = Math.min(x2 - 2, plotWidth - 3);
      if (x2 >= 0 && x1 <= plotWidth && labelRight > 3) {
        ctx.fillText(label, labelRight, yy - 3, labelRight - 2);
      }
    });

  // Screenshot-style red anchor line; no filled rectangle or extra frame.
  ctx.strokeStyle = "#ef4444";
  ctx.fillStyle = "#ef4444";
  ctx.beginPath();
  ctx.moveTo(a.x, a.y);
  ctx.lineTo(b.x, b.y);
  ctx.stroke();
  [a, b].forEach((pt) => ctx.fillRect(pt.x - 2, pt.y - 2, 4, 4));
  ctx.restore();
}

        if (selected) {
          ctx.save();
          ctx.strokeStyle = "#60a5fa";
          ctx.fillStyle = "#60a5fa";
          ctx.lineWidth = 3;
          ctx.setLineDash([6, 4]);

          if (o.type === "RECT") {
            const left = Math.min(a.x, b.x);
            const right = Math.max(a.x, b.x);
            const top = Math.min(a.y, b.y);
            const bottom = Math.max(a.y, b.y);
            ctx.strokeRect(left - 2, top - 2, right - left + 4, bottom - top + 4);
            ctx.setLineDash([]);
            [
              { x: left, y: top }, { x: right, y: top },
              { x: left, y: bottom }, { x: right, y: bottom },
            ].forEach((pt) => {
              ctx.fillRect(pt.x - 5, pt.y - 5, 10, 10);
            });
          } else {
            ctx.setLineDash([]);
            [a, b].forEach((pt) => {
              if (o.type === "FIBO") {
                ctx.fillStyle = "#ef4444";
                ctx.fillRect(pt.x - 4, pt.y - 4, 8, 8);
              } else {
                ctx.beginPath();
                ctx.arc(pt.x, pt.y, 5, 0, Math.PI * 2);
                ctx.fill();
              }
            });
          }
          ctx.restore();
        }
      }

      if (o.type === "PATH" || o.type === "BRUSH") {
        const pts = o.points
          .map(dataToPoint)
          .filter(Boolean) as Array<{ x: number; y: number }>;

        if (pts.length < 2) {
          ctx.restore();
          return;
        }

        ctx.lineWidth = o.type === "BRUSH" ? 5 : 2;
        ctx.lineCap = "round";
        ctx.lineJoin = "round";

        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y);
        pts.slice(1).forEach((p) => ctx.lineTo(p.x, p.y));
        ctx.stroke();
      }

      ctx.restore();
    },
    [chartRef, candleSeriesRef, dataToPoint, marketTimeToX, fiboLevels, getTextLayout]
  );

  const drawTradeZones = React.useCallback((ctx: CanvasRenderingContext2D) => {
    const spec = tradeZoneSpec;
    const chart = chartRef.current;
    const series = candleSeriesRef.current;
    const canvas = canvasRef.current;
    if (!spec || !chart || !series || !canvas) return;

    const anchorX = marketTimeToX(spec.anchorTime);
    if (anchorX == null || !Number.isFinite(Number(anchorX))) return;

    const levels = spec.levels;
    const x = Number(anchorX) + (spec.gapPx ?? 12);
    const w = spec.widthPx ?? 220;
    const tps = (levels.tps?.length ? levels.tps : levels.tp != null ? [levels.tp] : [])
      .filter(Number.isFinite).slice(0, 3) as number[];
    const side: "BUY" | "SELL" = levels.side ?? (tps[0] != null && tps[0] < levels.entry ? "SELL" : "BUY");
    const bands: Array<{from:number;to:number;kind:"ENTRY"|"SL"|"TP1"|"TP2"|"TP3"}> = [
      { from: levels.sl, to: levels.entry, kind: "SL" },
    ];
    if (side === "BUY") {
      if (tps[0] != null) bands.push({from:levels.entry,to:tps[0],kind:"TP1"});
      if (tps[1] != null && tps[0] != null) bands.push({from:tps[0],to:tps[1],kind:"TP2"});
      if (tps[2] != null && tps[1] != null) bands.push({from:tps[1],to:tps[2],kind:"TP3"});
    } else {
      if (tps[0] != null) bands.push({from:tps[0],to:levels.entry,kind:"TP1"});
      if (tps[1] != null && tps[0] != null) bands.push({from:tps[1],to:tps[0],kind:"TP2"});
      if (tps[2] != null && tps[1] != null) bands.push({from:tps[2],to:tps[1],kind:"TP3"});
    }

    const zoneCenters: Array<{ kind: "ENTRY" | "SL" | "TP1" | "TP2" | "TP3"; price: number }> = [
      { kind: "ENTRY", price: levels.entry },
      { kind: "SL", price: levels.sl },
      ...tps.map((price, i) => ({
        kind: `TP${i + 1}` as "TP1" | "TP2" | "TP3",
        price,
      })),
    ];

    const fillFor = (k:string) => k === "SL" ? "rgba(239,68,68,.14)" : k === "ENTRY" ? (side === "BUY" ? "rgba(16,185,129,.20)" : "rgba(239,68,68,.20)") : "rgba(16,185,129,.10)";
    const strokeFor = (k:string) => k === "SL" ? "rgba(239,68,68,.82)" : k === "ENTRY" ? (side === "BUY" ? "rgba(16,185,129,.95)" : "rgba(239,68,68,.95)") : "rgba(16,185,129,.60)";

    ctx.save();
    const plotWidth = Math.max(0, Math.min(canvas.clientWidth, chart.timeScale().width()));
    const plotHeight = Math.max(0, canvas.clientHeight - chart.timeScale().height());
    ctx.beginPath();
    ctx.rect(0, 0, plotWidth, plotHeight);
    ctx.clip();
    ctx.font = "700 11px Inter, Arial";
    ctx.textBaseline = "middle";
    for (const b of bands) {
      const y1 = series.priceToCoordinate(b.from);
      const y2 = series.priceToCoordinate(b.to);
      if (y1 == null || y2 == null) continue;
      const top = Math.min(Number(y1), Number(y2));
      const h = Math.abs(Number(y2) - Number(y1));
      // Keep fills at actual prices; canvas clipping handles offscreen levels.
      if (!Number.isFinite(top) || !Number.isFinite(h) || h <= 0) continue;
      // Keep exact price levels; fade oversized fills instead of stretching an opaque block.
      const maxVisualHeight = Math.max(1, Math.min(180, plotHeight * 0.30));
      const opacity = Math.max(0.65, Math.min(1, maxVisualHeight / h));
      const visibleTop = Math.max(0, top);
      const visibleBottom = Math.min(plotHeight, top + h);
      if (visibleBottom <= visibleTop) continue;
      ctx.save();
      ctx.globalAlpha *= opacity;
      ctx.fillStyle = fillFor(b.kind);
      ctx.fillRect(x, visibleTop, w, visibleBottom - visibleTop);
      ctx.restore();
    }

    // Fixed CSS-pixel thickness, independent of price-axis zoom and ATR.
    for (const z of zoneCenters) {
      const yCenter = series.priceToCoordinate(z.price);
      if (yCenter == null || !Number.isFinite(Number(yCenter))) continue;
      const height = 12;
      const top = Number(yCenter) - height / 2;
      ctx.fillStyle = fillFor(z.kind);
      ctx.strokeStyle = strokeFor(z.kind);
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.roundRect(x, top, w, height, 5);
      ctx.fill();
      ctx.stroke();
    }

    const lineItems: Array<[string,number,string,number]> = [["ENTRY",levels.entry,side === "BUY" ? "rgba(16,185,129,.98)" : "rgba(239,68,68,.98)",3],["SL",levels.sl,"rgba(239,68,68,.98)",3]];
    tps.forEach((v,i)=>lineItems.push([`TP${i+1}`,v,"rgba(16,185,129,.92)",2]));
    const dp = Math.min(8, Math.max(0, spec.precision ?? 5));
    for (const [label,price,color,lw] of lineItems) {
      const yy = series.priceToCoordinate(price);
      if (yy == null) continue;
      const y = Number(yy);
      ctx.strokeStyle=color; ctx.lineWidth=lw; ctx.beginPath(); ctx.moveTo(x,y); ctx.lineTo(x+w,y); ctx.stroke();
      const txt=`${label} ${Number(price).toFixed(dp)}`;
      const tw=ctx.measureText(txt).width+18;
      ctx.fillStyle="rgba(7,17,31,.94)"; ctx.strokeStyle=color; ctx.lineWidth=1;
      ctx.beginPath(); ctx.roundRect(x+w+8,y-12,tw,24,8); ctx.fill(); ctx.stroke();
      ctx.fillStyle="#f8fafc"; ctx.fillText(txt,x+w+17,y+.5);
    }
    ctx.restore();
  }, [tradeZoneSpec, chartRef, candleSeriesRef, marketTimeToX, symbol]);

  const draw = React.useCallback(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");

    if (!canvas || !ctx) return;

    ctx.clearRect(0, 0, canvas.clientWidth, canvas.clientHeight);

    const fastPreview = fastDragPreviewRef.current;
    const staticCanvas = fastDragStaticCanvasRef.current;
    if (fastPreview && staticCanvas) {
      // Pixel-perfect cached background. Reset transform only for the bitmap copy,
      // then restore CSS-pixel transform for the moving drawing.
      const dpr = window.devicePixelRatio || 1;
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.drawImage(staticCanvas, 0, 0);
      ctx.restore();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      // V5.7: the moving object lives on dragOverlayCanvasRef and is moved by
      // CSS translate3d. The base canvas only paints the cached static scene.
    } else {
      drawTradeZones(ctx);
      objsRef.current.forEach((o) => drawObject(ctx, o, o.id === selectedId || o.id === hoverId));
    }

    if (draft && previewRef.current && TWO_POINT_TOOLS.includes(activeDrawTool)) {
      drawObject(ctx, {
        id: "preview",
        type: activeDrawTool as TwoPointObj["type"],
        a: draft,
        b: previewRef.current,
        color: "#facc15",
        visible: true,
        createdAt: Date.now(),
        sl: draft.p - (activeDrawTool === "LONG" ? 1 : -1) * Math.max(Math.abs(previewRef.current.p-draft.p)/2,Math.abs(draft.p)*0.00001),
      } as AnyObj);
    }

    if (
      (activeDrawTool === "PATH" || activeDrawTool === "BRUSH") &&
      drawingPathRef.current.length > 1
    ) {
      drawObject(ctx, {
        id: "path-preview",
        type: activeDrawTool,
        points: drawingPathRef.current,
        color: "#facc15",
        visible: true,
        createdAt: Date.now(),
      } as AnyObj);
    }
  }, [objs, selectedId, hoverId, draft, preview, activeDrawTool, drawObject, drawTradeZones]);

  React.useEffect(() => {
    resize();
    draw();

    let resizeRaf = 0;
    const ro = new ResizeObserver(() => {
      if (resizeRaf) cancelAnimationFrame(resizeRaf);
      resizeRaf = requestAnimationFrame(() => {
        resize();
        draw();
      });
    });

    if (wrapRef.current) ro.observe(wrapRef.current);

    return () => {
      if (resizeRaf) cancelAnimationFrame(resizeRaf);
      ro.disconnect();
    };
  }, [resize, draw, wrapRef]);

  React.useEffect(() => {
    draw();
  }, [draw]);

  // Candles change on every timeframe, drawings do not. Re-project all saved
  // TIME + PRICE anchors onto the new candle spacing after a TF switch.
  React.useEffect(() => {
    const raf1 = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf1);
  }, [timeframe, draw]);

  // ============================================================
  // FREEZE DRAWINGS TO MARKET COORDINATES
  //
  // Drawings are stored as TIME + PRICE, not as screen pixels.
  // When the chart is panned/zoomed, Lightweight Charts changes the
  // conversion from TIME/PRICE -> X/Y. The canvas must therefore be
  // redrawn on every visible-range change. Without this subscription
  // the candles move, but the already rendered canvas can remain in the
  // old pixel position, which makes RECT/lines look like they slide.
  // ============================================================
  React.useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;

    let raf = 0;
    const redraw = () => {
      // Coalesce range notifications into one draw per frame. Cancel/requeue
      // could postpone drawing while continuous pointer events are arriving.
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        draw();
      });
    };

    const timeScale = chart.timeScale();

    try {
      timeScale.subscribeVisibleLogicalRangeChange(redraw);
    } catch {}

    // Logical-range changes already cover horizontal pan and zoom.
    // Avoid a second subscription firing for the same movement.

    redraw();

    return () => {
      if (raf) cancelAnimationFrame(raf);
      try {
        timeScale.unsubscribeVisibleLogicalRangeChange(redraw);
      } catch {}

    };
  }, [chartRef, wrapRef, resize, draw]);

  // Keep the Canvas locked to Lightweight Charts while the user drags
  // the chart/price scale. Price-scale movement does not emit a public
  // visible-time-range event, so redraw on animation frames only for the
  // duration of the pointer interaction. Every frame recalculates Y via
  // series.priceToCoordinate(), keeping drawings and ENTRY/SL/TP on price.
  React.useEffect(() => {
    let syncRaf = 0;
    let syncing = false;

    const frame = () => {
      if (!syncing) return;
      // Horizontal chart pan is already redrawn by the range subscription.
      // Keep the per-frame sync only for vertical price-scale movement and
      // for drawing interactions that need it.
      if (!chartPanRef.current.active || panVerticalDirtyRef.current) {
        panVerticalDirtyRef.current = false;
        draw();
      }
      syncRaf = requestAnimationFrame(frame);
    };

    const startSync = (e: PointerEvent) => {
      const wrap = wrapRef.current;
      if (!wrap) return;

      const r = wrap.getBoundingClientRect();
      const inside =
        e.clientX >= r.left &&
        e.clientX <= r.right &&
        e.clientY >= r.top &&
        e.clientY <= r.bottom;

      if (!inside || syncing) return;
      syncing = true;
      panVerticalDirtyRef.current = false;
      draw();
      syncRaf = requestAnimationFrame(frame);
    };

    const stopSync = () => {
      if (!syncing) return;
      syncing = false;
      if (syncRaf) cancelAnimationFrame(syncRaf);
      syncRaf = 0;
      // One final redraw after Lightweight Charts applies its last scale transform.
      requestAnimationFrame(draw);
    };

    window.addEventListener("pointerdown", startSync, true);
    window.addEventListener("pointerup", stopSync, true);
    window.addEventListener("pointercancel", stopSync, true);
    window.addEventListener("blur", stopSync);

    return () => {
      syncing = false;
      if (syncRaf) cancelAnimationFrame(syncRaf);
      window.removeEventListener("pointerdown", startSync, true);
      window.removeEventListener("pointerup", stopSync, true);
      window.removeEventListener("pointercancel", stopSync, true);
      window.removeEventListener("blur", stopSync);
    };
  }, [wrapRef, draw]);

  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (textEditor) return;
      const target = e.target;
      if (target instanceof HTMLElement && (target.isContentEditable || Boolean(target.closest('input, textarea, select, [contenteditable="true"], [role="textbox"]')))) return;
      if (e.key === "Escape") {
        setDraft(null);
        previewRef.current = null;
        setPreview(null);
        fiboStartRef.current = null;
        setFiboEditorId(null);
        onDrawToolChange?.("SELECT");
      }

      if ((e.key === "Delete" || e.key === "Backspace") && selectedId) {
        const removed = objsRef.current.find((x) => x.id === selectedId);
        const next = objsRef.current.filter((x) => x.id !== selectedId);
        objsRef.current = next;
        setObjs(next);
        if (removed?.type === "FIBO" || removed?.type === "TEXT") {
          try { localStorage.setItem(getStorageKey(symbol), JSON.stringify(next)); } catch {}
        }
        setFiboEditorId(null);
        setSelectedId(null);
      }
    };

    window.addEventListener("keydown", onKey);

    return () => window.removeEventListener("keydown", onKey);
  }, [selectedId, onDrawToolChange, symbol, textEditor]);

  const addObj = (obj: AnyObj) => {
    const next = [...objsRef.current, obj];
    objsRef.current = next;
    setObjs(next);
    if (obj.type === "FIBO") {
      try { localStorage.setItem(getStorageKey(symbol), JSON.stringify(next)); } catch {}
    }
  };

  const finishFibo = (a: Point, b: Point) => {
    const obj: TwoPointObj = { ...makeBase("FIBO"), type: "FIBO", a, b };
    addObj(obj);
    setSelectedId(obj.id);
    setDraft(null);
    previewRef.current = null;
    setPreview(null);
    fiboStartRef.current = null;
    onDrawToolChange?.("SELECT");
  };

  const prepareFastDragStatic = React.useCallback((movingId: string) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    let off = fastDragStaticCanvasRef.current;
    if (!off) off = document.createElement("canvas");
    off.width = canvas.width;
    off.height = canvas.height;
    fastDragStaticCanvasRef.current = off;
    const octx = off.getContext("2d");
    if (!octx) return;
    octx.setTransform(1, 0, 0, 1, 0, 0);
    octx.clearRect(0, 0, off.width, off.height);
    octx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawTradeZones(octx);
    objsRef.current.forEach((o) => {
      if (o.id !== movingId) drawObject(octx, o, o.id === selectedId || o.id === hoverId);
    });

    // V5.7: rasterize the selected object once onto a dedicated visible canvas.
    // pointermove will only update its compositor transform; no Canvas redraw.
    const movingCanvas = dragOverlayCanvasRef.current;
    if (movingCanvas) {
      movingCanvas.width = canvas.width;
      movingCanvas.height = canvas.height;
      movingCanvas.style.width = `${canvas.clientWidth}px`;
      movingCanvas.style.height = `${canvas.clientHeight}px`;
      movingCanvas.style.transform = "translate3d(0px,0px,0)";
      movingCanvas.style.visibility = "visible";
      const mctx = movingCanvas.getContext("2d");
      if (mctx) {
        mctx.setTransform(1, 0, 0, 1, 0, 0);
        mctx.clearRect(0, 0, movingCanvas.width, movingCanvas.height);
        mctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        const moving = objsRef.current.find((o) => o.id === movingId);
        if (moving) drawObject(mctx, moving, true);
      }
    }
    // Force the base canvas to the cached scene without the selected object.
    fastDragPreviewRef.current = { id: movingId, dx: 0, dy: 0 };
    draw();
  }, [drawTradeZones, drawObject, selectedId, hoverId]);

  const makeBase = (type: DrawTool): BaseObj => ({
    id: crypto.randomUUID(),
    type,
    color: "#3b82f6",
    visible: true,
    createdAt: Date.now(),
  });

  const closeTextEditor = () => {
    setTextEditor(null);
    setTextError("");
    if (activeDrawTool === "TEXT") onDrawToolChange?.("SELECT");
  };

  const commitTextObjects = (next: AnyObj[]) => {
    if (!storageReadyRef.current) {
      setTextError("Wczytywanie rysunków. Spróbuj ponownie.");
      return false;
    }
    try {
      localStorage.setItem(getStorageKey(symbol), JSON.stringify(next));
    } catch {
      setTextError("Nie udało się zapisać notatki w przeglądarce.");
      return false;
    }
    objsRef.current = next;
    setObjs(next);
    return true;
  };

  const saveTextEditor = () => {
    if (!textEditor) return;
    const text = noteLines(textEditor.text.trim()).join("\n").trim();
    if (!text) return;
    const existing = textEditor.id ? objsRef.current.find(
      (o): o is TextObj => o.id === textEditor.id && o.type === "TEXT"
    ) : undefined;
    if (textEditor.id && !existing) {
      setTextError("Notatka nie jest już dostępna.");
      return;
    }
    const note: TextObj = {
      ...(existing ?? makeBase("TEXT")),
      type: "TEXT", anchor: textEditor.anchor, text,
      color: textEditor.color, fontSize: noteFontSize(textEditor.fontSize),
    };
    const next = existing
      ? objsRef.current.map(o => o.id === existing.id ? note : o)
      : [...objsRef.current, note];
    if (!commitTextObjects(next)) return;
    setSelectedId(note.id);
    closeTextEditor();
  };

  const handleMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
    // The drawing overlay owns this gesture; parent chart handlers must not pan.
    e.stopPropagation();
    if (e.button !== 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const p = pointToData(x, y);

    if (!p) return;

    if (activeDrawTool === "TEXT") {
      if (!storageReadyRef.current) return;
      onManualPanStart?.();
      setSelectedId(null);
      setFiboEditorId(null);
      setTextError("");
      setTextEditor({ id: null, anchor: p, text: "", color: TEXT_COLORS[0], fontSize: 14 });
      return;
    }

    isMouseDownRef.current = true;

    if (activeDrawTool === "FIBO" && !draft) {
      onManualPanStart?.();
      setSelectedId(null);
      setFiboEditorId(null);
      fiboStartRef.current = { point: p, x: e.clientX, y: e.clientY };
    }
    if (activeDrawTool === "SELECT") {
      const handleHit = findHitHandle(x, y);

      if (handleHit) {
        setSelectedId(handleHit.id);
        const hit = objsRef.current.find((o) => o.id === handleHit.id);
        if (hit?.type === "FIBO") onManualPanStart?.();

        dragRef.current = {
          id: handleHit.id,
          last: p,
          mode: handleHit.mode,
          startClientX: e.clientX,
          startClientY: e.clientY,
          startObj: objsRef.current.find((o) => o.id === handleHit.id) ?? null,
        };

        chartPanRef.current = {
          active: false,
          lastClientX: e.clientX,
          lastClientY: e.clientY,
          priceMin: null,
          priceMax: null,
        };

        return;
      }

      const hitId = findHitObject(x, y);

      if (hitId) {
        setSelectedId(hitId);

        dragRef.current = {
          id: hitId,
          last: p,
          mode: "move",
          startClientX: e.clientX,
          startClientY: e.clientY,
          startObj: objsRef.current.find((o) => o.id === hitId) ?? null,
        };
        const movingObj = dragRef.current.startObj;
        if (movingObj?.type === "FIBO") onManualPanStart?.();
        if (movingObj && (movingObj.type === "RECT" || movingObj.type === "BRUSH" || movingObj.type === "PATH")) {
          prepareFastDragStatic(hitId);
        }

        chartPanRef.current = {
          active: false,
          lastClientX: e.clientX,
          lastClientY: e.clientY,
          priceMin: null,
          priceMax: null,
        };

        return;
      }

      // Empty chart area => pan chart instead of selecting a drawing.
      // Detach live-follow before moving the viewport, otherwise incoming ticks snap it back.
      onManualPanStart?.();
      setSelectedId(null);

      dragRef.current = {
        id: null,
        last: null,
        mode: "move",
        startClientX: 0,
        startClientY: 0,
        startObj: null,
      };

      let priceMin: number | null = null;
      let priceMax: number | null = null;

      try {
        const series = candleSeriesRef.current;
        const plotHeight = Math.max(1, e.currentTarget.clientHeight);
        const top = Number(series?.coordinateToPrice(0));
        const bottom = Number(series?.coordinateToPrice(plotHeight));
        if (Number.isFinite(top) && Number.isFinite(bottom) && top > bottom) {
          priceMin = bottom;
          priceMax = top;
        }
      } catch {}

      const panRect = e.currentTarget.getBoundingClientRect();
      panCanvasRectRef.current = { left: panRect.left, top: panRect.top, width: panRect.width, height: panRect.height };
      // V6.2: keep the initial scroll position and candle spacing for the
      // entire gesture. Avoid repeatedly rebuilding a logical visible range.
      const panTimeScale = chartRef.current?.timeScale();
      chartPanRef.current = {
        active: true,
        lastClientX: e.clientX,
        lastClientY: e.clientY,
        startClientX: e.clientX,
        startScrollPosition: panTimeScale?.scrollPosition(),
        startBarSpacing: panTimeScale?.options().barSpacing,
        startPriceMin: priceMin ?? undefined,
        startPriceMax: priceMax ?? undefined,
        startClientY: e.clientY,
        priceMin,
        priceMax,
      };

      return;
    }

    chartPanRef.current.active = false;
    if (activeDrawTool === "HLINE") {
      addObj({
        ...makeBase("HLINE"),
        type: "HLINE",
        price: p.p,
      });

      return;
    }

    if (activeDrawTool === "VLINE") {
      // VLINE must be anchored to a REAL candle timestamp.
      // coordinateToTime(x) can return an interpolated time between bars,
      // which made M1 labels jump by several minutes even when the line moved
      // only a few candles. pointToData() already resolves X -> logical bar ->
      // nearest candle, so p.t is the canonical timestamp for the drawing.
      addObj({
        ...makeBase("VLINE"),
        type: "VLINE",
        t: p.t as UTCTimestamp,
      });

      return;
    }

    if (activeDrawTool === "PATH" || activeDrawTool === "BRUSH") {
      drawingPathRef.current = [p];
      lastBrushScreenRef.current = { x, y };
      return;
    }

    if (TWO_POINT_TOOLS.includes(activeDrawTool)) {
      if (!draft) {
        setDraft(p);
        previewRef.current = p;
        setPreview(p);
        return;
      }

      if (activeDrawTool === "FIBO") {
        finishFibo(draft, p);
        return;
      }

      if (activeDrawTool === "LONG" || activeDrawTool === "SHORT") {
        const distance = Math.abs(p.p - draft.p);
        const direction = activeDrawTool === "LONG" ? 1 : -1;
        const risk = Math.max(distance / 2, Math.abs(draft.p) * 0.00001);
        const target = { ...p, p: draft.p + direction * Math.max(distance, risk * 2) };
        addObj({ ...makeBase(activeDrawTool), type: activeDrawTool, a: draft, b: target, sl: draft.p - direction * risk });
        setDraft(null); previewRef.current=null; setPreview(null);
        onDrawToolChange?.("SELECT");
        return;
      }
      addObj({
        ...makeBase(activeDrawTool),
        type: activeDrawTool as TwoPointObj["type"],
        a: draft,
        b: p,
      } as AnyObj);

      setDraft(null);
      previewRef.current = null;
      setPreview(null);
      onDrawToolChange?.("SELECT");
    }
  };

  // PERFORMANCE: pointer/mouse events can arrive far faster than the screen can render.
  // Keep all existing drawing logic, but execute the expensive coordinate conversion,
  // hit-testing and React updates at most once per animation frame (~60 FPS).
  const lastMouseMoveAtRef = React.useRef(0);

  // VANTAGE-SMOOTH V5.1: the browser may deliver 100-500 mousemove events/sec.
  // Keep only the newest pointer sample and render once per display frame.
  // This keeps BOX/drag/pan visually glued to the pointer without flooding React.
  const processMouseMove = (clientX: number, clientY: number, canvas: HTMLCanvasElement) => {
    lastMouseMoveAtRef.current = performance.now();
    const rect = chartPanRef.current.active && panCanvasRectRef.current
      ? panCanvasRectRef.current
      : canvas.getBoundingClientRect();
    const localX = clientX - rect.left;
    const localY = clientY - rect.top;

    // V5.1: chart pan does not need X->time / Y->price conversion. Keep that
    // expensive work out of the hottest path and resolve a data point only when
    // a drawing tool or drawing drag actually needs it.
    if (activeDrawTool === "SELECT" && !isMouseDownRef.current) {
      const x = clientX - rect.left;
      const y = clientY - rect.top;
      const hit = findHitHandle(x, y)?.id ?? findHitObject(x, y);
      setHoverIdFast(hit);
    }

    if (
      activeDrawTool === "SELECT" &&
      chartPanRef.current.active &&
      isMouseDownRef.current
    ) {
      const chart = chartRef.current;

      if (chart) {
        const dx = clientX - chartPanRef.current.lastClientX;
        const dy = clientY - chartPanRef.current.lastClientY;
        chartPanRef.current.lastClientX = clientX;
        chartPanRef.current.lastClientY = clientY;

        try {
          const timeScale = chart.timeScale();
          if (dx !== 0) {
            // V6.2: scroll in native Lightweight Charts bar coordinates.
            // Correct direction for this chart: dragging right moves candles right.
            // A pointer displacement of 1px moves candles by 1px, independent
            // of chart width and the number of visible candles.
            const startPosition = chartPanRef.current.startScrollPosition;
            const startX = chartPanRef.current.startClientX;
            const spacing = chartPanRef.current.startBarSpacing;
            if (startPosition != null && startX != null && spacing != null && spacing > 0) {
              const movedPx = clientX - startX;
              timeScale.scrollToPosition(startPosition - movedPx / spacing, false);
            }
            // The visible-range subscription redraws the drawings overlay.
          }

          // PAN Y: przesuwanie wykresu góra/dół myszką w pustym miejscu.
          const series = candleSeriesRef.current;
          const min = chartPanRef.current.priceMin;
          const max = chartPanRef.current.priceMax;

          if (dy !== 0 && series && min != null && max != null && max > min) {
            const canvasHeight = panCanvasRectRef.current?.height || canvas.clientHeight || 1;
            // Anchor the entire gesture to its initial range. Repeatedly shifting
            // the previous range makes the scale drift/jump under the pointer.
            const initialMin = chartPanRef.current.startPriceMin ?? min;
            const initialMax = chartPanRef.current.startPriceMax ?? max;
            const span = initialMax - initialMin;
            const totalDy = clientY - (chartPanRef.current.startClientY ?? clientY);
            const priceShift = (totalDy / canvasHeight) * span;
            const nextMin = initialMin + priceShift;
            const nextMax = initialMax + priceShift;

            chartPanRef.current.priceMin = nextMin;
            chartPanRef.current.priceMax = nextMax;
            panVerticalDirtyRef.current = true;

            series.applyOptions({
              autoscaleInfoProvider: (() => ({
                priceRange: { minValue: nextMin, maxValue: nextMax },
                margins: { above: 0, below: 0 },
              })) as any,
            } as any);

            chart.priceScale("right").applyOptions({ autoScale: true });
          }
        } catch {}
      }

      return;
    }

    if (activeDrawTool === "SELECT" && dragRef.current.id && dragRef.current.last) {
      const startObj = dragRef.current.startObj;
      if (dragRef.current.mode === "move" && startObj && (startObj.type === "RECT" || startObj.type === "BRUSH" || startObj.type === "PATH")) {
        const dx = clientX - dragRef.current.startClientX;
        const dy = clientY - dragRef.current.startClientY;
        fastDragPreviewRef.current = { id: startObj.id, dx, dy };
        dragDirtyRef.current = true;
        // V5.7 hot path: one compositor transform only. No draw(), no coordinate conversion.
        const overlay = dragOverlayCanvasRef.current;
        if (overlay) overlay.style.transform = `translate3d(${dx}px, ${dy}px, 0)`;
        return;
      }
    }

    const p = pointToData(localX, localY);
    if (!p) return;

    if (activeDrawTool === "SELECT" && dragRef.current.id && dragRef.current.last) {
      const id = dragRef.current.id;
      const mode = dragRef.current.mode;
      const startObj = dragRef.current.startObj;
      const dx = clientX - dragRef.current.startClientX;
      const dy = clientY - dragRef.current.startClientY;

      if (startObj) {
        const movePoint = (pt: Point): Point | null => {
          const sp = dataToPoint(pt);
          if (!sp) return null;
          return screenToData(sp.x + dx, sp.y + dy) ?? pointToData(sp.x + dx, sp.y + dy);
        };

        const nextObjs = objsRef.current.map((o) => {
            if (o.id !== id) return o;

            if (mode === "sl" && (o.type === "LONG" || o.type === "SHORT")) {
              return { ...o, sl: p.p };
            }
            if (mode === "a" && "a" in o && "b" in o) {
              const anchor = startObj.type === "FIBO" ? movePoint(startObj.a) ?? o.a : p;
              return { ...o, a: anchor } as AnyObj;
            }
            if (mode === "b" && "a" in o && "b" in o) {
              const anchor = startObj.type === "FIBO" ? movePoint(startObj.b) ?? o.b : p;
              return { ...o, b: anchor } as AnyObj;
            }

            if (startObj.type === "HLINE") {
              const y0 = candleSeriesRef.current?.priceToCoordinate(startObj.price);
              const price = y0 == null ? null : candleSeriesRef.current?.coordinateToPrice(Number(y0) + dy);
              return price == null ? o : ({ ...o, price: Number(price) } as AnyObj);
            }

            // MOVE całego obiektu po BARACH + CENIE.
            // Nie przeliczamy osobno punktów przez coordinateToTime(), bo przy
            // pan/zoom powodowało to "latanie" i zmianę szerokości RECT/FIBO.
            const shiftPointStable = (pt: Point): Point => {
              const projected = dataToPoint(pt);
              return projected ? pointToData(projected.x + dx, projected.y + dy) ?? pt : pt;
            };
            if (startObj.type === "TEXT" && o.type === "TEXT") {
              return { ...o, anchor: shiftPointStable(startObj.anchor) };
            }
            if (startObj.type === "VLINE") {
              const x = marketTimeToX(startObj.t);
              const next = x == null ? null : pointToData(x + dx, localY);
              return next ? { ...o, t: next.t } as AnyObj : o;
            }

            if (
              startObj.type === "TREND" ||
              startObj.type === "RAY" ||
              startObj.type === "HORIZONTAL_RAY" ||
              startObj.type === "RECT" ||
              startObj.type === "FIBO" ||
        startObj.type === "LONG" ||
        startObj.type === "SHORT"
            ) {
              return {
                ...o,
                a: shiftPointStable(startObj.a),
                b: shiftPointStable(startObj.b),
              } as AnyObj;
            }

            if (startObj.type === "PATH" || startObj.type === "BRUSH") {
              return {
                ...o,
                points: startObj.points.map(shiftPointStable),
              } as AnyObj;
            }

            return o;
          });
        objsRef.current = nextObjs;
        dragDirtyRef.current = true;
        // Canvas-only preview during drag: no React reconciliation in the hot path.
        draw();
      }

      dragRef.current.last = p;
      // setObjs() above schedules the React/canvas refresh; avoid a duplicate
      // synchronous full draw in the same pointer event.
      return;
    }

    if (draft && TWO_POINT_TOOLS.includes(activeDrawTool)) {
      previewRef.current = p;
      draw();
    }

    if (
      isMouseDownRef.current &&
      (activeDrawTool === "PATH" || activeDrawTool === "BRUSH")
    ) {
      const last = lastBrushScreenRef.current;
      const minPx = activeDrawTool === "BRUSH" ? 1.5 : 2.5;
      const moved = !last || Math.hypot(localX - last.x, localY - last.y) >= minPx;
      if (moved) {
        const prevPoint = drawingPathRef.current[drawingPathRef.current.length - 1] ?? null;
        drawingPathRef.current.push(p);
        lastBrushScreenRef.current = { x: localX, y: localY };
        const ctx = canvas.getContext("2d");
        const a = prevPoint ? dataToPoint(prevPoint) : null;
        const b = dataToPoint(p);
        if (ctx && a && b) {
          ctx.save(); ctx.strokeStyle = "#facc15";
          ctx.lineWidth = activeDrawTool === "BRUSH" ? 5 : 2;
          ctx.lineCap = "round"; ctx.lineJoin = "round";
          ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke(); ctx.restore();
        } else draw();
      }
    }
  };


  const pointerMoveRafRef = React.useRef<number | null>(null);
  const pendingPointerRef = React.useRef<{ clientX: number; clientY: number; canvas: HTMLCanvasElement } | null>(null);

  const processMouseMoveRef = React.useRef(processMouseMove);
  React.useLayoutEffect(() => { processMouseMoveRef.current = processMouseMove; });

  React.useEffect(() => {
    // Cancel an unfinished drawing when switching tools, including Escape.
    setTextEditor(null);
    setTextError("");
    setDraft(null);
    previewRef.current = null;
    setPreview(null);
    fiboStartRef.current = null;
    if (activeDrawTool !== "SELECT") {
      setSelectedId(null);
      setFiboEditorId(null);
    }
    if (pointerMoveRafRef.current != null) cancelAnimationFrame(pointerMoveRafRef.current);
    pointerMoveRafRef.current = null;
    pendingPointerRef.current = null;
  }, [activeDrawTool, symbol, timeframe]);

  React.useEffect(() => () => {
    if (pointerMoveRafRef.current != null) cancelAnimationFrame(pointerMoveRafRef.current);
  }, []);

  const handleMouseMove = React.useCallback((e: React.MouseEvent<HTMLCanvasElement>) => {
    e.stopPropagation();
    pendingPointerRef.current = {
      clientX: e.clientX,
      clientY: e.clientY,
      canvas: e.currentTarget,
    };
    if (pointerMoveRafRef.current != null) return;
    pointerMoveRafRef.current = requestAnimationFrame(() => {
      pointerMoveRafRef.current = null;
      const next = pendingPointerRef.current;
      pendingPointerRef.current = null;
      if (!next) return;
      processMouseMoveRef.current(next.clientX, next.clientY, next.canvas);
    });
  }, []);

  const handleMouseUp = (e?: React.MouseEvent<HTMLCanvasElement>) => {
    // Apply the last coalesced pointer sample before ending the gesture.
    if (pointerMoveRafRef.current != null) {
      cancelAnimationFrame(pointerMoveRafRef.current);
      pointerMoveRafRef.current = null;
      const pending = pendingPointerRef.current;
      pendingPointerRef.current = null;
      if (pending) processMouseMove(pending.clientX, pending.clientY, pending.canvas);
    }
    isMouseDownRef.current = false;
    lastBrushScreenRef.current = null;
    const start = fiboStartRef.current;
    fiboStartRef.current = null;
    if (activeDrawTool === "FIBO" && start && e &&
        Math.hypot(e.clientX - start.x, e.clientY - start.y) >= 5) {
      const rect = e.currentTarget.getBoundingClientRect();
      const end = pointToData(e.clientX - rect.left, e.clientY - rect.top);
      if (end) finishFibo(start.point, end);
    }

    const fastPreview = fastDragPreviewRef.current;
    const fastStartObj = dragRef.current.startObj;
    if (fastPreview && fastStartObj && fastPreview.id === fastStartObj.id) {
      const shiftPointOnce = (pt: Point): Point => {
        const sp = dataToPoint(pt); if (!sp) return pt;
        return screenToData(sp.x + fastPreview.dx, sp.y + fastPreview.dy) ?? pointToData(sp.x + fastPreview.dx, sp.y + fastPreview.dy) ?? pt;
      };
      objsRef.current = objsRef.current.map((o) => {
        if (o.id !== fastPreview.id) return o;
        if (fastStartObj.type === "RECT") return { ...fastStartObj, a: shiftPointOnce(fastStartObj.a), b: shiftPointOnce(fastStartObj.b) } as AnyObj;
        if (fastStartObj.type === "BRUSH" || fastStartObj.type === "PATH") return { ...fastStartObj, points: fastStartObj.points.map(shiftPointOnce) } as AnyObj;
        return o;
      });
      fastDragPreviewRef.current = null;
      fastDragStaticCanvasRef.current = null;
      fastDragMovingCanvasRef.current = null;
      const overlay = dragOverlayCanvasRef.current;
      if (overlay) {
        overlay.style.transform = "translate3d(0px,0px,0)";
        overlay.style.visibility = "hidden";
        const octx = overlay.getContext("2d");
        if (octx) {
          octx.setTransform(1, 0, 0, 1, 0, 0);
          octx.clearRect(0, 0, overlay.width, overlay.height);
        }
      }
      dragDirtyRef.current = true;
    }

    if (dragDirtyRef.current) {
      dragDirtyRef.current = false;
      // One React/storage commit after the drag is finished.
      setObjs([...objsRef.current]);
      if (dragRef.current.startObj?.type === "FIBO" || dragRef.current.startObj?.type === "TEXT") {
        try { localStorage.setItem(getStorageKey(symbol), JSON.stringify(objsRef.current)); } catch {}
      }
    }

    fastDragStaticCanvasRef.current = null;
    fastDragMovingCanvasRef.current = null;

    panCanvasRectRef.current = null;
    chartPanRef.current = {
      active: false,
      lastClientX: 0,
      lastClientY: 0,
      priceMin: null,
      priceMax: null,
    };

    dragRef.current = {
      id: null,
      last: null,
      mode: "move",
      startClientX: 0,
      startClientY: 0,
      startObj: null,
    };

    if (
      (activeDrawTool === "PATH" || activeDrawTool === "BRUSH") &&
      drawingPathRef.current.length > 1
    ) {
      addObj({
        ...makeBase(activeDrawTool),
        type: activeDrawTool,
        points: drawingPathRef.current,
      } as AnyObj);

      drawingPathRef.current = [];
      if (activeDrawTool !== "BRUSH") onDrawToolChange?.("SELECT");
    }
  };
  // Draggable Fibonacci editor. Position is UI-only and does not modify drawings.
  const [fiboPanelPos, setFiboPanelPos] = React.useState({ x: 20, y: 20 });
  const fiboPanelRef = React.useRef<HTMLDivElement | null>(null);
  const fiboPanelDragRef = React.useRef<{
    active: boolean;
    offsetX: number;
    offsetY: number;
  }>({ active: false, offsetX: 0, offsetY: 0 });

  const startFiboPanelDrag = React.useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest("button,input")) return;
    const panel = e.currentTarget.parentElement;
    if (!panel) return;
    const r = panel.getBoundingClientRect();
    fiboPanelDragRef.current = {
      active: true,
      offsetX: e.clientX - r.left,
      offsetY: e.clientY - r.top,
    };
    e.preventDefault();
    e.stopPropagation();
  }, []);

  React.useEffect(() => {
    const move = (e: MouseEvent) => {
      if (!fiboPanelDragRef.current.active) return;
      const wrap = wrapRef.current;
      if (!wrap) return;
      const r = wrap.getBoundingClientRect();
      const panelW = fiboPanelRef.current?.offsetWidth ?? Math.min(420, r.width);
      const panelH = fiboPanelRef.current?.offsetHeight ?? Math.min(620, r.height);
      setFiboPanelPos({
        x: Math.max(0, Math.min(r.width - panelW, e.clientX - r.left - fiboPanelDragRef.current.offsetX)),
        y: Math.max(0, Math.min(r.height - panelH, e.clientY - r.top - fiboPanelDragRef.current.offsetY)),
      });
    };
    const up = () => { fiboPanelDragRef.current.active = false; };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
    return () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
    };
  }, [wrapRef]);

  // Only the actually selected Fibonacci object may open this editor.
  // Previously LONG/SHORT matched regardless of selectedId (operator precedence),
  // making the panel impossible to close when a position drawing existed.
  const selectedFibo = objs.find(
    (o) => o.id === selectedId && o.type === "FIBO"
  );

  const openFiboEditor = (id: string) => {
    setSelectedId(id);
    setFiboInputValues({});
    setFiboEditorId(id);
  };
  const editorOpen = selectedFibo != null && selectedFibo.id === fiboEditorId;
  React.useEffect(() => {
    if (fiboEditorId && selectedId !== fiboEditorId) {
      setFiboEditorId(null);
      setFiboInputValues({});
    }
  }, [selectedId, fiboEditorId]);
  const fiboInputsValid = fiboLevels.every((level) =>
    parseFiboValue(fiboInputValues[level.id] ?? String(level.value)) != null);

  return (
    <>
      {textEditor && (
        <div data-fx-drawing-canvas="true" data-fx-settings-scroll
          className="absolute inset-0 z-[110] flex items-center justify-center bg-black/30 p-3 pointer-events-auto"
          onPointerDown={e => e.stopPropagation()}
          onMouseDown={e => e.stopPropagation()}
          onMouseUp={e => e.stopPropagation()}
          onDoubleClick={e => e.stopPropagation()}
          onWheel={e => e.stopPropagation()}
          onKeyDown={e => {
            e.stopPropagation();
            if (e.key === "Escape") { e.preventDefault(); closeTextEditor(); }
            else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); saveTextEditor(); }
          }}
        >
          <form role="dialog" aria-modal="true" aria-label="Notatka na wykresie"
            className="w-full max-w-[360px] max-h-full overflow-y-auto rounded-2xl border border-sky-400/40 bg-[#0b2440] p-4 text-slate-100 shadow-2xl"
            onSubmit={e => { e.preventDefault(); saveTextEditor(); }}
          >
            <div className="mb-3 flex items-center justify-between">
              <strong className="text-sm">{textEditor.id ? "Edytuj notatkę" : "Dodaj tekst"}</strong>
              <button type="button" aria-label="Zamknij" onClick={closeTextEditor} className="rounded px-2 py-1 text-slate-300 hover:bg-sky-900">✕</button>
            </div>
            <label className="block text-xs font-semibold text-sky-100" htmlFor="fx-chart-note">Tekst (maks. 5 wierszy)</label>
            <textarea autoFocus id="fx-chart-note" value={textEditor.text} placeholder="np. SELL – retest oporu"
              maxLength={TEXT_MAX_LENGTH} rows={3}
              onChange={e => { const text = noteLines(e.target.value).join("\n"); setTextEditor(prev => prev ? { ...prev, text } : prev); }}
              className="mt-1 w-full resize-y rounded-lg border border-sky-300/25 bg-[#071527] p-2 text-sm text-white outline-none focus:border-cyan-400"
            />
            <div className="mt-3 flex items-end justify-between gap-3">
              <div>
                <span className="text-xs font-semibold text-sky-100">Kolor</span>
                <div className="mt-1 flex flex-wrap gap-1.5">
                  {TEXT_COLORS.map(color => (
                    <button key={color} type="button" aria-label={`Kolor ${color}`} aria-pressed={textEditor.color === color}
                      onClick={() => setTextEditor(prev => prev ? { ...prev, color } : prev)}
                      className={`h-6 w-6 rounded-full border ${textEditor.color === color ? "ring-2 ring-white ring-offset-2 ring-offset-[#0b2440]" : "border-white/20"}`}
                      style={{ backgroundColor: color }} />
                  ))}
                </div>
              </div>
              <label className="flex flex-col gap-1 text-xs font-semibold text-sky-100">
                Rozmiar
                <select value={textEditor.fontSize} onChange={e => {
                  const fontSize = Number(e.target.value);
                  setTextEditor(prev => prev ? { ...prev, fontSize } : prev);
                }} className="rounded-lg border border-sky-300/25 bg-[#071527] px-2 py-1.5 text-sm text-white">
                  {TEXT_SIZES.map(size => <option key={size} value={size}>{size} px</option>)}
                </select>
              </label>
            </div>
            {textError && <p role="alert" className="mt-2 text-xs text-red-300">{textError}</p>}
            <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
              {textEditor.id && <button type="button" className="mr-auto rounded-lg px-2 py-2 text-xs text-red-300 hover:bg-red-950"
                onClick={() => {
                  if (!commitTextObjects(objsRef.current.filter(o => o.id !== textEditor.id))) return;
                  setSelectedId(null);
                  closeTextEditor();
                }}>Usuń</button>}
              <button type="button" onClick={closeTextEditor} className="rounded-lg border border-sky-300/25 px-3 py-2 text-xs font-semibold">Anuluj</button>
              <button type="submit" disabled={!textEditor.text.trim()} className="rounded-lg bg-sky-600 px-4 py-2 text-xs font-bold text-white hover:bg-sky-500 disabled:opacity-40">Zapisz</button>
            </div>
          </form>
        </div>
      )}
      {selectedFibo && !editorOpen && activeDrawTool === "SELECT" && (
        <button type="button" data-fx-drawing-canvas="true"
          className="absolute left-3 top-3 z-[100] rounded-lg border border-sky-400/40 bg-[#07111f] px-3 py-1.5 text-xs font-bold text-white"
          onPointerDown={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          onClick={() => openFiboEditor(selectedFibo.id)}>
          Ustawienia Fibo
        </button>
      )}
      {editorOpen && (
        <div
          ref={fiboPanelRef}
          data-fx-drawing-canvas="true"
          className="absolute z-[100] w-[420px] max-w-full max-h-full overflow-y-auto rounded-2xl border border-white/10 bg-[#07111f]/95 p-4 text-white shadow-2xl backdrop-blur"
          style={{ left: fiboPanelPos.x, top: fiboPanelPos.y, maxHeight: `calc(100% - ${fiboPanelPos.y}px)` }}
          onMouseDown={(e) => e.stopPropagation()}
          onPointerDown={(e) => e.stopPropagation()}
          onWheel={(e) => { if (!e.ctrlKey) e.stopPropagation(); }}
        >
          <div
            className="mb-4 flex cursor-move select-none items-center justify-between"
            onMouseDown={startFiboPanelDrag}
            title="Przeciągnij panel"
          >
            <h3 className="text-lg font-black">FIBONACCI</h3>

            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                fiboPanelDragRef.current.active = false;
                setFiboEditorId(null);
                setFiboInputValues({});
              }}
              onPointerDown={(e) => e.stopPropagation()}
              className="rounded-lg px-2 py-1 text-white/60 hover:bg-white/10 hover:text-white"
            >
              ✕
            </button>
          </div>

          <p className="mb-3 text-xs text-white/60">Wpisz wartość dziesiętną: 0.382 = 38.2, 1.272 = 127.2.</p>
          <div className="space-y-3">
            {fiboLevels.map((level) => (
              <div
                key={level.id}
                className="grid grid-cols-[20px_90px_minmax(0,1fr)_48px] items-center gap-2"
              >
                <input
                  type="checkbox"
                  checked={level.enabled}
                  onChange={(e) =>
                    setFiboLevels((prev) =>
                      prev.map((x) =>
                        x.id === level.id
                          ? {
                              ...x,
                              enabled: e.target.checked,
                            }
                          : x
                      )
                    )
                  }
                  className="h-4 w-4 accent-sky-500"
                />

                <input
                  type="text"
                  inputMode="decimal"
                  aria-label="Wartość poziomu Fibonacci"
                  value={fiboInputValues[level.id] ?? String(level.value)}
                  aria-invalid={parseFiboValue(fiboInputValues[level.id] ?? String(level.value)) == null}
                  onChange={(e) => {
                    const raw = e.target.value;
                    setFiboInputValues((prev) => ({ ...prev, [level.id]: raw }));
                    const value = parseFiboValue(raw);
                    if (value != null) setFiboLevels((prev) =>
                      prev.map((x) => x.id === level.id ? { ...x, value } : x));
                  }}
                  className="rounded-lg border border-white/10 bg-black/30 px-3 py-2 text-sm text-white outline-none focus:border-sky-400/40"
                />

                <input
                  type="text"
                  aria-label={`Opis poziomu ${level.value}`}
                  placeholder="Opis..."
                  maxLength={80}
                  value={level.description ?? ""}
                  onChange={(e) => setFiboLevels(prev => prev.map(x => x.id === level.id ? {...x, description: e.target.value} : x))}
                  className="min-w-0 rounded-lg border border-white/10 bg-black/30 px-2 py-2 text-sm text-white"
                />
                <input
                  type="color"
                  value={level.color}
                  onChange={(e) =>
                    setFiboLevels((prev) =>
                      prev.map((x) =>
                        x.id === level.id
                          ? {
                              ...x,
                              color: e.target.value,
                            }
                          : x
                      )
                    )
                  }
                  className="h-10 w-12 rounded-lg border border-white/10 bg-transparent"
                />
              </div>
            ))}
          </div>

   <div className="mt-4 grid grid-cols-3 gap-2">
  <button
    type="button"
    onClick={() =>
      setFiboLevels((prev) => [
        ...prev,
        {
          id: crypto.randomUUID(),
          value: 1.618,
          enabled: true,
          color: "#a855f7",
        },
      ])
    }
    className="rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-sm font-bold hover:bg-white/10"
  >
    + Level
  </button>

  <button
    type="button"
    onClick={() => {
      setFiboInputValues({});
      setFiboLevels(DEFAULT_FIBO_LEVELS);
    }}
    className="rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-sm font-bold hover:bg-white/10"
  >
    Reset
  </button>

  <button
    type="button"
    disabled={!fiboInputsValid}
    onClick={(e) => {
      e.preventDefault();
      e.stopPropagation();
      if (!fiboInputsValid) return;

      // Persist the exact values currently visible in the Fibonacci editor.
      try {
        localStorage.setItem(
          FIBO_LEVELS_STORAGE_KEY,
          JSON.stringify(fiboLevels)
        );
      } catch {}

      // Force the canvas to repaint immediately so enabled/disabled levels,
      // values and colours are visible without another click.
      // Save also finishes editing, matching the user's expectation that
      // clicking the button actually commits the panel changes.
      setFiboEditorId(null);
      setFiboInputValues({});
      requestAnimationFrame(draw);
    }}
    onPointerDown={(e) => {
      // Prevent the chart/drawing canvas underneath the floating panel from
      // swallowing the click before React receives it.
      e.stopPropagation();
    }}
    className="rounded-xl border border-emerald-400/20 bg-emerald-500/10 px-3 py-2 text-sm font-bold text-emerald-100 hover:bg-emerald-500/20 disabled:opacity-40"
  >
    Save
  </button>
</div>
{!fiboInputsValid && <p className="mt-2 text-xs text-amber-300">Wpisz poprawną wartość każdego poziomu.</p>}

          <button
            type="button"
            onClick={() => {
              const next = objsRef.current.filter((x) => x.id !== selectedId);
              objsRef.current = next;
              setObjs(next);
              try { localStorage.setItem(getStorageKey(symbol), JSON.stringify(next)); } catch {}
              setFiboEditorId(null);
              setSelectedId(null);
            }}
            className="mt-3 w-full rounded-xl border border-red-400/20 bg-red-500/10 px-3 py-2 text-sm font-bold text-red-100 hover:bg-red-500/20"
          >
            Delete Fibonacci
          </button>
        </div>
      )}

<canvas
  ref={dragOverlayCanvasRef}
  className="absolute inset-0 z-[21]"
  style={{
    pointerEvents: "none",
    touchAction: "none",
    visibility: "hidden",
    willChange: "transform",
    transform: "translate3d(0px,0px,0)",
  }}
/>

<canvas
  ref={canvasRef}
  data-fx-drawing-canvas="true"
  className="absolute inset-0 z-[20]"
  style={{
    pointerEvents: "auto",
    touchAction: "none",
    willChange: "transform",
    // Bez „łapki”. SELECT ma taki sam kursor/crosshair jak Alpha.
    cursor: activeDrawTool === "SELECT"
      ? dragRef.current.id || chartPanRef.current.active
        ? "grabbing"
        : hoverId
          ? "grab"
          : "crosshair"
      : "crosshair",
  }}
  onWheel={(e) => {
    if (e.ctrlKey) return; // Browser page zoom.
    e.stopPropagation();
    e.preventDefault();
    if (!Number.isFinite(e.deltaY) || e.deltaY === 0) return;

    const chart = chartRef.current;
    if (!chart) return;

    try {
      const scale = chart.timeScale();
      const range = scale.getVisibleLogicalRange();

      if (!range) return;

      const rect = e.currentTarget.getBoundingClientRect();
      const mouseX = Math.max(
        0,
        Math.min(
          e.clientX - rect.left,
          scale.width()
        )
      );

      const ratio =
        scale.width() > 0
          ? mouseX / scale.width()
          : 0.5;

      const span =
        range.to - range.from;

      onManualPanStart?.();
      const factor = e.deltaY > 0 ? 1.12 : 0.88;
      const nextSpan = Math.max(8, Math.min(5000, span * factor));
      const anchor = range.from + span * ratio;
      scale.setVisibleLogicalRange({ from: anchor - nextSpan * ratio, to: anchor + nextSpan * (1 - ratio) });
      // Lightweight Charts applies the new logical range asynchronously.
      // Redraw the market-coordinate overlay for a few frames so ENTRY/SL/TP
      // and drawings stay locked to their TIME + PRICE while wheel-zooming.
      requestAnimationFrame(() => {
        draw();
        requestAnimationFrame(() => {
          draw();
          requestAnimationFrame(draw);
        });
      });
    } catch {}
  }}
  onMouseDown={handleMouseDown}
  onMouseMove={handleMouseMove}
  onMouseUp={(e) => { e.stopPropagation(); handleMouseUp(e); }}
  onDoubleClick={(e) => {
    if (activeDrawTool !== "SELECT") return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left, y = e.clientY - rect.top;
    const id = findHitHandle(x, y)?.id ?? findHitObject(x, y);
    const hit = objsRef.current.find(o => o.id === id);
    if (hit?.type === "FIBO") {
      e.stopPropagation();
      openFiboEditor(hit.id);
    } else if (hit?.type === "TEXT") {
      e.stopPropagation();
      setSelectedId(hit.id);
      setTextError("");
      setTextEditor({ id: hit.id, anchor: hit.anchor, text: hit.text, color: hit.color, fontSize: noteFontSize(hit.fontSize) });
    }
  }}
  onMouseLeave={(e) => { e.stopPropagation();
    if (isMouseDownRef.current) handleMouseUp();
    setHoverIdFast(null);
  }}
/>
    </>
  );
}