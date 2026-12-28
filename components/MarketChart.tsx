"use client";

// FX TRADE VANTAGE-SMOOTH V5.1: stable viewport/RENKO + low-latency interaction.

import React from "react";
import { DEFAULT_RIBBON, RIBBON_TFS, RIBBON_SECONDS, computeTrendRibbon, projectTrendRibbon, normalizeRibbonSettings, type RibbonSettings, type RibbonBar, type RibbonResult, type RibbonMarker, type RibbonDisplayBar, type RibbonTf } from "../lib/fx-scanner/trend-ribbon";
import { DEFAULT_FORMATION_V5, detectFormationV5, projectV5Renko, type FormationV5Settings, type FormationV5Signal } from "../lib/fx-scanner/formations-v5";
import { DEFAULT_FORMATION_V2, detectFormationV2, detectV2FvgReactions, V2_FVG_INPUT_BARS, V2_FVG_BOX_BARS, type V2Settings, type V2FvgReactionResult } from "../lib/fx-scanner/formations-v2";
import { chartSyncKey, type OscillatorChartSnapshot, type SyncCandle } from "./oscillator-chart-sync";
import DrawingsLayer, { type DrawTool, type TradeZoneCanvasSpec } from "./DrawingsLayer";
import {
  createChart,
  CrosshairMode,
  LineStyle,
  type IChartApi,
  type ISeriesApi,
  type CandlestickData,
  type LineData,
  type UTCTimestamp,
  type SeriesMarker,
} from "lightweight-charts";
/* =========================
   TYPES
========================= */
export type Zone = {
  label: "ENTRY" | "SL" | "TP1" | "TP2" | "TP3";
  from: number;
  to: number;
};

export type Levels = {
  side?: "BUY" | "SELL";
  entry: number;
  sl: number;
  tps?: number[];
  tp?: number;
  rr?: number;
  zones?: Zone[];
};

export type AnalysisZone = {
  id: string;
  kind: "DEMAND" | "SUPPLY";
  from: number;
  to: number;
  startTime: UTCTimestamp;
  endTime?: UTCTimestamp;
  label?: string;
};

export type AnalysisLine = {
  id: string;
  fromTime: UTCTimestamp;
  fromPrice: number;
  toTime: UTCTimestamp;
  toPrice: number;
  label?: string;
};

export type EmaConfig = {
  period: number;
  color: string;
  width: 1 | 2 | 3 | 4;
};

export type BbConfig = {
  enabled: boolean;
  length: number;
  maType: "SMA" | "EMA";
  source: "close";
  stdDev: number;
  offset: number;
  colors?: { upper?: string; basis?: string; lower?: string };
  widths?: {
    upper?: 1 | 2 | 3 | 4;
    basis?: 1 | 2 | 3 | 4;
    lower?: 1 | 2 | 3 | 4;
  };
  background?: {
    enabled?: boolean;
    color?: string;
    opacity?: number;
  };
};

type Props = {
  symbol: string;
  tf?: string;
  candles: CandlestickData[];
  liveCandle?: CandlestickData | null;
  emaConfigs?: EmaConfig[];
  showEma?: boolean;
  emaPeriod?: number;
  bbConfig?: BbConfig;
  heikinAshi?: boolean;
  renko?: boolean;
  renkoCandles?: CandlestickData[];
  renkoSourceTf?: string;
  renkoBoxSize?: number;
  renkoPmoFilter?: boolean;
  showTradeLines?: boolean;
  levels?: Levels;
  height?: number;
  pricePrecision?: number;
  showEntryTimeMarker?: boolean;
  highlightTime?: UTCTimestamp | null;

  // 🔥 DODAJ TO:
  activeDrawTool?: DrawTool;
  onDrawToolChange?: (tool: DrawTool) => void;
  showSignalPanel?: boolean;
  supertrendEnabled?: boolean;
  supertrendPeriod?: number;
  supertrendMultiplier?: number;
  supertrendUpLineEnabled?: boolean;
  supertrendDownLineEnabled?: boolean;
  supertrendUpBackground?: boolean;
  supertrendDownBackground?: boolean;
  supertrendUpColor?: string;
  supertrendDownColor?: string;
  ribbonEnabled?: boolean;
  ribbonSettings?: Readonly<RibbonSettings>;
  ribbonMtf?: Partial<Record<RibbonTf, readonly RibbonBar[]>>;
  patternsEnabled?: boolean;
  formationMode?: "V2" | "V3" | "V5";
  formationV2Settings?: Readonly<V2Settings>;
  formationV5Settings?: Readonly<FormationV5Settings>;
  fullscreenMode?: boolean;
  analysisZones?: AnalysisZone[];
  analysisLines?: AnalysisLine[];
  onVisibleTimeRangeChange?: (range: { from: number; to: number } | null) => void;
  onCrosshairTimeChange?: (time: number | null) => void;
  externalCrosshairTime?: number | null;
  onVisibleLogicalRangeChange?: (range: { from: number; to: number } | null) => void;
  onChartPlotWidthChange?: (plotWidth: number) => void;
  onOscillatorSnapshot?: (snapshot: OscillatorChartSnapshot) => void;
};

/* =========================
   HELPERS (time / normalize)
========================= */
type BusinessDayLike = { year: number; month: number; day: number };

function isBusinessDayLike(x: unknown): x is BusinessDayLike {
  return (
    !!x &&
    typeof x === "object" &&
    "year" in x &&
    "month" in x &&
    "day" in x &&
    typeof (x as { year: unknown }).year === "number" &&
    typeof (x as { month: unknown }).month === "number" &&
    typeof (x as { day: unknown }).day === "number"
  );
}

function toUTCTimestamp(t: unknown): UTCTimestamp {
  if (typeof t === "number" && Number.isFinite(t) && t > 1e12) {
    return Math.floor(t / 1000) as UTCTimestamp;
  }
  if (typeof t === "number" && Number.isFinite(t)) {
    return Math.floor(t) as UTCTimestamp;
  }
  if (t instanceof Date) return Math.floor(t.getTime() / 1000) as UTCTimestamp;

  if (typeof t === "string") {
    const ms = Date.parse(t);
    if (Number.isFinite(ms)) return Math.floor(ms / 1000) as UTCTimestamp;
  }

  if (isBusinessDayLike(t)) {
    const ms = Date.UTC(t.year, t.month - 1, t.day);
    return Math.floor(ms / 1000) as UTCTimestamp;
  }

  if (t && typeof t === "object") {
    const obj = t as any;
    const maybe =
      obj?.timestamp ??
      obj?.time ??
      obj?.t ??
      obj?.T ??
      obj?.openTime ??
      obj?.open_time ??
      obj?.startTime ??
      obj?.start_time;

    if (typeof maybe === "number" && Number.isFinite(maybe)) {
      return (maybe > 1e12 ? Math.floor(maybe / 1000) : Math.floor(maybe)) as UTCTimestamp;
    }

    if (typeof maybe === "string") {
      const ms = Date.parse(maybe);
      if (Number.isFinite(ms)) return Math.floor(ms / 1000) as UTCTimestamp;
    }
  }

  return Math.floor(Date.now() / 1000) as UTCTimestamp;
}

function formatChartDateTime(time: unknown) {
  try {
    const ts = toUTCTimestamp(time);
    return new Intl.DateTimeFormat(undefined, {
      day: "2-digit",
      month: "2-digit",
      year: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(new Date(Number(ts) * 1000));
  } catch {
    return "";
  }
}

function formatChartAxisTime(time: unknown) {
  try {
    const ts = toUTCTimestamp(time);
    return new Intl.DateTimeFormat(undefined, {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(new Date(Number(ts) * 1000));
  } catch {
    return "";
  }
}

function toNum(x: unknown) {
  const n = Number(x);
  return Number.isFinite(n) ? n : 0;
}

function normalizeCandle(c: CandlestickData): CandlestickData {
  const anyC = c as any;
  return {
    ...c,
    time: toUTCTimestamp(anyC.time),
    open: toNum(anyC.open),
    high: toNum(anyC.high),
    low: toNum(anyC.low),
    close: toNum(anyC.close),
  };
}

function ensureStrictlyIncreasingTimes(arr: CandlestickData[]): CandlestickData[] {
  if (!arr.length) return arr;

  const out = [...arr];
  let prev = out[0].time as number;

  if (!Number.isFinite(prev)) {
    prev = Math.floor(Date.now() / 1000);
    out[0] = { ...out[0], time: prev as UTCTimestamp };
  }

  for (let i = 1; i < out.length; i++) {
    let t = out[i].time as number;
    if (!Number.isFinite(t)) t = prev + 1;
    if (t <= prev) t = prev + 1;
    out[i] = { ...out[i], time: t as UTCTimestamp };
    prev = t;
  }

  return out;
}

function normalizeCandles(arr: CandlestickData[]): CandlestickData[] {
  const out = (arr ?? []).map(normalizeCandle);
  out.sort((a, b) => (a.time as number) - (b.time as number));

  const map = new Map<number, CandlestickData>();
  for (const c of out) map.set(c.time as number, c);

  const deduped = Array.from(map.values()).sort(
    (a, b) => (a.time as number) - (b.time as number)
  );

  return ensureStrictlyIncreasingTimes(deduped);
}

function guessPrecision(symbol: string, lastPrice: number) {
  const s = symbol.toUpperCase();
  // Crypto pairs such as BTCUSD/ETHUSD have six letters too; they are not FX pairs.
  if (/^(BTC|ETH|SOL|BNB|XRP|ADA|DOGE)(USD|USDT)$/.test(s)) {
    return Math.abs(lastPrice) >= 1000 ? 2 : Math.abs(lastPrice) >= 1 ? 4 : 6;
  }
  const looksForex = /^[A-Z]{6}$/.test(s) && !s.endsWith("USDT");
  if (looksForex) return 5;

  const p = Math.abs(lastPrice);
  if (!Number.isFinite(p) || p <= 0) return 4;
  if (p < 0.01) return 7;
  if (p < 0.1) return 6;
  if (p < 1) return 5;
  if (p < 10) return 4;
  if (p < 100) return 3;
  return 2;
}

function minMoveFromPrecision(precision: number) {
  return Math.pow(10, -precision);
}

function hexToRgba(hex: string, a = 0.95) {
  const h = (hex ?? "").replace("#", "").trim();
  if (h.length !== 6) return `rgba(226,232,240,${a})`;
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  if (![r, g, b].every((x) => Number.isFinite(x))) {
    return `rgba(226,232,240,${a})`;
  }
  return `rgba(${r},${g},${b},${a})`;
}

function formatPrice(value: number, precision = 2) {
  return Number(value).toLocaleString("en-US", {
    minimumFractionDigits: precision,
    maximumFractionDigits: precision,
  });
}

function rightUiReservePx(rightPadOn: boolean) {
  const DRAW_PANEL_W = 180;
  const BASE = rightPadOn ? 120 : 90;
  return BASE + DRAW_PANEL_W;
}

/* =========================
   INDICATORS
========================= */
function calcEMA(values: number[], period: number) {
  const k = 2 / (period + 1);
  let e = values[0] ?? 0;
  const out: number[] = [];
  for (let i = 0; i < values.length; i++) {
    const v = values[i] ?? 0;
    e = i === 0 ? v : v * k + e * (1 - k);
    out.push(e);
  }
  return out;
}

function calcSMA(values: number[], period: number) {
  const out: number[] = new Array(values.length).fill(NaN);
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i] ?? 0;
    if (i >= period) sum -= values[i - period] ?? 0;
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

function rollingStd(values: number[], period: number) {
  const out: number[] = new Array(values.length).fill(NaN);
  let sum = 0;
  let sumSq = 0;

  for (let i = 0; i < values.length; i++) {
    const v = values[i] ?? 0;
    sum += v;
    sumSq += v * v;

    if (i >= period) {
      const old = values[i - period] ?? 0;
      sum -= old;
      sumSq -= old * old;
    }

    if (i >= period - 1) {
      const mean = sum / period;
      const variance = Math.max(0, sumSq / period - mean * mean);
      out[i] = Math.sqrt(variance);
    }
  }
  return out;
}

function clampInt(v: number, min: number, max: number) {
  const n = Math.floor(Number(v));
  if (!Number.isFinite(n)) return min;
  return Math.max(min, Math.min(max, n));
}

function buildBbLines(safe: CandlestickData[], bb: BbConfig, prec: number) {
  const len = clampInt(bb.length, 2, 500);
  const std = Number(bb.stdDev);
  const offset = clampInt(bb.offset ?? 0, -500, 500);

  const closes = safe.map((c) => toNum((c as any).close));
  const basisArr = bb.maType === "EMA" ? calcEMA(closes, len) : calcSMA(closes, len);
  const stdArr = rollingStd(closes, len);

  const upper: LineData[] = [];
  const basis: LineData[] = [];
  const lower: LineData[] = [];

  for (let i = 0; i < safe.length; i++) {
    const b = basisArr[i];
    const s = stdArr[i];
    if (!Number.isFinite(b) || !Number.isFinite(s)) continue;

    const j = i + offset;
    if (j < 0 || j >= safe.length) continue;

    const t = safe[j].time as UTCTimestamp;
    const u = b + std * s;
    const l = b - std * s;

    upper.push({ time: t, value: Number(u.toFixed(Math.min(prec + 1, 8))) });
    basis.push({ time: t, value: Number(b.toFixed(Math.min(prec + 1, 8))) });
    lower.push({ time: t, value: Number(l.toFixed(Math.min(prec + 1, 8))) });
  }

  return { upper, basis, lower };
}

/* =========================
   HEIKIN ASHI
========================= */
function toHeikinAshi(src: CandlestickData[]): CandlestickData[] {
  if (!src.length) return [];
  const out: CandlestickData[] = [];

  const first = src[0] as any;
  let haOpen = (toNum(first.open) + toNum(first.close)) / 2;
  let haClose =
    (toNum(first.open) + toNum(first.high) + toNum(first.low) + toNum(first.close)) / 4;

  let haHigh = Math.max(toNum(first.high), haOpen, haClose);
  let haLow = Math.min(toNum(first.low), haOpen, haClose);

  out.push({
    time: first.time,
    open: haOpen,
    high: haHigh,
    low: haLow,
    close: haClose,
  });

  for (let i = 1; i < src.length; i++) {
    const c = src[i] as any;
    const o = toNum(c.open);
    const h = toNum(c.high);
    const l = toNum(c.low);
    const cl = toNum(c.close);

    const nextClose = (o + h + l + cl) / 4;
    const nextOpen = (haOpen + haClose) / 2;
    const nextHigh = Math.max(h, nextOpen, nextClose);
    const nextLow = Math.min(l, nextOpen, nextClose);

    haOpen = nextOpen;
    haClose = nextClose;

    out.push({
      time: c.time,
      open: nextOpen,
      high: nextHigh,
      low: nextLow,
      close: nextClose,
    });
  }

  return ensureStrictlyIncreasingTimes(out);
}

/* =========================
   RENKO
========================= */
function calcATR14Simple(candles: CandlestickData[]) {
  const period = 14;
  if (candles.length < period + 2) return 0;

  const trs: number[] = [];
  for (let i = 1; i < candles.length; i++) {
    const prev = candles[i - 1] as any;
    const cur = candles[i] as any;
    const tr = Math.max(
      Number(cur.high) - Number(cur.low),
      Math.abs(Number(cur.high) - Number(prev.close)),
      Math.abs(Number(cur.low) - Number(prev.close))
    );
    trs.push(tr);
  }

  let atr = trs.slice(0, period).reduce((a, v) => a + v, 0) / period;
  for (let i = period; i < trs.length; i++) {
    atr = (atr * (period - 1) + trs[i]) / period;
  }
  return atr;
}

function autoRenkoBoxSize(safeRaw: CandlestickData[]) {
  const last = safeRaw[safeRaw.length - 1] as any;
  const lastClose = Number(last?.close ?? 0);
  const atr = calcATR14Simple(safeRaw);

  // M1 Forex: poprzedni floor 0.1% ceny dawał dla GBPUSD box ok. 10-12 pips,
  // przez co na M1 często nie było żadnej cegły. AUTO opiera się teraz na ATR
  // bieżącego TF; mały fallback działa tylko wtedy, gdy ATR nie jest jeszcze gotowy.
  if (Number.isFinite(atr) && atr > 0) return atr * 0.8;
  return Math.max(Math.abs(lastClose) * 0.0001, 1e-8);
}

// Keep original market timestamps separate from chart timestamps. Multiple
// bricks from one source candle need unique display times, but share its origin.
type FormationDisplayBar = CandlestickData & {
  renkoSourceTime?: number;
  renkoCoverageStart?: number;
  renkoForming?: boolean;
};

function toRenkoCandles(safeRaw: CandlestickData[], boxSize: number): CandlestickData[] {
  if (!safeRaw.length) return [];

  const box = Math.max(Number(boxSize) || 0, 0);
  if (!box || !Number.isFinite(box)) return safeRaw;

  const out: FormationDisplayBar[] = [];
  const first = safeRaw[0] as any;
  const coverageStart = Number(first.time);
  let lastClose = Number(first.close);
  let lastBrickTime = Number(first.time) || Math.floor(Date.now() / 1000);

  // Cegła dostaje rzeczywisty czas świecy/ticku, który ją utworzył.
  // Gdy jeden tick tworzy kilka cegieł, kolejne dostają +1 s tylko po to,
  // by lightweight-charts zachował unikalny, rosnący timestamp.
  const brickTime = (sourceTime: number) => {
    const actual = Number.isFinite(sourceTime) ? Math.floor(sourceTime) : lastBrickTime + 1;
    lastBrickTime = Math.max(actual, lastBrickTime + 1);
    return lastBrickTime as UTCTimestamp;
  };

  for (let i = 1; i < safeRaw.length; i++) {
    const c = safeRaw[i] as any;
    const price = Number(c.close);
    const sourceTime = Number(c.time);

    while (price >= lastClose + box) {
      const open = lastClose;
      const close = lastClose + box;
      out.push({ time: brickTime(sourceTime), open, high: close, low: open, close, renkoSourceTime: sourceTime, renkoCoverageStart: coverageStart, renkoForming: false });
      lastClose = close;
    }

    while (price <= lastClose - box) {
      const open = lastClose;
      const close = lastClose - box;
      out.push({ time: brickTime(sourceTime), open, high: open, low: close, close, renkoSourceTime: sourceTime, renkoCoverageStart: coverageStart, renkoForming: false });
      lastClose = close;
    }
  }

  // LIVE forming brick: pokazuje dokładnie aktualną cenę/tick nawet zanim cena
  // przejdzie pełny Box Size. Dzięki temu RENKO i zwykłe candles mają tę samą
  // bieżącą cenę i czas. EMA/BB/SuperTrend dostają ten sam safeForChart.
  const live = safeRaw[safeRaw.length - 1] as any;
  const livePrice = Number(live?.close);
  const liveTime = Number(live?.time);
  if (Number.isFinite(livePrice)) {
    const delta = livePrice - lastClose;
    if (Math.abs(delta) > 1e-12) {
      const t = Math.max(Math.floor(liveTime || 0), lastBrickTime + 1) as UTCTimestamp;
      out.push({
        time: t,
        open: lastClose,
        high: Math.max(lastClose, livePrice),
        low: Math.min(lastClose, livePrice),
        close: livePrice,
        renkoSourceTime: liveTime,
        renkoCoverageStart: coverageStart,
        renkoForming: true,
      });
    }
  }

  if (!out.length) {
    const p = Number(live?.close);
    out.push({
      time: (Number(live?.time) || lastBrickTime) as UTCTimestamp,
      open: p,
      high: p,
      low: p,
      close: p,
      renkoSourceTime: Number(live?.time),
      renkoCoverageStart: coverageStart,
      renkoForming: true,
    });
  }

  return ensureStrictlyIncreasingTimes(out);
}

/* =========================
   SUPERTREND
========================= */
function buildSupertrendLines(
  safe: CandlestickData[],
  period = 10,
  multiplier = 3,
  prec = 6
) {
  const up: any[] = [];
  const down: any[] = [];

  if (safe.length < period + 2) {
    return { up, down };
  }

  const tr: number[] = new Array(safe.length).fill(0);

  for (let i = 1; i < safe.length; i++) {
    const prev = safe[i - 1] as any;
    const cur = safe[i] as any;

    tr[i] = Math.max(
      toNum(cur.high) - toNum(cur.low),
      Math.abs(toNum(cur.high) - toNum(prev.close)),
      Math.abs(toNum(cur.low) - toNum(prev.close))
    );
  }

  // Wilder / RMA ATR, zgodnie z ta.supertrend() z TradingView.
  const atr: number[] = new Array(safe.length).fill(NaN);

  let seed = 0;
  for (let i = 1; i <= period; i++) {
    seed += tr[i] ?? 0;
  }

  atr[period] = seed / period;

  for (let i = period + 1; i < safe.length; i++) {
    atr[i] =
      (atr[i - 1] * (period - 1) + tr[i]) /
      period;
  }

  const finalUpper: number[] =
    new Array(safe.length).fill(NaN);

  const finalLower: number[] =
    new Array(safe.length).fill(NaN);

  const trendUp: boolean[] =
    new Array(safe.length).fill(true);

  for (let i = period; i < safe.length; i++) {
    const cur = safe[i] as any;

    const hl2 =
      (toNum(cur.high) + toNum(cur.low)) / 2;

    const basicUpper =
      hl2 + multiplier * atr[i];

    const basicLower =
      hl2 - multiplier * atr[i];

    if (i === period) {
      finalUpper[i] = basicUpper;
      finalLower[i] = basicLower;
      trendUp[i] = toNum(cur.close) >= hl2;
    } else {
      const prev = safe[i - 1] as any;

      finalUpper[i] =
        basicUpper < finalUpper[i - 1] ||
        toNum(prev.close) > finalUpper[i - 1]
          ? basicUpper
          : finalUpper[i - 1];

      finalLower[i] =
        basicLower > finalLower[i - 1] ||
        toNum(prev.close) < finalLower[i - 1]
          ? basicLower
          : finalLower[i - 1];

      if (!trendUp[i - 1]) {
        trendUp[i] =
          toNum(cur.close) > finalUpper[i];
      } else {
        trendUp[i] =
          !(toNum(cur.close) < finalLower[i]);
      }
    }

    const t = safe[i].time as UTCTimestamp;
    const decimals =
      Math.min(Math.max(prec + 1, 2), 8);

    const changedDirection =
      i > period &&
      trendUp[i] !== trendUp[i - 1];

    // TradingView używa plot.style_linebr.
    // Na świecy zmiany trendu wstawiamy NA dla OBU linii.
    // Dzięki temu stara linia kończy się przed zmianą, a nowa
    // zaczyna od następnej świecy i zostaje wyraźna luka.
    if (changedDirection) {
      up.push({ time: t });
      down.push({ time: t });
      continue;
    }

    if (trendUp[i]) {
      up.push({
        time: t,
        value: Number(
          finalLower[i].toFixed(decimals)
        ),
      });

      down.push({ time: t });
    } else {
      up.push({ time: t });

      down.push({
        time: t,
        value: Number(
          finalUpper[i].toFixed(decimals)
        ),
      });
    }
  }

  return { up, down };
}

/* =========================
   CANDLE PATTERNS
========================= */
type CandlePattern = {
  time: UTCTimestamp;
  confirmedThrough: UTCTimestamp;
  setup?: FormationV5Signal["setup"];
  bosThrough?: UTCTimestamp; // V3 only: closed structural breakout before retest
  label: string;
  side: "BUY" | "SELL" | "NEUTRAL";
  price: number;
  structureBoundary: number; // preceding HH (BUY) or LL (SELL)
  confirmationLevel: number; // frozen local corrective breakout level
};

const FORMATION_EMA_PERIOD = 200;

// Use only completed market candles, not synthetic HA/Renko prices.
const FORMATION_TF_SECONDS: Record<string, number> = {
  M1: 60, M5: 300, M15: 900, M30: 1800, H1: 3600, H4: 14400, D1: 86400,
};

function closedFormationCandles(source: CandlestickData[], tf?: string): CandlestickData[] {
  if (!source.length) return source;
  const seconds = FORMATION_TF_SECONDS[(tf ?? "").toUpperCase()];
  const lastTime = Number(source[source.length - 1].time);
  // Unknown timeframe: wait for the next bar rather than accepting a live bar.
  if (!seconds || !Number.isFinite(lastTime) || lastTime + seconds > Date.now() / 1000) {
    return source.slice(0, -1);
  }
  return source;
}

// FORMATIONS PRO V2. All modes share these raw, closed-OHLC decisions.
const FORMATION_SWING = 3;
const FORMATION_MAX_CONFIRM_BARS = 8; // pivot + 3 right bars, up to 5 more
const FORMATION_MIN_SWING_ATR = 0.25;
const FORMATION_MIN_PULLBACK_ATR = 1;
const FORMATION_COOLDOWN_BARS = 5;

function detectCandlePatterns(candles: CandlestickData[]): CandlePattern[] {
  const out: CandlePattern[] = [];
  if (candles.length < FORMATION_EMA_PERIOD + FORMATION_SWING) return out;
  const ema200 = calcEMA(candles.map(c => toNum(c.close)), FORMATION_EMA_PERIOD);
  const { atr } = formationTrendMetrics(candles);
  const high = (i: number) => Number(candles[i].high);
  const low = (i: number) => Number(candles[i].low);
  const close = (i: number) => Number(candles[i].close);
  const highs: number[] = [];
  const lows: number[] = [];
  for (let i = FORMATION_SWING; i + FORMATION_SWING < candles.length; i++) {
    let isHigh = true, isLow = true;
    for (let j = i - FORMATION_SWING; j <= i + FORMATION_SWING; j++) {
      if (j === i) continue;
      if (!(high(i) > high(j))) isHigh = false;
      if (!(low(i) < low(j))) isLow = false;
    }
    if (isHigh) highs.push(i);
    if (isLow) lows.push(i);
  }
  const candidates: Array<{ signal: CandlePattern; confirmation: number; impulse: number }> = [];

  const scan = (side: "BUY" | "SELL", pivots: number[], impulses: number[]) => {
    const sign = side === "BUY" ? 1 : -1;
    const pivotPrice = side === "BUY" ? low : high;
    const impulsePrice = side === "BUY" ? high : low;
    let pos = -1;
    for (let k = 1; k < pivots.length; k++) {
      const pivot = pivots[k], previousPivot = pivots[k - 1];
      while (pos + 1 < impulses.length && impulses[pos + 1] < pivot) pos++;
      if (pos < 1 || pivot < FORMATION_EMA_PERIOD - 1) continue;
      const impulse = impulses[pos], previousImpulse = impulses[pos - 1];
      if (impulse <= previousPivot) continue;

      // HH/HL or LL/LH, with a small volatility-scaled separation to
      // avoid labeling almost equal extrema inside a narrow range.
      const a = atr[pivot], price = pivotPrice(pivot), boundary = impulsePrice(impulse);
      if (!(a > 0) || !Number.isFinite(a) || !Number.isFinite(ema200[pivot])) continue;
      if (sign * (boundary - impulsePrice(previousImpulse)) < a * FORMATION_MIN_SWING_ATR ||
          sign * (price - pivotPrice(previousPivot)) < a * FORMATION_MIN_SWING_ATR ||
          sign * (boundary - price) < a * FORMATION_MIN_PULLBACK_ATR ||
          !(sign * (price - ema200[pivot]) > 0)) continue;

      // Break of the LOCAL corrective leg, not necessarily of the old HH/LL.
      // Freeze the level using the pivot and at most two preceding correction
      // candles, never an impulse candle or a future candle.
      let trigger = impulsePrice(pivot);
      for (let j = Math.max(impulse + 1, pivot - 2); j < pivot; j++) {
        const value = impulsePrice(j);
        if (sign * (value - trigger) > 0) trigger = value;
      }
      const last = Math.min(pivot + FORMATION_MAX_CONFIRM_BARS, candles.length - 1);
      for (let j = pivot + 1; j <= last; j++) {
        // Cancel if the pivot fails, or the real closing price loses EMA200.
        // Never allow a later recovery to resurrect this invalid setup.
        if (!(sign * (pivotPrice(j) - price) >= 0) ||
            !(sign * (close(j) - ema200[j]) > 0)) break;
        // A wick is not confirmation. The first closed price beyond the
        // frozen trigger after all three right bars is the actual signal.
        if (j < pivot + FORMATION_SWING || !(sign * (close(j) - trigger) > 0)) continue;
        candidates.push({
          signal: {
            time: candles[pivot].time as UTCTimestamp,
            confirmedThrough: candles[j].time as UTCTimestamp,
            label: side, side, price, structureBoundary: boundary,
            confirmationLevel: trigger,
          },
          confirmation: j, impulse,
        });
        break;
      }
    }
  };
  scan("BUY", lows, highs);
  scan("SELL", highs, lows);

  // Deterministic chronological acceptance. One label per impulse and a
  // five-bar cooldown. Conflicting simultaneous confirmations are ignored.
  candidates.sort((a, b) => a.confirmation - b.confirmation ||
    Number(a.signal.time) - Number(b.signal.time));
  let lastConfirmation = -Infinity;
  const usedImpulses = new Set<string>();
  for (let i = 0; i < candidates.length;) {
    let end = i + 1;
    while (end < candidates.length && candidates[end].confirmation === candidates[i].confirmation) end++;
    const candidate = candidates[i];
    const group = candidates.slice(i, end);
    const key = `${candidate.signal.side}|${candidate.impulse}`;
    if (group.every(c => c.signal.side === candidate.signal.side) &&
        candidate.confirmation - lastConfirmation >= FORMATION_COOLDOWN_BARS &&
        !usedImpulses.has(key)) {
      out.push(candidate.signal);
      usedImpulses.add(key);
      lastConfirmation = candidate.confirmation;
    }
    i = end;
  }
  return out;
}

// FORMATIONS PRO V3 TEST (M1/M5). Keep V2 as the default until this is validated.
// Fixed initial policy; all thresholds use already-closed real OHLC.
const FORMATION_V3_BOS_BARS = 12;
const FORMATION_V3_RETEST_BARS = 6;
const FORMATION_V3_SLOPE_BARS = 10;
const FORMATION_V3_SLOPE_ATR = 0.10;
const FORMATION_V3_BOS_ATR = 0.10;
const FORMATION_V3_RETEST_ATR = 0.25;
const FORMATION_V3_ROOM_R = 1.5;
const FORMATION_V3_ROOM_LOOKBACK = 150;
const FORMATION_V3_RISK_BUFFER_ATR = 0.8;

function aggregateFormationM5(candles: CandlestickData[]): CandlestickData[] {
  const out: CandlestickData[] = [];
  for (let i = 0; i + 4 < candles.length; i++) {
    const t = Number(candles[i].time);
    if (!Number.isFinite(t) || t % 300 !== 0) continue;
    const run = candles.slice(i, i + 5);
    if (!run.every((c, j) => Number(c.time) === t + j * 60)) continue;
    out.push({
      time: candles[i].time as UTCTimestamp,
      open: Number(run[0].open), high: Math.max(...run.map(c => Number(c.high))),
      low: Math.min(...run.map(c => Number(c.low))), close: Number(run[4].close),
    });
    i += 4;
  }
  return out;
}

function detectFormationProV3(candles: CandlestickData[], tf?: string): CandlePattern[] {
  const seconds = tf === "M1" ? 60 : tf === "M5" ? 300 : 0;
  if (!seconds || candles.length < FORMATION_EMA_PERIOD + FORMATION_V3_SLOPE_BARS) return [];
  const close = (i: number) => Number(candles[i].close);
  const high = (i: number) => Number(candles[i].high);
  const low = (i: number) => Number(candles[i].low);
  const time = (i: number) => Number(candles[i].time);
  const ema = calcEMA(candles.map(c => Number(c.close)), FORMATION_EMA_PERIOD);
  const { atr } = formationTrendMetrics(candles);
  const m5 = seconds === 60 ? aggregateFormationM5(candles) : candles;
  const m5Ema = seconds === 60 ? calcEMA(m5.map(c => Number(c.close)), FORMATION_EMA_PERIOD) : ema;
  const m5Atr = seconds === 60 ? formationTrendMetrics(m5).atr : atr;
  const slopeOk = (values: number[], volatility: number[], j: number, sign: number) =>
    j >= FORMATION_EMA_PERIOD - 1 + FORMATION_V3_SLOPE_BARS &&
    Number.isFinite(volatility[j]) && volatility[j] > 0 &&
    sign * (values[j] - values[j - FORMATION_V3_SLOPE_BARS]) >= volatility[j] * FORMATION_V3_SLOPE_ATR;
  const trendOk = (j: number, sign: number) => {
    if (!(sign * (close(j) - ema[j]) > 0) || !slopeOk(ema, atr, j, sign)) return false;
    const closedAt = time(j) + seconds;
    const latestM5 = Math.floor(closedAt / 300) * 300 - 300;
    // A forming M5 candle (or stale M5 context after a data gap) cannot pass.
    let lo = 0, hi = m5.length;
    while (lo < hi) {
      const m = (lo + hi) >>> 1;
      if (Number(m5[m].time) < latestM5) lo = m + 1;
      else hi = m;
    }
    return Number(m5[lo]?.time) === latestM5 &&
      sign * (Number(m5[lo].close) - m5Ema[lo]) > 0 && slopeOk(m5Ema, m5Atr, lo, sign);
  };
  const highs: number[] = [], lows: number[] = [];
  for (let i = FORMATION_SWING; i + FORMATION_SWING < candles.length; i++) {
    let h = true, l = true;
    for (let j = i - FORMATION_SWING; j <= i + FORMATION_SWING; j++) {
      if (j === i) continue;
      if (!(high(i) > high(j))) h = false;
      if (!(low(i) < low(j))) l = false;
    }
    if (h) highs.push(i);
    if (l) lows.push(i);
  }
  // Opposing levels must already be confirmed (three closed bars to the right).
  // No future resistance/support can be used to approve or reject an entry.
  const roomOk = (j: number, sign: number, price: number, levels: number[]) => {
    const risk = sign * (close(j) - price) + FORMATION_V3_RISK_BUFFER_ATR * atr[j];
    if (!(risk > 0) || !Number.isFinite(risk)) return false;
    const from = Math.max(0, j - FORMATION_V3_ROOM_LOOKBACK);
    let lo = 0, hi = levels.length;
    while (lo < hi) {
      const m = (lo + hi) >>> 1;
      if (levels[m] < from) lo = m + 1;
      else hi = m;
    }
    for (let k = lo; k < levels.length && levels[k] + FORMATION_SWING <= j; k++) {
      const level = sign === 1 ? high(levels[k]) : low(levels[k]);
      const distance = sign * (level - close(j));
      if (distance > 0 && distance < risk * FORMATION_V3_ROOM_R) return false;
    }
    return true;
  };
  const candidates: Array<{ signal: CandlePattern; confirmation: number; impulse: number }> = [];
  const scan = (side: "BUY" | "SELL", pivots: number[], impulses: number[]) => {
    const sign = side === "BUY" ? 1 : -1;
    const pivotPrice = side === "BUY" ? low : high;
    const impulsePrice = side === "BUY" ? high : low;
    let pos = -1;
    for (let k = 1; k < pivots.length; k++) {
      const pivot = pivots[k], previousPivot = pivots[k - 1];
      while (pos + 1 < impulses.length && impulses[pos + 1] < pivot) pos++;
      if (pos < 1 || pivot < FORMATION_EMA_PERIOD - 1) continue;
      const impulse = impulses[pos], previousImpulse = impulses[pos - 1];
      if (impulse <= previousPivot) continue;
      const a = atr[pivot], price = pivotPrice(pivot), boundary = impulsePrice(impulse);
      if (!(a > 0) || !Number.isFinite(a) || !Number.isFinite(ema[pivot])) continue;
      if (sign * (boundary - impulsePrice(previousImpulse)) < a * FORMATION_MIN_SWING_ATR ||
          sign * (price - pivotPrice(previousPivot)) < a * FORMATION_MIN_SWING_ATR ||
          sign * (boundary - price) < a * FORMATION_MIN_PULLBACK_ATR ||
          !(sign * (price - ema[pivot]) > 0)) continue;
      let bos = -1;
      const limit = Math.min(pivot + FORMATION_V3_BOS_BARS, candles.length - 1);
      for (let j = pivot + 1; j <= limit; j++) {
        if (time(j) - time(j - 1) !== seconds ||
            !(sign * (pivotPrice(j) - price) >= 0) ||
            !(sign * (close(j) - ema[j]) > 0)) break;
        // First actual break of the preceding HH/LL, not a local micro break.
        if (j < pivot + FORMATION_SWING || !(atr[j] > 0) ||
            !(sign * (close(j) - boundary) >= atr[j] * FORMATION_V3_BOS_ATR)) continue;
        if (trendOk(j, sign)) bos = j;
        break; // an initially unqualified BOS is not resurrected later
      }
      if (bos < 0) continue;
      const tolerance = atr[bos] * FORMATION_V3_RETEST_ATR;
      const retestLimit = Math.min(bos + FORMATION_V3_RETEST_BARS, candles.length - 1);
      for (let j = bos + 1; j <= retestLimit; j++) {
        const d = sign * (pivotPrice(j) - boundary);
        if (time(j) - time(j - 1) !== seconds ||
            !(sign * (pivotPrice(j) - price) >= 0) ||
            !(sign * (close(j) - ema[j]) > 0) ||
            !(sign * (close(j) - boundary) > 0) || d < -tolerance) break;
        // A later candle must touch the frozen BOS band and reject it.
        if (d > tolerance || !(sign * (close(j) - Number(candles[j].open)) > 0) ||
            !(sign * (close(j) - boundary) >= atr[bos] * FORMATION_V3_BOS_ATR)) continue;
        if (trendOk(j, sign) && roomOk(j, sign, price, impulses)) {
          candidates.push({
            signal: {
              time: candles[pivot].time as UTCTimestamp,
              bosThrough: candles[bos].time as UTCTimestamp,
              confirmedThrough: candles[j].time as UTCTimestamp,
              label: side, side, price,
              structureBoundary: boundary, confirmationLevel: boundary,
            },
            confirmation: j, impulse,
          });
        }
        break; // first completed valid-looking retest is accepted or rejected once
      }
    }
  };
  scan("BUY", lows, highs);
  scan("SELL", highs, lows);
  candidates.sort((a, b) => a.confirmation - b.confirmation || Number(a.signal.time) - Number(b.signal.time));
  let lastConfirmation = -Infinity;
  const usedImpulses = new Set<string>();
  const out: CandlePattern[] = [];
  for (let i = 0; i < candidates.length;) {
    let end = i + 1;
    while (end < candidates.length && candidates[end].confirmation === candidates[i].confirmation) end++;
    const candidate = candidates[i], group = candidates.slice(i, end);
    const key = `${candidate.signal.side}|${candidate.impulse}`;
    if (group.every(c => c.signal.side === candidate.signal.side) &&
        candidate.confirmation - lastConfirmation >= FORMATION_COOLDOWN_BARS &&
        !usedImpulses.has(key)) {
      out.push(candidate.signal);
      usedImpulses.add(key);
      lastConfirmation = candidate.confirmation;
    }
    i = end;
  }
  return out;
}

/* =========================
   ONE FORMATION PRESENTATION FOR ALL THREE CHART TYPES
   Exact confirmation bar for Candles/HA; source-time projection for Renko.
========================= */
type FormationPlacement = { signal: CandlePattern; bar: CandlestickData };

// Wilder ATR / ADX / directional movement on real closed OHLC.
function formationTrendMetrics(raw: CandlestickData[]) {
  const period = 14;
  const atr: number[] = Array(raw.length).fill(NaN);
  const adx: number[] = Array(raw.length).fill(NaN);
  const plusDI: number[] = Array(raw.length).fill(NaN);
  const minusDI: number[] = Array(raw.length).fill(NaN);
  let trSum = 0, plusSum = 0, minusSum = 0, dxSum = 0, dxCount = 0;
  let previousAdx = NaN;
  for (let i = 1; i < raw.length; i++) {
    const high = Number(raw[i].high), low = Number(raw[i].low);
    const prevHigh = Number(raw[i - 1].high), prevLow = Number(raw[i - 1].low);
    const prevClose = Number(raw[i - 1].close);
    const tr = Math.max(high - low, Math.abs(high - prevClose), Math.abs(low - prevClose));
    const up = high - prevHigh, down = prevLow - low;
    const plus = up > down && up > 0 ? up : 0;
    const minus = down > up && down > 0 ? down : 0;
    if (i <= period) {
      trSum += tr; plusSum += plus; minusSum += minus;
      if (i < period) continue;
    } else {
      trSum += tr - trSum / period;
      plusSum += plus - plusSum / period;
      minusSum += minus - minusSum / period;
    }
    atr[i] = trSum / period;
    const p = trSum > 0 ? 100 * plusSum / trSum : 0;
    const m = trSum > 0 ? 100 * minusSum / trSum : 0;
    plusDI[i] = p; minusDI[i] = m;
    const dx = p + m > 0 ? 100 * Math.abs(p - m) / (p + m) : 0;
    if (dxCount < period) {
      dxSum += dx; dxCount++;
      if (dxCount === period) previousAdx = dxSum / period;
    } else {
      previousAdx = (previousAdx * (period - 1) + dx) / period;
    }
    adx[i] = previousAdx;
  }
  return { atr, adx, plusDI, minusDI };
}

// The optional PMO filter uses the fixed, backtested 35/20/10 settings.
// Compute only from completed Renko bricks, never the live forming brick.
function renkoFormationPmo(completed: CandlestickData[]) {
  const close = completed.map(b => Number(b.close));
  const roc = close.map((v, i) => i && close[i - 1] !== 0 ? 100 * (v / close[i - 1] - 1) : 0);
  const smooth = (values: number[], period: number) => {
    const out: number[] = [];
    const k = 2 / period;
    values.forEach((v, i) => out.push(i ? out[i - 1] + k * (v - out[i - 1]) : v));
    return out;
  };
  const pmo = smooth(smooth(roc, 35).map(v => 10 * v), 20);
  const signal = calcEMA(pmo, 10);
  return { pmo, signal };
}

function renkoPmoConfirms(metrics: ReturnType<typeof renkoFormationPmo>, index: number, side: CandlePattern["side"]) {
  if (index < 70 || (side !== "BUY" && side !== "SELL")) return false;
  const sign = side === "BUY" ? 1 : -1;
  const { pmo, signal } = metrics;
  return sign * (pmo[index] - signal[index]) > 0 && sign * (pmo[index] - pmo[index - 1]) > 0;
}

// V3 has already broken HH/LL. The V2 Renko-specific "stay before HH/LL"
// guard is intentionally not used for V3. Project only the same confirmed event.
function projectFormationV3Renko(
  candles: CandlestickData[], signals: CandlePattern[], tf: string | undefined,
  raw: CandlestickData[], sourceTf: string | undefined, usePmoFilter: boolean
): FormationPlacement[] {
  const seconds = FORMATION_TF_SECONDS[(tf ?? "").toUpperCase()];
  const sourceSeconds = FORMATION_TF_SECONDS[(sourceTf ?? "").toUpperCase()];
  if (!seconds || !sourceSeconds || !raw.length) return [];
  const now = Date.now() / 1000;
  const sourceTime = (b: FormationDisplayBar) => Number(b.renkoSourceTime ?? b.time);
  const completed = (candles as FormationDisplayBar[]).filter(b =>
    !b.renkoForming && Number.isFinite(sourceTime(b)) && sourceTime(b) + sourceSeconds <= now);
  const pmo = usePmoFilter ? renkoFormationPmo(completed) : null;
  const ema = calcEMA(raw.map(c => Number(c.close)), FORMATION_EMA_PERIOD);
  const out: FormationPlacement[] = [];
  const used = new Set<number>();
  const rawIndexAt = (t: number) => {
    let lo = 0, hi = raw.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (Number(raw[mid].time) <= t) lo = mid + 1;
      else hi = mid;
    }
    return lo - 1;
  };
  for (const signal of signals) {
    if (signal.bosThrough === undefined || (signal.side !== "BUY" && signal.side !== "SELL")) continue;
    const sign = signal.side === "BUY" ? 1 : -1;
    const end = Number(signal.confirmedThrough) + seconds;
    if (!Number.isFinite(end) || end > now) continue;
    const c = rawIndexAt(end - seconds);
    if (Number(raw[c]?.time) !== Number(signal.confirmedThrough)) continue;
    let lo = 0, hi = completed.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (sourceTime(completed[mid]) + sourceSeconds < end) lo = mid + 1;
      else hi = mid;
    }
    for (let i = lo; i < completed.length; i++) {
      const bar = completed[i], closedAt = sourceTime(bar) + sourceSeconds;
      if (closedAt > end + 2 * seconds) break;
      if (i + 1 < completed.length && sourceTime(completed[i + 1]) === sourceTime(bar)) continue;
      const j = rawIndexAt(closedAt - seconds);
      if (j < c) continue;
      let valid = true;
      for (let k = c + 1; k <= j; k++) {
        const extreme = sign === 1 ? Number(raw[k].low) : Number(raw[k].high);
        if (Number(raw[k].time) - Number(raw[k - 1].time) !== seconds ||
            !(sign * (extreme - signal.price) >= 0) ||
            !(sign * (Number(raw[k].close) - signal.confirmationLevel) > 0) ||
            !(sign * (Number(raw[k].close) - ema[k]) > 0)) {
          valid = false; break;
        }
      }
      if (!valid) break;
      if (Math.sign(bar.close - bar.open) !== sign ||
          !(sign * (Number(bar.close) - signal.confirmationLevel) > 0) ||
          !(sign * (Number(bar.close) - ema[j]) > 0)) continue;
      if (!used.has(i) && (!pmo || renkoPmoConfirms(pmo, i, signal.side))) {
        out.push({ signal, bar });
        used.add(i);
      }
      break;
    }
  }
  return out.slice(-40);
}

function projectFormationSignals(
  candles: CandlestickData[],
  signals: CandlePattern[],
  renko: boolean,
  tf?: string,
  raw: CandlestickData[] = [],
  sourceTf: string | undefined = tf,
  usePmoFilter = false
): FormationPlacement[] {
  if (!candles.length || !signals.length) return [];
  const out: FormationPlacement[] = [];
  if (!renko) {
    for (const signal of signals.slice(-40)) {
      const target = Number(signal.confirmedThrough);
      let lo = 0;
      let hi = candles.length;
      while (lo < hi) {
        const mid = Math.floor((lo + hi) / 2);
        if (Number(candles[mid].time) < target) lo = mid + 1;
        else hi = mid;
      }
      const bar = candles[lo];
      if (bar && Number(bar.time) === target) out.push({ signal, bar });
    }
    return out;
  }

  if (signals.some(signal => signal.bosThrough !== undefined)) {
    return projectFormationV3Renko(candles, signals, tf, raw, sourceTf, usePmoFilter);
  }

  // Keep the existing selective Renko projection. PRO V2 adds closed-OHLC
  // breakout confirmation upstream for every chart. Do not remove the
  // previously approved Renko-only trend/brick/optional PMO guards.
  const seconds = FORMATION_TF_SECONDS[(tf ?? "").toUpperCase()];
  const sourceSeconds = FORMATION_TF_SECONDS[(sourceTf ?? "").toUpperCase()];
  const slopeLookback = 10;
  if (!seconds || !sourceSeconds || raw.length < FORMATION_EMA_PERIOD + slopeLookback) return out;
  const now = Date.now() / 1000;
  const sourceTime = (b: FormationDisplayBar) => Number(b.renkoSourceTime ?? b.time);
  const completed = (candles as FormationDisplayBar[]).filter(b =>
    !b.renkoForming && Number.isFinite(sourceTime(b)) && sourceTime(b) + sourceSeconds <= now);
  const pmoMetrics = usePmoFilter ? renkoFormationPmo(completed) : null;
  const closes = raw.map(c => Number(c.close));
  const ema = calcEMA(closes, FORMATION_EMA_PERIOD);
  const ema50 = calcEMA(closes, 50);
  const { atr, adx, plusDI, minusDI } = formationTrendMetrics(raw);
  const rawIndexAt = (t: number) => {
    let l = 0, h = raw.length;
    while (l < h) {
      const mid = Math.floor((l + h) / 2);
      if (Number(raw[mid].time) <= t) l = mid + 1;
      else h = mid;
    }
    return l - 1;
  };
  // Only fully closed raw candles may affect a brick. Especially important
  // when M1 Renko is displayed over M5/M15/H1 raw OHLC.
  const closedRawIndexAt = (t: number) => rawIndexAt(t - seconds);
  const aligned = (j: number, sign: number, requireStrength = false) => {
    if (j < FORMATION_EMA_PERIOD - 1 + slopeLookback || j >= raw.length) return false;
    const slow = ema[j], fast = ema50[j], older = ema[j - slopeLookback], volatility = atr[j];
    if (![slow, fast, older, volatility, closes[j]].every(Number.isFinite) || volatility <= 0) return false;
    if (sign * (fast - slow) < 0.30 * volatility ||
        sign * (slow - older) < 0.10 * volatility ||
        sign * (fast - ema50[j - 5]) <= 0) return false;
    if (!requireStrength) return true;
    return sign * (closes[j] - fast) > 0 &&
      Number.isFinite(adx[j]) && adx[j] >= 20 &&
      sign * (plusDI[j] - minusDI[j]) >= 3;
  };
  const dir = (bar: FormationDisplayBar) => Math.sign(bar.close - bar.open);
  // A run identifies one wave, independent of how many raw signals map to it.
  const runStart: number[] = [];
  for (let i = 0; i < completed.length; i++) {
    runStart[i] = i > 0 && dir(completed[i]) === dir(completed[i - 1]) ? runStart[i - 1] : i;
  }
  const candidates: Array<{
    signal: CandlePattern; bar: FormationDisplayBar; index: number;
    wave: number; rawIndex: number; box: number;
  }> = [];

  for (const signal of signals) {
    if (signal.side !== "BUY" && signal.side !== "SELL") continue;
    const from = Number(signal.time), confirmedAt = Number(signal.confirmedThrough);
    const end = confirmedAt + seconds;
    if (!Number.isFinite(from) || !Number.isFinite(end) || end > now || end <= from ||
        !Number.isFinite(signal.structureBoundary)) continue;
    const sign = signal.side === "BUY" ? 1 : -1;
    const p = rawIndexAt(from), c = rawIndexAt(confirmedAt);
    if (Number(raw[p]?.time) !== from || Number(raw[c]?.time) !== confirmedAt ||
        !aligned(p, sign) || !aligned(c, sign, true)) continue;
    // Do not miss a slower Renko confirmation, but never move a signal to
    // an unrelated later swing. Max two raw intervals after OHLC confirmation.
    const expiry = end + 2 * seconds;
    let lo = 0, hi = completed.length;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (sourceTime(completed[mid]) < from) lo = mid + 1;
      else hi = mid;
    }
    for (let i = lo; i < completed.length; i++) {
      const bar = completed[i];
      const closedAt = sourceTime(bar) + sourceSeconds;
      if (closedAt > expiry) break;
      // Anchor only on the last brick of a source interval; several bricks
      // produced by one price update became known at the same time.
      if (i + 1 < completed.length && sourceTime(completed[i + 1]) === sourceTime(bar)) continue;
      if (closedAt < end || dir(bar) !== sign) continue;
      const start = runStart[i], runLength = i - start + 1;
      // Two opposing bricks (a real correction), then two to four continuation
      // bricks from at least two closed source intervals. An old run or
      // multiple bricks from just one price observation cannot confirm.
      if (start < 2 || start < lo || runLength < 2 || runLength > 4 ||
          dir(completed[start - 1]) !== -sign ||
          start - runStart[start - 1] < 2 ||
          sourceTime(completed[start]) >= sourceTime(bar)) continue;
      const j = closedRawIndexAt(closedAt);
      if (j < c || !aligned(j, sign, true)) continue;
      // PRO V2: do not display a delayed Renko event after the confirmed
      // OHLC setup has already failed or crossed the raw EMA200.
      let setupStillValid = true;
      for (let k = c + 1; k <= j; k++) {
        const extreme = sign === 1 ? Number(raw[k].low) : Number(raw[k].high);
        if (!(sign * (extreme - signal.price) >= 0) ||
            !(sign * (closes[k] - ema[k]) > 0)) {
          setupStillValid = false;
          break;
        }
      }
      if (!setupStillValid) break;
      const box = Math.abs(bar.close - bar.open);
      if (!(box > 0)) continue;
      // No entry-chasing: leave space before the preceding HH/LL. The
      // canonical pullback must still be a pullback, not a late breakout.
      if (sign * (signal.structureBoundary - bar.close) < box * 0.75) continue;
      // Full first and second continuation bricks must be on the correct
      // side of the EMA200 known when their source intervals closed.
      let valid = true;
      for (let k = start; k <= i; k++) {
        const b = completed[k];
        const e = closedRawIndexAt(sourceTime(b) + sourceSeconds);
        if (!aligned(e, sign) || (sign === 1 ? b.low <= ema[e] : b.high >= ema[e])) {
          valid = false; break;
        }
      }
      if (!valid) continue;
      // A completed opposite brick between the canonical pivot and the
      // selected reversal is normal; a failed prior recovery after the pivot
      // invalidates this particular setup instead of moving it to a new wave.
      if (completed.slice(lo, start).some(b => dir(b) === sign)) continue;
      candidates.push({ signal, bar, index: i, wave: start, rawIndex: j, box });
      break;
    }
  }

  // Chronological acceptance, not raw pivot order. One label per wave;
  // 10 closed raw bars AND 6 new bricks before another label. Closely
  // spaced same-side setups additionally need a genuine new HH/LL.
  candidates.sort((a, b) => a.index - b.index || Number(a.signal.time) - Number(b.signal.time));
  let previous: (typeof candidates)[number] | undefined;
  const usedWaves = new Set<number>();
  for (const candidate of candidates) {
    // Match the backtest: filter the first eligible candidate before cooldown.
    // Do not move a rejected signal to a later brick.
    if (pmoMetrics && !renkoPmoConfirms(pmoMetrics, candidate.index, candidate.signal.side)) continue;
    if (usedWaves.has(candidate.wave)) continue;
    if (previous) {
      const rawGap = candidate.rawIndex - previous.rawIndex;
      if (rawGap < 10 || candidate.index - previous.index < 6) continue;
      if (rawGap <= 30 && candidate.signal.side === previous.signal.side) {
        const sign = candidate.signal.side === "BUY" ? 1 : -1;
        if (sign * (candidate.signal.structureBoundary - previous.signal.structureBoundary) <
            Math.max(candidate.box, previous.box)) continue;
      }
    }
    usedWaves.add(candidate.wave);
    out.push({ signal: candidate.signal, bar: candidate.bar });
    previous = candidate;
  }
  return out.slice(-40);
}

// Keep the EMA-200 display aligned with the raw OHLC filter in every chart mode.
function projectCanonicalEma200(
  raw: CandlestickData[], displayed: CandlestickData[], precision: number
): LineData[] {
  if (!raw.length) return [];
  const ema = calcEMA(raw.map(c => toNum(c.close)), FORMATION_EMA_PERIOD);
  const out: LineData[] = [];
  let j = -1;
  for (const bar of displayed as FormationDisplayBar[]) {
    const sourceTime = Number(bar.renkoSourceTime ?? bar.time);
    while (j + 1 < raw.length && Number(raw[j + 1].time) <= sourceTime) j++;
    if (j < 0 || !Number.isFinite(ema[j])) continue;
    out.push({ time: bar.time as UTCTimestamp, value: Number(ema[j].toFixed(Math.min(precision + 1, 8))) });
  }
  return out;
}

function formationPlacementsChanged(previous: FormationPlacement[], next: FormationPlacement[]) {
  return previous.length !== next.length || next.some((p, i) =>
    Number(p.signal.time) !== Number(previous[i].signal.time) ||
    Number(p.signal.confirmedThrough) !== Number(previous[i].signal.confirmedThrough) ||
    p.signal.side !== previous[i].signal.side ||
    Number(p.bar.time) !== Number(previous[i].bar.time) ||
    p.bar.high !== previous[i].bar.high || p.bar.low !== previous[i].bar.low
  );
}

// The series cache must match the rendered price and direction, not just
// timestamps. A correction at a historical time requires a real rebuild.
function renkoHistoryCanAppend(previous: CandlestickData[], next: CandlestickData[]) {
  if (!previous.length || next.length < previous.length) return false;
  return previous.every((bar, i) => {
    const n = next[i];
    if (Number(bar.time) !== Number(n.time)) return false;
    return i === previous.length - 1 ||
      (bar.open === n.open && bar.high === n.high && bar.low === n.low && bar.close === n.close);
  });
}

// Same history limits as the page: do not discard thousands of M5/M15
// candles on the first new live bar and recalculate EMA/formations differently.
const LIVE_CHART_HISTORY_LIMIT: Record<string, number> = {
  M1: 10080, M5: 8640, M15: 2880, M30: 1440, H1: 720, H4: 300, D1: 300,
};

/* =========================
   TRADE HELPERS
========================= */
function calcRR(entry: number, sl: number, tp: number) {
  const risk = Math.abs(entry - sl);
  const reward = Math.abs(tp - entry);
  if (!risk) return undefined;
  return reward / risk;
}

function findNearestIndexByTime(
  candles: CandlestickData[],
  target: UTCTimestamp | null | undefined
) {
  if (!candles.length || target == null) return -1;

  let bestIdx = 0;
  let bestDiff = Infinity;

  for (let i = 0; i < candles.length; i++) {
    const diff = Math.abs(Number(candles[i].time) - Number(target));
    if (diff < bestDiff) {
      bestDiff = diff;
      bestIdx = i;
    }
  }

  return bestIdx;
}

function makeTradeAnchorKey(symbol: string, tf: string | undefined, levels?: Levels) {
  return [
    symbol,
    tf ?? "",
    levels?.side ?? "",
    levels?.entry ?? "",
    levels?.sl ?? "",
    (levels?.tps ?? []).join(","),
    levels?.tp ?? "",
  ].join("|");
}

function Row({
  label,
  value,
  strong = false,
  valueClassName = "",
}: {
  label: string;
  value: string;
  strong?: boolean;
  valueClassName?: string;
}) {
  return (
    <div className="flex items-center justify-between border-b border-white/5 pb-2 last:border-b-0 last:pb-0">
      <span className="text-sm font-medium text-slate-400">{label}</span>
      <span
        className={`${
          strong ? "text-[28px] font-black text-white" : "text-base font-semibold text-white"
        } ${valueClassName}`}
      >
        {value}
      </span>
    </div>
  );
}

/* =========================
   COMPONENT
========================= */
export default function MarketChart({
  symbol,
  tf,
  candles,
  liveCandle = null,
  emaConfigs,
  showEma = true,
  emaPeriod = 200,
  bbConfig,
  heikinAshi = false,
  renko = false,
  renkoCandles = [],
  renkoSourceTf,
  renkoBoxSize,
  renkoPmoFilter = false,
  showTradeLines = false,
  levels,
  height = 430,
  pricePrecision,
  showEntryTimeMarker = true,
 highlightTime = null,
activeDrawTool = "SELECT",
onDrawToolChange,
showSignalPanel = true,
supertrendEnabled = false,
supertrendPeriod = 10,
supertrendMultiplier = 3,
supertrendUpLineEnabled = true,
supertrendDownLineEnabled = true,
supertrendUpBackground = true,
supertrendDownBackground = true,
supertrendUpColor = "#22c55e",
supertrendDownColor = "#ef4444",
ribbonEnabled = false,
ribbonSettings = DEFAULT_RIBBON,
ribbonMtf,
patternsEnabled = false,
formationMode = "V2",
formationV2Settings = DEFAULT_FORMATION_V2,
formationV5Settings = DEFAULT_FORMATION_V5,
fullscreenMode = false,
onVisibleLogicalRangeChange,
onChartPlotWidthChange,
onOscillatorSnapshot,
onCrosshairTimeChange,
externalCrosshairTime,
}: Props) {
  const onCrosshairTimeChangeRef = React.useRef(onCrosshairTimeChange);
  onCrosshairTimeChangeRef.current = onCrosshairTimeChange;
  const onChartPlotWidthChangeRef = React.useRef(onChartPlotWidthChange);
  onChartPlotWidthChangeRef.current = onChartPlotWidthChange;
  const onVisibleLogicalRangeChangeRef = React.useRef(onVisibleLogicalRangeChange);
  onVisibleLogicalRangeChangeRef.current = onVisibleLogicalRangeChange;
  const containerRef = React.useRef<HTMLDivElement | null>(null);
  const chartRef = React.useRef<IChartApi | null>(null);
  const candleSeriesRef = React.useRef<ISeriesApi<"Candlestick"> | null>(null);
  // Invisible time-anchor series: keeps the chart time scale based on real candles
  // even when RENKO displays fewer/synthetic bricks. This keeps all drawings fixed
  // to the same market-time X position across CANDLES / HA / RENKO / indicators.
  const drawingTimelineSeriesRef = React.useRef<ISeriesApi<"Line"> | null>(null);

  // Własne uchwyty osi — gwarantują skalowanie nawet wtedy,
  // gdy natywny hit-test osi Lightweight Charts jest przykryty przez layout.
  const priceAxisDragRef = React.useRef<{
    startY: number;
    minValue: number;
    maxValue: number;
  } | null>(null);

  const timeAxisDragRef = React.useRef<{
    startX: number;
    from: number;
    to: number;
  } | null>(null);

  // Ręczne przesuwanie całego obszaru wykresu w trybie SELECT.
  // Działa identycznie dla myszy, palca i rysika.
  const plotPanRef = React.useRef<{
    pointerId: number;
    pointerType: string;
    gesture: "pending" | "chart";
    startX: number;
    startY: number;
    from: number;
    to: number;
    width: number;
    height: number;
    priceMin: number;
    priceMax: number;
  } | null>(null);
  const manualPanRef = React.useRef(false);
  // V6: all visible series on the RIGHT price scale must share the same
  // manually translated range. Otherwise EMA/BB/Supertrend can silently
  // override the candle-only autoscale provider and resist vertical dragging.
  const nativeVerticalPanRef = React.useRef<{
    pointerId: number; startY: number; height: number; min: number; max: number;
    pendingY: number; raf: number | null;
  } | null>(null);
  const v6ManualPriceRangeRef = React.useRef<{ min: number; max: number } | null>(null);
  const v6PriceRangeProvider = React.useCallback(() => {
    const r = v6ManualPriceRangeRef.current;
    return r ? { priceRange: { minValue: r.min, maxValue: r.max }, margins: { above: 0, below: 0 } } : null;
  }, []);
  const v6PriceSeries = React.useCallback(() => {
    return [
      candleSeriesRef.current,
      ...Array.from(emaSeriesMapRef.current.values()),
      ...Array.from(ribbonSeriesRef.current.values()),
      bbSeriesRef.current.upper, bbSeriesRef.current.basis, bbSeriesRef.current.lower,
      supertrendSeriesRef.current.up, supertrendSeriesRef.current.down,
      tradeLineSeriesRef.current.entry, tradeLineSeriesRef.current.sl,
      ...tradeLineSeriesRef.current.tps,
    ].filter(Boolean) as Array<ISeriesApi<any>>;
  }, []);


  // Independent LIVE/PAN: ticks may paint candles, but expensive indicator/overlay
  // work is deferred until the pointer gesture ends.
  const deferredLiveIndicatorsRef = React.useRef(false);
  // VANTAGE-SMOOTH V5: live ticks must never rebuild the hidden X timeline.
  // Rebuilding it with setData() can recalculate logical indexes and kick a
  // manually positioned viewport backwards. Keep only the last published time.
  const drawingTimelineLastTimeRef = React.useRef<number | null>(null);

  const snapshotLogicalViewport = React.useCallback(() => {
    try {
      const r: any = chartRef.current?.timeScale().getVisibleLogicalRange?.();
      if (r && Number.isFinite(Number(r.from)) && Number.isFinite(Number(r.to))) {
        return { from: Number(r.from), to: Number(r.to) };
      }
    } catch {}
    return null;
  }, []);

  const restoreLogicalViewport = React.useCallback((range: { from: number; to: number } | null) => {
    if (!range) return;
    // V5.6 VIEWPORT HARD LOCK: restore synchronously after setData().
    // Waiting only for requestAnimationFrame left one frame in which
    // Lightweight Charts could expose its recalculated logical range and make
    // the chart visibly kick backwards.
    try {
      chartRef.current?.timeScale().setVisibleLogicalRange(range);
    } catch {}
  }, []);

  // TOUCH: dwa palce na środku wykresu.
  // - przesunięcie obu palców góra/dół = PAN ceny Y
  // - pinch = zoom osi czasu
  // Jeden palec nadal: poziomo = PAN wykresu, pionowo = scroll strony.
  const twoFingerTouchRef = React.useRef<{
    startMidY: number;
    startDistance: number;
    from: number;
    to: number;
    priceMin: number;
    priceMax: number;
    height: number;
  } | null>(null);

  const emaSeriesMapRef = React.useRef<Map<number, ISeriesApi<"Line">>>(new Map());
  const ribbonSeriesRef = React.useRef<Map<number, ISeriesApi<"Line">>>(new Map());
  const ribbonModelRef = React.useRef<{key:string; raw:RibbonBar[]; model:RibbonResult} | null>(null);
  const ribbonRenderedRef = React.useRef<{model:RibbonResult; display:RibbonDisplayBar[]; sourceStep:number; renko:boolean; prec:number; minMove:number; now:number} | null>(null);
  const ribbonMarkersRef = React.useRef<RibbonMarker[]>([]);
  const bbSeriesRef = React.useRef<{
    upper?: ISeriesApi<"Line">;
    basis?: ISeriesApi<"Line">;
    lower?: ISeriesApi<"Line">;
  }>({});

  const supertrendSeriesRef = React.useRef<{
    up?: ISeriesApi<"Line">;
    down?: ISeriesApi<"Line">;
  }>({});

  const tradeLineSeriesRef = React.useRef<{
    entry?: ISeriesApi<"Line">;
    sl?: ISeriesApi<"Line">;
    tps: ISeriesApi<"Line">[];
  }>({ tps: [] });

  const lastBarTimeRef = React.useRef<UTCTimestamp | null>(null);
  const seriesKeyRef = React.useRef<string>("");

  const rawCacheRef = React.useRef<CandlestickData[]>([]);
  const latestLiveRef = React.useRef<CandlestickData | null>(null);
  const latestLiveKeyRef = React.useRef<string>("");
  const displayCacheRef = React.useRef<CandlestickData[]>([]);
  const formationCacheRef = React.useRef<{
    candles: CandlestickData[];
    signals: CandlePattern[];
    key: string;
  } | null>(null);
  const formationPlacementsRef = React.useRef<FormationPlacement[]>([]);

  const getFormationSignals = React.useCallback((raw: CandlestickData[]) => {
    const closed = closedFormationCandles(raw, tf);
    const mode = formationMode === "V5" ? "V5" : formationMode === "V3" && (tf === "M1" || tf === "M5") ? "V3" : "V2";
    const v5 = renko ? { ...formationV5Settings, reversal: false } : formationV5Settings;
    const key = `${symbol}|${tf ?? ""}|${mode}|${mode === "V5" ? JSON.stringify(v5) : ""}|${mode === "V2" ? (renko ? "RENKO" : JSON.stringify(formationV2Settings)) : ""}`;
    const cache = formationCacheRef.current;
    // Live updates replace the forming bar; reuse the closed-candle result.
    // Identity comparison also invalidates the cache after a history correction.
    if (cache && cache.key === key && cache.candles.length === closed.length &&
        cache.candles.every((c, i) => c === closed[i])) return cache.signals;
    const signals: CandlePattern[] = mode === "V5"
      ? detectFormationV5(closed.map(b => ({ ...b, time: Number(b.time) })), FORMATION_TF_SECONDS[tf ?? ""], v5)
          .map(p => ({ ...p, time: p.time as UTCTimestamp, confirmedThrough: p.confirmedThrough as UTCTimestamp }))
      : mode === "V3" ? detectFormationProV3(closed, tf)
      : renko ? detectCandlePatterns(closed)
      : detectFormationV2(closed.map(b=>({...b,time:Number(b.time)})), FORMATION_TF_SECONDS[tf ?? ""], formationV2Settings)
          .map(p=>({...p,time:p.time as UTCTimestamp,confirmedThrough:p.confirmedThrough as UTCTimestamp}));
    formationCacheRef.current = { candles: closed, signals, key };
    return signals;
  }, [symbol, tf, formationMode, formationV5Settings, renko, formationV2Settings]);

  const projectCurrentFormations = React.useCallback((
    displayed: CandlestickData[], signals: CandlePattern[], isRenko: boolean,
    timeframe?: string, raw: CandlestickData[] = [], sourceTf = timeframe, pmoFilter = false
  ): FormationPlacement[] => {
    if (formationMode !== "V5" || !isRenko) {
      return projectFormationSignals(displayed, signals, isRenko, timeframe, raw, sourceTf, pmoFilter);
    }
    const now = Date.now() / 1000;
    const step = FORMATION_TF_SECONDS[timeframe ?? ""], sourceStep = FORMATION_TF_SECONDS[sourceTf ?? ""];
    const closed = closedFormationCandles(raw, timeframe).map(b => ({ ...b, time: Number(b.time) }));
    const typed = signals.filter((p): p is CandlePattern & FormationV5Signal => p.setup !== undefined && p.side !== "NEUTRAL");
    return projectV5Renko(displayed as (FormationDisplayBar & { time: UTCTimestamp })[], typed, closed, step, sourceStep, now, formationV5Settings)
      .map(({ signal, bar }) => ({ signal: { ...signal, time: signal.time as UTCTimestamp, confirmedThrough: signal.confirmedThrough as UTCTimestamp }, bar }))
      .slice(-40);
  }, [formationMode, formationV5Settings]);


  // Read the actual rendered series (including live updates), not the raw OHLC
  // cache: Renko may have multiple bricks per source time, and the series can
  // retain more history than rawCacheRef after an incremental update.
  const syncCallbackRef = React.useRef(onOscillatorSnapshot);
  syncCallbackRef.current = onOscillatorSnapshot;
  const syncKeyRef = React.useRef("");
  syncKeyRef.current = chartSyncKey(symbol, tf, renko, heikinAshi);
  const syncBarsRef = React.useRef<SyncCandle[] | null>(null);
  const syncFrameRef = React.useRef<number | null>(null);
  const syncLastSnapshotRef = React.useRef<OscillatorChartSnapshot | null>(null);
  const publishOscillatorSnapshot = React.useCallback(() => {
    if (!syncCallbackRef.current || syncFrameRef.current !== null) return;
    syncFrameRef.current = requestAnimationFrame(() => {
      syncFrameRef.current = null;
      const chart = chartRef.current, series = candleSeriesRef.current, el = containerRef.current;
      if (!chart || !series || !el || !syncCallbackRef.current) return;
      const ts = chart.timeScale();
      if (!syncBarsRef.current) {
        syncBarsRef.current = series.data().flatMap(c =>
          "open" in c && typeof c.time === "number" && [c.open,c.high,c.low,c.close,c.time].every(Number.isFinite)
            ? [{time:Number(c.time),open:c.open,high:c.high,low:c.low,close:c.close}] : []);
      }
      const bars = syncBarsRef.current;
      const left = ts.logicalToCoordinate(0 as any), right = ts.logicalToCoordinate(1 as any);
      const next: OscillatorChartSnapshot = {
        key: syncKeyRef.current, candles: bars,
        x: bars.map(c => { const x = ts.timeToCoordinate(c.time as UTCTimestamp); return x === null || !Number.isFinite(Number(x)) ? null : Number(x); }),
        plotWidth: ts.width(), chartWidth: el.clientWidth,
        plotOffset: chart.priceScale("left").width(), chartElement: el,
        barSpacing: left === null || right === null ? 0 : Math.abs(Number(right) - Number(left)),
      };
      const prev = syncLastSnapshotRef.current;
      if (prev && prev.key === next.key && prev.candles === next.candles && prev.chartElement === el &&
          prev.plotWidth === next.plotWidth && prev.chartWidth === next.chartWidth && prev.plotOffset === next.plotOffset &&
          prev.barSpacing === next.barSpacing && prev.x.length === next.x.length && prev.x.every((v,i)=>v===next.x[i])) return;
      syncLastSnapshotRef.current = next;
      syncCallbackRef.current(next);
    });
  }, []);
  const invalidateOscillatorData = React.useCallback(() => {
    syncBarsRef.current = null;
    publishOscillatorSnapshot();
  }, [publishOscillatorSnapshot]);
  React.useEffect(() => {
    syncLastSnapshotRef.current = null;
    invalidateOscillatorData();
  }, [onOscillatorSnapshot, symbol, tf, renko, heikinAshi, renkoBoxSize, invalidateOscillatorData]);
  // Range events may precede the final canvas layout (price-scale width, fit,
  // follow-live or a presentation switch). Re-read geometry while panels are
  // active, with snapshot deduplication so idle frames do not re-render React.
  React.useEffect(() => {
    if (!onOscillatorSnapshot) return;
    const timer = window.setInterval(publishOscillatorSnapshot, 150);
    return () => window.clearInterval(timer);
  }, [onOscillatorSnapshot, publishOscillatorSnapshot]);

  const frozenAnchorTimeRef = React.useRef<UTCTimestamp | null>(null);
  // Aktualna kotwica boxów TP/SL/ENTRY. Używana także podczas pan/zoom/fit.
  const zoneAnchorTimeRef = React.useRef<UTCTimestamp | null>(null);
  const zoneGapPxRef = React.useRef(12);
  // Overlay stref jest przesuwany bezpośrednio w DOM w każdej klatce.
  // Dzięki temu nie czeka na render Reacta podczas pan/zoom i nie "lata" względem SIGNAL.
  const zoneBaseXRef = React.useRef<number | null>(null);
  const zoneSvgRef = React.useRef<SVGSVGElement | null>(null);
  const zoneLabelsRef = React.useRef<HTMLDivElement | null>(null);

  // V5.8: reduce idle zone-overlay work while keeping smooth pan/zoom.
  React.useEffect(() => {
    let raf = 0;
    let lastTransform = "";
    let lastCheck = 0;
    const sync = (now: number) => {
      const chart = chartRef.current;
      const t = zoneAnchorTimeRef.current;
      const baseX = zoneBaseXRef.current;
      const svg = zoneSvgRef.current;
      const labels = zoneLabelsRef.current;
      // No active trade-zone overlay: avoid reading chart coordinates.
      if (chart && t != null && baseX != null && (svg || labels)) {
        // Cap the DOM synchronization to ~30 Hz; canvas chart remains full speed.
        if (now - lastCheck >= 32) {
          lastCheck = now;
          const x = chart.timeScale().timeToCoordinate(t);
          if (x != null && Number.isFinite(Number(x))) {
            const dx = Number(x) + zoneGapPxRef.current - baseX;
            const tr = `translate3d(${dx}px,0,0)`;
            if (tr !== lastTransform) {
              if (svg) svg.style.transform = tr;
              if (labels) labels.style.transform = tr;
              lastTransform = tr;
            }
          }
        }
      } else {
        lastTransform = "";
      }
      raf = requestAnimationFrame(sync);
    };
    raf = requestAnimationFrame(sync);
    return () => cancelAnimationFrame(raf);
  }, []);


  const frozenAnchorKeyRef = React.useRef<string>("");

  const [freezeDebug, setFreezeDebug] = React.useState<{
    frozen: boolean;
    entry: number | null;
    anchorTime: number | null;
    crossedIdx: number | null;
  }>({
    frozen: false,
    entry: null,
    anchorTime: null,
    crossedIdx: null,
  });

  React.useEffect(() => () => {
    const pan = nativeVerticalPanRef.current;
    if (pan?.raf != null) cancelAnimationFrame(pan.raf);
    nativeVerticalPanRef.current = null;
  }, []);

  const [followOnTick, setFollowOnTick] = React.useState<boolean>(() => {
    try {
      const raw = localStorage.getItem("chart_follow_tick");
      if (raw != null) return raw === "1";
    } catch {}
    return true;
  });

  const [rightPadOn, setRightPadOn] = React.useState<boolean>(() => {
    try {
      const raw = localStorage.getItem("chart_right_pad");
      if (raw != null) return raw === "1";
    } catch {}
    return true;
  });

  const [detached, setDetached] = React.useState<boolean>(false);
  // V4: release the drag guard only after FOLLOW has been detached in React.
  React.useEffect(() => {
    if (detached && !followOnTick) manualPanRef.current = false;
  }, [detached, followOnTick]);
  const [overlayTick, setOverlayTick] = React.useState(0);
  // VANTAGE-SMOOTH V3: collapse high-frequency pointer work to one React
  // update per animation frame. Lightweight Charts itself is updated directly;
  // React only refreshes overlays at the display refresh rate.
  const overlayRafRef = React.useRef<number | null>(null);
  const scheduleOverlayRefresh = React.useCallback(() => {
    if (overlayRafRef.current != null) return;
    overlayRafRef.current = requestAnimationFrame(() => {
      overlayRafRef.current = null;
      setOverlayTick((v) => v + 1);
    });
  }, []);

  const applyNativeVerticalPan = React.useCallback(() => {
    const pan = nativeVerticalPanRef.current;
    const chart = chartRef.current;
    if (!pan || !chart) return;
    pan.raf = null;
    const dy = pan.pendingY - pan.startY;
    if (Math.abs(dy) < 0.5) return;
    // The price shift uses the price/coordinate scale captured at pointer-down;
    // it never accumulates rounding errors from repeated pointer events.
    const shift = (dy / pan.height) * (pan.max - pan.min);
    v6ManualPriceRangeRef.current = { min: pan.min + shift, max: pan.max + shift };
    try {
      // All right-scale series need the SAME fixed range. A single candle
      // provider is insufficient when indicators contribute their own range.
      for (const series of v6PriceSeries()) {
        series.applyOptions({ autoscaleInfoProvider: v6PriceRangeProvider as any } as any);
      }
      chart.priceScale("right").applyOptions({ autoScale: true });
      scheduleOverlayRefresh();
    } catch {}
  }, [v6PriceSeries, v6PriceRangeProvider, scheduleOverlayRefresh]);

  const [alphaCrosshair, setAlphaCrosshair] = React.useState<{
    x: number;
    y: number;
    price: number;
    time: number;
  } | null>(null);
  const alphaCrosshairRafRef = React.useRef<number | null>(null);
  const pendingAlphaCrosshairRef = React.useRef<{ x: number; y: number; price: number; time: number } | null>(null);
  const queueAlphaCrosshair = React.useCallback((next: { x: number; y: number; price: number; time: number }) => {
    pendingAlphaCrosshairRef.current = next;
    if (alphaCrosshairRafRef.current != null) return;
    alphaCrosshairRafRef.current = requestAnimationFrame(() => {
      alphaCrosshairRafRef.current = null;
      const value = pendingAlphaCrosshairRef.current;
      if (!value) return;
      if (syncCallbackRef.current) {
        const ts = chartRef.current?.timeScale();
        const time = ts && value.x >= 0 && value.x < ts.width() ? ts.coordinateToTime(value.x) : null;
        const bar = typeof time === "number" ? syncBarsRef.current?.find(c => c.time === time) : undefined;
        const x = bar && ts ? ts.timeToCoordinate(bar.time as UTCTimestamp) : null;
        if (bar && x !== null) {
          setAlphaCrosshair({...value, x: Number(x), time: bar.time});
          onCrosshairTimeChangeRef.current?.(bar.time);
        } else {
          setAlphaCrosshair(value);
          onCrosshairTimeChangeRef.current?.(null);
        }
      } else {
        setAlphaCrosshair(value);
        onCrosshairTimeChangeRef.current?.(value.time);
      }
    });
  }, []);
  const hadExternalCrosshair = React.useRef(false);
  const clearAlphaCrosshair = React.useCallback(() => {
    if (alphaCrosshairRafRef.current !== null) cancelAnimationFrame(alphaCrosshairRafRef.current);
    alphaCrosshairRafRef.current = null;
    pendingAlphaCrosshairRef.current = null;
    setAlphaCrosshair(null);
    onCrosshairTimeChangeRef.current?.(null);
  }, []);
  React.useEffect(() => () => {
    if (alphaCrosshairRafRef.current !== null) cancelAnimationFrame(alphaCrosshairRafRef.current);
  }, []);
  React.useEffect(()=>{
    const chart=chartRef.current,series=candleSeriesRef.current;
    if(!chart||!series)return;
    if(externalCrosshairTime==null) {
      if (hadExternalCrosshair.current) chart.clearCrosshairPosition();
      hadExternalCrosshair.current = false;
      return;
    }
    try {
      const bar=series.data().find(c => "close" in c && Number(c.time) === externalCrosshairTime);
      if (!bar || !("close" in bar)) { chart.clearCrosshairPosition(); return; }
      hadExternalCrosshair.current = true;
      setAlphaCrosshair(null);
      chart.setCrosshairPosition(bar.close,bar.time,series);
    } catch {}
  },[externalCrosshairTime, symbol, tf, renko, heikinAshi]);
  const lastIndicatorLiveUpdateRef = React.useRef(0);
  const rightOffset = rightPadOn ? 28 : 10;

  // Preserve the user's current chart viewport when only the presentation mode
  // changes (normal candles <-> HA <-> Renko, or indicator overlays).
  // Drawings are stored as market time + price, so keeping the same viewport
  // prevents boxes/lines from visually jumping or disappearing during a mode switch.
  const presentationModeRef = React.useRef<string>("");

  // FOLLOW LIVE: keep the current zoom/span and move only the logical window
  // so its right edge stays on the newest bar + configured right padding.
  // This avoids scrollToRealTime(), which can jump to the wrong edge after setData().
  const followLatestBar = React.useCallback((preferredSpan?: number) => {
    if (manualPanRef.current) return;
    const chart = chartRef.current;
    const data = displayCacheRef.current;
    if (!chart || !data?.length) return;

    try {
      const ts: any = chart.timeScale();
      const current = ts.getVisibleLogicalRange?.();
      const currentSpan =
        current && Number.isFinite(Number(current.from)) && Number.isFinite(Number(current.to))
          ? Math.max(6, Number(current.to) - Number(current.from))
          : NaN;

      const span = Number.isFinite(preferredSpan)
        ? Math.max(6, Number(preferredSpan))
        : Number.isFinite(currentSpan)
          ? currentSpan
          : Math.min(120, Math.max(40, data.length));

      const lastIndex = Math.max(0, data.length - 1);
      const to = lastIndex + (rightPadOn ? Math.max(2, Math.round(span * 0.15)) : 0);
      ts.setVisibleLogicalRange?.({ from: to - span, to });
    } catch {}
  }, [rightPadOn]);

  const ribbonLabels = React.useMemo(() => {
    if (!ribbonEnabled || ribbonSettings.signalMode === "OFF") return [];
    const chart = chartRef.current, series = candleSeriesRef.current;
    if (!chart || !series) return [];
    return ribbonMarkersRef.current.slice(-80).flatMap(m => {
      const x = chart.timeScale().timeToCoordinate(m.bar.time as UTCTimestamp);
      const y = series.priceToCoordinate(m.side === "BUY" ? m.bar.low : m.bar.high);
      if (x == null || y == null || !Number.isFinite(x) || !Number.isFinite(y)) return [];
      return [{ key: `${m.signalTime}|${m.side}`, x, y: y + (m.side === "BUY" ? (patternsEnabled ? 31 : 12) : (patternsEnabled ? -43 : -25)), side: m.side, availableAt: m.availableAt }];
    });
  }, [ribbonEnabled, ribbonSettings.signalMode, patternsEnabled, overlayTick, candles, renko, heikinAshi]);

  const ribbonMtfFrames = React.useMemo<Partial<Record<RibbonTf, ReturnType<typeof computeTrendRibbon>["frames"][number]>>>(() => {
    if (!ribbonEnabled || !ribbonSettings.dashboard || !ribbonMtf) return {};
    const now = Date.now()/1000;
    const out: Partial<Record<RibbonTf, ReturnType<typeof computeTrendRibbon>["frames"][number]>> = {};
    for (const t of RIBBON_TFS) {
      const step = RIBBON_SECONDS[t];
      const data = ribbonMtf[t]?.filter(b => b.time + step <= now) ?? [];
      try {
        const last = computeTrendRibbon(data, step, ribbonSettings).frames.at(-1);
        if (last?.ready) out[t] = last;
      } catch { /* Missing or malformed snapshots remain blank. */ }
    }
    return out;
  }, [ribbonEnabled, ribbonSettings, ribbonMtf]);

  const formationFvgCacheRef = React.useRef<{key:string;bars:CandlestickData[];result:V2FvgReactionResult} | null>(null);
  const formationFvgModel = React.useMemo(() => {
    const empty={rects:[],labels:[]};
    if (!patternsEnabled || renko || !formationV2Settings.fvg || formationMode === "V5" ||
        (formationMode === "V3" && (tf === "M1" || tf === "M5"))) return empty;
    const chart=chartRef.current, series=candleSeriesRef.current, step=FORMATION_TF_SECONDS[tf ?? ""];
    if(!chart || !series || !step) return empty;
    try {
      const closed=closedFormationCandles(rawCacheRef.current,tf).slice(-V2_FVG_INPUT_BARS);
      if(closed.length<3) return empty;
      const key=`${symbol}|${tf}`,cached=formationFvgCacheRef.current;
      const result=cached && cached.key===key && cached.bars.length===closed.length && cached.bars.every((b,i)=>b===closed[i])
        ? cached.result : detectV2FvgReactions(closed.map(b=>({...b,time:Number(b.time)})),step);
      formationFvgCacheRef.current={key,bars:closed,result};
      const scale=chart.timeScale(), width=scale.width();
      const paneHeight=Math.max(0,(containerRef.current?.clientHeight ?? height)-scale.height());
      const spacing=Number(scale.options().barSpacing);
      if(!Number.isFinite(spacing)||spacing<=0||width<=0||paneHeight<=0)return empty;
      // Fixed-width boxes are anchored to the first of the three FVG candles.
      // Zoom naturally scales their six-bar width; a later price tick never extends a box.
      const rects=result.boxes.flatMap(z=>{
        const anchor=scale.timeToCoordinate(z.startTime as UTCTimestamp);
        const top=series.priceToCoordinate(z.high),bottom=series.priceToCoordinate(z.low);
        if(anchor==null||top==null||bottom==null||![anchor,top,bottom].every(Number.isFinite))return [];
        const start=anchor-spacing/2,end=start+V2_FVG_BOX_BARS*spacing;
        const x=Math.max(0,start),right=Math.min(width,end),y=Math.max(0,Math.min(top,bottom)),y2=Math.min(paneHeight,Math.max(top,bottom));
        return right>x&&y2>y?[{...z,x,y,w:right-x,h:y2-y,colorSide:z.reactionKind==="BREAK"&&z.reactionSide?z.reactionSide:z.side}]:[];
      });
      const display=new Map(displayCacheRef.current.slice(-V2_FVG_INPUT_BARS-1).map(b=>[Number(b.time),b]));
      const labels=result.signals.flatMap(s=>{
        const bar=display.get(s.time);
        if(!bar)return [];
        const x=scale.timeToCoordinate(bar.time as UTCTimestamp);
        const y0=series.priceToCoordinate(Number(s.side==="BUY"?bar.low:bar.high));
        if(x==null||y0==null||![x,y0].every(Number.isFinite)||x<0||x>width||y0<0||y0>paneHeight)return [];
        const pattern=formationPlacementsRef.current.some(({signal,bar})=>Number(bar.time)===s.time&&signal.side===s.side);
        const ribbon=ribbonEnabled&&ribbonMarkersRef.current.some(m=>Number(m.bar.time)===s.time&&m.side===s.side);
        const offset=pattern||ribbon?(pattern&&ribbon?49:33):12;
        const y=Math.max(0,Math.min(paneHeight-16,Number(y0)+(s.side==="BUY"?offset:-offset-15)));
        return [{...s,x:Number(x),y}];
      });
      return {rects,labels};
    } catch { return empty; }
  }, [patternsEnabled, formationV2Settings, formationMode, renko, tf, symbol, height, candles, overlayTick, ribbonEnabled]);

  const patternLabels = React.useMemo(() => {
    if (!patternsEnabled) return [] as Array<{
      key: string;
      x: number;
      y: number;
      label: string;
      side: "BUY" | "SELL" | "NEUTRAL";
      signalTime: number;
    }>;

    const chart = chartRef.current;
    const candleSeries = candleSeriesRef.current;
    if (!chart || !candleSeries || !displayCacheRef.current.length) return [];

    try {
      // Use the shared projection for labels without changing candle colors.
      // No separate detection/nearest-time decision during React render.
      const stacks = new Map<string, number>();
      return formationPlacementsRef.current.flatMap(({ signal: p, bar }) => {
        const x = chart.timeScale().timeToCoordinate(bar.time as any);
        const labelPrice = p.side === "SELL" ? toNum(bar.high) : toNum(bar.low);
        const y0 = candleSeries.priceToCoordinate(labelPrice);
        if (x == null || y0 == null) return [];

        const stackKey = `${Number(bar.time)}|${p.side}`;
        const stack = stacks.get(stackKey) ?? 0;
        stacks.set(stackKey, stack + 1);
        const y = Number(y0) + (p.side === "SELL" ? -26 - stack * 15 : 14 + stack * 15);

        return [{
          key: `${Number(p.time)}-${p.side}`,
          x: Number(x),
          y,
          label: p.label,
          side: p.side,
          signalTime: Number(p.confirmedThrough),
        }];
      });
    } catch {
      return [];
    }
  }, [patternsEnabled, overlayTick, candles, heikinAshi, renko]);

  // FORMATIONS is a visual overlay only. Automatic order zones are supplied
  // exclusively by the parent AUTO SCANNER (4/4 READY or central ACTIVE).
  const activeLevels = showTradeLines && levels ? levels : undefined;
  const activeShowTradeLines = !!activeLevels;

  const bbFillOverlay = React.useMemo(() => {
    const chart = chartRef.current;
    const candleSeries = candleSeriesRef.current;
    const bb = bbConfig;

    if (
      !chart ||
      !candleSeries ||
      !bb?.enabled ||
      !bb.background?.enabled
    ) {
      return { points: "", color: "transparent" };
    }

    const safe = displayCacheRef.current;
    if (!safe?.length) {
      return { points: "", color: "transparent" };
    }

    try {
      const lines = buildBbLines(safe, bb, pricePrecision ?? 8);
      const count = Math.min(lines.upper.length, lines.lower.length);
      if (count < 2) return { points: "", color: "transparent" };

      const upperPoints: string[] = [];
      const lowerPoints: string[] = [];

      for (let i = 0; i < count; i++) {
        const upper = lines.upper[i] as any;
        const lower = lines.lower[i] as any;

        const x = chart.timeScale().timeToCoordinate(upper.time);
        const yu = candleSeries.priceToCoordinate(upper.value);
        const yl = candleSeries.priceToCoordinate(lower.value);

        if (
          x == null ||
          yu == null ||
          yl == null ||
          !Number.isFinite(Number(x)) ||
          !Number.isFinite(Number(yu)) ||
          !Number.isFinite(Number(yl))
        ) {
          continue;
        }

        upperPoints.push(`${Number(x)},${Number(yu)}`);
        lowerPoints.push(`${Number(x)},${Number(yl)}`);
      }

      if (upperPoints.length < 2 || lowerPoints.length < 2) {
        return { points: "", color: "transparent" };
      }

      const opacity = Math.max(
        0,
        Math.min(0.5, Number(bb.background.opacity ?? 0.12))
      );
      const color = hexToRgba(bb.background.color ?? "#2563eb", opacity);

      return {
        points: [...upperPoints, ...lowerPoints.reverse()].join(" "),
        color,
      };
    } catch {
      return { points: "", color: "transparent" };
    }
  }, [
    overlayTick,
    bbConfig,
    candles,
    heikinAshi,
    renko,
    renkoBoxSize,
    pricePrecision,
  ]);

  const supertrendStrokePaths = React.useMemo(() => {
    if (!supertrendEnabled) {
      return {
        up: [] as string[],
        down: [] as string[],
      };
    }

    const chart = chartRef.current;
    const candleSeries = candleSeriesRef.current;
    const safe = displayCacheRef.current;

    if (!chart || !candleSeries || !safe?.length) {
      return {
        up: [] as string[],
        down: [] as string[],
      };
    }

    try {
      const st = buildSupertrendLines(
        safe,
        Math.max(2, Math.floor(supertrendPeriod)),
        Math.max(0.1, Number(supertrendMultiplier)),
        pricePrecision ?? 8
      );

      const toPaths = (line: any[]) => {
        const paths: string[] = [];
        let points: string[] = [];

        const flush = () => {
          if (points.length >= 2) {
            paths.push(points.join(" "));
          }
          points = [];
        };

        for (const p of line) {
          if (!Number.isFinite(Number((p as any).value))) {
            flush();
            continue;
          }

          const x =
            chart.timeScale().timeToCoordinate(
              (p as any).time
            );

          const y =
            candleSeries.priceToCoordinate(
              Number((p as any).value)
            );

          if (
            x == null ||
            y == null ||
            !Number.isFinite(Number(x)) ||
            !Number.isFinite(Number(y))
          ) {
            flush();
            continue;
          }

          points.push(`${Number(x)},${Number(y)}`);
        }

        flush();
        return paths;
      };

      return {
        up: toPaths(st.up as any[]),
        down: toPaths(st.down as any[]),
      };
    } catch {
      return {
        up: [] as string[],
        down: [] as string[],
      };
    }
  }, [
    overlayTick,
    supertrendEnabled,
    supertrendPeriod,
    supertrendMultiplier,
    supertrendUpLineEnabled,
    supertrendDownLineEnabled,
    supertrendUpColor,
    supertrendDownColor,
    candles,
    heikinAshi,
    renko,
    renkoBoxSize,
    pricePrecision,
  ]);

  const supertrendFillPolygons = React.useMemo(() => {
    if (!supertrendEnabled) {
      return [] as Array<{
        key: string;
        points: string;
        fill: string;
      }>;
    }

    const chart = chartRef.current;
    const candleSeries = candleSeriesRef.current;
    const safe = displayCacheRef.current;

    if (!chart || !candleSeries || !safe?.length) {
      return [];
    }

    try {
      const st = buildSupertrendLines(
        safe,
        Math.max(2, Math.floor(supertrendPeriod)),
        Math.max(0.1, Number(supertrendMultiplier)),
        pricePrecision ?? 8
      );

      // TradingView:
      // bodyMiddle = (open + close) / 2
      const bodyMiddleMap = new Map<number, number>();

      for (const c of safe) {
        const anyC = c as any;
        bodyMiddleMap.set(
          Number(c.time),
          (toNum(anyC.open) + toNum(anyC.close)) / 2
        );
      }

      const buildPolygons = (
        line: any[],
        enabled: boolean,
        fill: string,
        prefix: string
      ) => {
        if (!enabled) {
          return [] as Array<{
            key: string;
            points: string;
            fill: string;
          }>;
        }

        const segments: Array<
          Array<{
            x: number;
            yLine: number;
            yBody: number;
          }>
        > = [];

        let current: Array<{
          x: number;
          yLine: number;
          yBody: number;
        }> = [];

        const flush = () => {
          if (current.length >= 2) {
            segments.push(current);
          }
          current = [];
        };

        for (const p of line) {
          // Gdy buildSupertrendLines daje brak value,
          // traktujemy to jak fillgaps=false z TradingView.
          if (!Number.isFinite(Number((p as any).value))) {
            flush();
            continue;
          }

          const bodyMiddle =
            bodyMiddleMap.get(Number((p as any).time));

          if (!Number.isFinite(Number(bodyMiddle))) {
            flush();
            continue;
          }

          const x =
            chart.timeScale().timeToCoordinate(
              (p as any).time
            );

          const yLine =
            candleSeries.priceToCoordinate(
              Number((p as any).value)
            );

          const yBody =
            candleSeries.priceToCoordinate(
              Number(bodyMiddle)
            );

          if (
            x == null ||
            yLine == null ||
            yBody == null ||
            !Number.isFinite(Number(x)) ||
            !Number.isFinite(Number(yLine)) ||
            !Number.isFinite(Number(yBody))
          ) {
            flush();
            continue;
          }

          current.push({
            x: Number(x),
            yLine: Number(yLine),
            yBody: Number(yBody),
          });
        }

        flush();

        return segments.map((segment, index) => {
          const bodySide =
            segment.map(
              (p) => `${p.x},${p.yBody}`
            );

          const lineSide =
            [...segment]
              .reverse()
              .map(
                (p) => `${p.x},${p.yLine}`
              );

          return {
            key: `${prefix}-${index}`,
            points: [
              ...bodySide,
              ...lineSide,
            ].join(" "),
            fill,
          };
        });
      };

      return [
        ...buildPolygons(
          st.up as any[],
          supertrendUpBackground,
          hexToRgba(
            supertrendUpColor,
            0.10
          ),
          "st-up"
        ),
        ...buildPolygons(
          st.down as any[],
          supertrendDownBackground,
          hexToRgba(
            supertrendDownColor,
            0.10
          ),
          "st-down"
        ),
      ];
    } catch {
      return [];
    }
  }, [
    overlayTick,
    supertrendEnabled,
    supertrendPeriod,
    supertrendMultiplier,
    supertrendUpBackground,
    supertrendDownBackground,
    supertrendUpColor,
    supertrendDownColor,
    candles,
    heikinAshi,
    renko,
    renkoBoxSize,
    pricePrecision,
  ]);

  React.useEffect(() => {
    try {
      localStorage.setItem("chart_follow_tick", followOnTick ? "1" : "0");
      localStorage.setItem("chart_right_pad", rightPadOn ? "1" : "0");
    } catch {}
  }, [followOnTick, rightPadOn]);

  React.useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    chart.applyOptions({ timeScale: { rightOffset } });
    scheduleOverlayRefresh();
    if (followOnTick && !detached && !manualPanRef.current) {
      try {
        followLatestBar();
      } catch {}
    }
  }, [rightOffset, followOnTick, detached, followLatestBar]);

  // FIX BOX/PAN: drawing tools own the pointer gesture. Native chart dragging
  // must be disabled while drawing or moving an object, and restored in SELECT.
  React.useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    chart.applyOptions({
      handleScroll: { pressedMouseMove: false },
    });
  }, [activeDrawTool]);

  // Jedno źródło ustawień Renko. AUTO is LOCKED per symbol/timeframe.
  // Recalculating ATR box-size on every incoming candle rebuilds the entire RENKO
  // history and changes logical X positions, which makes drawings jump left/right.
  const renkoAutoLockRef = React.useRef<{ key: string; box: number }>({ key: "", box: 0 });
  const currentRenkoBox = React.useMemo(() => {
    const source =
      renkoCandles && renkoCandles.length
        ? normalizeCandles(renkoCandles)
        : normalizeCandles(candles ?? []);

    if (source.length < 15) return 0;

    const manual = Number(renkoBoxSize);
    if (Number.isFinite(manual) && manual > 0) {
      renkoAutoLockRef.current = { key: "", box: 0 };
      return manual;
    }

    const key = `${symbol}|${tf ?? "default"}`;
    if (renkoAutoLockRef.current.key === key && renkoAutoLockRef.current.box > 0) {
      return renkoAutoLockRef.current.box;
    }
    const box = autoRenkoBoxSize(source);
    if (box > 0 && Number.isFinite(box)) renkoAutoLockRef.current = { key, box };
    return box;
  }, [renkoBoxSize, renkoCandles, candles, symbol, tf]);

  const effectiveEmaConfigs = React.useMemo(() => {
    if (emaConfigs !== undefined) {
      return (emaConfigs ?? [])
        .filter((x) => Number.isFinite(x.period) && x.period > 0)
        .map((x) => ({
          period: Math.floor(x.period),
          color: x.color || "#e2e8f0",
          width: (x.width ?? 2) as 1 | 2 | 3 | 4,
        }));
    }
    return showEma ? [{ period: emaPeriod, color: "#3b82f6", width: 2 as const }] : [];
  }, [emaConfigs, showEma, emaPeriod]);

  function ensureEmaSeries(period: number, colorHex: string, width: 1 | 2 | 3 | 4) {
    const chart = chartRef.current;
    if (!chart) return null;

    const map = emaSeriesMapRef.current;
    const existing = map.get(period);
    if (existing) {
      existing.applyOptions({
        color: hexToRgba(colorHex, 0.95),
        lineWidth: width as any,
        visible: true,
        priceLineVisible: false,
        lastValueVisible: false,
      });
      return existing;
    }

    const series = chart.addLineSeries({
      color: hexToRgba(colorHex, 0.95),
      lineWidth: width as any,
      visible: true,
      priceLineVisible: false,
      lastValueVisible: false,
    });
    map.set(period, series);
    return series;
  }

  function removeEmaSeries(period: number) {
    const chart = chartRef.current;
    if (!chart) return;
    const map = emaSeriesMapRef.current;
    const s = map.get(period);
    if (!s) return;
    try {
      chart.removeSeries(s);
    } catch {}
    map.delete(period);
  }

  function ensureBbSeries(bb: BbConfig) {
    const chart = chartRef.current;
    if (!chart) return;

    const colors = {
      upper: bb?.colors?.upper ?? "#a855f7",
      basis: bb?.colors?.basis ?? "#e2e8f0",
      lower: bb?.colors?.lower ?? "#a855f7",
    };

    const widths = {
      upper: (bb?.widths?.upper ?? 2) as 1 | 2 | 3 | 4,
      basis: (bb?.widths?.basis ?? 2) as 1 | 2 | 3 | 4,
      lower: (bb?.widths?.lower ?? 2) as 1 | 2 | 3 | 4,
    };

    if (!bbSeriesRef.current.upper) {
      bbSeriesRef.current.upper = chart.addLineSeries({
        color: hexToRgba(colors.upper, 0.9),
        lineWidth: widths.upper as any,
        visible: true,
        priceLineVisible: false,
        lastValueVisible: false,
      });
    } else {
      bbSeriesRef.current.upper.applyOptions({
        color: hexToRgba(colors.upper, 0.9),
        lineWidth: widths.upper as any,
        visible: true,
        priceLineVisible: false,
        lastValueVisible: false,
      });
    }

    if (!bbSeriesRef.current.basis) {
      bbSeriesRef.current.basis = chart.addLineSeries({
        color: hexToRgba(colors.basis, 0.8),
        lineWidth: widths.basis as any,
        lineStyle: LineStyle.Dotted,
        visible: true,
        priceLineVisible: false,
        lastValueVisible: false,
      });
    } else {
      bbSeriesRef.current.basis.applyOptions({
        color: hexToRgba(colors.basis, 0.8),
        lineWidth: widths.basis as any,
        lineStyle: LineStyle.Dotted,
        visible: true,
        priceLineVisible: false,
        lastValueVisible: false,
      });
    }

    if (!bbSeriesRef.current.lower) {
      bbSeriesRef.current.lower = chart.addLineSeries({
        color: hexToRgba(colors.lower, 0.9),
        lineWidth: widths.lower as any,
        visible: true,
        priceLineVisible: false,
        lastValueVisible: false,
      });
    } else {
      bbSeriesRef.current.lower.applyOptions({
        color: hexToRgba(colors.lower, 0.9),
        lineWidth: widths.lower as any,
        visible: true,
        priceLineVisible: false,
        lastValueVisible: false,
      });
    }
  }

  function ensureSupertrendSeries() {
    const chart = chartRef.current;
    if (!chart) return;

    if (!supertrendSeriesRef.current.up) {
      supertrendSeriesRef.current.up = chart.addLineSeries({
        color: supertrendUpColor,
        lineWidth: 4,
        visible: supertrendUpLineEnabled,
        priceLineVisible: false,
        lastValueVisible: false,
        crosshairMarkerVisible: false,
      });
    } else {
      supertrendSeriesRef.current.up.applyOptions({
        color: supertrendUpColor,
        lineWidth: 4,
        visible: supertrendUpLineEnabled,
        priceLineVisible: false,
        lastValueVisible: false,
        crosshairMarkerVisible: false,
      });
    }

    if (!supertrendSeriesRef.current.down) {
      supertrendSeriesRef.current.down = chart.addLineSeries({
        color: supertrendDownColor,
        lineWidth: 4,
        visible: supertrendDownLineEnabled,
        priceLineVisible: false,
        lastValueVisible: false,
        crosshairMarkerVisible: false,
      });
    } else {
      supertrendSeriesRef.current.down.applyOptions({
        color: supertrendDownColor,
        lineWidth: 4,
        visible: supertrendDownLineEnabled,
        priceLineVisible: false,
        lastValueVisible: false,
        crosshairMarkerVisible: false,
      });
    }
  }

  const clearTradeLineSeries = React.useCallback(() => {
    const chart = chartRef.current;
    if (!chart) return;
    try {
      if (tradeLineSeriesRef.current.entry) chart.removeSeries(tradeLineSeriesRef.current.entry);
      if (tradeLineSeriesRef.current.sl) chart.removeSeries(tradeLineSeriesRef.current.sl);
      for (const s of tradeLineSeriesRef.current.tps) chart.removeSeries(s);
    } catch {}
    tradeLineSeriesRef.current = { tps: [] };
  }, []);

  const clearRibbon = React.useCallback(() => {
    const chart = chartRef.current;
    const changed = ribbonSeriesRef.current.size > 0 || ribbonModelRef.current !== null || ribbonMarkersRef.current.length > 0;
    if (chart) for (const line of ribbonSeriesRef.current.values()) {
      try { chart.removeSeries(line); } catch {}
    }
    ribbonSeriesRef.current.clear();
    ribbonModelRef.current = null;
    ribbonRenderedRef.current = null;
    ribbonMarkersRef.current = [];
    if (changed) scheduleOverlayRefresh();
  }, [scheduleOverlayRefresh]);

  const applyRibbon = React.useCallback((displayed: CandlestickData[], prec: number, minMove: number) => {
    const chart = chartRef.current;
    const settings = normalizeRibbonSettings(ribbonSettings);
    const step = FORMATION_TF_SECONDS[(tf ?? "").toUpperCase()];
    const sourceStep = renko && renkoCandles.length ? FORMATION_TF_SECONDS[(renkoSourceTf ?? tf ?? "").toUpperCase()] : step;
    if (!chart || !ribbonEnabled || !step || !sourceStep || !displayed.length || !settings.visibleTfs.includes(tf as RibbonTf)) { clearRibbon(); return; }
    const now = Date.now()/1000;
    const key = `${symbol}|${tf}|${JSON.stringify(settings)}`;
    const raw = rawCacheRef.current.filter(c => Number(c.time) + step <= now);
    const sameBar = (a: RibbonBar, b: CandlestickData) => a.time === Number(b.time) && a.open === b.open && a.high === b.high && a.low === b.low && a.close === b.close;
    try {
      let cache = ribbonModelRef.current;
      if (!cache || cache.key !== key || cache.raw.length !== raw.length || !cache.raw.every((b,i) => sameBar(b,raw[i]))) {
        const source = raw.map(b => ({ open:b.open, high:b.high, low:b.low, close:b.close, time:Number(b.time) }));
        cache = {key, raw:source, model:computeTrendRibbon(source,step,settings)};
        ribbonModelRef.current = cache;
      }
      const previous = ribbonRenderedRef.current;
      const display = displayed as FormationDisplayBar[];
      const sameDisplay = previous && previous.model === cache.model && previous.renko === renko && previous.sourceStep === sourceStep && previous.prec === prec && previous.minMove === minMove &&
        previous.display.length === display.length && previous.display.every((b,i) => {
          const d = display[i];
          return b.time === Number(d.time) && b.renkoSourceTime === d.renkoSourceTime && b.renkoForming === d.renkoForming &&
            (!renko || b.renkoForming || sameBar(b,d)) &&
            // The currently open Renko source candle becomes eligible when it closes even if there is no new brick.
            (!renko || (Number(b.renkoSourceTime ?? b.time)+sourceStep <= previous.now) === (Number(d.renkoSourceTime ?? d.time)+sourceStep <= now));
        });
      if (sameDisplay) return;
      const bars: RibbonDisplayBar[] = display.map(b => ({open:b.open,high:b.high,low:b.low,close:b.close,time:Number(b.time),renkoSourceTime:b.renkoSourceTime,renkoForming:b.renkoForming}));
      const {projection,markers} = projectTrendRibbon(cache.model,bars,step,sourceStep,renko,now);
      const wanted = new Set<number>([...(settings.showRibbon ? cache.model.periods.map((_,i)=>i) : []), ...(settings.showMain ? [6] : [])]);
      for (const [i,line] of ribbonSeriesRef.current) if (!wanted.has(i)) {
        chart.removeSeries(line); ribbonSeriesRef.current.delete(i);
      }
      for (const i of wanted) {
        const main = i === 6;
        let line = ribbonSeriesRef.current.get(i);
        const opts = {color:settings.neutralColor,lineWidth:main?settings.mainWidth:1 as const,
          priceLineVisible:false,lastValueVisible:main&&settings.axisValue,crosshairMarkerVisible:false,
          priceFormat:{type:"price" as const,precision:prec,minMove}};
        if (!line) {
          line = chart.addLineSeries(opts);
          ribbonSeriesRef.current.set(i,line);
          if (v6ManualPriceRangeRef.current) line.applyOptions({autoscaleInfoProvider:v6PriceRangeProvider as any});
        } else line.applyOptions(opts);
        const paint = (dir:"UP"|"DOWN"|"WAIT") => dir === "UP" ? settings.upColor : dir === "DOWN" ? settings.downColor : settings.neutralColor;
        const data = projection.map(({bar,frame}) => ({
          time:bar.time as UTCTimestamp, value: main ? frame.main : frame.values[i],
          color: main ? paint(frame.mainTrend) : hexToRgba(paint(frame.ribbon),i===0?0.9:i===5?0.40:0.63),
        }));
        line.setData(data);
      }
      ribbonMarkersRef.current = markers;
      ribbonRenderedRef.current = {model:cache.model,display:bars,sourceStep,renko,prec,minMove,now};
      scheduleOverlayRefresh();
    } catch { clearRibbon(); }
  }, [symbol, tf, renko, renkoCandles.length, renkoSourceTf, ribbonEnabled, ribbonSettings, clearRibbon, scheduleOverlayRefresh, v6PriceRangeProvider]);


  const applyIndicators = React.useCallback(
    (safeForChart: CandlestickData[], prec: number, minMove: number) => {
      const chart = chartRef.current;
      if (!chart || !safeForChart.length) return;
      applyRibbon(safeForChart, prec, minMove);

      const want = new Set<number>(effectiveEmaConfigs.map((c) => c.period));

      for (const p of Array.from(emaSeriesMapRef.current.keys())) {
        if (!want.has(p)) removeEmaSeries(p);
      }

      const closes = safeForChart.map((c) => toNum((c as any).close));

      for (const cfg of effectiveEmaConfigs) {
        const period = Math.max(1, Math.floor(cfg.period));
        const s = ensureEmaSeries(period, cfg.color, cfg.width);
        if (!s) continue;

        s.applyOptions({
          priceFormat: { type: "price", precision: prec, minMove },
          visible: true,
          priceLineVisible: false,
          lastValueVisible: false,
        });

        const emaArr = period === FORMATION_EMA_PERIOD ? [] : calcEMA(closes, period);
        const data: LineData[] = period === FORMATION_EMA_PERIOD
          ? projectCanonicalEma200(rawCacheRef.current, safeForChart, prec)
          : safeForChart.map((c, i) => ({
              time: c.time as UTCTimestamp,
              value: Number(emaArr[i].toFixed(Math.min(prec + 1, 8))),
            }));
        s.setData(data);
      }

      const bb = bbConfig;
      if (bb?.enabled) {
        ensureBbSeries(bb);
        const lines = buildBbLines(safeForChart, bb, prec);

        bbSeriesRef.current.upper?.applyOptions({
          visible: true,
          priceFormat: { type: "price", precision: prec, minMove },
          priceLineVisible: false,
          lastValueVisible: false,
        });
        bbSeriesRef.current.basis?.applyOptions({
          visible: true,
          priceFormat: { type: "price", precision: prec, minMove },
          priceLineVisible: false,
          lastValueVisible: false,
        });
        bbSeriesRef.current.lower?.applyOptions({
          visible: true,
          priceFormat: { type: "price", precision: prec, minMove },
          priceLineVisible: false,
          lastValueVisible: false,
        });

        bbSeriesRef.current.upper?.setData(lines.upper);
        bbSeriesRef.current.basis?.setData(lines.basis);
        bbSeriesRef.current.lower?.setData(lines.lower);
      } else {
        bbSeriesRef.current.upper?.setData([]);
        bbSeriesRef.current.basis?.setData([]);
        bbSeriesRef.current.lower?.setData([]);

        bbSeriesRef.current.upper?.applyOptions({ visible: false });
        bbSeriesRef.current.basis?.applyOptions({ visible: false });
        bbSeriesRef.current.lower?.applyOptions({ visible: false });
      }

      if (supertrendEnabled) {
        ensureSupertrendSeries();

        const st = buildSupertrendLines(
          safeForChart,
          Math.max(2, Math.floor(supertrendPeriod)),
          Math.max(0.1, Number(supertrendMultiplier)),
          prec
        );

        // WAŻNE: właściwe grube linie SuperTrend rysujemy w warstwie SVG
        // (supertrendStrokePaths). Natywne serie lightweight-charts są ukryte,
        // ponieważ potrafią połączyć dwa segmenty cienką ukośną linią
        // podczas zmiany trendu. Dzięki temu po zmianie kierunku zostaje luka.
        supertrendSeriesRef.current.up?.applyOptions({
          color: supertrendUpColor,
          visible: false,
          priceFormat: { type: "price", precision: prec, minMove },
        });
        supertrendSeriesRef.current.down?.applyOptions({
          color: supertrendDownColor,
          visible: false,
          priceFormat: { type: "price", precision: prec, minMove },
        });

        supertrendSeriesRef.current.up?.setData([]);
        supertrendSeriesRef.current.down?.setData([]);
      } else {
        supertrendSeriesRef.current.up?.setData([]);
        supertrendSeriesRef.current.down?.setData([]);
        supertrendSeriesRef.current.up?.applyOptions({ visible: false });
        supertrendSeriesRef.current.down?.applyOptions({ visible: false });
      }
    },
    [
      bbConfig,
      effectiveEmaConfigs,
      applyRibbon,
      supertrendEnabled,
      supertrendPeriod,
      supertrendMultiplier,
      supertrendUpLineEnabled,
      supertrendDownLineEnabled,
      supertrendUpColor,
      supertrendDownColor,
    ]
  );

  const [tradeZoneCanvasSpec, setTradeZoneCanvasSpec] = React.useState<TradeZoneCanvasSpec>(null);

  const [zoneRects, setZoneRects] = React.useState<
    Array<{
      key: string;
      x: number;
      w: number;
      y: number;
      h: number;
      kind: "TP1" | "TP2" | "TP3" | "SL" | "ENTRY";
    }>
  >([]);

  const [overlayLines, setOverlayLines] = React.useState<
    Array<{ key: string; x: number; w: number; y: number; color: string; width: number }>
  >([]);

  const [zoneLabels, setZoneLabels] = React.useState<
    Array<{
      key: string;
      y: number;
      text: string;
      kind: "TP1" | "TP2" | "TP3" | "SL" | "ENTRY";
      price?: number;
    }>
  >([]);

  const applyTradeLinesWithLevels = React.useCallback(
    (
      safeForChart: CandlestickData[],
      prec: number,
      startT: UTCTimestamp,
      drawLevels: Levels
    ) => {
      const chart = chartRef.current;
      const candleSeries = candleSeriesRef.current;
      if (!chart || !candleSeries || !drawLevels || !safeForChart.length) return;

      clearTradeLineSeries();

      const tps = (
        drawLevels.tps?.length ? drawLevels.tps : drawLevels.tp !== undefined ? [drawLevels.tp] : []
      )
        .filter((x) => Number.isFinite(x))
        .slice(0, 3) as number[];

      const rr =
        drawLevels.rr ??
        (tps.length ? calcRR(drawLevels.entry, drawLevels.sl, tps[tps.length - 1]) : undefined);
      const rrText = rr !== undefined ? `RR ${rr.toFixed(2)}` : "";

      const side: "BUY" | "SELL" =
        drawLevels.side ?? (tps[0] !== undefined && tps[0] < drawLevels.entry ? "SELL" : "BUY");

      const markers: SeriesMarker<UTCTimestamp>[] = [];

      if (highlightTime != null) {
        const signalIdx = findNearestIndexByTime(safeForChart, highlightTime);
        const signalTime =
          signalIdx >= 0 ? (safeForChart[signalIdx].time as UTCTimestamp) : startT;

        markers.push({
          time: signalTime,
          position: side === "BUY" ? "belowBar" : "aboveBar",
          color: "rgba(245,200,76,0.98)",
          shape: side === "BUY" ? "arrowUp" : "arrowDown",
          text: "SIGNAL",
        });
      }

      if (showEntryTimeMarker && safeForChart.length) {
        markers.push({
          time: startT,
          position: side === "BUY" ? "belowBar" : "aboveBar",
          color: side === "BUY" ? "rgba(16,185,129,0.95)" : "rgba(239,68,68,0.95)",
          shape: side === "BUY" ? "arrowUp" : "arrowDown",
          text: rrText ? `Entry • ${rrText}` : "Entry",
        });
      }

      const sortedMarkers = markers
        .filter((m) => m.time != null && Number.isFinite(Number(m.time)))
        .sort((a, b) => Number(a.time) - Number(b.time));

      candleSeries.setMarkers(sortedMarkers);
    },
    [showEntryTimeMarker, highlightTime, clearTradeLineSeries]
  );

  React.useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    if (chartRef.current) {
      try {
        chartRef.current.remove();
      } catch {}
      chartRef.current = null;
      candleSeriesRef.current = null;
      drawingTimelineSeriesRef.current = null;
    }

    const chart = createChart(el, {
      width: el.clientWidth || 800,
      height,
      layout: {
        background: { color: "#0B1220" },
        textColor: "#d1d5db",
      },
      localization: {
        timeFormatter: (time: any) => formatChartDateTime(time),
      },
      grid: {
        vertLines: { color: "rgba(255,255,255,0.05)" },
        horzLines: { color: "rgba(255,255,255,0.05)" },
      },
      rightPriceScale: {
        visible: true,
        borderVisible: true,
        borderColor: "rgba(148,163,184,0.38)",
        entireTextOnly: false,
        scaleMargins: {
          top: 0.08,
          bottom: 0.12,
        },
      },
      timeScale: {
        borderVisible: true,
        borderColor: "rgba(148,163,184,0.38)",
        rightOffset,
        barSpacing: 10,
        // V5.2: finer continuous zoom on the bottom time axis.
        minBarSpacing: 0.75,
        fixLeftEdge: false,
        fixRightEdge: false,
        lockVisibleTimeRangeOnResize: false,
        rightBarStaysOnScroll: false, // V4: do not pin last bar during manual pan
        timeVisible: true,
        secondsVisible: false,
        // Lightweight Charts interprets UTCTimestamp correctly, but without a
        // formatter the axis is effectively shown in UTC. Display labels in
        // the browser/user local timezone (e.g. 22:10 UTC -> 00:10 CEST).
        tickMarkFormatter: (time: any) => formatChartAxisTime(time),
      },
handleScroll: {
  // V3 TEST: native mouse pan, no custom plot pointer overlay.
  pressedMouseMove: false, // Drawing canvas exclusively owns plot dragging
  horzTouchDrag: true,
  vertTouchDrag: false,
  mouseWheel: false,
},

handleScale: {
  mouseWheel: false,
  pinch: true,
  axisPressedMouseMove: {
    time: true,
    price: true,
  },
  axisDoubleClickReset: true,
},

kineticScroll: {
  mouse: false,
  touch: false,
},
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: {
          visible: true,
          color: "rgba(226,232,240,0.85)",
          width: 1,
          style: LineStyle.Dashed,
          labelVisible: true,
        },
        horzLine: {
          visible: true,
          color: "rgba(226,232,240,0.85)",
          width: 1,
          style: LineStyle.Dashed,
          labelVisible: true,
        },
      },
    });

    const candleSeries = chart.addCandlestickSeries({
      upColor: "#22C55E",
      downColor: "#EF4444",
      borderVisible: false,
      wickUpColor: "#22C55E",
      wickDownColor: "#EF4444",

      // Zostawiamy tylko aktualną linię ceny.
      priceLineVisible: true,
      lastValueVisible: true,
    });

    // Whitespace-only series contributes REAL candle timestamps to the shared
    // time scale but draws nothing and does not affect price autoscale.
    const drawingTimelineSeries = chart.addLineSeries({
      visible: false,
      lineVisible: false,
      pointMarkersVisible: false,
      priceLineVisible: false,
      lastValueVisible: false,
      crosshairMarkerVisible: false,
    });

    chartRef.current = chart;
    candleSeriesRef.current = candleSeries;
    drawingTimelineSeriesRef.current = drawingTimelineSeries;

    const onRangeChange = () => {
      publishOscillatorSnapshot();
      onChartPlotWidthChangeRef.current?.(chart.timeScale().width());
      const logical = chart.timeScale().getVisibleLogicalRange();
      onVisibleLogicalRangeChangeRef.current?.(logical ? { from: Number(logical.from), to: Number(logical.to) } : null);
      try {
        scheduleOverlayRefresh();

        // Boxy są HTML/SVG overlayem, więc lightweight-charts nie przesuwa ich
        // automatycznie razem ze świecami. Przy każdym pan/zoom/fit przeliczamy
        // X z czasu świecy SIGNAL, aby strefy zawsze zostały przy sygnale.
        const zoneT = zoneAnchorTimeRef.current;
        if (zoneT != null) {
          const zx = chart.timeScale().timeToCoordinate(zoneT);
          const baseX = zoneBaseXRef.current;
          if (zx != null && Number.isFinite(Number(zx)) && baseX != null) {
            const nextX = Number(zx) + zoneGapPxRef.current;
            const dx = nextX - baseX;
            const tr = `translate3d(${dx}px,0,0)`;
            if (zoneSvgRef.current) zoneSvgRef.current.style.transform = tr;
            if (zoneLabelsRef.current) zoneLabelsRef.current.style.transform = tr;
          }
        }

        const ts: any = chart.timeScale();
        const ds = displayCacheRef.current;
        if (!ds?.length) return;

        const TH = 6;

        const lr = ts.getVisibleLogicalRange?.();
        if (lr && typeof lr.to === "number") {
          const approxLast = ds.length - 1;
          if (approxLast - lr.to > TH) setDetached(true);
          return;
        }

        const vr = ts.getVisibleRange?.();
        const last = lastBarTimeRef.current;
        if (vr && last) {
          const maxT = (vr.to as number) ?? 0;
          if ((last as number) - maxT > TH) setDetached(true);
        }
      } catch {}
    };

    try {
      (chart.timeScale() as any).subscribeVisibleTimeRangeChange?.(onRangeChange);
      (chart.timeScale() as any).subscribeVisibleLogicalRangeChange?.(onRangeChange);
    } catch {}

    candleSeries.subscribeDataChanged(invalidateOscillatorData);
    chart.timeScale().subscribeSizeChange(publishOscillatorSnapshot);

    const ro = new ResizeObserver(() => {
      chart.applyOptions({ width: el.clientWidth || 800 });
      scheduleOverlayRefresh();
      requestAnimationFrame(onRangeChange);
    });
    ro.observe(el);
    requestAnimationFrame(onRangeChange);

    return () => {
      ro.disconnect();
      candleSeries.unsubscribeDataChanged(invalidateOscillatorData);
      chart.timeScale().unsubscribeSizeChange(publishOscillatorSnapshot);
      if (syncFrameRef.current !== null) cancelAnimationFrame(syncFrameRef.current);
      syncFrameRef.current = null;
      syncBarsRef.current = null;
      syncLastSnapshotRef.current = null;

      try {
        (chart.timeScale() as any).unsubscribeVisibleTimeRangeChange?.(onRangeChange);
        (chart.timeScale() as any).unsubscribeVisibleLogicalRangeChange?.(onRangeChange);
      } catch {}

      clearTradeLineSeries();
      for (const p of Array.from(emaSeriesMapRef.current.keys())) {
        removeEmaSeries(p);
      }

      try {
        if (bbSeriesRef.current.upper) chart.removeSeries(bbSeriesRef.current.upper);
        if (bbSeriesRef.current.basis) chart.removeSeries(bbSeriesRef.current.basis);
        if (bbSeriesRef.current.lower) chart.removeSeries(bbSeriesRef.current.lower);
      } catch {}

      bbSeriesRef.current = {};
      ribbonSeriesRef.current.clear();
      ribbonModelRef.current = null;
      ribbonRenderedRef.current = null;
      ribbonMarkersRef.current = [];

      try {
        chart.remove();
      } catch {}

      chartRef.current = null;
      candleSeriesRef.current = null;
      drawingTimelineSeriesRef.current = null;

      setZoneRects([]);
      setOverlayLines([]);
      setZoneLabels([]);

      rawCacheRef.current = [];
      formationCacheRef.current = null;
      formationPlacementsRef.current = [];
      displayCacheRef.current = [];
      lastBarTimeRef.current = null;
      seriesKeyRef.current = "";
      frozenAnchorTimeRef.current = null;
      zoneAnchorTimeRef.current = null;
      frozenAnchorKeyRef.current = "";
      setFreezeDebug({
        frozen: false,
        entry: null,
        anchorTime: null,
        crossedIdx: null,
      });
    };
  }, [clearTradeLineSeries, invalidateOscillatorData, publishOscillatorSnapshot]);

  React.useEffect(() => {
    chartRef.current?.applyOptions({ height, timeScale: { rightOffset } });
    scheduleOverlayRefresh();
    publishOscillatorSnapshot();
  }, [height, rightOffset, scheduleOverlayRefresh, publishOscillatorSnapshot]);

  React.useEffect(() => {
    const chart = chartRef.current;
    const candleSeries = candleSeriesRef.current;
    if (!chart || !candleSeries) return;

    const history = normalizeCandles(candles ?? []);
    const incomingKey = `${symbol}|${tf ?? ""}`;
    const live = latestLiveKeyRef.current === incomingKey ? latestLiveRef.current : null;
    // Never let a delayed historical response rewind the currently forming bar.
    const safeRaw = live && (!history.length || Number(live.time) >= Number(history[history.length - 1].time))
      ? normalizeCandles([...history.filter((c) => Number(c.time) !== Number(live.time)), live])
      : history;
    rawCacheRef.current = safeRaw;

    // V5.6 VIEWPORT HARD LOCK
    // This effect can run whenever the parent publishes a refreshed candles
    // array. Both the hidden timeline setData() and the visible series setData()
    // may rebuild logical indexes. Capture the user's X viewport BEFORE either
    // series is touched and restore it after the rebuild whenever Follow Live
    // is not actively controlling the chart.
    const incomingSeriesKey = `${symbol}|${tf ?? ""}`;
    const sameSeriesBeforeData =
      seriesKeyRef.current !== "" && seriesKeyRef.current === incomingSeriesKey;
    const hardLockedViewport =
      sameSeriesBeforeData && (!followOnTick || detached || manualPanRef.current)
        ? snapshotLogicalViewport()
        : null;

    if (!safeRaw.length || (renko && currentRenkoBox <= 0)) {
      candleSeries.setData([]);
      drawingTimelineSeriesRef.current?.setData([]);
      setTradeZoneCanvasSpec(null);
      invalidateOscillatorData();
      setZoneRects([]);
      setOverlayLines([]);
      setZoneLabels([]);
      displayCacheRef.current = [];
      formationPlacementsRef.current = [];
      clearRibbon();
      setFreezeDebug({
        frozen: false,
        entry: null,
        anchorTime: null,
        crossedIdx: null,
      });
      return;
    }

    const lastCloseRaw = toNum((safeRaw[safeRaw.length - 1] as any)?.close);
    const prec = pricePrecision ?? guessPrecision(symbol, lastCloseRaw);
    const minMove = minMoveFromPrecision(prec);

    candleSeries.applyOptions({
      priceFormat: { type: "price", precision: prec, minMove },
    });

    let safeForChart = safeRaw;

    if (renko) {
      const renkoRaw =
        renkoCandles && renkoCandles.length
          ? normalizeCandles(renkoCandles)
          : safeRaw;

      const manualBox = Number(renkoBoxSize);
      const box =
        Number.isFinite(manualBox) && manualBox > 0
          ? manualBox
          : (currentRenkoBox > 0 ? currentRenkoBox : autoRenkoBoxSize(renkoRaw));

      safeForChart = toRenkoCandles(renkoRaw, box);
    } else if (heikinAshi) {
      safeForChart = toHeikinAshi(safeRaw);
    }

    displayCacheRef.current = safeForChart;

    // Keep X coordinates anchored to the real candle timeline in every mode.
    // Whitespace data changes only the time scale; it renders no line/price.
    // Keep one compact logical timeline in RENKO. Feeding every raw candle into a
    // hidden series creates empty time points between bricks and produces the
    // visible horizontal gaps. Normal candles/HA still use the raw market timeline.
    try {
      const timelineData = renko ? safeForChart : safeRaw;
      drawingTimelineSeriesRef.current?.setData(
        timelineData.map((c) => ({ time: c.time } as any))
      );
      drawingTimelineLastTimeRef.current = timelineData.length
        ? Number(timelineData[timelineData.length - 1].time)
        : null;
    } catch {}

    const placements = patternsEnabled
      ? projectCurrentFormations(safeForChart, getFormationSignals(safeRaw), renko, tf, safeRaw, renkoCandles.length ? renkoSourceTf ?? tf : tf, renkoPmoFilter)
      : [];
    formationPlacementsRef.current = placements;

    const ts: any = chart.timeScale();
    const modeNow = renko ? "RENKO" : heikinAshi ? "HA" : "CANDLES";
    const modeChanged =
      presentationModeRef.current !== "" &&
      presentationModeRef.current !== modeNow;

    // Snapshot the visible MARKET-TIME window before setData(). Lightweight Charts
    // may otherwise recalculate logical indexes (especially for Renko) and the
    // drawing overlay appears to jump.
    candleSeries.setData(safeForChart);
    invalidateOscillatorData();
    presentationModeRef.current = modeNow;

    // Follow Live OFF / detached means data is allowed to change, viewport is not.
    // Restore immediately, before overlays or indicators can observe the rebuilt
    // logical scale. This is intentionally independent from the mode-change path.
    if (hardLockedViewport) {
      restoreLogicalViewport(hardLockedViewport);
    }

    lastBarTimeRef.current = safeForChart.length
      ? (safeForChart[safeForChart.length - 1].time as UTCTimestamp)
      : null;

    const keyNow = `${symbol}|${tf ?? ""}`;
    const isNewSeries = seriesKeyRef.current !== keyNow;
    // Wait for historical data before consuming the initial viewport reset.
    const readyForInitialCenter = history.length > 1 && safeForChart.length > 0;
    if (readyForInitialCenter) seriesKeyRef.current = keyNow;

    if ((isNewSeries || modeChanged) && readyForInitialCenter) {
      manualPanRef.current = false;
      setDetached(false);
      setFollowOnTick(true);
      v6ManualPriceRangeRef.current = null;
      for (const priceSeries of v6PriceSeries()) {
        priceSeries.applyOptions({ autoscaleInfoProvider: undefined } as any);
      }
      chart.priceScale("right").applyOptions({ autoScale: true });
      const span = Math.min(120, Math.max(40, safeForChart.length));
      const to = safeForChart.length - 1 + Math.round(span * 0.15);
      ts.setVisibleLogicalRange({ from: to - span, to });
    } else if (!modeChanged && followOnTick && !detached && !manualPanRef.current) {
      // A presentation switch restores the previous viewport above. Do not
      // overwrite it in the same render by snapping to the newest bar.
      followLatestBar();
    }

    applyIndicators(safeForChart, prec, minMove);

    // Odśwież także wypełnienie pomiędzy górnym i dolnym pasmem BB.
    requestAnimationFrame(() => setOverlayTick((v) => v + 1));

    const anchorKey = makeTradeAnchorKey(symbol, tf, activeLevels);

    if (frozenAnchorKeyRef.current !== anchorKey) {
      frozenAnchorKeyRef.current = anchorKey;
      frozenAnchorTimeRef.current = null;
      zoneAnchorTimeRef.current = null;
      setFreezeDebug({
        frozen: false,
        entry: activeLevels?.entry ?? null,
        anchorTime: null,
        crossedIdx: null,
      });
    }

    if (frozenAnchorTimeRef.current == null && activeShowTradeLines && activeLevels && safeForChart.length) {
      const lastClosedIdx = Math.max(0, safeForChart.length - 2);
      let anchorIdx = lastClosedIdx;

      // Preserve the main scanner's existing anchor behavior.
      if (highlightTime != null) {
        const patternIdx = findNearestIndexByTime(safeForChart, highlightTime);
        if (patternIdx >= 0) {
          anchorIdx = Math.min(patternIdx + 1, lastClosedIdx);
        }
      }

      const anchorTime = safeForChart[anchorIdx].time as UTCTimestamp;

      frozenAnchorTimeRef.current = anchorTime;

      setFreezeDebug({
        frozen: true,
        entry: activeLevels.entry,
        anchorTime: Number(anchorTime),
        crossedIdx: anchorIdx,
      });
    }
    const anchorTime = frozenAnchorTimeRef.current;

    if (activeShowTradeLines && activeLevels && safeForChart.length && anchorTime != null) {
      applyTradeLinesWithLevels(safeForChart, prec, anchorTime, activeLevels);

      // STREFY: kotwiczymy dokładnie do świecy oznaczonej SIGNAL.
      // Główny skaner rysuje marker SIGNAL z highlightTime, więc używamy
      // tego samego czasu również dla boxów. Nie używamy prawej krawędzi
      // wykresu do wyliczania pozycji/szerokości stref.
      const SIGNAL_TO_ZONE_GAP_PX = 12;
      const ZONE_WIDTH_PX = 220;

      let zoneAnchorTime = zoneAnchorTimeRef.current ?? anchorTime;

      if (zoneAnchorTimeRef.current == null && showTradeLines && levels && highlightTime != null) {
        const signalIdx = findNearestIndexByTime(safeForChart, highlightTime);
        if (signalIdx >= 0) {
          zoneAnchorTime = safeForChart[signalIdx].time as UTCTimestamp;
        }
      }

      zoneAnchorTimeRef.current = zoneAnchorTime;
      zoneGapPxRef.current = SIGNAL_TO_ZONE_GAP_PX;
      setTradeZoneCanvasSpec({
        anchorTime: zoneAnchorTime,
        levels: activeLevels,
        widthPx: ZONE_WIDTH_PX,
        gapPx: SIGNAL_TO_ZONE_GAP_PX,
        precision: prec,
      });

      const startXCoord = chart.timeScale().timeToCoordinate(zoneAnchorTime);

      if (startXCoord == null || !Number.isFinite(Number(startXCoord))) {
        setZoneRects([]);
        setOverlayLines([]);
        setZoneLabels([]);
        return;
      }

      const startX = Number(startXCoord) + SIGNAL_TO_ZONE_GAP_PX;
      zoneBaseXRef.current = startX;
      if (zoneSvgRef.current) zoneSvgRef.current.style.transform = "translate3d(0,0,0)";
      if (zoneLabelsRef.current) zoneLabelsRef.current.style.transform = "translate3d(0,0,0)";
      const zoneW = ZONE_WIDTH_PX;

      const tps = (
        activeLevels.tps?.length ? activeLevels.tps : activeLevels.tp !== undefined ? [activeLevels.tp] : []
      )
        .filter((x) => Number.isFinite(x))
        .slice(0, 3) as number[];

      const tp1 = tps[0];
      const tp2 = tps[1];
      const tp3 = tps[2];

      const side: "BUY" | "SELL" =
        activeLevels.side ?? (tp1 !== undefined && tp1 < activeLevels.entry ? "SELL" : "BUY");

      const zr: Array<{
        key: string;
        x: number;
        w: number;
        y: number;
        h: number;
        kind: "TP1" | "TP2" | "TP3" | "SL" | "ENTRY";
      }> = [];

      const ol: Array<{
        key: string;
        x: number;
        w: number;
        y: number;
        color: string;
        width: number;
      }> = [];

      const lbls: Array<{
        key: string;
        y: number;
        text: string;
        kind: "TP1" | "TP2" | "TP3" | "SL" | "ENTRY";
        price?: number;
      }> = [];

      const addBand = (
        from: number,
        to: number,
        kind: "TP1" | "TP2" | "TP3" | "SL" | "ENTRY",
        key: string
      ) => {
        const y1p = candleSeries.priceToCoordinate(from);
        const y2p = candleSeries.priceToCoordinate(to);
        if (y1p == null || y2p == null) return;

        const y1n = y1p as number;
        const y2n = y2p as number;

        const top = Math.min(y1n, y2n);
        const bottom = Math.max(y1n, y2n);
        const minHeight = kind === "ENTRY" ? 18 : 6;
        const h = Math.max(minHeight, bottom - top);

        zr.push({
          key,
          x: startX,
          w: zoneW,
          y: top,
          h,
          kind,
        });
      };

      const addOL = (price: number, key: string, color: string, widthPx: number) => {
        const yv = candleSeries.priceToCoordinate(price);
        if (yv == null) return;
        const y = yv as number;
        ol.push({ key, x: startX, w: zoneW, y, color, width: widthPx });
      };

      const addLabelAtPrice = (
        price: number,
        text: string,
        kind: "TP1" | "TP2" | "TP3" | "SL" | "ENTRY"
      ) => {
        const yv = candleSeries.priceToCoordinate(price);
        if (yv == null) return;
        const y = yv as number;
        lbls.push({ key: `${text}-${price}`, y, text, kind, price });
      };

      // ENTRY must stay a narrow reaction band around the entry price.
      // Some scanner payloads contain a broad zone; rendering it directly can
      // cover the whole SL->TP area (the large green box visible in the chart).
      const riskDistance = Math.max(1e-9, Math.abs(activeLevels.entry - activeLevels.sl));
      const maxEntryHalf = riskDistance * 0.10;
      const entryZone = activeLevels.zones?.find((z) => z.label === "ENTRY");
      let entryFrom = activeLevels.entry - maxEntryHalf;
      let entryTo = activeLevels.entry + maxEntryHalf;
      if (entryZone && Number.isFinite(entryZone.from) && Number.isFinite(entryZone.to)) {
        const rawHalf = Math.abs(entryZone.to - entryZone.from) / 2;
        const safeHalf = Math.min(Math.max(rawHalf, riskDistance * 0.025), maxEntryHalf);
        entryFrom = activeLevels.entry - safeHalf;
        entryTo = activeLevels.entry + safeHalf;
      }
      addBand(entryFrom, entryTo, "ENTRY", "ENTRY");

      if (Number.isFinite(activeLevels.sl) && Number.isFinite(activeLevels.entry)) {
        addBand(activeLevels.sl, activeLevels.entry, "SL", "SL");
      }

      if (side === "BUY") {
        if (tp1 !== undefined) addBand(activeLevels.entry, tp1, "TP1", "TP1");
        if (tp2 !== undefined && tp1 !== undefined) addBand(tp1, tp2, "TP2", "TP2");
        if (tp3 !== undefined && tp2 !== undefined) addBand(tp2, tp3, "TP3", "TP3");
      } else {
        if (tp1 !== undefined) addBand(tp1, activeLevels.entry, "TP1", "TP1");
        if (tp2 !== undefined && tp1 !== undefined) addBand(tp2, tp1, "TP2", "TP2");
        if (tp3 !== undefined && tp2 !== undefined) addBand(tp3, tp2, "TP3", "TP3");
      }

      const entryLineColor =
        side === "BUY" ? "rgba(16,185,129,0.95)" : "rgba(239,68,68,0.95)";

      addOL(activeLevels.entry, `OL-ENTRY-${activeLevels.entry}`, entryLineColor, 3);
      addOL(activeLevels.sl, `OL-SL-${activeLevels.sl}`, "rgba(239,68,68,0.95)", 3);
      if (tp1 !== undefined) addOL(tp1, `OL-TP1-${tp1}`, "rgba(16,185,129,0.92)", 2);
      if (tp2 !== undefined) addOL(tp2, `OL-TP2-${tp2}`, "rgba(16,185,129,0.85)", 2);
      if (tp3 !== undefined) addOL(tp3, `OL-TP3-${tp3}`, "rgba(16,185,129,0.78)", 2);

      addLabelAtPrice(activeLevels.entry, "ENTRY", "ENTRY");
      addLabelAtPrice(activeLevels.sl, "SL", "SL");
      if (tp1 !== undefined) addLabelAtPrice(tp1, "TP1", "TP1");
      if (tp2 !== undefined) addLabelAtPrice(tp2, "TP2", "TP2");
      if (tp3 !== undefined) addLabelAtPrice(tp3, "TP3", "TP3");

      setZoneRects(zr);
      setOverlayLines(ol);
      setZoneLabels(lbls);
    } else if (!activeShowTradeLines) {
      try {
        candleSeries.setMarkers([]);
      } catch {}
      clearTradeLineSeries();
      setZoneRects([]);
      setOverlayLines([]);
      setZoneLabels([]);
      setTradeZoneCanvasSpec(null);
      frozenAnchorTimeRef.current = null;
      zoneAnchorTimeRef.current = null;
      frozenAnchorKeyRef.current = "";
      setFreezeDebug({
        frozen: false,
        entry: null,
        anchorTime: null,
        crossedIdx: null,
      });
    }
  }, [
    candles,
    symbol,
    tf,
    effectiveEmaConfigs,
    bbConfig,
    heikinAshi,
    renko,
    renkoCandles,
    renkoSourceTf,
    renkoPmoFilter,
    renkoBoxSize,
    currentRenkoBox,
    patternsEnabled,
    getFormationSignals,
    projectCurrentFormations,
    activeShowTradeLines,
    activeLevels,
    applyTradeLinesWithLevels,
    height,
    pricePrecision,
    highlightTime,
    followOnTick,
    rightPadOn,
    detached,
    applyIndicators,
    clearRibbon,
    clearTradeLineSeries,
    followLatestBar,
    snapshotLogicalViewport,
    restoreLogicalViewport,
    invalidateOscillatorData,
  ]);

  React.useEffect(() => {
    if (!liveCandle || (renko && currentRenkoBox <= 0)) return;

    const chart = chartRef.current;
    const candleSeries = candleSeriesRef.current;
    if (!chart || !candleSeries) return;

    const keyNow = `${symbol}|${tf ?? ""}`;
    if (seriesKeyRef.current && seriesKeyRef.current !== keyNow) return;

    const lc = normalizeCandle(liveCandle);
    if (latestLiveKeyRef.current !== keyNow) {
      latestLiveRef.current = null;
      latestLiveKeyRef.current = keyNow;
    }
    const previousLive = latestLiveRef.current;
    if (previousLive && Number(lc.time) < Number(previousLive.time)) return;
    latestLiveRef.current = lc;

    const raw = rawCacheRef.current ?? [];
    const last = raw[raw.length - 1];
    if (last && Number(lc.time) < Number(last.time)) return;

    if (!last) {
      rawCacheRef.current = [lc];
    } else {
      const t = lc.time as number;
      const lastT = last.time as number;

      if (t === lastT) rawCacheRef.current = [...raw.slice(0, -1), lc];
      else if (t > lastT) rawCacheRef.current = [...raw, lc].slice(-(LIVE_CHART_HISTORY_LIMIT[(tf ?? "").toUpperCase()] ?? Math.max(raw.length, 900)));
      else return;
    }

    const safeRaw = rawCacheRef.current;

    if (renko) {
      if (!safeRaw.length) return;
      // RENKO LIVE: historia Renko może pochodzić z osobnego TF (np. M1),
      // ale ostatni tick MUSI być dopięty do tego źródła. Wcześniej liveCandle
      // trafiał tylko do safeRaw, więc przy przekazanym renkoCandles Renko nie
      // widziało bieżącej ceny i wyglądało jak zamrożone.
      const renkoBase =
        renkoCandles && renkoCandles.length
          ? normalizeCandles(renkoCandles)
          : safeRaw;

      const renkoRaw = (() => {
        if (!renkoBase.length) return [lc];
        const out = [...renkoBase];
        const lastRenkoSource = out[out.length - 1];
        const liveT = Number(lc.time);
        const lastT = Number(lastRenkoSource.time);

        if (liveT === lastT) out[out.length - 1] = lc;
        else if (liveT > lastT) out.push(lc);
        else {
          // Gdy źródło Renko ma nowszy bucket czasu niż główny wykres,
          // zachowujemy jego czas, ale podmieniamy close na aktualny tick.
          out[out.length - 1] = {
            ...(lastRenkoSource as any),
            high: Math.max(toNum((lastRenkoSource as any).high), toNum((lc as any).close)),
            low: Math.min(toNum((lastRenkoSource as any).low), toNum((lc as any).close)),
            close: toNum((lc as any).close),
          } as CandlestickData;
        }
        return normalizeCandles(out);
      })();

      const box =
        currentRenkoBox > 0
          ? currentRenkoBox
          : autoRenkoBoxSize(renkoRaw);
      const renkoData = toRenkoCandles(renkoRaw, box);
      const prevRenko = displayCacheRef.current;
      displayCacheRef.current = renkoData;

      const placements = patternsEnabled
        ? projectCurrentFormations(renkoData, getFormationSignals(safeRaw), true, tf, safeRaw, renkoCandles.length ? renkoSourceTf ?? tf : tf, renkoPmoFilter)
        : [];
      const labelsChanged = formationPlacementsChanged(formationPlacementsRef.current, placements);
      formationPlacementsRef.current = placements;
      if (labelsChanged && !manualPanRef.current) scheduleOverlayRefresh();

      // VANTAGE-SMOOTH V2: do not rebuild the whole RENKO series on every tick.
      // setData() forces Lightweight Charts to rebuild the time scale and was the
      // main source of lag / viewport kick-back. If history is unchanged, update
      // only the forming/new bricks. Fall back to setData only after a real rebuild.
      const canAppend = renkoHistoryCanAppend(prevRenko, renkoData);

      if (canAppend) {
        const start = Math.max(0, prevRenko.length - 1);
        for (let i = start; i < renkoData.length; i++) {
          candleSeries.update(renkoData[i] as any);
        }
      } else {
        // A real RENKO rebuild is rare, but setData() can recalculate the logical
        // scale. When Follow Live is OFF preserve the user's exact X viewport.
        const lockedViewport = (!followOnTick || detached || manualPanRef.current)
          ? snapshotLogicalViewport()
          : null;
        candleSeries.setData(renkoData);
        restoreLogicalViewport(lockedViewport);
      }

      // V5: never call setData() on the hidden timeline for every market tick.
      // Publish only new/final RENKO time points. This removes the remaining
      // time-scale rebuild that could pull the chart back while the user pans.
      try {
        const timeline = drawingTimelineSeriesRef.current;
        if (timeline && renkoData.length) {
          if (!canAppend && (prevRenko.length !== renkoData.length ||
              prevRenko.some((c, i) => Number(c.time) !== Number(renkoData[i]?.time)))) {
            const lockedViewport = (!followOnTick || detached || manualPanRef.current)
              ? snapshotLogicalViewport() : null;
            timeline.setData(renkoData.map((c) => ({ time: c.time } as any)));
            drawingTimelineLastTimeRef.current = Number(renkoData[renkoData.length - 1].time);
            restoreLogicalViewport(lockedViewport);
          } else {
            const start = Math.max(0, prevRenko.length - 1);
            for (let i = start; i < renkoData.length; i++) {
              const t = Number(renkoData[i].time);
              if (!Number.isFinite(t)) continue;
              timeline.update({ time: renkoData[i].time } as any);
              drawingTimelineLastTimeRef.current = t;
            }
          }
        }
      } catch {}

      invalidateOscillatorData();
      lastBarTimeRef.current = renkoData[renkoData.length - 1]?.time as UTCTimestamp;

      const lastClose = toNum((renkoData[renkoData.length - 1] as any)?.close);
      const prec = pricePrecision ?? guessPrecision(symbol, lastClose);
      const minMove = minMoveFromPrecision(prec);
      if (manualPanRef.current) deferredLiveIndicatorsRef.current = true;
      else {
        applyIndicators(renkoData, prec, minMove);
        if (patternsEnabled) scheduleOverlayRefresh();
      }

      if (followOnTick && !detached && !manualPanRef.current) {
        try {
          followLatestBar();
        } catch {}
      }
      return;
    }

    // Candles/HA: live ticks update only the newest hidden time point. Rebuilding
    // the complete whitespace series on every tick can move the logical viewport.
    try {
      const lastRaw = safeRaw[safeRaw.length - 1];
      if (lastRaw && drawingTimelineSeriesRef.current) {
        const t = Number(lastRaw.time);
        drawingTimelineSeriesRef.current.update({ time: lastRaw.time } as any);
        if (Number.isFinite(t)) drawingTimelineLastTimeRef.current = t;
      }
    } catch {}

    if (heikinAshi) {
      const ha = toHeikinAshi(safeRaw);
      displayCacheRef.current = ha;
      const lockedViewport = (!followOnTick || detached || manualPanRef.current)
        ? snapshotLogicalViewport()
        : null;
      const placements = patternsEnabled
        ? projectCurrentFormations(ha, getFormationSignals(safeRaw), false, tf)
        : [];
      const labelsChanged = formationPlacementsChanged(formationPlacementsRef.current, placements);
      formationPlacementsRef.current = placements;
      candleSeries.setData(ha);
      if (labelsChanged && !manualPanRef.current) scheduleOverlayRefresh();
      invalidateOscillatorData();
      restoreLogicalViewport(lockedViewport);
      lastBarTimeRef.current = ha[ha.length - 1]?.time as UTCTimestamp;

      const lastClose = toNum((ha[ha.length - 1] as any)?.close);
      const prec = pricePrecision ?? guessPrecision(symbol, lastClose);
      const minMove = minMoveFromPrecision(prec);
      if (manualPanRef.current) deferredLiveIndicatorsRef.current = true;
      else {
        applyIndicators(ha, prec, minMove);
        if (patternsEnabled) scheduleOverlayRefresh();
      }

      if (followOnTick && !detached && !manualPanRef.current) {
        try {
          followLatestBar();
        } catch {}
      }
      return;
    }

    // IMPORTANT: keep the drawing/crosshair cache in sync with every live bar.
    // Previously candleSeries.update() moved the visible chart forward, while
    // displayCacheRef still ended a few bars earlier. DrawingsLayer then clamped
    // the cursor to that stale last candle.
    displayCacheRef.current = safeRaw;
    const placements = patternsEnabled
      ? projectCurrentFormations(safeRaw, getFormationSignals(safeRaw), false, tf)
      : [];
    const labelsChanged = formationPlacementsChanged(formationPlacementsRef.current, placements);
    formationPlacementsRef.current = placements;
    candleSeries.update(lc);
    if (labelsChanged && !manualPanRef.current) scheduleOverlayRefresh();
    invalidateOscillatorData();
    lastBarTimeRef.current = lc.time as UTCTimestamp;

    const ds = displayCacheRef.current;
    const nowMs = Date.now();
    if (manualPanRef.current) {
      deferredLiveIndicatorsRef.current = true;
    } else if (ds?.length && nowMs - lastIndicatorLiveUpdateRef.current >= 250) {
      lastIndicatorLiveUpdateRef.current = nowMs;
      const lastClose = toNum((ds[ds.length - 1] as any)?.close);
      const prec = pricePrecision ?? guessPrecision(symbol, lastClose);
      const minMove = minMoveFromPrecision(prec);
      applyIndicators(ds, prec, minMove);
      // Heavy overlays/pattern geometry do not need to recompute on every market tick.
      // Refresh them together with indicators (max 4x/s); the candle itself still uses update().
      scheduleOverlayRefresh();
    }

    if (followOnTick && !detached && !manualPanRef.current) {
      try {
        followLatestBar();
      } catch {}
    }
  }, [
    liveCandle,
    symbol,
    tf,
    heikinAshi,
    renko,
    renkoSourceTf,
    renkoPmoFilter,
    currentRenkoBox,
    followOnTick,
    detached,
    patternsEnabled,
    getFormationSignals,
    projectCurrentFormations,
    scheduleOverlayRefresh,
    applyIndicators,
    pricePrecision,
    followLatestBar,
    snapshotLogicalViewport,
    restoreLogicalViewport,
    invalidateOscillatorData,
  ]);

  const bandStyle = (kind: "TP1" | "TP2" | "TP3" | "SL" | "ENTRY") => {
    if (kind === "SL")
      return {
        fill: "url(#slGrad)",
        stroke: "rgba(239,68,68,0.55)",
        strokeWidth: 1.3,
      };
    if (kind === "TP1")
      return {
        fill: "url(#tpGrad1)",
        stroke: "rgba(16,185,129,0.45)",
        strokeWidth: 1.1,
      };
    if (kind === "TP2")
      return {
        fill: "url(#tpGrad2)",
        stroke: "rgba(16,185,129,0.40)",
        strokeWidth: 1.0,
      };
    if (kind === "TP3")
      return {
        fill: "url(#tpGrad3)",
        stroke: "rgba(16,185,129,0.36)",
        strokeWidth: 0.95,
      };

    const sideForBand: "BUY" | "SELL" = activeLevels?.side ?? "BUY";
    return sideForBand === "BUY"
      ? {
          fill: "url(#entryGradBuy)",
          stroke: "rgba(16,185,129,0.92)",
          strokeWidth: 2.8,
        }
      : {
          fill: "url(#entryGradSell)",
          stroke: "rgba(239,68,68,0.92)",
          strokeWidth: 2.8,
        };
  };

  const pillClasses = (kind: "TP1" | "TP2" | "TP3" | "SL" | "ENTRY") => {
    if (kind === "SL") return "bg-red-600/85 border-red-200/30 text-white";
    if (kind === "ENTRY") {
      const sideForEntry: "BUY" | "SELL" = activeLevels?.side ?? "BUY";
      return sideForEntry === "BUY"
        ? "bg-emerald-500/90 border-emerald-200/30 text-white"
        : "bg-red-500/90 border-red-200/30 text-white";
    }
    return "bg-emerald-500/75 border-emerald-200/25 text-white";
  };

  const safeCandles = React.useMemo(() => normalizeCandles(candles ?? []), [candles]);
  const lastCandle = safeCandles[safeCandles.length - 1] as CandlestickData | undefined;
  const prevCandle = safeCandles[safeCandles.length - 2] as CandlestickData | undefined;

  const lastClose = toNum((lastCandle as any)?.close);
  const prevClose = toNum((prevCandle as any)?.close);
  const priceDelta = lastClose - prevClose;

  const tps = (
    activeLevels?.tps?.length
      ? activeLevels.tps
      : activeLevels?.tp !== undefined
        ? [activeLevels.tp]
        : []
  )
    .filter((x) => Number.isFinite(x))
    .slice(0, 3) as number[];

  const side: "BUY" | "SELL" =
    activeLevels?.side ?? (tps[0] !== undefined && tps[0] < (activeLevels?.entry ?? 0) ? "SELL" : "BUY");

  const rrValue =
    activeLevels?.rr ??
    (activeLevels && tps.length ? calcRR(activeLevels.entry, activeLevels.sl, tps[tps.length - 1]) : undefined);

  const trendScore = Math.max(40, Math.min(96, Math.round(Math.abs(priceDelta) > 0 ? 74 : 68)));
  const qualityLabel =
    rrValue !== undefined ? (rrValue >= 3 ? "STRONG" : rrValue >= 2 ? "GOOD" : "NORMAL") : "GOOD";

  const beginPriceAxisDrag = React.useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (activeDrawTool !== "SELECT") return;

      const chart = chartRef.current;
      const candleSeries = candleSeriesRef.current;
      const safe = displayCacheRef.current;

      if (!chart || !candleSeries || !safe?.length) return;

      try {
        // Bierzemy tylko świece aktualnie widoczne na ekranie.
        const logical = (chart.timeScale() as any).getVisibleLogicalRange?.();

        let fromIdx = 0;
        let toIdx = safe.length - 1;

        if (logical) {
          fromIdx = Math.max(0, Math.floor(Number(logical.from ?? 0)));
          toIdx = Math.min(
            safe.length - 1,
            Math.ceil(Number(logical.to ?? safe.length - 1))
          );
        }

        const visible = safe.slice(fromIdx, toIdx + 1);
        const source = visible.length ? visible : safe;

        const lows = source
          .map((c: any) => Number(c.low))
          .filter(Number.isFinite);

        const highs = source
          .map((c: any) => Number(c.high))
          .filter(Number.isFinite);

        if (!lows.length || !highs.length) return;

        const minValue = Math.min(...lows);
        const maxValue = Math.max(...highs);

        if (!Number.isFinite(minValue) || !Number.isFinite(maxValue)) return;
        if (maxValue <= minValue) return;

        priceAxisDragRef.current = {
          startY: e.clientY,
          minValue,
          maxValue,
        };

        e.currentTarget.setPointerCapture?.(e.pointerId);
        e.preventDefault();
        e.stopPropagation();
      } catch {}
    },
    [activeDrawTool]
  );

  const movePriceAxisDrag = React.useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const state = priceAxisDragRef.current;
      const chart = chartRef.current;
      const candleSeries = candleSeriesRef.current;

      if (!state || !chart || !candleSeries) return;

      try {
        const dy = e.clientY - state.startY;

        const center = (state.minValue + state.maxValue) / 2;
        const initialSpan = Math.max(
          1e-12,
          state.maxValue - state.minValue
        );

        // Ruch w dół = większy zakres cen.
        // Ruch w górę = mniejszy zakres cen.
        const factor = Math.exp(dy * 0.008);
        let span = initialSpan * factor;
        let axisCenter = center;
        // Keep the complete active trade visible while manually scaling prices.
        if (activeLevels) {
          const prices = [activeLevels.entry, activeLevels.sl,
            ...(activeLevels.tps?.length ? activeLevels.tps : [activeLevels.tp])]
            .filter((v): v is number => typeof v === "number" && Number.isFinite(v));
          if (prices.length >= 2) {
            const lo = Math.min(...prices);
            const hi = Math.max(...prices);
            const pad = Math.max((hi - lo) * 0.08, 1e-12);
            span = Math.max(span, hi - lo + 2 * pad);
            axisCenter = Math.max(hi + pad - span / 2,
              Math.min(lo - pad + span / 2, center));
          }
        }
        const minValue = axisCenter - span / 2;
        const maxValue = axisCenter + span / 2;

        // Lightweight Charts nie udostępnia publicznego setVisibleRange()
        // dla priceScale. Dlatego wymuszamy zakres przez autoscaleInfoProvider
        // na głównej serii świec.
        v6ManualPriceRangeRef.current = { min: minValue, max: maxValue };
        for (const series of v6PriceSeries()) {
          series.applyOptions({ autoscaleInfoProvider: v6PriceRangeProvider as any } as any);
        }

        chart.priceScale("right").applyOptions({
          autoScale: true,
        });

        scheduleOverlayRefresh();

        e.preventDefault();
        e.stopPropagation();
      } catch {}
    },
    [activeLevels, v6PriceSeries, v6PriceRangeProvider, scheduleOverlayRefresh]
  );

  const endPriceAxisDrag = React.useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      priceAxisDragRef.current = null;

      try {
        e.currentTarget.releasePointerCapture?.(e.pointerId);
      } catch {}
    },
    []
  );

  const resetPriceAxis = React.useCallback(() => {
    const chart = chartRef.current;
    const candleSeries = candleSeriesRef.current;

    if (!chart || !candleSeries) return;

    try {
      // Restore autoscale for ALL right-scale series, not only candles.
      // V6 sets a shared provider on indicators too; leaving one behind
      // can keep the chart flattened after a price-axis reset.
      v6ManualPriceRangeRef.current = null;
      for (const priceSeries of v6PriceSeries()) {
        priceSeries.applyOptions({ autoscaleInfoProvider: undefined } as any);
      }

      chart.priceScale("right").applyOptions({
        autoScale: true,
      });

      scheduleOverlayRefresh();
    } catch {}
  }, []);

  const beginTimeAxisDrag = React.useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (activeDrawTool !== "SELECT") return;

      const chart = chartRef.current;
      if (!chart) return;

      try {
        const ts: any = chart.timeScale();
        const range = ts.getVisibleLogicalRange?.();
        if (!range || !Number.isFinite(range.from) || !Number.isFinite(range.to)) {
          return;
        }

        timeAxisDragRef.current = {
          startX: e.clientX,
          from: Number(range.from),
          to: Number(range.to),
        };

        setDetached(true);
        e.currentTarget.setPointerCapture?.(e.pointerId);
        e.preventDefault();
        e.stopPropagation();
      } catch {}
    },
    [activeDrawTool]
  );

  const moveTimeAxisDrag = React.useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const state = timeAxisDragRef.current;
      const chart = chartRef.current;
      if (!state || !chart) return;

      try {
        const dx = e.clientX - state.startX;
        const center = (state.from + state.to) / 2;
        const initialSpan = Math.max(2, state.to - state.from);

        // W prawo = rozszerz oś czasu, w lewo = zawęź.
        const factor = Math.exp(-dx * 0.006);
        const span = Math.max(2, initialSpan * factor);

        const ts: any = chart.timeScale();
        ts.setVisibleLogicalRange?.({
          from: center - span / 2,
          to: center + span / 2,
        });

        scheduleOverlayRefresh();
        e.preventDefault();
        e.stopPropagation();
      } catch {}
    },
    []
  );

  const endTimeAxisDrag = React.useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      timeAxisDragRef.current = null;
      try {
        e.currentTarget.releasePointerCapture?.(e.pointerId);
      } catch {}
    },
    []
  );

  const resetTimeAxis = React.useCallback(() => {
    const chart = chartRef.current;
    if (!chart) return;

    try {
      chart.timeScale().fitContent();
      manualPanRef.current = true;
      setDetached(true);
      setFollowOnTick(false);
      scheduleOverlayRefresh();
    } catch {}
  }, []);

  // CENTER VIEW: one-shot reset similar to broker/TradingView chart controls.
  // It never changes drawing anchors and it never toggles Follow Live.
  const centerChartView = React.useCallback(() => {
    const chart = chartRef.current;
    const series = candleSeriesRef.current;
    const data = displayCacheRef.current;
    if (!chart || !series || !data?.length) return;

    try {
      const ts: any = chart.timeScale();
      const lastIndex = Math.max(0, data.length - 1);
      const visibleBars = Math.min(110, Math.max(40, data.length));
      const futureBars = Math.max(10, Math.round(visibleBars * 0.20));
      const to = lastIndex + futureBars;
      ts.setVisibleLogicalRange?.({ from: to - visibleBars, to });

      // Remove any manual Y transform left by price-axis dragging/panning and
      // let Lightweight Charts fit the newly visible market range.
      v6ManualPriceRangeRef.current = null;
      for (const priceSeries of v6PriceSeries()) {
        priceSeries.applyOptions({ autoscaleInfoProvider: undefined } as any);
      }
      chart.priceScale("right").applyOptions({ autoScale: true });

      // Center is a one-shot action: preserve current Follow Live state.
      if (!followOnTick || detached || manualPanRef.current) {
        manualPanRef.current = true;
        setDetached(true);
      }
      scheduleOverlayRefresh();
    } catch {}
  }, [detached, followOnTick, scheduleOverlayRefresh]);

  const beginPlotPan = React.useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (activeDrawTool !== "SELECT") return;
    if (e.pointerType === "mouse" && e.button !== 0) return;

    const chart = chartRef.current;
    const candleSeries = candleSeriesRef.current;
    const safe = displayCacheRef.current;
    if (!chart || !candleSeries) return;

    try {
      const ts: any = chart.timeScale();
      const range = ts.getVisibleLogicalRange?.();
      if (!range || !Number.isFinite(range.from) || !Number.isFinite(range.to)) return;

      const fromIdx = Math.max(0, Math.floor(Number(range.from)));
      const toIdx = Math.min(safe.length - 1, Math.ceil(Number(range.to)));
      const visible = safe.slice(fromIdx, toIdx + 1) as any[];
      const lows = visible.map((c) => Number(c.low)).filter(Number.isFinite);
      const highs = visible.map((c) => Number(c.high)).filter(Number.isFinite);

      // Use the CURRENT visible price scale rather than recalculating it from
      // candles. Recalculating on every pointer-down recenters a manually
      // shifted chart and makes consecutive vertical drags jump.
      const plotHeight = Math.max(1, e.currentTarget.clientHeight);
      const topPrice = Number(candleSeries.coordinateToPrice(0));
      const bottomPrice = Number(candleSeries.coordinateToPrice(plotHeight));
      let priceMin = Number.isFinite(bottomPrice) ? bottomPrice : (lows.length ? Math.min(...lows) : 0);
      let priceMax = Number.isFinite(topPrice) ? topPrice : (highs.length ? Math.max(...highs) : 1);
      if (!Number.isFinite(priceMin) || !Number.isFinite(priceMax) || priceMax <= priceMin) {
        priceMin = lows.length ? Math.min(...lows) : 0;
        priceMax = highs.length ? Math.max(...highs) : 1;
      }

      // Dla TOUCH nie odpinamy FOLLOW przy samym dotknięciu.
      // Pionowy gest ma pozostać natywnym scrollem strony.
      if (e.pointerType !== "touch" || fullscreenMode) {
        manualPanRef.current = true;
        setFollowOnTick(false);
        setDetached(true);
      }

      plotPanRef.current = {
        pointerId: e.pointerId,
        pointerType: e.pointerType || "mouse",
        gesture: e.pointerType === "touch" && !fullscreenMode ? "pending" : "chart",
        startX: e.clientX,
        startY: e.clientY,
        from: Number(range.from),
        to: Number(range.to),
        width: Math.max(1, e.currentTarget.clientWidth),
        height: Math.max(1, e.currentTarget.clientHeight),
        priceMin,
        priceMax,
      };

      // Mysz/pen: pełny PAN wykresu.
      // Touch: po małym progu ruchu przejmujemy pełny PAN X/Y wykresu.
      if (e.pointerType !== "touch" || fullscreenMode) {
        e.currentTarget.setPointerCapture?.(e.pointerId);
        e.preventDefault();
        e.stopPropagation();
      }
    } catch {}
  }, [activeDrawTool, fullscreenMode]);

  const updateAlphaCrosshairFromClient = React.useCallback((clientX: number, clientY: number) => {
    const chart = chartRef.current;
    const candleSeries = candleSeriesRef.current;
    const wrap = containerRef.current;
    if (!chart || !candleSeries || !wrap) return;
    try {
      const rect = wrap.getBoundingClientRect();
      const x = Math.max(0, Math.min(rect.width, clientX - rect.left));
      const y = Math.max(0, Math.min(rect.height, clientY - rect.top));
      const price = Number((candleSeries as any).coordinateToPrice?.(y));
      const ts: any = chart.timeScale();
      let logical = Number(ts.coordinateToLogical?.(x));
      if (!Number.isFinite(logical)) {
        const range = ts.getVisibleLogicalRange?.();
        if (range && rect.width > 0) {
          logical = Number(range.from) + (x / rect.width) * (Number(range.to) - Number(range.from));
        }
      }
      const cc: any[] = displayCacheRef.current ?? [];
      if (!Number.isFinite(price) || !Number.isFinite(logical) || !cc.length) return;
      const last = cc.length - 1;
      const diffs: number[] = [];
      for (let i = Math.max(1, cc.length - 40); i < cc.length; i++) {
        const d = Number(cc[i].time) - Number(cc[i - 1].time);
        if (d > 0 && Number.isFinite(d)) diffs.push(d);
      }
      diffs.sort((a, b) => a - b);
      const step = diffs.length ? diffs[Math.floor(diffs.length / 2)] : 60;
      let time: number;
      if (logical >= 0 && logical <= last) {
        const i0 = Math.max(0, Math.min(Math.floor(logical), last));
        const i1 = Math.min(last, i0 + 1);
        const frac = Math.max(0, Math.min(1, logical - i0));
        const t0 = Number(cc[i0].time);
        const t1 = Number(cc[i1].time);
        time = i0 === i1 ? t0 : t0 + (t1 - t0) * frac;
      } else if (logical > last) {
        time = Number(cc[last].time) + (logical - last) * step;
      } else {
        time = Number(cc[0].time) + logical * step;
      }
      queueAlphaCrosshair({ x, y, price, time });
    } catch {}
  }, []);

  const movePlotPan = React.useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const state = plotPanRef.current;
    const chart = chartRef.current;
    const candleSeries = candleSeriesRef.current;

    // Crosshair w stylu Alpha działa także bez wciśniętego przycisku myszy.
    if (!state && chart && candleSeries && e.pointerType !== "touch") {
      try {
        const rect = e.currentTarget.getBoundingClientRect();
        const x = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
        const y = Math.max(0, Math.min(rect.height, e.clientY - rect.top));
        const price = Number((candleSeries as any).coordinateToPrice?.(y));
        const ts: any = chart.timeScale();
        const timeRaw = ts.coordinateToTime?.(x);
        let time = typeof timeRaw === "number" ? timeRaw : toUTCTimestamp(timeRaw);

        // Lightweight Charts returns null in empty future space. Project X from
        // the logical scale so our custom crosshair can move over the WHOLE plot.
        if (!Number.isFinite(time)) {
          const logicalRaw = ts.coordinateToLogical?.(x);
          const logical = Number(logicalRaw);
          const cc: any[] = displayCacheRef.current ?? [];
          if (Number.isFinite(logical) && cc.length) {
            const last = cc.length - 1;
            const diffs: number[] = [];
            for (let i = Math.max(1, cc.length - 40); i < cc.length; i++) {
              const d = Number(cc[i].time) - Number(cc[i - 1].time);
              if (d > 0 && Number.isFinite(d)) diffs.push(d);
            }
            diffs.sort((a, b) => a - b);
            const step = diffs.length ? diffs[Math.floor(diffs.length / 2)] : 60;
            if (logical > last) time = Number(cc[last].time) + (logical - last) * step;
            else if (logical < 0) time = Number(cc[0].time) + logical * step;
          }
        }

        if (Number.isFinite(price) && Number.isFinite(time)) {
          queueAlphaCrosshair({ x, y, price, time });
        }
      } catch {}
    }

    if (!state || !chart || !candleSeries || state.pointerId !== e.pointerId) return;

    try {
      const dx = e.clientX - state.startX;
      const dy = e.clientY - state.startY;

      // TOUCH W ŚRODKU WYKRESU:
      // pionowy gest zostawiamy przeglądarce = scroll całej strony/panelu,
      // poziomy gest przejmujemy = PAN wykresu lewo/prawo.
      if (state.pointerType === "touch" && !fullscreenMode && state.gesture === "pending") {
        const ax = Math.abs(dx);
        const ay = Math.abs(dy);
        const threshold = 7;

        if (ay >= threshold && ay > ax * 1.08) {
          plotPanRef.current = null;
          return;
        }

        if (ax >= threshold && ax > ay * 1.08) {
          state.gesture = "chart";
          manualPanRef.current = true;
          setFollowOnTick(false);
          setDetached(true);
          try { e.currentTarget.setPointerCapture?.(e.pointerId); } catch {}
        } else {
          return;
        }
      }

      // SMOOTH PAN V2: absolute pointer anchor, independent from LIVE redraws.
      // Never use the chart's current range as the next drag origin: a LIVE
      // time-scale update could otherwise rebase the gesture and kick it back.
      const ts: any = chart.timeScale();
      const stepDx = e.clientX - state.startX;
      const stepDy = e.clientY - state.startY;

      if (stepDx !== 0) {
        const span = Math.max(1, state.to - state.from);
        const barsDelta = (stepDx / state.width) * span;
        ts.setVisibleLogicalRange?.({
          from: state.from - barsDelta,
          to: state.to - barsDelta,
        });
      }

      // Y is anchored to the original price range as well; no accumulation of
      // rounding errors and no dependence on an autoscale result from a tick.
      if (stepDy !== 0 && (state.pointerType !== "touch" || fullscreenMode)) {
        const priceSpan = Math.max(1e-12, state.priceMax - state.priceMin);
        const priceShift = (stepDy / state.height) * priceSpan;
        const minValue = state.priceMin + priceShift;
        const maxValue = state.priceMax + priceShift;
        candleSeries.applyOptions({
          autoscaleInfoProvider: (() => ({
            priceRange: { minValue, maxValue },
            margins: { above: 0, below: 0 },
          })) as any,
        } as any);
        chart.priceScale("right").applyOptions({ autoScale: true });
      }

      // The chart canvas moves synchronously; overlays are synchronized on the
      // next animation frame, not on each pointer event.
      scheduleOverlayRefresh();
      e.preventDefault();
      e.stopPropagation();
    } catch {}
  }, [fullscreenMode, scheduleOverlayRefresh]);

  const beginTwoFingerTouch = React.useCallback((e: React.TouchEvent<HTMLDivElement>) => {
    if (activeDrawTool !== "SELECT" || e.touches.length !== 2) return;

    const chart = chartRef.current;
    const candleSeries = candleSeriesRef.current;
    const safe = displayCacheRef.current;
    if (!chart || !candleSeries || !safe.length) return;

    const t0 = e.touches[0];
    const t1 = e.touches[1];
    const dx = t1.clientX - t0.clientX;
    const dy = t1.clientY - t0.clientY;
    const distance = Math.max(1, Math.hypot(dx, dy));
    const midY = (t0.clientY + t1.clientY) / 2;

    try {
      const ts: any = chart.timeScale();
      const range = ts.getVisibleLogicalRange?.();
      if (!range || !Number.isFinite(range.from) || !Number.isFinite(range.to)) return;

      const fromIdx = Math.max(0, Math.floor(Number(range.from)));
      const toIdx = Math.min(safe.length - 1, Math.ceil(Number(range.to)));
      const visible = safe.slice(fromIdx, toIdx + 1) as any[];
      const lows = visible.map((c) => Number(c.low)).filter(Number.isFinite);
      const highs = visible.map((c) => Number(c.high)).filter(Number.isFinite);
      let priceMin = lows.length ? Math.min(...lows) : 0;
      let priceMax = highs.length ? Math.max(...highs) : 1;
      if (!Number.isFinite(priceMin) || !Number.isFinite(priceMax) || priceMax <= priceMin) {
        priceMin = 0;
        priceMax = 1;
      }

      twoFingerTouchRef.current = {
        startMidY: midY,
        startDistance: distance,
        from: Number(range.from),
        to: Number(range.to),
        priceMin,
        priceMax,
        height: Math.max(1, e.currentTarget.clientHeight),
      };

      // Dwa palce oznaczają świadomą manipulację wykresem.
      manualPanRef.current = true;
      setFollowOnTick(false);
      setDetached(true);
      plotPanRef.current = null;
      e.preventDefault();
      e.stopPropagation();
    } catch {}
  }, [activeDrawTool]);

  const moveTwoFingerTouch = React.useCallback((e: React.TouchEvent<HTMLDivElement>) => {
    const state = twoFingerTouchRef.current;
    const chart = chartRef.current;
    const candleSeries = candleSeriesRef.current;
    if (!state || !chart || !candleSeries || e.touches.length !== 2) return;

    const t0 = e.touches[0];
    const t1 = e.touches[1];
    const dx = t1.clientX - t0.clientX;
    const dy = t1.clientY - t0.clientY;
    const distance = Math.max(1, Math.hypot(dx, dy));
    const midY = (t0.clientY + t1.clientY) / 2;

    try {
      // PINCH: zmiana odległości palców skaluje oś czasu.
      const distanceRatio = distance / Math.max(1, state.startDistance);
      const pinchChanged = Math.abs(distanceRatio - 1) > 0.035;

      if (pinchChanged) {
        const span = Math.max(2, state.to - state.from);
        const center = (state.from + state.to) / 2;
        const nextSpan = Math.max(6, Math.min(500, span / distanceRatio));
        (chart.timeScale() as any).setVisibleLogicalRange?.({
          from: center - nextSpan / 2,
          to: center + nextSpan / 2,
        });
      } else {
        // Dwa palce przesuwane razem góra/dół = PAN ceny Y.
        const moveY = midY - state.startMidY;
        const priceSpan = Math.max(1e-12, state.priceMax - state.priceMin);
        const priceShift = (moveY / state.height) * priceSpan;
        const minValue = state.priceMin + priceShift;
        const maxValue = state.priceMax + priceShift;

        candleSeries.applyOptions({
          autoscaleInfoProvider: (() => ({
            priceRange: { minValue, maxValue },
            margins: { above: 0, below: 0 },
          })) as any,
        } as any);
        chart.priceScale("right").applyOptions({ autoScale: true });
      }

      scheduleOverlayRefresh();
      e.preventDefault();
      e.stopPropagation();
    } catch {}
  }, []);

  const endTwoFingerTouch = React.useCallback((e: React.TouchEvent<HTMLDivElement>) => {
    if (e.touches.length < 2) {
      twoFingerTouchRef.current = null;
    }
  }, []);

  const handlePlotWheel = React.useCallback((e: React.WheelEvent<HTMLDivElement>) => {
    if (e.ctrlKey || !Number.isFinite(e.deltaY) || e.deltaY === 0) return;
    if (activeDrawTool !== "SELECT") return;
    const chart = chartRef.current;
    if (!chart) return;

    try {
      const ts: any = chart.timeScale();
      const range = ts.getVisibleLogicalRange?.();
      if (!range || !Number.isFinite(range.from) || !Number.isFinite(range.to)) return;

      manualPanRef.current = true;
      setFollowOnTick(false);
      setDetached(true);

      const from = Number(range.from);
      const to = Number(range.to);
      const span = Math.max(2, to - from);
      const rect = e.currentTarget.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
      const anchor = from + span * ratio;

      // scroll w górę = zoom in, w dół = zoom out
      const zoomFactor = e.deltaY < 0 ? 0.88 : 1.14;
      const nextSpan = Math.max(6, Math.min(500, span * zoomFactor));
      const nextFrom = anchor - nextSpan * ratio;
      const nextTo = nextFrom + nextSpan;

      ts.setVisibleLogicalRange?.({ from: nextFrom, to: nextTo });
      scheduleOverlayRefresh();

      e.preventDefault();
      e.stopPropagation();
    } catch {}
  }, [activeDrawTool]);

  const endPlotPan = React.useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const state = plotPanRef.current;
    if (state?.pointerId !== e.pointerId) return;
    plotPanRef.current = null;
    // Release the interaction lock only after pointer capture is finished.
    // Do not re-enable FOLLOW LIVE: the user's manual viewport remains detached.
    manualPanRef.current = false;
    if (deferredLiveIndicatorsRef.current) {
      deferredLiveIndicatorsRef.current = false;
      const data = displayCacheRef.current;
      if (data.length) {
        const lastClose = toNum((data[data.length - 1] as any)?.close);
        const prec = pricePrecision ?? guessPrecision(symbol, lastClose);
        applyIndicators(data, prec, minMoveFromPrecision(prec));
        lastIndicatorLiveUpdateRef.current = Date.now();
      }
    }
    scheduleOverlayRefresh();
    try { e.currentTarget.releasePointerCapture?.(e.pointerId); } catch {}
    if (state.pointerType !== "touch" || state.gesture === "chart") {
      e.preventDefault();
      e.stopPropagation();
    }
  }, [applyIndicators, pricePrecision, symbol, scheduleOverlayRefresh]);


  return (
    <div
      className={
        showSignalPanel
          ? "grid grid-cols-[minmax(0,1fr)_250px] gap-3"
          : "grid grid-cols-1 gap-0"
      }
    >
      <div className="relative overflow-hidden rounded-3xl border border-white/10 bg-[#0B1220]">
        <div className="pointer-events-auto absolute left-2 top-2 z-[60] flex items-center gap-1.5 sm:left-3 sm:top-3 sm:gap-2">
          <button
            type="button"
            onClick={() => {
              setFollowOnTick((enabled) => {
                const next = !enabled;

                if (next) {
                  manualPanRef.current = false;
                  setDetached(false);
                  requestAnimationFrame(() => {
                    try {
                      followLatestBar();
                    } catch {}
                  });
                } else {
                  // OFF really means OFF. Freeze the exact logical viewport before
                  // changing React state, then restore it on the next frame so the
                  // button itself can never kick the chart left/right.
                  let frozenRange: { from: number; to: number } | null = null;
                  try {
                    const r: any = chartRef.current?.timeScale().getVisibleLogicalRange?.();
                    if (r && Number.isFinite(Number(r.from)) && Number.isFinite(Number(r.to))) {
                      frozenRange = { from: Number(r.from), to: Number(r.to) };
                    }
                  } catch {}
                  manualPanRef.current = true;
                  setDetached(true);
                  if (frozenRange) {
                    requestAnimationFrame(() => {
                      try {
                        chartRef.current?.timeScale().setVisibleLogicalRange(frozenRange!);
                        scheduleOverlayRefresh();
                      } catch {}
                    });
                  }
                }

                return next;
              });
            }}
            aria-label="Przewiń wykres do końca wraz z pojawieniem się ticku"
            className={`flex h-8 w-9 items-center justify-center rounded-md border transition ${
              followOnTick && !detached
                ? "border-emerald-400/45 bg-emerald-500/10 text-emerald-400"
                : "border-white/10 bg-white/5 text-slate-400 hover:bg-white/10 hover:text-white"
            }`}
            title="Przewiń wykres do końca wraz z pojawieniem się tick'u"
          >
            <svg viewBox="0 0 36 24" className="h-5 w-7" aria-hidden="true">
              <path d="M5 7v10M9 4v16M13 8v8" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
              <path d="M3 10h4v4H3zM7 7h4v8H7zM11 10h4v4h-4z" fill="currentColor" opacity=".35" />
              <path d="M17 12h12m-4-4 4 4-4 4M31 5v14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>

          <button
            type="button"
            onClick={() => {
              setRightPadOn((v) => {
                const next = !v;
                try {
                  chartRef.current?.applyOptions({
                    timeScale: { rightOffset: next ? 28 : 10 },
                  });
                  scheduleOverlayRefresh();
                  if (followOnTick && !detached && !manualPanRef.current) {
                    requestAnimationFrame(() => followLatestBar());
                  }
                } catch {}
                return next;
              });
            }}
            aria-label="Przesuń koniec wykresu od prawej krawędzi"
            className={`flex h-8 w-9 items-center justify-center rounded-md border transition ${
              rightPadOn
                ? "border-cyan-400/45 bg-cyan-500/10 text-cyan-300"
                : "border-white/10 bg-white/5 text-slate-400 hover:bg-white/10 hover:text-white"
            }`}
            title="Przesuń koniec wykresu od prawej krawędzi"
          >
            <svg viewBox="0 0 36 24" className="h-5 w-7" aria-hidden="true">
              <path d="M9 5v14M11 12h16m-12-4-4 4 4 4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
              <path d="M23 7v10M27 4v16M31 8v8" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
              <path d="M21 10h4v4h-4zM25 7h4v8h-4zM29 10h4v4h-4z" fill="currentColor" opacity=".35" />
            </svg>
          </button>

          <button
            type="button"
            onClick={centerChartView}
            aria-label="Wycentruj wykres"
            className="flex h-8 w-9 items-center justify-center rounded-md border border-violet-400/35 bg-violet-500/10 text-violet-300 transition hover:border-violet-300/60 hover:bg-violet-500/20 hover:text-white"
            title="Wycentruj wykres"
          >
            <svg viewBox="0 0 24 24" className="h-5 w-5" aria-hidden="true">
              <circle cx="12" cy="12" r="5" fill="none" stroke="currentColor" strokeWidth="1.7" />
              <circle cx="12" cy="12" r="1.6" fill="currentColor" />
              <path d="M12 2v4M12 18v4M2 12h4M18 12h4" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
            </svg>
          </button>
        </div>

        <style>{`
          @keyframes entryPulse {
            0% {
              opacity: 0.22;
              transform: scale(1);
            }
            45% {
              opacity: 0.68;
              transform: scale(1.01);
            }
            100% {
              opacity: 0.22;
              transform: scale(1);
            }
          }
          @keyframes entryGlow {
            0% {
              opacity: 0.3;
            }
            50% {
              opacity: 0.85;
            }
            100% {
              opacity: 0.3;
            }
          }
          .entry-pulse {
            transform-origin: center;
            animation: entryPulse 1.6s ease-in-out infinite;
          }
          .entry-glow {
            animation: entryGlow 1.6s ease-in-out infinite;
          }
          .pro-pill {
            filter: drop-shadow(0 6px 14px rgba(0, 0, 0, 0.35));
          }
        `}</style>

        <div className="relative"
          onPointerDownCapture={(e) => {
            if (activeDrawTool !== "SELECT" || e.pointerType !== "mouse" || e.button !== 0) return;
            // FIX 4.8: axis overlays have their own pointer gestures. Never start
            // native plot vertical pan for a price/time-axis drag.
            if ((e.target as HTMLElement)?.closest?.('[data-fx-axis-handle]')) return;
            if ((e.target as HTMLElement)?.closest?.('[data-fx-drawing-canvas]')) return;
            // Detach FOLLOW before lightweight-charts processes native dragging.
            // Do not capture the pointer or preventDefault: chart owns the gesture.
            // V4: no React state changes on pointer-down. Changing follow/detached
            // immediately re-ran both data effects (setData on history) mid-gesture.
            // The ref already prevents every followLatestBar() while dragging.
            manualPanRef.current = true;
            const series = candleSeriesRef.current;
            const plot = containerRef.current;
            if (series && plot) {
              const rect = plot.getBoundingClientRect();
              const top = Number(series.coordinateToPrice(0));
              const bottom = Number(series.coordinateToPrice(rect.height));
              if (Number.isFinite(top) && Number.isFinite(bottom) && top > bottom) {
                // Guard against a stale/expanded autoscale range (flat candles).
                // Do not use a corrupted range as the baseline for the next drag.
                const visibleRange = chartRef.current?.timeScale().getVisibleLogicalRange();
                const bars = displayCacheRef.current;
                let marketSpan = 0;
                if (visibleRange && bars.length) {
                  const from = Math.max(0, Math.floor(Number(visibleRange.from)));
                  const to = Math.min(bars.length - 1, Math.ceil(Number(visibleRange.to)));
                  if (from <= to) {
                    let low = Infinity, high = -Infinity;
                    for (let i = from; i <= to; i++) {
                      low = Math.min(low, Number(bars[i].low));
                      high = Math.max(high, Number(bars[i].high));
                    }
                    if (Number.isFinite(low) && Number.isFinite(high)) marketSpan = high - low;
                  }
                }
                const currentSpan = top - bottom;
                // FIX 4.8: never reset price autoscale at pointer-down.
                // A reset here changes the viewport during the first drag frame
                // and produces a visible jump. Explicit Center/Reset controls
                // remain responsible for clearing distorted scales.
                nativeVerticalPanRef.current = {
                  pointerId: e.pointerId, startY: e.clientY,
                  pendingY: e.clientY, height: Math.max(1, rect.height),
                  min: bottom, max: top, raf: null,
                };
                // Wait for actual vertical movement; no price-scale mutation on mouse-down.
              }
            }
          }}
          onPointerUpCapture={() => {
            const pan = nativeVerticalPanRef.current;
            if (pan?.raf != null) cancelAnimationFrame(pan.raf);
            if (pan && pan.pendingY !== pan.startY) { pan.raf = null; applyNativeVerticalPan(); }
            nativeVerticalPanRef.current = null;
            if (!manualPanRef.current) return;
            setFollowOnTick(false);
            setDetached(true);
          }}
          onPointerCancelCapture={() => {
            const pan = nativeVerticalPanRef.current;
            if (pan?.raf != null) cancelAnimationFrame(pan.raf);
            nativeVerticalPanRef.current = null;
            if (!manualPanRef.current) return;
            setFollowOnTick(false);
            setDetached(true);
          }}
          onPointerMoveCapture={(e) => {
            if ((e.target as HTMLElement)?.closest?.('[data-fx-drawing-canvas]')) return;
            const pan = nativeVerticalPanRef.current;
            if (pan && pan.pointerId === e.pointerId && (e.buttons & 1)) {
              pan.pendingY = e.clientY;
              if (pan.raf == null) pan.raf = requestAnimationFrame(applyNativeVerticalPan);
            }
            if (!manualPanRef.current && e.pointerType !== "touch")
              updateAlphaCrosshairFromClient(e.clientX, e.clientY);
          }}
          onPointerLeave={clearAlphaCrosshair}
        >
          <div
            ref={containerRef}
            style={{
              width: "100%",
              height,
              touchAction: activeDrawTool === "SELECT" ? (fullscreenMode ? "none" : "pan-y") : "none",
              userSelect: "none",
              WebkitUserSelect: "none",
              cursor: "crosshair",
            }}
          />

          {/* V3 DIAGNOSTIC: no transparent pointer overlay above the chart.
              Native lightweight-charts receives mouse drag directly. */}

          {/* Własny uchwyt PRAWEJ OSI CENY.
              Jest aktywny tylko w SELECT i ma prawdziwy kursor ns-resize. */}
          {activeDrawTool === "SELECT" ? (
            <div
              data-fx-axis-handle="price"
              className="absolute right-0 top-0 z-[45]"
              style={{
                width: 86,
                bottom: 30,
                cursor: "ns-resize",
                touchAction: fullscreenMode ? "none" : "pan-y",
                background: "transparent",
              }}
              onPointerDown={beginPriceAxisDrag}
              onPointerMove={movePriceAxisDrag}
              onPointerUp={endPriceAxisDrag}
              onPointerCancel={endPriceAxisDrag}
              onDoubleClick={resetPriceAxis}
              title="Przeciągnij góra/dół, aby skalować cenę"
            />
          ) : null}

          {/* Własny uchwyt DOLNEJ OSI CZASU.
              Ostatnie 72 px zostawiamy osi ceny. */}
          {activeDrawTool === "SELECT" ? (
            <div
              data-fx-axis-handle="time"
              className="absolute bottom-0 left-0 z-[45]"
              style={{
                height: 30,
                right: 86,
                cursor: "ew-resize",
                touchAction: fullscreenMode ? "none" : "pan-y",
                background: "transparent",
              }}
              onPointerDown={beginTimeAxisDrag}
              onPointerMove={moveTimeAxisDrag}
              onPointerUp={endTimeAxisDrag}
              onPointerCancel={endTimeAxisDrag}
              onDoubleClick={resetTimeAxis}
              title="Przeciągnij lewo/prawo, aby skalować czas"
            />
          ) : null}

          {alphaCrosshair ? (
            <div className="pointer-events-none absolute inset-0 z-[44] overflow-hidden">
              <div
                className="absolute top-0 border-l border-dashed border-slate-200/80"
                style={{ left: alphaCrosshair.x, bottom: 30 }}
              />
              <div
                className="absolute left-0 border-t border-dashed border-slate-200/80"
                style={{ top: alphaCrosshair.y, right: 86 }}
              />
              <div
                className="absolute right-0 -translate-y-1/2 rounded bg-slate-600 px-2 py-1 text-[11px] font-bold text-white shadow"
                style={{ top: alphaCrosshair.y }}
              >
                {formatPrice(alphaCrosshair.price, pricePrecision ?? guessPrecision(symbol, alphaCrosshair.price))}
              </div>
              <div
                className="absolute bottom-0 -translate-x-1/2 rounded bg-slate-600 px-2 py-1 text-[11px] font-bold text-white shadow"
                style={{ left: alphaCrosshair.x }}
              >
                {new Date(alphaCrosshair.time * 1000).toLocaleString("pl-PL", {
                  day: "2-digit",
                  month: "2-digit",
                  year: "numeric",
                  hour: "2-digit",
                  minute: "2-digit",
                  hour12: false,
                })}
              </div>
            </div>
          ) : null}

          {formationFvgModel.rects.length ? (
            <svg className="pointer-events-none absolute inset-0 z-[5] h-full w-full overflow-hidden" aria-label="Kompaktowe strefy FVG">
              {formationFvgModel.rects.map(z=>(
                <g key={`${z.time}|${z.side}`} data-fvg-side={z.side} data-fvg-reaction={z.reactionKind}>
                  <rect x={z.x} y={z.y} width={z.w} height={z.h} rx="2"
                    fill={z.colorSide==="BUY"?"rgba(45,212,191,0.16)":"rgba(251,113,133,0.16)"}
                    stroke={z.colorSide==="BUY"?"#2dd4bf":"#fb7185"} strokeOpacity=".85" strokeDasharray={z.reactionKind==="BREAK"?"4 3":undefined}/>
                  {z.w>=27 && z.h>=12 ? <text x={z.x+3} y={z.y+10} fill={z.colorSide==="BUY"?"#5eead4":"#fda4af"} fontSize="9">FVG</text> : null}
                </g>
              ))}
            </svg>
          ) : null}
          {formationFvgModel.labels.length ? (
            <div className="pointer-events-none absolute inset-0 z-[18] overflow-hidden" aria-label="Sygnały FVG">
              {formationFvgModel.labels.map(m=>(
                <div key={`${m.time}|${m.side}`} data-fvg-signal-time={m.time} data-fvg-side={m.side} data-fvg-kind={m.kind}
                  className="absolute -translate-x-1/2 whitespace-nowrap rounded-sm border px-1.5 py-0.5 text-[9px] font-black"
                  style={{left:m.x,top:m.y,borderColor:m.side==="BUY"?"#34d399":"#fb7185",
                    background:m.side==="BUY"?"#064e3b":"#881337",color:m.side==="BUY"?"#a7f3d0":"#ffe4e6"}}>
                  FVG {m.side}
                </div>
              ))}
            </div>
          ) : null}
          {ribbonEnabled && ribbonLabels.length ? (
            <div className="pointer-events-none absolute inset-0 z-[17] overflow-hidden">
              {ribbonLabels.map(m => (
                <div key={m.key} data-ribbon-side={m.side} data-ribbon-confirmed-at={m.availableAt}
                  className="absolute -translate-x-1/2 whitespace-nowrap rounded-sm border px-1.5 py-0.5 text-[9px] font-bold"
                  style={{left:m.x,top:m.y,borderColor:m.side==="BUY"?ribbonSettings.upColor:ribbonSettings.downColor,
                    background:"#0c2032e8",color:m.side==="BUY"?ribbonSettings.upColor:ribbonSettings.downColor}}>
                  R {m.side}
                </div>
              ))}
            </div>
          ) : null}
          {ribbonEnabled && ribbonSettings.dashboard && ribbonSettings.visibleTfs.includes(tf as RibbonTf) && ribbonModelRef.current ? (() => {
            const closedFrames = ribbonModelRef.current.model.frames;
            const m = closedFrames.at(-1);
            const compact = height < 290;
            const tiny = height < 230;
            // Presentation only: use the same last closed frames as before.
            const fmt = (value:number|null|undefined, digits = 1) =>
              value != null && Number.isFinite(value) ? value.toFixed(digits) : "—";
            const shade = (d:string|undefined) => d==="UP"?ribbonSettings.upColor:d==="DOWN"?ribbonSettings.downColor:ribbonSettings.neutralColor;
            const label = (d:string|undefined) => d==="UP"?"BUY":d==="DOWN"?"SELL":d==="WAIT"?"WAIT":d==="WARMUP"?"WARMUP":"—";
            const direction = (d:string|undefined) => d==="UP"?"▲":d==="DOWN"?"▼":d==="WAIT"?"•":"—";
            const rows = RIBBON_TFS.map(t => {
              const f = t===tf ? m : ribbonMtfFrames[t];
              return { t, trend:f?.ready?f.trend:undefined, current:t===tf };
            });
            const counts = {
              UP:rows.filter(r=>r.trend==="UP").length,
              DOWN:rows.filter(r=>r.trend==="DOWN").length,
              WAIT:rows.filter(r=>r.trend==="WAIT").length,
            };
            const available = counts.UP+counts.DOWN+counts.WAIT;
            const status = m?.ready ? m.trend : "WARMUP";
            const statusColor = shade(status);
            // Volatility is relative ATR%, independent of the direction or entry signal.
            // Compare the last closed candle with the previous 50 closed observations.
            const atrPercent = (f:typeof m):number|null =>
              f?.atr!=null && Number.isFinite(f.atr) && f.atr>=0 && Number.isFinite(f.close) && f.close>0
                ? 100*f.atr/f.close : null;
            const atrPct = atrPercent(m);
            const historyAtr = closedFrames.slice(-51,-1).map(atrPercent);
            const samples = historyAtr.filter((v):v is number => v!==null && Number.isFinite(v)).sort((a,b)=>a-b);
            const baseline = samples.length===50 ? (samples[24]+samples[25])/2 : null;
            const ratio = atrPct!==null && Number.isFinite(atrPct) && baseline!==null && baseline>0
              ? atrPct/baseline : null;
            const volRatio = ratio!==null && Number.isFinite(ratio) ? ratio : null;
            const volatility = volRatio===null ? "—" : volRatio>=1.25 ? "HIGH" : volRatio<=0.75 ? "LOW" : "NORMAL";
            const volColor = volatility==="HIGH" ? "#fbbf24" : volatility==="NORMAL" ? "#7dd3fc" : "#94a3b8";
            // Four ADX bands, not a percent probability or a new signal.
            const adx = m?.adx!=null && Number.isFinite(m.adx) && m.adx>=0 && m.adx<=100 ? m.adx : null;
            const strength = adx===null ? 0 : adx<20 ? 1 : adx<25 ? 2 : adx<40 ? 3 : 4;
            const strengthText = strength===0 ? "—" : strength===1 ? "SŁABY" : strength===2 ? "UMIARKOWANY" : strength===3 ? "MOCNY" : "BARDZO MOCNY";
            const strengthColor = strength<=1 ? "#94a3b8" : strength===2 ? "#fbbf24" : status==="UP" || status==="DOWN" ? statusColor : "#7dd3fc";
            const strengthDirection = strength>=3 && (status==="UP" || status==="DOWN") ? ` · ${label(status)}` : "";
            const metrics = [
              {label:"RSI",value:fmt(m?.rsi)},
              {label:"ADX",value:fmt(m?.adx)},
              {label:"ATR %",value:fmt(atrPct,2)},
            ];
            return (
              <div role="region" aria-label="FX Trend Ribbon — kierunek trendu" data-ribbon-dashboard="v3-volatility-adx" data-ribbon-compact={compact?"true":"false"}
                className="pointer-events-none absolute bottom-9 right-[80px] z-[19] overflow-hidden rounded-xl border border-sky-400/30 bg-[linear-gradient(155deg,#102a42f5,#081726fa_50%)] text-[11px] leading-tight text-slate-200 shadow-[0_8px_24px_rgba(0,0,0,.45)]"
                style={{width:"min(232px, calc(100% - 88px))",...(tiny?{bottom:28}:{})}}>
                <div className={`flex items-center justify-between gap-2 border-b border-sky-300/15 px-2.5 ${compact?"py-1":"py-2"}`}
                  style={{boxShadow:`inset 3px 0 0 ${statusColor}`}}>
                  <div className="min-w-0">
                    <div className="whitespace-nowrap text-[11px] font-extrabold tracking-wider text-sky-50">FX RIBBON</div>
                    {!compact && <div className="mt-0.5 text-[9px] font-medium text-slate-400">{tf} · KIERUNEK</div>}
                  </div>
                  <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border px-1.5 py-1 text-[10px] font-extrabold tracking-wide"
                    style={{color:statusColor,borderColor:`${statusColor}66`,backgroundColor:`${statusColor}18`}}>
                    <span aria-hidden="true">{direction(m?.ready?m.trend:undefined)}</span>{label(status)}
                  </span>
                </div>
                <div className={`px-2.5 ${compact?"py-1":"py-2"}`}>
                  <div className="grid grid-cols-3 gap-1.5">
                    {metrics.map(metric=>(
                      <div key={metric.label} className={`min-w-0 rounded-md border border-sky-200/10 bg-[#071827]/70 px-1 text-center ${compact?"py-0.5":"py-1.5"}`}>
                        <div className="whitespace-nowrap text-[9px] font-semibold tracking-wide text-slate-400">{metric.label}</div>
                        <div className={`whitespace-nowrap font-bold tabular-nums text-sky-50 ${compact?"text-[11px]":"mt-1 text-[13px]"}`}>{metric.value}</div>
                      </div>
                    ))}
                  </div>
                  <div data-ribbon-volatility={volatility} className={`flex items-center justify-between gap-1 rounded-md border border-sky-200/10 bg-[#071827]/70 px-1.5 ${compact?"mt-1 py-[1px]":"mt-2 py-1.5"}`}
                    title="ATR% ostatniej zamkniętej świecy względem mediany poprzednich 50. LOW ≤ 0.75×, HIGH ≥ 1.25×. Zmienność, nie siła sygnału.">
                    <span className="whitespace-nowrap text-[9px] font-bold tracking-wide text-slate-400">VOLATILITY</span>
                    <span className="inline-flex items-center gap-1 whitespace-nowrap text-[10px] font-extrabold tabular-nums" style={{color:volColor}}>
                      {volatility}{volRatio!==null && <span className="font-medium text-slate-400">{volRatio.toFixed(2)}×</span>}
                    </span>
                  </div>
                  <div data-ribbon-strength={strength} className={`rounded-md border border-sky-200/10 bg-[#071827]/70 px-1.5 ${compact?"mt-1 py-[2px]":"mt-2 py-1.5"}`}
                    title="Siła trendu według ADX: poniżej 20 słaby; od 20 umiarkowany; od 25 mocny; od 40 bardzo mocny. To nie jest procent skuteczności ani sygnał wejścia.">
                    <div className="flex items-center justify-between gap-1">
                      <span className="whitespace-nowrap text-[9px] font-bold tracking-wide text-slate-400">SIŁA TRENDU</span>
                      <span className="min-w-0 text-right text-[9px] font-extrabold leading-tight" style={{color:strengthColor}}>{strengthText}{strengthDirection}</span>
                    </div>
                    <div role="meter" aria-label="Siła trendu (ADX)" aria-valuemin={0} aria-valuemax={4} aria-valuenow={strength} aria-valuetext={adx===null?"Brak danych":`${strengthText}, ADX ${fmt(adx)}`}
                      className={`grid grid-cols-4 gap-1 ${compact?"mt-0.5":"mt-1.5"}`}>
                      {[1,2,3,4].map(level=><span key={level} className={`rounded-sm ${compact?"h-1":"h-1.5"}`} style={{backgroundColor:level<=strength?strengthColor:"#213849"}}/>)}
                    </div>
                  </div>
                  <div className={`flex items-center justify-between gap-1 ${compact?"mt-1":"mt-2.5"}`}>
                    <span className="text-[9px] font-bold tracking-wider text-slate-400">KIERUNEK MTF</span>
                    <span className="text-[9px] font-medium tabular-nums text-slate-400">{compact?`${available}/${rows.length} · AUTO`:`${available}/${rows.length} TF`}</span>
                  </div>
                  <div className={`grid ${tiny?"grid-cols-4": "grid-cols-2"} ${compact?"mt-0.5 gap-0.5":"mt-1.5 gap-1"}`}>
                    {rows.map(({t,trend,current})=>{
                      const c = shade(trend);
                      return (
                        <div key={t} data-ribbon-tf={t} data-ribbon-current={current?"true":"false"}
                          className={`flex min-w-0 items-center justify-between rounded border ${tiny?"gap-0 px-0.5":"gap-1 px-1.5"} ${compact?"py-[1px]":"py-1"} ${current?"border-cyan-400/65 bg-cyan-400/10":"border-sky-200/10 bg-[#081b2c]/80"}`}>
                          <span className={`whitespace-nowrap font-bold ${tiny?"text-[9px]":"text-[10px]"} ${current?"text-cyan-100":"text-slate-300"}`}>{t}</span>
                          <span aria-label={trend?label(trend):"Brak gotowych danych"} className="inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap text-[9px] font-bold" style={{color:c}}>
                            {trend ? <>{!tiny && <span aria-hidden="true">{direction(trend)}</span>}{label(trend)}</> : "—"}
                          </span>
                        </div>
                      );
                    })}
                    <div className={`flex min-w-0 items-center justify-center whitespace-nowrap rounded border border-dashed border-sky-200/15 bg-[#081727] px-1 text-[9px] text-slate-400 ${compact?"py-[1px]":"py-1"}`}>
                      {available===rows.length?"KOMPLET":`BRAK ${rows.length-available}`}
                    </div>
                  </div>
                  {!tiny && <div className={`grid grid-cols-3 gap-1 rounded-md border border-sky-200/10 bg-[#071523]/80 px-1 text-center tabular-nums ${compact?"mt-1 py-0.5":"mt-2 py-1.5"}`}>
                    {(["UP","DOWN","WAIT"] as const).map(d=>(
                      <span key={d} className="whitespace-nowrap text-[9px] font-extrabold" style={{color:shade(d)}}>{direction(d)} {counts[d]} {label(d)}</span>
                    ))}
                  </div>}
                </div>
                {!compact && <div className="border-t border-sky-300/15 px-2.5 py-1.5 text-[9px] font-medium text-slate-400" title="Każdy interwał odświeża się po zamknięciu jego świecy (12 s na synchronizację danych).">MTF: po zamknięciu świecy</div>}
              </div>
            );
          })() : null}

          {patternsEnabled && patternLabels.length ? (
            <div className="pointer-events-none absolute inset-0 z-[18] overflow-hidden">
              {patternLabels.map((p) => (
                <div
                  key={p.key}
                  className="absolute -translate-x-1/2 whitespace-nowrap rounded-md border border-yellow-300/70 bg-yellow-400/95 px-1.5 py-0.5 text-[9px] font-black tracking-[0.03em] text-slate-950 shadow-[0_0_10px_rgba(250,204,21,.35)]"
                  data-signal-time={p.signalTime}
                  data-signal-side={p.side}
                  style={{ left: p.x, top: p.y }}
                >
                  {p.label}
                </div>
              ))}
            </div>
          ) : null}

          {supertrendFillPolygons.length ? (
            <svg className="pointer-events-none absolute inset-0 z-[3] h-full w-full">
              {supertrendFillPolygons.map((poly) => (
                <polygon
                  key={poly.key}
                  points={poly.points}
                  fill={poly.fill}
                  stroke="none"
                />
              ))}
            </svg>
          ) : null}

          {(supertrendStrokePaths.up.length ||
            supertrendStrokePaths.down.length) ? (
            <svg className="pointer-events-none absolute inset-0 z-[6] h-full w-full">
              {supertrendUpLineEnabled
                ? supertrendStrokePaths.up.map((points, index) => (
                    <polyline
                      key={`supertrend-up-${index}`}
                      points={points}
                      fill="none"
                      stroke={supertrendUpColor}
                      strokeWidth="7"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      vectorEffect="non-scaling-stroke"
                    />
                  ))
                : null}

              {supertrendDownLineEnabled
                ? supertrendStrokePaths.down.map((points, index) => (
                    <polyline
                      key={`supertrend-down-${index}`}
                      points={points}
                      fill="none"
                      stroke={supertrendDownColor}
                      strokeWidth="7"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      vectorEffect="non-scaling-stroke"
                    />
                  ))
                : null}
            </svg>
          ) : null}

          {bbFillOverlay.points ? (
            <svg
              className="pointer-events-none absolute inset-0 z-[4] h-full w-full"
              aria-hidden="true"
            >
              <polygon
                points={bbFillOverlay.points}
                fill={bbFillOverlay.color}
              />
            </svg>
          ) : null}

          {/*
            IMPORTANT:
            DrawingsLayer has its own canvas above lightweight-charts.
            In SELECT mode we let mouse/touch events pass through to the chart,
            so drag left/right + wheel zoom + axis scaling work normally.
            Drawing tools re-enable the drawing overlay.
          */}
          <div
            className="absolute inset-0 z-[40] pointer-events-auto"
            style={{
              cursor: activeDrawTool === "SELECT" ? "default" : "crosshair",
            }}
          >
            <DrawingsLayer
              wrapRef={containerRef}
              chartRef={chartRef}
              candleSeriesRef={candleSeriesRef}
              getCandles={() =>
                // Drawings always anchor to real OHLC time/price, including Renko.
                // The invisible market timeline provides the corresponding X positions.
                rawCacheRef.current.length ? rawCacheRef.current : displayCacheRef.current
              }
              activeDrawTool={activeDrawTool}
              onDrawToolChange={onDrawToolChange}
              symbol={symbol}
              timeframe={tf ?? "default"}
              getDisplayCandles={() => displayCacheRef.current}
              tradeZoneSpec={activeShowTradeLines ? tradeZoneCanvasSpec : null}
              onManualPanStart={() => {
                manualPanRef.current = true;
                setFollowOnTick(false);
                setDetached(true);
              }}
            />
          </div>
          {false && <svg ref={zoneSvgRef} className="pointer-events-none absolute inset-0 z-[5] h-full w-full" style={{ willChange: "transform" }}>
            <defs>
              <linearGradient id="entryGradBuy" x1="0" y1="0" x2="1" y2="0">
                <stop offset="0%" stopColor="rgba(16,185,129,0.05)" />
                <stop offset="45%" stopColor="rgba(16,185,129,0.25)" />
                <stop offset="100%" stopColor="rgba(16,185,129,0.10)" />
              </linearGradient>
              <linearGradient id="entryGradSell" x1="0" y1="0" x2="1" y2="0">
                <stop offset="0%" stopColor="rgba(239,68,68,0.05)" />
                <stop offset="45%" stopColor="rgba(239,68,68,0.25)" />
                <stop offset="100%" stopColor="rgba(239,68,68,0.10)" />
              </linearGradient>

              <linearGradient id="tpGrad1" x1="0" y1="0" x2="1" y2="0">
                <stop offset="0%" stopColor="rgba(16,185,129,0.22)" />
                <stop offset="70%" stopColor="rgba(16,185,129,0.12)" />
                <stop offset="100%" stopColor="rgba(16,185,129,0.00)" />
              </linearGradient>
              <linearGradient id="tpGrad2" x1="0" y1="0" x2="1" y2="0">
                <stop offset="0%" stopColor="rgba(16,185,129,0.18)" />
                <stop offset="70%" stopColor="rgba(16,185,129,0.10)" />
                <stop offset="100%" stopColor="rgba(16,185,129,0.00)" />
              </linearGradient>
              <linearGradient id="tpGrad3" x1="0" y1="0" x2="1" y2="0">
                <stop offset="0%" stopColor="rgba(16,185,129,0.14)" />
                <stop offset="70%" stopColor="rgba(16,185,129,0.08)" />
                <stop offset="100%" stopColor="rgba(16,185,129,0.00)" />
              </linearGradient>

              <linearGradient id="slGrad" x1="0" y1="0" x2="1" y2="0">
                <stop offset="0%" stopColor="rgba(239,68,68,0.28)" />
                <stop offset="70%" stopColor="rgba(239,68,68,0.14)" />
                <stop offset="100%" stopColor="rgba(239,68,68,0.00)" />
              </linearGradient>

              <filter id="softGlow" x="-35%" y="-35%" width="170%" height="170%">
                <feGaussianBlur stdDeviation="3.0" result="blur" />
                <feMerge>
                  <feMergeNode in="blur" />
                  <feMergeNode in="SourceGraphic" />
                </feMerge>
              </filter>
            </defs>

            {zoneRects.map((r) => {
              const st = bandStyle(r.kind);
              const isEntry = r.kind === "ENTRY";

              if (!isEntry) {
                return (
                  <rect
                    key={r.key}
                    x={r.x}
                    y={r.y}
                    width={r.w}
                    height={r.h}
                    fill={st.fill}
                    stroke={st.stroke}
                    strokeWidth={st.strokeWidth}
                    rx={8}
                    ry={8}
                  />
                );
              }

              return (
                <g key={r.key}>
                  <rect
                    x={r.x}
                    y={r.y}
                    width={r.w}
                    height={r.h}
                    fill={st.fill}
                    stroke={st.stroke}
                    strokeWidth={st.strokeWidth}
                    rx={12}
                    ry={12}
                    filter="url(#softGlow)"
                    className="entry-glow"
                  />
                  <rect
                    className="entry-pulse"
                    x={r.x - 3}
                    y={r.y - 3}
                    width={r.w + 6}
                    height={r.h + 6}
                    fill="transparent"
                    stroke={st.stroke}
                    strokeWidth={2}
                    rx={14}
                    ry={14}
                    style={{ opacity: 0.35 }}
                  />
                </g>
              );
            })}

            {overlayLines.map((l) => (
              <line
                key={l.key}
                x1={l.x}
                x2={l.x + l.w}
                y1={l.y}
                y2={l.y}
                stroke={l.color}
                strokeWidth={l.width}
                strokeLinecap="round"
                opacity={0.92}
              />
            ))}
          </svg>}

          {false && <div ref={zoneLabelsRef} className="pointer-events-none absolute inset-0 z-[15]" style={{ willChange: "transform" }}>
            {zoneLabels.map((lb) => {
              const dp = Math.min(8, (pricePrecision ?? 5) + 0);
              const priceText =
                lb.price !== undefined ? ` ${Number(lb.price).toFixed(dp)}` : "";

              const rightMost =
                zoneRects.length > 0 ? Math.max(...zoneRects.map((z) => z.x + z.w)) : 20;

              return (
                <div
                  key={lb.key}
                  className={`pro-pill absolute rounded-xl border px-3 py-1.5 text-xs font-extrabold tracking-wide ${pillClasses(
                    lb.kind
                  )}`}
                  style={{
                    left: rightMost + 10,
                    top: lb.y - 14,
                    transform: "translateY(-50%)",
                    whiteSpace: "nowrap",
                  }}
                >
                  {lb.text}
                  <span className="font-black opacity-95">{priceText}</span>
                </div>
              );
            })}
          </div>}
        </div>
      </div>

      {showSignalPanel ? (
      <aside className="overflow-hidden rounded-3xl border border-white/10 bg-[#091425] shadow-[0_10px_30px_rgba(0,0,0,0.35)]">
        <div className="px-4 pt-4">
          <div className="mb-4 flex items-center justify-between">
            <h3 className="text-[30px] font-black leading-none text-white">Sygnał</h3>
            <div className="h-1.5 w-14 rounded-full bg-white/10">
              <div className="h-full w-8 rounded-full bg-[#f5c84c]" />
            </div>
          </div>

          <div
            className={`mb-5 rounded-2xl py-4 text-center text-[28px] font-black tracking-wide text-white ${
              side === "BUY"
                ? "bg-gradient-to-r from-[#17b26a] to-[#8eea4f]"
                : "bg-gradient-to-r from-[#ef4444] to-[#fb7185]"
            }`}
          >
            {side}
          </div>

          <div className="mb-5">
            <div className="mb-1 text-sm font-semibold text-slate-400">Trend</div>
            <div className="mb-2 text-[42px] font-black leading-none text-white">
              {side === "BUY" ? "Bullish" : "Bearish"}
            </div>

            <div className="mb-2 flex items-end justify-between">
              <span className="text-sm text-slate-400">Trend score</span>
              <div className="text-[32px] font-black leading-none text-white">
                {trendScore}
                <span className="text-lg text-slate-500">/100</span>
              </div>
            </div>

            <div className="h-2 rounded-full bg-white/10">
              <div
                className="h-full rounded-full bg-gradient-to-r from-[#1ee28d] to-[#34d7ff]"
                style={{ width: `${trendScore}%` }}
              />
            </div>
          </div>

          <div className="mb-5">
            <div className="mb-2 text-sm font-semibold text-slate-400">Quality</div>
            <div className="rounded-2xl bg-gradient-to-r from-[#12b76a] to-[#7ee34f] py-3 text-center text-[24px] font-black text-white">
              {qualityLabel}
            </div>
          </div>

          <div className="space-y-3 border-t border-white/10 pb-4 pt-4">
            <Row label="Entry" value={activeLevels ? formatPrice(activeLevels.entry, pricePrecision ?? 2) : "—"} />
            <Row label="SL" value={activeLevels ? formatPrice(activeLevels.sl, pricePrecision ?? 2) : "—"} />
            <Row label="TP1" value={tps[0] ? formatPrice(tps[0], pricePrecision ?? 2) : "—"} />
            <Row label="TP2" value={tps[1] ? formatPrice(tps[1], pricePrecision ?? 2) : "—"} />
            <Row label="TP3" value={tps[2] ? formatPrice(tps[2], pricePrecision ?? 2) : "—"} />
            <Row label="RR" value={rrValue !== undefined ? rrValue.toFixed(2) : "—"} strong />
            <Row
              label="Change"
              value={`${priceDelta >= 0 ? "+" : ""}${formatPrice(priceDelta, pricePrecision ?? 2)}`}
              valueClassName={priceDelta >= 0 ? "text-emerald-400" : "text-red-400"}
            />
          </div>
        </div>

        <div className="h-0 border-t border-white/10 bg-[#08111f]" />
      </aside>
      ) : null}
    </div>
  );
}



