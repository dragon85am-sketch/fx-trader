"use client";

import type { DrawTool } from "@/components/DrawingsLayer";
import React from "react";
import { DEFAULT_RIBBON, RIBBON_PRESETS, RIBBON_TFS, normalizeRibbonSettings, type RibbonSettings, type RibbonTf, type RibbonBar } from "@/lib/fx-scanner/trend-ribbon";
import { DEFAULT_FORMATION_V5, type FormationV5Settings } from "@/lib/fx-scanner/formations-v5";
import { DEFAULT_FORMATION_V2, normalizeV2Settings, type V2Settings } from "@/lib/fx-scanner/formations-v2";
import { FX_SCANNER_SYMBOLS } from "@/lib/fx-scanner/symbols";
import { scoreLiquiditySweep } from "@/lib/fx-scanner/engine";
import { evaluateAuto4, liquidityMetric, computeLiquidityScores as sharedLiquidityScores } from "@/lib/fx-scanner/auto4-core";
import * as XLSX from "xlsx-js-style";
import { createPortal } from "react-dom";
import { Card, CardContent, Pill, cn, Button } from "@/components/ui";
import MarketChart, {
  type EmaConfig,
  type BbConfig,
  type Levels,
  type Zone,
} from "@/components/MarketChart";
import type { UTCTimestamp } from "lightweight-charts";
import { chartSyncKey, type OscillatorChartSnapshot } from "@/components/oscillator-chart-sync";
import { OSCILLATORS, OSCILLATOR_PANEL_CHROME_HEIGHT, OscillatorPanels, type OscillatorName } from "@/components/ScannerOscillators";

import {
  MousePointer2,
  Minus,
  MoveHorizontal,
  MoveVertical,
  TrendingUp,
  ArrowUpRight,
  RectangleHorizontal,
  Brush,
  ArrowDownRight,
  Waves,
  ChartNoAxesCombined,
  FileSpreadsheet,
  Eye,
  Settings,
  Activity,
  BarChart3,
  CandlestickChart,
  Shapes,
} from "lucide-react";
// Native dialogs enter the browser top layer above the fullscreen chart.
function syncFullscreenSettingsDialog(dialog: HTMLDialogElement | null, shouldOpen: boolean) {
  if (!dialog || dialog.open === shouldOpen) return;
  try {
    if (shouldOpen && typeof dialog.showModal === "function") {
      dialog.showModal();
      return;
    }
    if (!shouldOpen && typeof dialog.close === "function") {
      dialog.close();
      return;
    }
  } catch {
    // Older browsers can reject a native modal; retain an in-fullscreen fallback.
  }
  if (shouldOpen) dialog.setAttribute("open", "");
  else dialog.removeAttribute("open");
}

const EMA_FAST = 14;
const WMA_SLOW = 40;
const ADX_PERIOD = 14;
const ADX_MIN = 22;
type DataSource = "AUTO" | "HYBRID";
const DEFAULT_SOURCE: DataSource = "AUTO";

type RenkoSource = "AUTO" | "M1" | "M5" | "CURRENT";

type SupertrendSettings = {
  atrPeriod: number;
  factor: number;
  waitForClose: boolean;
  upTrend: boolean;
  downTrend: boolean;
  upBackground: boolean;
  downBackground: boolean;
  upColor: string;
  downColor: string;
};

const DEFAULT_SUPERTREND_SETTINGS: SupertrendSettings = {
  atrPeriod: 10,
  factor: 3,
  waitForClose: true,
  upTrend: true,
  downTrend: true,
  upBackground: true,
  downBackground: true,
  upColor: "#22c55e",
  downColor: "#ef4444",
};

const TIMEFRAMES = ["M1", "M5", "M15", "M30", "H1", "H4", "D1"] as const;
type Timeframe = (typeof TIMEFRAMES)[number];

const MARKET_INTERVAL: Record<Timeframe, string> = {
  M1: "1min",
  M5: "5min",
  M15: "15min",
  M30: "30min",
  H1: "1h",
  H4: "4h",
  D1: "1day",
};

const COINBASE_GRANULARITY: Record<Timeframe, number> = {
  M1: 60,
  M5: 300,
  M15: 900,
  M30: 1800,
  H1: 3600,
  H4: 14400,
  D1: 86400,
};

type Signal = "UP" | "DOWN" | "NONE";
type Status = "READY" | "CLOSE";
type Side = "BUY" | "SELL";
type PatternSignalMode =
  | "STANDARD"
  | "STRUCTURE"
  | "BOLLINGER"
  | "BOLLINGER_STRUCTURE"
  | "BOLLINGER_EARLY"
  | "BOLLINGER_CONFIRMED"
  | "BOLLINGER_STRONG";

type CandlePattern =
  | "BULLISH_ENGULFING"
  | "BEARISH_ENGULFING"
  | "HAMMER"
  | "BULLISH_PIN_BAR"
  | "BEARISH_PIN_BAR"
  | "MORNING_STAR"
  | "EVENING_STAR"
  | "INVERTED_HAMMER"
  | "THREE_WHITE_SOLDIERS"
  | "THREE_BLACK_CROWS"
  | "THREE_INSIDE_UP"
  | "THREE_OUTSIDE_UP"
  | "THREE_INSIDE_DOWN"
  | "THREE_OUTSIDE_DOWN"
  | "NONE";

type Row = {
  symbol: string;
  liquidity: number;
  sweepScore?: number;
  sweepConfirmed?: boolean;
  tf: Timeframe;
  status: Status;
  signal: Signal;
  tradeActive?: boolean;
  side?: Side;
  levels?: Levels;
  hammerTime?: UTCTimestamp;
  signalCandleTime?: UTCTimestamp;
  signalPattern?: CandlePattern;
  patternSignalMode?: PatternSignalMode;
  confirmationCount?: 0 | 1 | 2 | 3 | 4;
  confirmationSide?: Side | null;
  // Only a successful current scanner refresh supplies this proof.
  autoScanAt?: number;
  autoReadyProof?: AutoReadyProof;
  higherTfSignal?: Signal;
  tp1Hit?: boolean;
  tp2Hit?: boolean;
  
};

type ClosedTrade = {
  id: string;
  date: string;
  closedAt?: string;
  exitPrice?: number | null;
  resultR?: number | null;
  closeReason?: string | null;
  instrument: string;
  direction: Side;
  tf?: string;
  entry: number;
  tp1?: number;
  tp2?: number;
  tp3?: number;
  sl: number;
  status: "TP2" | "TP3" | "SL" | "TP1_BE";
  tp1Hit?: boolean;
  tp2Hit?: boolean;
  tp3Hit?: boolean;
};

type ActiveTrade = {
  id: string;
  date: string;
  instrument: string;
  direction: Side;
  tf?: string;
  entry: number;
  sl: number;
  tp1: number;
  tp2: number;
  tp3: number;
  status: string;
  confirmation: number | null;
  tp1Hit: boolean;
  tp2Hit: boolean;
};

type AutoReadyProof = {
  source: "AUTO_4_OF_4";
  symbol: string;
  tf: Timeframe;
  side: Side;
  count: 4;
  candleTime: UTCTimestamp;
};

function readTradeConfirmation(t: { confirmation?: unknown; confirmationCount?: unknown }): number | null {
  const values = [t.confirmation, t.confirmationCount].filter((v) => v !== undefined && v !== null);
  if (!values.length) return null;
  const counts = values.map((v) => typeof v === "number" || (typeof v === "string" && /^[0-4]$/.test(v)) ? Number(v) : NaN);
  if (counts.some((v) => !Number.isInteger(v) || v < 0 || v > 4 || v !== counts[0])) return null;
  return counts[0];
}

function confirmedAutoTrade(t: { status?: unknown; confirmation?: unknown; confirmationCount?: unknown; side?: unknown; direction?: unknown; entry?: unknown; sl?: unknown; tp1?: unknown; tp2?: unknown; tp3?: unknown }) {
  const side = t.side ?? t.direction;
  return t.status === "ACTIVE" && readTradeConfirmation(t) === 4 &&
    (side === "BUY" || side === "SELL") &&
    [t.entry, t.sl, t.tp1, t.tp2, t.tp3].every((v) => v !== null && v !== undefined && v !== "" && Number.isFinite(Number(v)));
}

type Candle = {
  time: UTCTimestamp;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
};



// One source of truth for Market Watch: the same 150-symbol universe used by
// the Railway Master Collector. Adding/removing a symbol in master-symbols.ts
// automatically updates this scanner as well.
const MARKET_WATCH_SYMBOLS = [...FX_SCANNER_SYMBOLS];

const COINBASE_MAP: Record<string, string> = {
  BTCUSDT: "BTC-USD",
  ETHUSDT: "ETH-USD",
  BNBUSDT: "BNB-USD",
  SOLUSDT: "SOL-USD",
  XRPUSDT: "XRP-USD",
  ADAUSDT: "ADA-USD",
  DOGEUSDT: "DOGE-USD",
};

function clamp01(x: number) {
  return Math.max(0, Math.min(1, x));
}

function clamp0_100(v: number) {
  return Math.max(0, Math.min(100, v));
}

function normalize01(values: number[]) {
  const min = Math.min(...values);
  const max = Math.max(...values);

  if (!isFinite(min) || !isFinite(max) || max - min <= 1e-9) {
    return values.map(() => 0.5);
  }

  return values.map((v) => (v - min) / (max - min));
}

function round(v: number, dp = 6) {
  const p = Math.pow(10, dp);
  return Math.round(v * p) / p;
}

// CLOSED TRADES: compact market-aware price formatting.
// Keeps stored numeric values untouched; this changes display only.
function formatTradePrice(symbol: string, value?: number | null) {
  if (value == null || !Number.isFinite(Number(value))) return "—";
  const s = String(symbol ?? "").toUpperCase();
  const n = Number(value);
  let digits = 5;
  if (s === "XAUUSD") digits = 2;
  else if (s.endsWith("JPY")) digits = 3;
  else if (s.endsWith("USDT") || s.includes("BTC") || s.includes("ETH")) {
    const a = Math.abs(n);
    digits = a >= 1000 ? 2 : a >= 100 ? 3 : a >= 1 ? 4 : 6;
  }
  return n.toFixed(digits);
}

function calcATR(candles: Array<{ high: number; low: number; close: number }>, period = 14) {
  period = Math.max(2, Math.round(period));
  if (candles.length < period + 1) return 0;

  const trs: number[] = [];

  for (let i = 1; i < candles.length; i++) {
    const prev = candles[i - 1];
    const cur = candles[i];

    trs.push(
      Math.max(
        cur.high - cur.low,
        Math.abs(cur.high - prev.close),
        Math.abs(cur.low - prev.close)
      )
    );
  }

  let atr = trs.slice(0, period).reduce((a, v) => a + v, 0) / period;

  for (let i = period; i < trs.length; i++) {
    atr = (atr * (period - 1) + trs[i]) / period;
  }

  return atr;
}

function calcATR14(candles: Array<{ high: number; low: number; close: number }>) {
  return calcATR(candles, 14);
}

function getSupertrendSignal(
  candles: Candle[],
  period = 10,
  factor = 3,
  waitForClose = true
): Signal {
  if (candles.length < period + 2) return "NONE";

  const tr: number[] = new Array(candles.length).fill(0);

  for (let i = 1; i < candles.length; i++) {
    const prev = candles[i - 1];
    const cur = candles[i];

    tr[i] = Math.max(
      cur.high - cur.low,
      Math.abs(cur.high - prev.close),
      Math.abs(cur.low - prev.close)
    );
  }

  // Wilder / RMA ATR — zachowanie zgodne z ta.supertrend().
  const atr: number[] = new Array(candles.length).fill(NaN);

  let seed = 0;
  for (let i = 1; i <= period; i++) {
    seed += tr[i] ?? 0;
  }

  atr[period] = seed / period;

  for (let i = period + 1; i < candles.length; i++) {
    atr[i] = (atr[i - 1] * (period - 1) + tr[i]) / period;
  }

  const finalUpper: number[] = new Array(candles.length).fill(NaN);
  const finalLower: number[] = new Array(candles.length).fill(NaN);
  const trendUp: boolean[] = new Array(candles.length).fill(true);

  for (let i = period; i < candles.length; i++) {
    const cur = candles[i];
    const hl2 = (cur.high + cur.low) / 2;

    const basicUpper = hl2 + factor * atr[i];
    const basicLower = hl2 - factor * atr[i];

    if (i === period) {
      finalUpper[i] = basicUpper;
      finalLower[i] = basicLower;
      trendUp[i] = cur.close >= hl2;
      continue;
    }

    const prev = candles[i - 1];

    finalUpper[i] =
      basicUpper < finalUpper[i - 1] || prev.close > finalUpper[i - 1]
        ? basicUpper
        : finalUpper[i - 1];

    finalLower[i] =
      basicLower > finalLower[i - 1] || prev.close < finalLower[i - 1]
        ? basicLower
        : finalLower[i - 1];

    if (!trendUp[i - 1]) {
      trendUp[i] = cur.close > finalUpper[i];
    } else {
      trendUp[i] = !(cur.close < finalLower[i]);
    }
  }

  const targetIdx = waitForClose
    ? Math.max(period, candles.length - 2)
    : Math.max(period, candles.length - 1);

  return trendUp[targetIdx] ? "UP" : "DOWN";
}

function ema(values: number[], period: number) {
  const out: number[] = [];
  const k = 2 / (period + 1);
  let prev = values[0] ?? 0;

  out.push(prev);

  for (let i = 1; i < values.length; i++) {
    const next = values[i] * k + prev * (1 - k);
    out.push(next);
    prev = next;
  }

  return out;
}
function wma(values: number[], period: number) {
  const out: number[] = [];
  const denom = (period * (period + 1)) / 2;

  for (let i = 0; i < values.length; i++) {
    if (i < period - 1) {
      out.push(values[i] ?? 0);
      continue;
    }

    let sum = 0;

    for (let j = 0; j < period; j++) {
      sum += values[i - j] * (period - j);
    }

    out.push(sum / denom);
  }

  return out;
}



function lastClosedCandle(candles: Candle[]) {
  if (!candles.length) return undefined;
  return candles.length >= 2 ? candles[candles.length - 2] : candles[candles.length - 1];
}

function getTrendSignal(candles: Candle[]) {
  if (candles.length < 60) return { signal: "NONE" as Signal };

  const closes = candles.map((c) => c.close);
  const ema50 = ema(closes, 50);
  const ema200 = ema(closes, 200);
  const last = lastClosedCandle(candles);

  if (!last) return { signal: "NONE" as Signal };

  const idx = candles.findIndex((c) => Number(c.time) === Number(last.time));
  const lastEma50 = ema50[idx] ?? last.close;
  const lastEma200 = ema200[idx] ?? last.close;

  const up = last.close > lastEma200 && lastEma50 > lastEma200;
  const down = last.close < lastEma200 && lastEma50 < lastEma200;

  return { signal: up ? "UP" as Signal : down ? "DOWN" as Signal : "NONE" as Signal };
}
function getEmaWmaSignal(candles: Candle[]): Signal {
  if (candles.length < WMA_SLOW + 5) return "NONE";

  const closes = candles.map((c) => c.close);

  const ema14 = ema(closes, EMA_FAST);
  const wma40 = wma(closes, WMA_SLOW);

  const last = lastClosedCandle(candles);

  if (!last) return "NONE";

  const idx = candles.findIndex(
    (c) => Number(c.time) === Number(last.time)
  );

  const e = ema14[idx];
  const w = wma40[idx];

  if (!Number.isFinite(e) || !Number.isFinite(w))
    return "NONE";

  if (last.close > e && e > w) return "UP";

  if (last.close < e && e < w) return "DOWN";

  return "NONE";
}
function isTradingSession(
  symbol: string,
  date: Date
) {
  const hour = date.getUTCHours();

  const isCrypto =
    symbol.includes("BTC") ||
    symbol.includes("ETH") ||
    symbol.includes("SOL") ||
    symbol.includes("BNB") ||
    symbol.includes("XRP");

  if (isCrypto) {
    return hour >= 13 && hour <= 22;
  }

  return (
    (hour >= 7 && hour <= 11) ||
    (hour >= 13 && hour <= 17)
  );
}

function computeLiquidityScores(items: Array<{ atrPct: number; volume: number }>) {
  const atrs = items.map((i) => i.atrPct);
  const vols = items.map((i) => Math.log(1 + Math.max(0, i.volume)));
  const atrN = normalize01(atrs);
  const volN = normalize01(vols);

  return items.map((_, idx) => {
    const score01 = clamp01(0.55 * volN[idx] + 0.45 * atrN[idx]);
    return clamp0_100(Math.round(score01 * 100));
  });
}

function getTickSize(symbol: string) {
  const s = symbol.toUpperCase();

  if (s === "XAUUSD") return 0.1;

  if (s.endsWith("USDT")) {
    if (s.startsWith("BTC")) return 0.5;
    if (s.startsWith("ETH")) return 0.05;
    return 0.001;
  }

  return 0.0001;
}

function roundToTick(x: number, tick: number) {
  if (!tick || tick <= 0) return x;
  return Math.round(x / tick) * tick;
}

function makeZone(price: number, tick: number, zoneTicks: number, label: Zone["label"]): Zone {
  const half = Math.max(1, zoneTicks) * tick;
  const from = roundToTick(price - half, tick);
  const to = roundToTick(price + half, tick);

  return {
    label,
    from: Math.min(from, to),
    to: Math.max(from, to),
  };
}

function candleBody(c: Candle) {
  return Math.abs(c.close - c.open);
}

function candleRange(c: Candle) {
  return Math.max(0, c.high - c.low);
}

function upperWick(c: Candle) {
  return c.high - Math.max(c.open, c.close);
}

function lowerWick(c: Candle) {
  return Math.min(c.open, c.close) - c.low;
}

function isBullish(c: Candle) {
  return c.close > c.open;
}

function isBearish(c: Candle) {
  return c.close < c.open;
}
function isInPullbackBuyZone(
  candles: Candle[],
  idx: number,
  lookback = 12
) {
  const start = Math.max(0, idx - lookback);

  const rangeCandles = candles.slice(start, idx + 1);

  const highest = Math.max(...rangeCandles.map((c) => c.high));
  const lowest = Math.min(...rangeCandles.map((c) => c.low));

  const currentLow = candles[idx].low;

  const zone = lowest + (highest - lowest) * 0.20;

  return currentLow <= zone;
}
function hasBullishLiquiditySweep(
  candles: Candle[],
  idx: number
) {
  if (idx < 2) return false;

  const c = candles[idx];
  const prev = candles[idx - 1];

  const sweptLow = c.low < prev.low;

  const bullishClose = c.close > c.open;

  const lowerWick =
    Math.min(c.open, c.close) - c.low;

  const body =
    Math.abs(c.close - c.open);

  const strongWick = lowerWick > body * 0.5;

  return sweptLow && bullishClose && strongWick;
}

function hasBearishLiquiditySweep(
  candles: Candle[],
  idx: number
) {
  if (idx < 2) return false;

  const c = candles[idx];
  const prev = candles[idx - 1];

  const sweptHigh = c.high > prev.high;

  const bearishClose = c.close < c.open;

  const upperWick =
    c.high - Math.max(c.open, c.close);

  const body =
    Math.abs(c.close - c.open);

  const strongWick = upperWick > body * 0.5;

  return sweptHigh && bearishClose && strongWick;
}
function isInPullbackSellZone(
  candles: Candle[],
  idx: number,
  lookback = 12
) {
  const start = Math.max(0, idx - lookback);

  const rangeCandles = candles.slice(start, idx + 1);

  const highest = Math.max(...rangeCandles.map((c) => c.high));
  const lowest = Math.min(...rangeCandles.map((c) => c.low));

  const currentHigh = candles[idx].high;

  const zone = highest - (highest - lowest) * 0.20;

  return currentHigh >= zone;
}


function hasMomentumCandle(c: Candle, side: Side) {
  const body = Math.abs(c.close - c.open);
  const range = c.high - c.low;

  if (range <= 0) return false;

  const bodyRatio = body / range;

  if (side === "BUY") {
    const closeNearHigh = (c.high - c.close) / range <= 0.25;
    return c.close > c.open && bodyRatio >= 0.65 && closeNearHigh;
  }

  const closeNearLow = (c.close - c.low) / range <= 0.25;
  return c.close < c.open && bodyRatio >= 0.65 && closeNearLow;
}

function hasTwoBullishConfirmationCandles(candles: Candle[], patternIdx: number) {
  const c1 = candles[patternIdx + 1];
  const c2 = candles[patternIdx + 2];

  if (!c1 || !c2) return false;
  return isBullish(c1) && isBullish(c2);
}

function hasTwoBearishConfirmationCandles(candles: Candle[], patternIdx: number) {
  const c1 = candles[patternIdx + 1];
  const c2 = candles[patternIdx + 2];

  if (!c1 || !c2) return false;
  return isBearish(c1) && isBearish(c2);
}

function isBullishEngulfing(prev: Candle, cur: Candle) {
  return isBearish(prev) && isBullish(cur) && cur.open <= prev.close && cur.close >= prev.open;
}

function isBearishEngulfing(prev: Candle, cur: Candle) {
  return isBullish(prev) && isBearish(cur) && cur.open >= prev.close && cur.close <= prev.open;
}

function isHammer(c: Candle) {
  const body = candleBody(c);
  const range = candleRange(c);
  const lowW = lowerWick(c);
  const upW = upperWick(c);

  if (range <= 0) return false;
  return lowW >= body * 2 && upW <= Math.max(body, range * 0.15);
}

function isBullishPinBar(c: Candle) {
  const body = candleBody(c);
  const range = candleRange(c);
  const lowW = lowerWick(c);
  const upW = upperWick(c);

  if (range <= 0) return false;
  return lowW >= body * 2.5 && upW <= body && c.close > c.open;
}

function isBearishPinBar(c: Candle) {
  const body = candleBody(c);
  const range = candleRange(c);
  const lowW = lowerWick(c);
  const upW = upperWick(c);

  if (range <= 0) return false;
  return upW >= body * 2.5 && lowW <= body && c.close < c.open;
}

function isMorningStar(a: Candle, b: Candle, c: Candle) {
  const aBody = candleBody(a);
  const bBody = candleBody(b);

  return isBearish(a) && bBody < aBody * 0.6 && isBullish(c) && c.close > a.open - aBody * 0.5;
}

function isEveningStar(a: Candle, b: Candle, c: Candle) {
  const aBody = candleBody(a);
  const bBody = candleBody(b);

  return isBullish(a) && bBody < aBody * 0.6 && isBearish(c) && c.close < a.open + aBody * 0.5;
}




function isInvertedHammer(c: Candle) {
  const body = candleBody(c);
  const range = candleRange(c);
  const lowW = lowerWick(c);
  const upW = upperWick(c);

  if (range <= 0) return false;
  return upW >= body * 2 && lowW <= Math.max(body, range * 0.15);
}

function isThreeWhiteSoldiers(candles: Candle[], idx: number) {
  if (idx < 2) return false;

  const a = candles[idx - 2];
  const b = candles[idx - 1];
  const c = candles[idx];

  return (
    isBullish(a) &&
    isBullish(b) &&
    isBullish(c) &&
    b.close > a.close &&
    c.close > b.close &&
    candleBody(b) >= candleBody(a) * 0.7 &&
    candleBody(c) >= candleBody(b) * 0.7
  );
}

function isThreeBlackCrows(candles: Candle[], idx: number) {
  if (idx < 2) return false;

  const a = candles[idx - 2];
  const b = candles[idx - 1];
  const c = candles[idx];

  return (
    isBearish(a) &&
    isBearish(b) &&
    isBearish(c) &&
    b.close < a.close &&
    c.close < b.close &&
    candleBody(b) >= candleBody(a) * 0.7 &&
    candleBody(c) >= candleBody(b) * 0.7
  );
}

function isNearRecentLow(candles: Candle[], idx: number, lookback = 8) {
  const from = Math.max(0, idx - lookback);
  const slice = candles.slice(from, idx + 1);

  if (!slice.length) return false;

  const minLow = Math.min(...slice.map((x) => x.low));
  return candles[idx].low <= minLow * 1.001;
}

function isNearRecentHigh(candles: Candle[], idx: number, lookback = 8) {
  const from = Math.max(0, idx - lookback);
  const slice = candles.slice(from, idx + 1);

  if (!slice.length) return false;

  const maxHigh = Math.max(...slice.map((x) => x.high));
  return candles[idx].high >= maxHigh * 0.999;
}
function isThreeInsideUp(a: Candle, b: Candle, c: Candle) {
  return (
    isBearish(a) &&
    isBullish(b) &&
    b.open > a.close &&
    b.close < a.open &&
    isBullish(c) &&
    c.close > a.open
  );
}

function isThreeInsideDown(a: Candle, b: Candle, c: Candle) {
  return (
    isBullish(a) &&
    isBearish(b) &&
    b.open < a.close &&
    b.close > a.open &&
    isBearish(c) &&
    c.close < a.open
  );
}

function isThreeOutsideUp(a: Candle, b: Candle, c: Candle) {
  return (
    isBearish(a) &&
    isBullishEngulfing(a, b) &&
    isBullish(c) &&
    c.close > b.close
  );
}

function isThreeOutsideDown(a: Candle, b: Candle, c: Candle) {
  return (
    isBullish(a) &&
    isBearishEngulfing(a, b) &&
    isBearish(c) &&
    c.close < b.close
  );
}



function isBullishPatternAt(candles: Candle[], idx: number): CandlePattern | null {
  if (idx < 2) return null;

  const c = candles[idx];
  const p1 = candles[idx - 1];
  const p2 = candles[idx - 2];

  if (!c || !p1 || !p2) return null;

  if (isBullishEngulfing(p1, c)) return "BULLISH_ENGULFING";
  if (isBullishPinBar(c)) return "BULLISH_PIN_BAR";
  if (isHammer(c)) return "HAMMER";
  if (isMorningStar(p2, p1, c)) return "MORNING_STAR";
  if (isInvertedHammer(c)) return "INVERTED_HAMMER";
  if (isThreeWhiteSoldiers(candles, idx)) return "THREE_WHITE_SOLDIERS";
  if (isThreeInsideUp(p2, p1, c)) return "THREE_INSIDE_UP";
  if (isThreeOutsideUp(p2, p1, c)) return "THREE_OUTSIDE_UP";

  return null;
}

function isBearishPatternAt(candles: Candle[], idx: number): CandlePattern | null {
  if (idx < 2) return null;

  const c = candles[idx];
  const p1 = candles[idx - 1];
  const p2 = candles[idx - 2];

  if (!c || !p1 || !p2) return null;

  if (isBearishEngulfing(p1, c)) return "BEARISH_ENGULFING";
  if (isBearishPinBar(c)) return "BEARISH_PIN_BAR";
  if (isEveningStar(p2, p1, c)) return "EVENING_STAR";
  if (isThreeBlackCrows(candles, idx)) return "THREE_BLACK_CROWS";
  if (isThreeInsideDown(p2, p1, c)) return "THREE_INSIDE_DOWN";
  if (isThreeOutsideDown(p2, p1, c)) return "THREE_OUTSIDE_DOWN";

  return null;
}

function hasRecentDirectionalSweep(candles: Candle[], side: Side, lookback = 4) {
  if (candles.length < 3) return false;

  const lastClosedIdx = Math.max(0, candles.length - 2);
  const from = Math.max(2, lastClosedIdx - lookback + 1);

  for (let idx = from; idx <= lastClosedIdx; idx++) {
    if (side === "BUY" && hasBullishLiquiditySweep(candles, idx)) return true;
    if (side === "SELL" && hasBearishLiquiditySweep(candles, idx)) return true;
  }

  return false;
}

function hasRecentDirectionalMomentum(candles: Candle[], side: Side, lookback = 3) {
  if (!candles.length) return false;

  const lastClosedIdx = Math.max(0, candles.length - 2);
  const from = Math.max(0, lastClosedIdx - lookback + 1);

  for (let idx = from; idx <= lastClosedIdx; idx++) {
    const candle = candles[idx];
    if (candle && hasMomentumCandle(candle, side)) return true;
  }

  return false;
}

function patternLength(pattern: CandlePattern) {
  switch (pattern) {
    case "BULLISH_ENGULFING":
    case "BEARISH_ENGULFING":
      return 2;
    case "MORNING_STAR":
    case "EVENING_STAR":
    case "THREE_WHITE_SOLDIERS":
    case "THREE_BLACK_CROWS":
    case "THREE_INSIDE_UP":
    case "THREE_OUTSIDE_UP":
    case "THREE_INSIDE_DOWN":
    case "THREE_OUTSIDE_DOWN":
      return 3;
    default:
      return 1;
  }
}

function hasTwoWicks(c: Candle) {
  const range = candleRange(c);
  if (range <= 0) return false;

  // Ma być widoczny knot nad i pod korpusem, a nie świeca typu marubozu.
  const minWick = range * 0.02;
  return upperWick(c) >= minWick && lowerWick(c) >= minWick;
}

function isPatternConfirmed(
  candles: Candle[],
  patternEndIdx: number,
  pattern: CandlePattern,
  side: Side
) {
  const confirmation = candles[patternEndIdx + 1];
  if (!confirmation) return false;

  const len = patternLength(pattern);
  const startIdx = Math.max(0, patternEndIdx - len + 1);
  const formation = candles.slice(startIdx, patternEndIdx + 1);
  if (!formation.length) return false;

  const formationHigh = Math.max(...formation.map((c) => c.high));
  const formationLow = Math.min(...formation.map((c) => c.low));

  if (side === "BUY") {
    return (
      isBullish(confirmation) &&
      hasTwoWicks(confirmation) &&
      confirmation.close > formationHigh
    );
  }

  return (
    isBearish(confirmation) &&
    hasTwoWicks(confirmation) &&
    confirmation.close < formationLow
  );
}

function hasBullishStructure(candles: Candle[], confirmationIdx: number) {
  // Prosta struktura swingowa: dwa ostatnie lokalne high i low przed/podczas setupu.
  const from = Math.max(2, confirmationIdx - 24);
  const highs: number[] = [];
  const lows: number[] = [];

  for (let i = from; i <= confirmationIdx - 1; i++) {
    const p = candles[i - 1];
    const c = candles[i];
    const n = candles[i + 1];
    if (!p || !c || !n) continue;
    if (c.high > p.high && c.high >= n.high) highs.push(c.high);
    if (c.low < p.low && c.low <= n.low) lows.push(c.low);
  }

  if (highs.length < 2 || lows.length < 2) return false;
  const hh = highs[highs.length - 1] > highs[highs.length - 2];
  const hl = lows[lows.length - 1] > lows[lows.length - 2];
  return hh && hl;
}

function hasBearishStructure(candles: Candle[], confirmationIdx: number) {
  const from = Math.max(2, confirmationIdx - 24);
  const highs: number[] = [];
  const lows: number[] = [];

  for (let i = from; i <= confirmationIdx - 1; i++) {
    const p = candles[i - 1];
    const c = candles[i];
    const n = candles[i + 1];
    if (!p || !c || !n) continue;
    if (c.high > p.high && c.high >= n.high) highs.push(c.high);
    if (c.low < p.low && c.low <= n.low) lows.push(c.low);
  }

  if (highs.length < 2 || lows.length < 2) return false;
  const lh = highs[highs.length - 1] < highs[highs.length - 2];
  const ll = lows[lows.length - 1] < lows[lows.length - 2];
  return lh && ll;
}

function getPatternSignalMode(candles: Candle[], side: Side): PatternSignalMode | null {
  if (candles.length < 4) return null;
  const lastClosedIdx = candles.length - 2;
  const from = Math.max(3, lastClosedIdx - 5 + 1);

  for (let confirmationIdx = lastClosedIdx; confirmationIdx >= from; confirmationIdx--) {
    const patternIdx = confirmationIdx - 1;
    const pattern = side === "BUY"
      ? isBullishPatternAt(candles, patternIdx)
      : isBearishPatternAt(candles, patternIdx);

    if (!pattern || !isPatternConfirmed(candles, patternIdx, pattern, side)) continue;

    const structureOk = side === "BUY"
      ? hasBullishStructure(candles, confirmationIdx)
      : hasBearishStructure(candles, confirmationIdx);

    return structureOk ? "STRUCTURE" : "STANDARD";
  }
  return null;
}

type BollingerSignalConfig = {
  length: number;
  maType: "SMA" | "EMA";
  stdDev: number;
};

function getBollingerAt(
  candles: Candle[],
  idx: number,
  config: BollingerSignalConfig
): { basis: number; upper: number; lower: number } | null {
  const length = Math.max(2, Math.round(config.length || 20));
  if (idx < length - 1 || idx >= candles.length) return null;

  const closes = candles.slice(idx - length + 1, idx + 1).map((c) => c.close);
  if (closes.length < length) return null;

  let basis: number;
  if (config.maType === "EMA") {
    const alpha = 2 / (length + 1);
    // EMA liczona do badanego indeksu, żeby logika nie korzystała z przyszłych świec.
    let ema = candles[0]?.close ?? closes[0];
    for (let i = 1; i <= idx; i++) {
      ema = candles[i].close * alpha + ema * (1 - alpha);
    }
    basis = ema;
  } else {
    basis = closes.reduce((sum, value) => sum + value, 0) / closes.length;
  }

  const mean = closes.reduce((sum, value) => sum + value, 0) / closes.length;
  const variance = closes.reduce((sum, value) => sum + (value - mean) ** 2, 0) / closes.length;
  const deviation = Math.sqrt(variance) * Math.max(0.1, config.stdDev || 2);

  return {
    basis,
    upper: basis + deviation,
    lower: basis - deviation,
  };
}

// Luźniejsza definicja świecy odrzucenia używana WYŁĄCZNIE przez logikę Bollingera.
// Klasyczny isHammer() pozostaje bez zmian dla pozostałych formacji skanera.
function isBollingerHammerRejection(c: Candle) {
  const range = candleRange(c);
  if (range <= 0) return false;

  const body = candleBody(c);
  const lowW = lowerWick(c);

  // Ma być widoczne odrzucenie dołu, ale nie wymagamy klasycznego 2x body.
  // To pozwala złapać setupy jak na wykresie: mocne wyjście pod bandę + szybki powrót.
  return lowW >= range * 0.12 && body <= range * 0.82;
}

function isBollingerBearishRejection(c: Candle) {
  const range = candleRange(c);
  if (range <= 0) return false;

  const body = candleBody(c);
  const upW = upperWick(c);

  return upW >= range * 0.12 && body <= range * 0.82;
}

function isBollingerPatternSetup(
  candles: Candle[],
  patternEndIdx: number,
  pattern: CandlePattern,
  side: Side,
  config: BollingerSignalConfig
) {
  // LOGIKA BB BUY:
  // 1) świeca Hammer/rejection wychodzi LOW poniżej dolnej bandy,
  // 2) nie musi sama zamknąć się z powrotem w bandzie,
  // 3) DRUGA świeca musi być zielona i już zamknięta,
  // 4) druga świeca wraca do środka Bollingera,
  // 5) druga świeca zamyka się powyżej HIGH Hammera -> BUY.
  //
  // SELL działa lustrzanie na górnej bandzie.
  if (side === "BUY" && pattern !== "HAMMER") return false;
  if (side === "SELL" && pattern !== "BEARISH_PIN_BAR") return false;

  const confirmationIdx = patternEndIdx + 1;
  const patternCandle = candles[patternEndIdx];
  const confirmation = candles[confirmationIdx];
  if (!patternCandle || !confirmation) return false;

  const patternBand = getBollingerAt(candles, patternEndIdx, config);
  const confirmationBand = getBollingerAt(candles, confirmationIdx, config);
  if (!patternBand || !confirmationBand) return false;

  if (side === "BUY") {
    const hammerOutsideLowerBand = patternCandle.low < patternBand.lower;
    const greenConfirmation = isBullish(confirmation);
    const confirmationBackInsideBand = confirmation.close > confirmationBand.lower;
    const confirmationClosedAboveHammerHigh = confirmation.close > patternCandle.high;

    return (
      hammerOutsideLowerBand &&
      greenConfirmation &&
      confirmationBackInsideBand &&
      confirmationClosedAboveHammerHigh
    );
  }

  const bearishPatternOutsideUpperBand = patternCandle.high > patternBand.upper;
  const redConfirmation = isBearish(confirmation);
  const confirmationBackInsideBand = confirmation.close < confirmationBand.upper;
  const confirmationClosedBelowPatternLow = confirmation.close < patternCandle.low;

  return (
    bearishPatternOutsideUpperBand &&
    redConfirmation &&
    confirmationBackInsideBand &&
    confirmationClosedBelowPatternLow
  );
}

function getRecentBollingerPattern(
  candles: Candle[],
  side: Side,
  config: BollingerSignalConfig,
  lookback = 6
): {
  pattern: CandlePattern;
  mode: PatternSignalMode;
  patternTime: UTCTimestamp;
  confirmationTime: UTCTimestamp;
} | null {
  if (candles.length < Math.max(7, config.length + 3)) return null;

  // Ostatnia świeca może być nadal otwarta — Bar 2 musi być zamknięty.
  const lastClosedIdx = candles.length - 2;
  const firstConfirmIdx = Math.max(5, lastClosedIdx - lookback + 1);

  // ============================================================
  // JEDYNA LOGIKA BB DLA SYGNAŁU:
  //
  // BUY:
  // Bar 1: LOW wychodzi pod DOLNĄ BB i CLOSE wraca nad dolną BB.
  // Bar 2: zamknięta ZIELONA świeca.
  // => BUY na Bar 2.
  //
  // SELL:
  // Bar 1: HIGH wychodzi nad GÓRNĄ BB i CLOSE wraca pod górną BB.
  // Bar 2: zamknięta CZERWONA świeca.
  // => SELL na Bar 2.
  //
  // Dolna BB + czerwony Bar 2 = BRAK sygnału.
  // Górna BB + zielony Bar 2 = BRAK sygnału.
  // Środkowa BB nie generuje sygnałów.
  // RENKO bez zmian.
  // ============================================================
  for (let confirmIdx = lastClosedIdx; confirmIdx >= firstConfirmIdx; confirmIdx--) {
    const signalIdx = confirmIdx - 1;
    const signal = candles[signalIdx];
    const confirm = candles[confirmIdx];
    if (!signal || !confirm) continue;

    const band = getBollingerAt(candles, signalIdx, config);
    if (!band) continue;

    if (side === "BUY") {
      const lowerReentry =
        signal.low < band.lower &&
        signal.close > band.lower;

      const greenBar2 = isBullish(confirm);

      if (lowerReentry && greenBar2) {
        const structureOk = hasBullishStructure(candles, confirmIdx);
        return {
          pattern: "HAMMER",
          mode: structureOk ? "BOLLINGER_STRONG" : "BOLLINGER_CONFIRMED",
          patternTime: signal.time,
          confirmationTime: confirm.time,
        };
      }

      continue;
    }

    const upperReentry =
      signal.high > band.upper &&
      signal.close < band.upper;

    const redBar2 = isBearish(confirm);

    if (upperReentry && redBar2) {
      const structureOk = hasBearishStructure(candles, confirmIdx);
      return {
        pattern: "BEARISH_PIN_BAR",
        mode: structureOk ? "BOLLINGER_STRONG" : "BOLLINGER_CONFIRMED",
        patternTime: signal.time,
        confirmationTime: confirm.time,
      };
    }
  }

  return null;
}

function getRecentPattern(candles: Candle[], side: Side, lookback = 6): CandlePattern | "NONE" {
  if (candles.length < 4) return "NONE";

  // Ostatnia świeca w tablicy może być nadal otwarta.
  // Sygnał wolno utworzyć wyłącznie z ZAMKNIĘTEJ świecy potwierdzającej.
  const lastClosedIdx = candles.length - 2;
  const firstConfirmationIdx = Math.max(3, lastClosedIdx - lookback + 1);

  for (let confirmationIdx = lastClosedIdx; confirmationIdx >= firstConfirmationIdx; confirmationIdx--) {
    const patternIdx = confirmationIdx - 1;
    const pattern =
      side === "BUY"
        ? isBullishPatternAt(candles, patternIdx)
        : isBearishPatternAt(candles, patternIdx);

    if (pattern && isPatternConfirmed(candles, patternIdx, pattern, side)) {
      return pattern;
    }
  }

  return "NONE";
}


function getAdxDiSignal(
  candles: Candle[],
  period = ADX_PERIOD,
  minAdx = ADX_MIN
): { signal: Signal; adx: number; diPlus: number; diMinus: number } {
  if (candles.length < period * 2 + 2) {
    return { signal: "NONE", adx: 0, diPlus: 0, diMinus: 0 };
  }

  // Liczymy tylko na zamkniętych świecach.
  const closed = candles.slice(0, -1);
  if (closed.length < period * 2 + 1) {
    return { signal: "NONE", adx: 0, diPlus: 0, diMinus: 0 };
  }

  const tr: number[] = [];
  const plusDm: number[] = [];
  const minusDm: number[] = [];

  for (let i = 1; i < closed.length; i++) {
    const cur = closed[i];
    const prev = closed[i - 1];

    const upMove = cur.high - prev.high;
    const downMove = prev.low - cur.low;

    plusDm.push(upMove > downMove && upMove > 0 ? upMove : 0);
    minusDm.push(downMove > upMove && downMove > 0 ? downMove : 0);

    tr.push(
      Math.max(
        cur.high - cur.low,
        Math.abs(cur.high - prev.close),
        Math.abs(cur.low - prev.close)
      )
    );
  }

  if (tr.length < period) {
    return { signal: "NONE", adx: 0, diPlus: 0, diMinus: 0 };
  }

  let smoothedTr = tr.slice(0, period).reduce((a, b) => a + b, 0);
  let smoothedPlus = plusDm.slice(0, period).reduce((a, b) => a + b, 0);
  let smoothedMinus = minusDm.slice(0, period).reduce((a, b) => a + b, 0);

  const dxValues: number[] = [];
  let diPlus = 0;
  let diMinus = 0;

  const pushDx = () => {
    if (smoothedTr <= 0) {
      diPlus = 0;
      diMinus = 0;
      dxValues.push(0);
      return;
    }

    diPlus = 100 * (smoothedPlus / smoothedTr);
    diMinus = 100 * (smoothedMinus / smoothedTr);

    const sum = diPlus + diMinus;
    dxValues.push(sum > 0 ? 100 * Math.abs(diPlus - diMinus) / sum : 0);
  };

  pushDx();

  for (let i = period; i < tr.length; i++) {
    smoothedTr = smoothedTr - smoothedTr / period + tr[i];
    smoothedPlus = smoothedPlus - smoothedPlus / period + plusDm[i];
    smoothedMinus = smoothedMinus - smoothedMinus / period + minusDm[i];
    pushDx();
  }

  if (dxValues.length < period) {
    return { signal: "NONE", adx: 0, diPlus, diMinus };
  }

  let adx = dxValues.slice(0, period).reduce((a, b) => a + b, 0) / period;

  for (let i = period; i < dxValues.length; i++) {
    adx = (adx * (period - 1) + dxValues[i]) / period;
  }

  const signal: Signal =
    adx >= minAdx && diPlus > diMinus
      ? "UP"
      : adx >= minAdx && diMinus > diPlus
      ? "DOWN"
      : "NONE";

  return { signal, adx, diPlus, diMinus };
}

function getDirectionalConfirmations(params: {
  side: Side;
  candles: Candle[];
  emaWmaSignal: Signal;
  adxDiSignal: Signal;
}): {
  count: 0 | 1 | 2 | 3 | 4;
  pattern: CandlePattern | "NONE";
} {
  const { side, candles, emaWmaSignal, adxDiSignal } = params;
  const wanted: Signal = side === "BUY" ? "UP" : "DOWN";

  let count = 0;

  // 1/4 — EMA14 > WMA40 dla BUY / EMA14 < WMA40 dla SELL.
  if (emaWmaSignal === wanted) count += 1;

  // 2/4 — ADX >= 22 + właściwy kierunek DI.
  // BUY: DI+ > DI- | SELL: DI- > DI+.
  if (adxDiSignal === wanted) count += 1;

  // 3/4 — kierunkowy liquidity sweep z ostatnich zamkniętych świec.
  if (hasRecentDirectionalSweep(candles, side, 4)) count += 1;

  // 4/4 — kierunkowe momentum z ostatnich zamkniętych świec.
  if (hasRecentDirectionalMomentum(candles, side, 3)) count += 1;

  return {
    count: Math.min(count, 4) as 0 | 1 | 2 | 3 | 4,
    // Formacja nie jest warunkiem READY głównego FX Scannera.
    pattern: "NONE",
  };
}

function getBestConfirmation(params: {
  candles: Candle[];
  emaWmaSignal: Signal;
  adxDiSignal: Signal;
}): {
  side: Side | null;
  count: 0 | 1 | 2 | 3 | 4;
  pattern: CandlePattern | "NONE";
} {
  const { candles, emaWmaSignal, adxDiSignal } = params;

  const buy = getDirectionalConfirmations({
    side: "BUY",
    candles,
    emaWmaSignal,
    adxDiSignal,
  });

  const sell = getDirectionalConfirmations({
    side: "SELL",
    candles,
    emaWmaSignal,
    adxDiSignal,
  });

  if (buy.count === 0 && sell.count === 0) {
    return { side: null, count: 0, pattern: "NONE" };
  }

  if (buy.count > sell.count) {
    return { side: "BUY", count: buy.count, pattern: buy.pattern };
  }

  if (sell.count > buy.count) {
    return { side: "SELL", count: sell.count, pattern: sell.pattern };
  }

  return { side: null, count: 0, pattern: "NONE" };
}

function buildLevelsLiquidityOnly(params: {
  candles: Candle[];
  tickSize: number;
  zoneTicks: number;
  side: Side;
  signalTime?: UTCTimestamp;
}): Levels | undefined {
  const { candles, tickSize, zoneTicks, side, signalTime } = params;

  if (!candles.length) return undefined;

  const signalCandle = signalTime
    ? candles.find((c) => Number(c.time) === Number(signalTime))
    : lastClosedCandle(candles);

  if (!signalCandle) return undefined;

  const atr = calcATR14(candles);
  const minBuffer = Math.max(tickSize * 3, atr * 0.15);
  const entry = roundToTick(signalCandle.close, tickSize);
  const entryPad = Math.max(tickSize * 2, Math.abs(signalCandle.high - signalCandle.low) * 0.12);

  if (side === "BUY") {
    const sl = roundToTick(signalCandle.low - minBuffer, tickSize);
    const risk = entry - sl;

    if (risk <= 0) return undefined;

    const tp1 = roundToTick(entry + risk * 1, tickSize);
    const tp2 = roundToTick(entry + risk * 2, tickSize);
    const tp3 = roundToTick(entry + risk * 3, tickSize);

    return {
      side: "BUY",
      entry,
      sl,
      tps: [tp1, tp2, tp3],
      rr: Number(((tp3 - entry) / risk).toFixed(2)),
      zones: [
        { label: "ENTRY", from: roundToTick(entry - entryPad, tickSize), to: roundToTick(entry + entryPad, tickSize) },
        makeZone(tp1, tickSize, zoneTicks, "TP1"),
        makeZone(tp2, tickSize, zoneTicks, "TP2"),
        makeZone(tp3, tickSize, zoneTicks, "TP3"),
        makeZone(sl, tickSize, zoneTicks, "SL"),
      ],
    };
  }

  const sl = roundToTick(signalCandle.high + minBuffer, tickSize);
  const risk = sl - entry;

  if (risk <= 0) return undefined;

  const tp1 = roundToTick(entry - risk * 1, tickSize);
  const tp2 = roundToTick(entry - risk * 2, tickSize);
  const tp3 = roundToTick(entry - risk * 3, tickSize);

  return {
    side: "SELL",
    entry,
    sl,
    tps: [tp1, tp2, tp3],
    rr: Number(((entry - tp3) / risk).toFixed(2)),
    zones: [
      { label: "ENTRY", from: roundToTick(entry - entryPad, tickSize), to: roundToTick(entry + entryPad, tickSize) },
      makeZone(tp1, tickSize, zoneTicks, "TP1"),
      makeZone(tp2, tickSize, zoneTicks, "TP2"),
      makeZone(tp3, tickSize, zoneTicks, "TP3"),
      makeZone(sl, tickSize, zoneTicks, "SL"),
    ],
  };
}

function detectClosedTradeStatus(params: {
  candles: Candle[];
  side: Side;
  levels: Levels;
  signalTime: UTCTimestamp;
  tp1Hit?: boolean;
  tp2Hit?: boolean;
}): {
  status: "TP2" | "TP3" | "SL" | "TP1_BE" | null;
  tp1Hit: boolean;
  tp2Hit: boolean;
} {
  const { candles, side, levels, signalTime } = params;
  let tp1Hit = params.tp1Hit ?? false;
  let tp2Hit = params.tp2Hit ?? false;

  if (!candles.length) return { status: null, tp1Hit, tp2Hit };

  const startIdx = candles.findIndex(
    (c) => Number(c.time) > Number(signalTime)
  );

  if (startIdx < 0) return { status: null, tp1Hit, tp2Hit };

  const tp1 = levels.tps?.[0];
  const tp2 = levels.tps?.[1];
  const tp3 = levels.tps?.[2];

  if (tp1 == null || tp2 == null || tp3 == null) {
    return { status: null, tp1Hit, tp2Hit };
  }

  for (let i = startIdx; i < candles.length; i++) {
    const c = candles[i];
    const hadTp1BeforeThisCandle = tp1Hit;

    if (side === "BUY") {
      if (!tp1Hit && c.low <= levels.sl) {
        return { status: "SL", tp1Hit: false, tp2Hit: false };
      }

      if (!tp1Hit && c.high >= tp1) tp1Hit = true;
      if (tp1Hit && !tp2Hit && c.high >= tp2) tp2Hit = true;

      if (c.high >= tp2) {
        return { status: "TP2", tp1Hit: true, tp2Hit: true };
      }

      if (hadTp1BeforeThisCandle && c.low <= levels.entry) {
        return { status: "TP1_BE", tp1Hit: true, tp2Hit };
      }
    }

    if (side === "SELL") {
      if (!tp1Hit && c.high >= levels.sl) {
        return { status: "SL", tp1Hit: false, tp2Hit: false };
      }

      if (!tp1Hit && c.low <= tp1) tp1Hit = true;
      if (tp1Hit && !tp2Hit && c.low <= tp2) tp2Hit = true;

      if (c.low <= tp2) {
        return { status: "TP2", tp1Hit: true, tp2Hit: true };
      }

      if (hadTp1BeforeThisCandle && c.high >= levels.entry) {
        return { status: "TP1_BE", tp1Hit: true, tp2Hit };
      }
    }
  }

  return { status: null, tp1Hit, tp2Hit };
}

// Twelve Data removed: FX Trade uses Live Rates / Master Collector only.

async function fetchCoinbaseCandles(symbol: string, tf: Timeframe): Promise<{ candles: Candle[]; volume: number }> {
  const productId = COINBASE_MAP[symbol.toUpperCase()];

  if (!productId) throw new Error(`Coinbase unsupported symbol: ${symbol}`);

  const granularity = COINBASE_GRANULARITY[tf];
  const url = `/api/coinbase?product_id=${encodeURIComponent(productId)}&granularity=${granularity}`;

  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) throw new Error(`Coinbase error: ${symbol} | ${await res.text()}`);

  const data = await res.json();
  const raw = Array.isArray(data) ? data : Array.isArray(data?.candles) ? data.candles : [];

  const candles: Candle[] = raw
    .map((c: any) => ({
      time: Number(c[0]) as UTCTimestamp,
      low: Number(c[1]),
      high: Number(c[2]),
      open: Number(c[3]),
      close: Number(c[4]),
      volume: Number(c[5] ?? 0),
    }))
    .filter(
      (c: Candle) =>
        Number.isFinite(c.time) &&
        Number.isFinite(c.open) &&
        Number.isFinite(c.high) &&
        Number.isFinite(c.low) &&
        Number.isFinite(c.close) &&
        c.open > 0 &&
        c.high > 0 &&
        c.low > 0 &&
        c.close > 0
    )
    .sort((a: Candle, b: Candle) => Number(a.time) - Number(b.time));

  const volume = candles.reduce((sum, c) => sum + (c.volume ?? 0), 0);

  return { candles, volume };
}


function aggregateCandles(candles: Candle[], bucketSeconds: number): Candle[] {
  const buckets = new Map<number, Candle[]>();

  for (const candle of candles) {
    const bucket = Math.floor(Number(candle.time) / bucketSeconds) * bucketSeconds;
    const group = buckets.get(bucket) ?? [];
    group.push(candle);
    buckets.set(bucket, group);
  }

  return [...buckets.entries()]
    .sort(([a], [b]) => a - b)
    .map(([bucket, group]) => ({
      time: bucket as UTCTimestamp,
      open: group[0].open,
      high: Math.max(...group.map((c) => c.high)),
      low: Math.min(...group.map((c) => c.low)),
      close: group[group.length - 1].close,
      volume: group.reduce((sum, c) => sum + (c.volume ?? 0), 0),
    }));
}

function aggregateToM30(candles: Candle[]): Candle[] {
  return aggregateCandles(candles, 1800);
}

function aggregateToD1(candles: Candle[]): Candle[] {
  return aggregateCandles(candles, 86400);
}

// FX TRADE V6: deduplicate simultaneous identical candle requests and reuse
// recent responses briefly. A failed request is never cached.
const candleRequestCache = new Map<string, { expires: number; payload: any }>();
const candleRequestsInFlight = new Map<string, Promise<any>>();
const CANDLE_CACHE_MAX_ENTRIES = 180;

async function fetchSharedMarketCandles(params: URLSearchParams): Promise<any> {
  const key = params.toString();
  const now = Date.now();
  const cached = candleRequestCache.get(key);
  if (cached && cached.expires > now) return cached.payload;
  const pending = candleRequestsInFlight.get(key);
  if (pending) return pending;

  const request = (async () => {
    const res = await fetch(`/api/market/candles?${key}`, {
      cache: "no-store",
      headers: { Accept: "application/json" },
    });
    if (!res.ok) throw new Error(`FX Trade Candle Engine: ${await res.text()}`);
    const payload = await res.json();
    if (payload?.status !== "ok") throw new Error(payload?.message || "Market Candle Engine error");
    // Short TTL preserves the forming candle while avoiding repeated DB reads.
    const ttl = params.has("symbols") ? 15_000 : 8_000;
    if (candleRequestCache.size >= CANDLE_CACHE_MAX_ENTRIES) {
      for (const [k, v] of candleRequestCache) {
        if (v.expires <= Date.now()) candleRequestCache.delete(k);
      }
      if (candleRequestCache.size >= CANDLE_CACHE_MAX_ENTRIES) {
        const oldest = candleRequestCache.keys().next().value;
        if (oldest !== undefined) candleRequestCache.delete(oldest);
      }
    }
    candleRequestCache.set(key, { expires: Date.now() + ttl, payload });
    return payload;
  })();
  candleRequestsInFlight.set(key, request);
  try { return await request; }
  finally { candleRequestsInFlight.delete(key); }
}

// API datetime is UTC without a timezone suffix; preserve explicit zones when
// supplied and never synthesize timestamps for malformed candles.
function parseMarketCandleValues(values: any[]): Candle[] {
  return values.map((v: any) => {
    const raw = String(v.datetime ?? "").trim().replace(" ", "T");
    const iso = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(raw) ? raw : `${raw}Z`;
    return {
      time: Math.floor(Date.parse(iso) / 1000) as UTCTimestamp,
      open: Number(v.open), high: Number(v.high),
      low: Number(v.low), close: Number(v.close),
      volume: Number(v.volume ?? 0),
    };
  }).filter((c: Candle) =>
    Number.isFinite(Number(c.time)) &&
    [c.open, c.high, c.low, c.close].every((n) => Number.isFinite(n) && n > 0)
  ).sort((a: Candle, b: Candle) => Number(a.time) - Number(b.time));
}

async function fetchFxTradeCandles(
  symbol: string,
  tf: Timeframe,
  limit = 300
): Promise<{ candles: Candle[]; volume: number }> {
  // Live Rates / Master Collector stores every supported timeframe directly.
  // Scanner requests stay at 300 bars. The actively opened chart may request
  // a deeper history without multiplying traffic across the whole Market Watch.
  const engineInterval = MARKET_INTERVAL[tf];
  const params = new URLSearchParams({ symbol, interval: engineInterval, limit: String(limit) });

  const data = await fetchSharedMarketCandles(params);
  if (data?.status === "error" || !Array.isArray(data?.values)) {
    throw new Error(data?.message || data?.error || `${symbol}: brak danych Candle Engine`);
  }

  const candles = parseMarketCandleValues(data.values);

  const volume = candles.reduce((sum, c) => sum + (c.volume ?? 0), 0);
  return { candles, volume };
}

const TIMEFRAME_SECONDS: Record<Timeframe, number> = {
  M1: 60,
  M5: 300,
  M15: 900,
  M30: 1800,
  H1: 3600,
  H4: 14400,
  D1: 86400,
};

function hasCorrectCandleCadence(candles: Candle[], tf: Timeframe): boolean {
  // M1 and D1 may legitimately have only a few bars just after collector restart.
  // Do not reject valid history only because there are fewer than 20 candles.
  if (candles.length < 2) return false;

  const expected = TIMEFRAME_SECONDS[tf];
  const recent = candles.slice(-120);
  const deltas: number[] = [];

  for (let i = 1; i < recent.length; i++) {
    const delta = Number(recent[i].time) - Number(recent[i - 1].time);
    if (Number.isFinite(delta) && delta > 0) deltas.push(delta);
  }

  if (!deltas.length) return false;

  // Weekend/session gaps are allowed. We only inspect deltas close to the normal TF.
  // For D1 allow up to 3 days so Friday -> Monday does not invalidate the feed.
  const maxNormal = tf === "D1" ? expected * 3 : expected * 2;
  const normal = deltas.filter((d) => d <= maxNormal);
  if (!normal.length) return false;

  const exact = normal.filter((d) => d === expected).length;

  // With short history one exact bucket is enough. With longer history require >= 50%.
  if (normal.length <= 4) return exact >= 1;
  return exact >= Math.ceil(normal.length * 0.5);
}

async function fetchBatchAutoCandles(
  symbols: string[],
  tf: Timeframe
): Promise<Array<{ symbol: string; candles: Candle[]; volume: number }>> {
  if (!symbols.length) return [];

  const params = new URLSearchParams({
    symbols: symbols.join(","),
    interval: MARKET_INTERVAL[tf],
    limit: "300",
  });
  const data = await fetchSharedMarketCandles(params);
  if (data?.status !== "ok" || !data?.symbols) {
    throw new Error(data?.message || "Brak danych Candle Engine batch");
  }

  return symbols.flatMap((symbol) => {
    const payload = data.symbols[symbol];
    if (!payload || !Array.isArray(payload.values)) return [];
    const candles: Candle[] = payload.values
      .map((v: any) => ({
        time: Math.floor(new Date(String(v.datetime).replace(" ", "T") + "Z").getTime() / 1000) as UTCTimestamp,
        open: Number(v.open), high: Number(v.high), low: Number(v.low), close: Number(v.close),
        volume: Number(v.volume ?? 0),
      }))
      .filter((c: Candle) => Number.isFinite(c.time) && Number.isFinite(c.open) && Number.isFinite(c.high) && Number.isFinite(c.low) && Number.isFinite(c.close))
      .sort((a: Candle, b: Candle) => Number(a.time) - Number(b.time));
    return [{ symbol, candles, volume: candles.reduce((sum, c) => sum + (c.volume ?? 0), 0) }];
  });
}

async function fetchAutoCandles(
  symbol: string,
  tf: Timeframe,
  _source: DataSource,
  limit = 300
): Promise<{ candles: Candle[]; volume: number }> {
  // Single source of truth for all 31 Market Watch instruments:
  // Live Rates -> Master Collector -> /api/market/candles.
  // No Twelve Data and no provider fallback.
  const liveRates = await fetchFxTradeCandles(symbol, tf, limit);

  if (!liveRates.candles.length) {
    throw new Error(`${symbol} ${tf}: Live Rates returned no candles`);
  }

  if (!hasCorrectCandleCadence(liveRates.candles, tf)) {
    console.warn(
      `[LIVE RATES CADENCE] ${symbol} ${tf}: sparse/irregular history accepted; fallback disabled`
    );
  }

  return liveRates;
}

// ======================================================
// POC MINI SCANNER
// ======================================================

const POC_TIMEFRAMES = ["M1", "M5", "M15", "M30", "H1", "H4", "D"] as const;
type PocTimeframe = (typeof POC_TIMEFRAMES)[number];
type PocRelation = "ABOVE" | "BELOW" | "NEAR";

type PocCell = {
  tf: PocTimeframe;
  poc: number;
  last: number;
  relation: PocRelation;
  trend: Signal;
};

type PocScannerState = {
  symbol: string;
  cells: PocCell[];
  loading: boolean;
  error: string | null;
};

const POC_INTERVAL: Record<PocTimeframe, string> = {
  M1: "1min",
  M5: "5min",
  M15: "15min",
  M30: "30min",
  H1: "1h",
  H4: "4h",
  D: "1day",
};

const POC_COINBASE_GRANULARITY: Record<PocTimeframe, number> = {
  M1: 60,
  M5: 300,
  M15: 900,
  M30: 1800,
  H1: 3600,
  H4: 14400,
  D: 86400,
};

function calcVolumePoc(candles: Candle[], bins = 28): number | null {
  if (!candles.length) return null;

  const slice = candles.slice(-180);
  const low = Math.min(...slice.map((c) => c.low));
  const high = Math.max(...slice.map((c) => c.high));

  if (!Number.isFinite(low) || !Number.isFinite(high) || high <= low) {
    return lastClosedCandle(slice)?.close ?? null;
  }

  const step = (high - low) / bins;
  const profile = new Array<number>(bins).fill(0);

  for (const candle of slice) {
    const typical = (candle.high + candle.low + candle.close) / 3;
    const rawIndex = Math.floor((typical - low) / step);
    const index = Math.max(0, Math.min(bins - 1, rawIndex));

    // Forex z Twelve Data czasem nie ma realnego wolumenu.
    // Wtedy każda świeca dostaje wagę 1, żeby POC nadal działał.
    const weight =
      Number.isFinite(candle.volume) && (candle.volume ?? 0) > 0
        ? Number(candle.volume)
        : 1;

    profile[index] += weight;
  }

  let bestIndex = 0;
  for (let i = 1; i < profile.length; i++) {
    if (profile[i] > profile[bestIndex]) bestIndex = i;
  }

  return low + step * (bestIndex + 0.5);
}

function getPocRelation(candles: Candle[], poc: number): PocRelation {
  const last = lastClosedCandle(candles);
  if (!last) return "NEAR";

  const atr = calcATR14(candles);
  const tolerance = Math.max(
    Math.abs(last.close) * 0.00035,
    Number.isFinite(atr) ? atr * 0.08 : 0
  );

  if (Math.abs(last.close - poc) <= tolerance) return "NEAR";
  return last.close > poc ? "ABOVE" : "BELOW";
}

function getPocTrend(candles: Candle[]): Signal {
  const fast = getEmaWmaSignal(candles);
  if (fast !== "NONE") return fast;
  return getTrendSignal(candles).signal;
}

async function fetchPocCandles(
  symbol: string,
  tf: PocTimeframe
): Promise<Candle[]> {
  // POC Mini uses the same Live Rates / Master Collector candle engine
  // as the main scanner. No Twelve Data fallback.
  const interval = POC_INTERVAL[tf];
  const params = new URLSearchParams({
    symbol,
    interval,
    limit: "300",
  });

  const data = await fetchSharedMarketCandles(params);

  if (data?.status === "error" || !Array.isArray(data?.values)) {
    throw new Error(
      data?.message ||
        data?.error ||
        `POC: brak danych Live Rates / Master Collector dla ${symbol} ${tf}`
    );
  }

  return data.values
    .map((v: any) => ({
      time: Math.floor(
        new Date(String(v.datetime).replace(" ", "T") + "Z").getTime() / 1000
      ) as UTCTimestamp,
      open: Number(v.open),
      high: Number(v.high),
      low: Number(v.low),
      close: Number(v.close),
      volume: Number(v.volume ?? 0),
    }))
    .filter(
      (c: Candle) =>
        Number.isFinite(c.time) &&
        Number.isFinite(c.open) &&
        Number.isFinite(c.high) &&
        Number.isFinite(c.low) &&
        Number.isFinite(c.close) &&
        c.open > 0 &&
        c.high > 0 &&
        c.low > 0 &&
        c.close > 0
    )
    .sort((a: Candle, b: Candle) => Number(a.time) - Number(b.time));
}

function getPocSummary(cells: PocCell[]) {
  let buy = 0;
  let sell = 0;

  for (const cell of cells) {
    if (cell.relation === "ABOVE") buy += 1;
    if (cell.relation === "BELOW") sell += 1;

    if (cell.trend === "UP") buy += 1;
    if (cell.trend === "DOWN") sell += 1;

    if (cell.relation === "ABOVE" && cell.trend === "UP") buy += 1;
    if (cell.relation === "BELOW" && cell.trend === "DOWN") sell += 1;
  }

  const totalPossible = Math.max(1, cells.length * 3);
  const net = buy - sell;
  const strength = Math.max(
    0,
    Math.min(6, Math.round((Math.abs(net) / totalPossible) * 8))
  );

  const label =
    net >= 8
      ? "STRONG BUY"
      : net >= 4
        ? "BUY"
        : net <= -8
          ? "STRONG SELL"
          : net <= -4
            ? "SELL"
            : "WAIT";

  return { label, strength, net };
}

const LIQ_THRESHOLD_HIGH = 70;

type AutoScanResult = {
  fresh: boolean;
  confirmationCount: 0 | 1 | 2 | 3 | 4;
  confirmationSide: Side | null;
  levels?: Levels;
  signalCandleTime?: UTCTimestamp;
  autoReadyProof?: AutoReadyProof;
};

const AUTO_SCAN_PROOF_TTL_MS = 10 * 60_000;

function evaluateAutoScanner(symbol: string, tf: Timeframe, candles: Candle[], liquidity: number): AutoScanResult {
  const scan = evaluateAuto4(candles, tf, liquidity);
  const result: AutoScanResult = { fresh: scan.fresh, confirmationCount: scan.count, confirmationSide: scan.side };
  if (!scan.ready || !scan.side || scan.signalTime === undefined) return result;
  const candleTime = scan.signalTime as UTCTimestamp;
  // Browser confirms direction only. ENTRY/SL/TP are exclusively supplied
  // by the worker's accepted-price ACTIVE record, never a theoretical setup.
  return { ...result, signalCandleTime: candleTime,
    autoReadyProof: { source: "AUTO_4_OF_4", symbol, tf, side: scan.side, count: 4, candleTime } };
}

function hasStrictAutoReady(
  row: Pick<Row, "symbol" | "tf" | "liquidity" | "confirmationCount" | "confirmationSide" | "levels" | "signalCandleTime" | "autoReadyProof">,
  tf: Timeframe
) {
  const proof = row.autoReadyProof;
  const step = TIMEFRAME_SECONDS[tf];
  const closedTime = Number(proof?.candleTime);
  const closedAge = Date.now() / 1000 - (closedTime + step);
  return !!proof && Number.isFinite(closedAge) && closedAge >= 0 && closedAge < Math.min(60, step) && proof.source === "AUTO_4_OF_4" && proof.count === 4 &&
    proof.symbol === row.symbol && proof.tf === tf && row.tf === tf &&
    row.confirmationCount === 4 && row.confirmationSide === proof.side &&
    Number.isFinite(Number(proof.candleTime)) && Number(proof.candleTime) === Number(row.signalCandleTime) &&
    row.liquidity >= LIQ_THRESHOLD_HIGH;
}


function PocMiniScanner({
  state,
  confirmationCount,
  confirmationSide,
  liquidity,
  compact = false,
}: {
  state: PocScannerState;
  confirmationCount: 0 | 1 | 2 | 3 | 4;
  confirmationSide: Side | null;
  liquidity: number;
  compact?: boolean;
}) {
  const summary = getPocSummary(state.cells);
  const bullish = summary.net > 0;
  const bearish = summary.net < 0;
  const activityReady = liquidity >= LIQ_THRESHOLD_HIGH;
  const waitLiquidity =
    confirmationCount === 4 &&
    !!confirmationSide &&
    !activityReady;

  const premiumStrongBuy =
    activityReady &&
    confirmationCount === 4 &&
    confirmationSide === "BUY" &&
    summary.label === "STRONG BUY";

  const premiumStrongSell =
    activityReady &&
    confirmationCount === 4 &&
    confirmationSide === "SELL" &&
    summary.label === "STRONG SELL";

  const resultLabel = state.loading
    ? "LOADING"
    : waitLiquidity
      ? `WAIT LIQUIDITY ${Math.round(liquidity)}%`
      : premiumStrongBuy
        ? "PREMIUM STRONG BUY"
        : premiumStrongSell
          ? "PREMIUM STRONG SELL"
          : summary.label;

  if (compact) {
    return (
      <div className="flex h-10 min-w-[560px] items-center gap-2 rounded-xl border border-sky-300/20 bg-[#0b315c]/70 px-2 shadow-[inset_0_1px_0_rgba(255,255,255,.04)]">
        <div className="flex shrink-0 items-center gap-1.5 border-r border-sky-200/10 pr-2">
          <ChartNoAxesCombined className="h-3.5 w-3.5 text-fuchsia-300" />
          <span className="text-[10px] font-black tracking-wide text-white">POC MINI</span>
          <span className={cn(
            "rounded-md border px-1.5 py-0.5 text-[8px] font-black",
            resultLabel.includes("BUY")
              ? "border-emerald-300/25 bg-emerald-400/10 text-emerald-300"
              : resultLabel.includes("SELL")
                ? "border-red-300/25 bg-red-500/10 text-red-300"
                : "border-amber-300/20 bg-amber-500/10 text-amber-200"
          )}>
            {resultLabel}
          </span>
        </div>

        <div className="grid min-w-0 flex-1 grid-cols-7 gap-1">
          {POC_TIMEFRAMES.map((pocTf) => {
            const cell = state.cells.find((item) => item.tf === pocTf);
            const isBuy = cell?.relation === "ABOVE" && cell?.trend === "UP";
            const isSell = cell?.relation === "BELOW" && cell?.trend === "DOWN";
            return (
              <div
                key={pocTf}
                title={!cell ? `${pocTf}: brak danych` : `${pocTf}: ${cell.relation} / ${cell.trend}`}
                className={cn(
                  "flex h-7 min-w-0 items-center justify-center gap-1 rounded-md border px-1",
                  isBuy
                    ? "border-emerald-300/20 bg-emerald-400/10"
                    : isSell
                      ? "border-red-300/20 bg-red-400/10"
                      : "border-sky-300/10 bg-[#10385f]/75"
                )}
              >
                <span className="text-[8px] font-black text-sky-100/55">{pocTf}</span>
                <span className={cn(
                  "text-[9px] font-black",
                  isBuy ? "text-emerald-300" : isSell ? "text-red-300" : "text-sky-100/35"
                )}>
                  {isBuy ? "▲" : isSell ? "▼" : "—"}
                </span>
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  return (
    <div className="w-full min-w-0 self-start overflow-hidden rounded-[18px] sm:rounded-[22px] border border-sky-300/35 bg-[linear-gradient(180deg,#174f86_0%,#123f6d_48%,#0d335a_100%)] shadow-[0_14px_35px_rgba(0,0,0,.22),0_0_28px_rgba(14,165,233,.08),inset_0_1px_0_rgba(255,255,255,.08)]">
      {/* HEADER */}
      <div className="flex items-center justify-between gap-2 border-b border-sky-200/10 bg-[#123d68]/70 px-2.5 py-2 sm:px-3 sm:py-2.5 xl:px-4 xl:py-3">
        <div className="flex min-w-0 items-center gap-3">
          <div className="grid h-8 w-8 shrink-0 place-items-center rounded-xl border border-fuchsia-300/20 bg-fuchsia-400/10 shadow-[0_0_16px_rgba(217,70,239,.10)]">
            <ChartNoAxesCombined className="h-4 w-4 text-fuchsia-300" />
          </div>

          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="text-[13px] font-black tracking-wide text-white">
                POC MINI
              </span>
              <span className="truncate rounded-md bg-white/5 px-2 py-0.5 text-[9px] font-bold text-sky-100/45">
                {state.symbol}
              </span>
            </div>
            <div className="mt-0.5 text-[8px] font-medium uppercase tracking-[0.18em] text-sky-100/30">
              Multi timeframe signal
            </div>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-3">
          <span
            className={cn(
              "rounded-lg border px-3 py-1 text-[10px] font-black shadow-[inset_0_1px_0_rgba(255,255,255,.08)]",
              resultLabel.includes("BUY")
                ? "border-emerald-300/25 bg-emerald-400/12 text-emerald-300"
                : resultLabel.includes("SELL")
                  ? "border-red-300/25 bg-red-500/12 text-red-300"
                  : "border-amber-300/25 bg-amber-500/12 text-amber-200"
            )}
          >
            {resultLabel}
          </span>

          <div className="flex items-end gap-1" title="Siła całego sygnału">
            {Array.from({ length: 6 }).map((_, index) => {
              const heights = ["h-2", "h-2.5", "h-3", "h-3.5", "h-4", "h-4.5"];
              return (
                <span
                  key={index}
                  className={cn(
                    "w-3.5 rounded-[3px] border transition-all",
                    heights[index] ?? "h-3",
                    index < summary.strength
                      ? bullish
                        ? "border-emerald-200/40 bg-emerald-400 shadow-[0_0_7px_rgba(52,211,153,.20)]"
                        : bearish
                          ? "border-red-200/40 bg-red-400 shadow-[0_0_7px_rgba(248,113,113,.18)]"
                          : "border-amber-200/35 bg-amber-400"
                      : "border-sky-100/10 bg-sky-100/10"
                  )}
                />
              );
            })}
          </div>
        </div>
      </div>

      {/* TIMEFRAMES */}
      <div className="flex gap-1.5 overflow-x-auto px-2 py-1.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden sm:grid sm:grid-cols-7 sm:gap-1.5 sm:overflow-visible sm:px-2.5 sm:py-2 xl:gap-2 xl:px-3.5 xl:py-3">
        {POC_TIMEFRAMES.map((pocTf) => {
          const cell = state.cells.find((item) => item.tf === pocTf);

          const isBuy =
            cell?.relation === "ABOVE" && cell?.trend === "UP";
          const isSell =
            cell?.relation === "BELOW" && cell?.trend === "DOWN";

          const relationText =
            !cell
              ? "—"
              : cell.relation === "ABOVE"
                ? "Above"
                : cell.relation === "BELOW"
                  ? "Below"
                  : "Near";

          const trendText =
            !cell
              ? "—"
              : cell.trend === "UP"
                ? "↑ Up"
                : cell.trend === "DOWN"
                  ? "↓ Down"
                  : "Flat";

          const activeSegments = isBuy
            ? 4
            : isSell
              ? 3
              : cell
                ? 1
                : 0;

          return (
            <div
              key={pocTf}
              className={cn(
                "group min-w-[82px] shrink-0 rounded-[10px] border px-1.5 py-1.5 text-center transition sm:min-w-0 sm:rounded-[12px] sm:px-1.5 sm:py-1.5 xl:rounded-[14px] xl:px-2 xl:py-2.5",
                isBuy
                  ? "border-emerald-300/15 bg-[linear-gradient(180deg,#104b69_0%,#0d3f61_100%)]"
                  : isSell
                    ? "border-red-300/12 bg-[linear-gradient(180deg,#173d61_0%,#123654_100%)]"
                    : "border-sky-300/10 bg-[#10385f]/85"
              )}
            >
              <div className="text-[9px] font-black uppercase tracking-[0.12em] text-sky-100/35">
                {pocTf}
              </div>

              <div
                className={cn(
                  "mt-1.5 text-[10px] font-black",
                  !cell
                    ? "text-sky-100/25"
                    : cell.relation === "ABOVE"
                      ? "text-emerald-300"
                      : cell.relation === "BELOW"
                        ? "text-red-300"
                        : "text-amber-200"
                )}
              >
                {relationText}
              </div>

              <div
                className={cn(
                  "mt-0.5 text-[9px] font-black",
                  !cell
                    ? "text-sky-100/25"
                    : cell.trend === "UP"
                      ? "text-emerald-300"
                      : cell.trend === "DOWN"
                        ? "text-red-300"
                        : "text-sky-100/35"
                )}
              >
                {trendText}
              </div>

              <div className="mt-1.5 flex justify-center gap-[2px]">
                {Array.from({ length: 5 }).map((_, segmentIndex) => (
                  <span
                    key={segmentIndex}
                    className={cn(
                      "h-2 w-2.5 rounded-[2px] border",
                      segmentIndex < activeSegments && isBuy
                        ? "border-emerald-200/40 bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,.18)]"
                        : segmentIndex < activeSegments && isSell
                          ? "border-red-200/40 bg-red-400 shadow-[0_0_6px_rgba(248,113,113,.15)]"
                          : segmentIndex < activeSegments
                            ? "border-amber-200/30 bg-amber-400"
                            : "border-sky-100/15 bg-[#214e78]/80"
                    )}
                  />
                ))}
              </div>
            </div>
          );
        })}
      </div>

      {/* FOOTER */}
      <div className="flex min-h-[27px] items-center justify-between border-t border-sky-200/10 bg-[#0b3156]/65 px-4 py-1.5">
        <div className="text-[8px] font-semibold text-sky-100/35">
          {state.error ? (
            <span className="text-rose-300">{state.error}</span>
          ) : state.cells.length < POC_TIMEFRAMES.length ? (
            <span className="text-rose-300/70">
              {`${POC_TIMEFRAMES.length - state.cells.length} TF bez danych`}
            </span>
          ) : (
            <span>Wszystkie interwały aktywne</span>
          )}
        </div>

        <div className="text-[8px] font-bold uppercase tracking-[0.12em] text-sky-100/25">
          POC + Trend
        </div>
      </div>
    </div>
  );
}

function LiquidityBar({ value }: { value: number }) {
  const v = clamp0_100(value);
  const color = v >= 80
    ? "bg-[linear-gradient(90deg,#2dd4bf,#22d3ee)]"
    : v >= 50
      ? "bg-[linear-gradient(90deg,#38bdf8,#0ea5e9)]"
      : "bg-[linear-gradient(90deg,#f59e0b,#f97316)]";

  return (
    <div className="flex items-center gap-3">
      <div className="h-2 w-36 overflow-hidden rounded-full bg-[#03172e]/70 ring-1 ring-sky-300/10">
        <div className={cn("h-full", color)} style={{ width: `${v}%` }} />
      </div>
      <span className="w-10 text-sm font-semibold text-sky-50/85">{v}%</span>
    </div>
  );
}

function SignalDot({ s }: { s: Signal }) {
  const cls =
    s === "UP"
      ? "bg-emerald-400 shadow-[0_0_14px_rgba(52,211,153,0.4)]"
      : s === "DOWN"
        ? "bg-red-400 shadow-[0_0_14px_rgba(248,113,113,0.4)]"
        : "bg-zinc-500/60";

  return <span className={cn("inline-block h-3 w-3 rounded-full", cls)} />;
}

function ConfirmationBadge({ count, side }: { count: 0 | 1 | 2 | 3 | 4; side: Side | null }) {
  const cls =
    count === 4
      ? side === "BUY"
        ? "border-emerald-400/30 bg-emerald-500/15 text-emerald-200"
        : "border-red-400/30 bg-red-500/15 text-red-200"
      : count === 3
        ? "border-amber-400/30 bg-amber-500/15 text-amber-200"
        : count === 2
          ? "border-cyan-400/30 bg-cyan-500/15 text-cyan-200"
          : count === 1
            ? "border-sky-400/30 bg-sky-500/15 text-sky-200"
            : "border-sky-300/15 bg-[#0b315c]/70 text-sky-100/55";

  const label = side && count > 0 ? `${count}/4 ${side}` : `${count}/4`;

  return <span className={cn("rounded-full border px-2 py-1 text-[11px] font-extrabold", cls)}>{label}</span>;
}

function GearIcon({ className }: { className?: string }) {
  return <Settings className={className ?? "h-[18px] w-[18px]"} strokeWidth={2.35} aria-hidden="true" />;
}

const FX_GLOW_ON = "!border-cyan-300/85 !bg-[linear-gradient(135deg,#075d9d,#1045a3)] !text-white shadow-[0_0_9px_rgba(0,200,255,.65),0_0_22px_rgba(0,145,255,.45),inset_0_1px_0_rgba(255,255,255,.3)]";
const FX_GLOW_OFF = "!border-sky-300/20 !bg-[#071e3c]/85 !text-sky-100/75 hover:!border-cyan-400/55 hover:!text-white";
const FX_GEAR_BASE = "inline-flex h-8 w-8 min-h-8 min-w-8 shrink-0 self-center items-center justify-center align-middle rounded-xl border p-0 leading-none transition-all duration-200 [&>svg]:block [&>svg]:shrink-0";
const FX_GEAR_ON = "!border-cyan-300/90 !bg-[#075b98] !text-cyan-100 shadow-[0_0_10px_rgba(0,210,255,.75),0_0_24px_rgba(0,150,255,.45)]";
const FX_GEAR_OFF = "!border-sky-300/25 !bg-[#082447] !text-sky-200/80 hover:!border-cyan-400/60 hover:!text-cyan-100 hover:shadow-[0_0_12px_rgba(0,170,255,.25)]";

type MarketCategory = "ALL" | "FOREX" | "INDICES" | "CRYPTO" | "METALS" | "FAV";

const MARKET_CATEGORY_LABELS: Array<{ key: Exclude<MarketCategory, "FAV">; label: string }> = [
  { key: "ALL", label: "ALL" },
  { key: "FOREX", label: "FOREX" },
  { key: "INDICES", label: "INDICES" },
  { key: "CRYPTO", label: "CRYPTO" },
  { key: "METALS", label: "METALS" },
];

const METAL_SYMBOLS = new Set([
  "XAUUSD", "XAGUSD", "XAUEUR", "XAGEUR", "XPTUSD", "XPDUSD", "WTIUSD", "BRENTUSD",
]);
const INDEX_SYMBOLS = new Set([
  "US30", "US100", "US500", "GER40", "UK100", "JP225", "FRA40", "EU50", "ES35", "IT40",
  "CH20", "AUS200", "HK50", "CN50", "SG30", "NED25", "NOR25", "SE30", "PL20", "VIX",
]);
const CRYPTO_MARKET_SYMBOLS = new Set([
  "BTCUSD", "ETHUSD", "BNBUSD", "SOLUSD", "XRPUSD", "ADAUSD", "DOGEUSD", "AVAXUSD", "DOTUSD", "LINKUSD",
  "LTCUSD", "BCHUSD", "TRXUSD", "XLMUSD", "ATOMUSD", "UNIUSD", "ETCUSD", "FILUSD", "APTUSD", "NEARUSD",
  "ICPUSD", "HBARUSD", "VETUSD", "ALGOUSD", "AAVEUSD", "MKRUSD", "INJUSD", "OPUSD", "ARBUSD", "SUIUSD",
  "SEIUSD", "TIAUSD", "RUNEUSD", "FTMUSD", "GRTUSD", "SANDUSD", "MANAUSD", "AXSUSD", "EGLDUSD", "THETAUSD",
  "KASUSD", "PEPEUSD", "SHIBUSD", "BONKUSD", "WIFUSD", "FLOKIUSD", "JUPUSD", "PYTHUSD", "TONUSD", "RENDERUSD",
  "IMXUSD", "LDOUSD", "STXUSD", "QNTUSD", "FLOWUSD", "KAVAUSD", "CRVUSD", "SNXUSD", "COMPUSD", "ZECUSD",
]);

function getMarketCategory(symbol: string): Exclude<MarketCategory, "ALL" | "FAV"> {
  const s = symbol.toUpperCase();
  if (METAL_SYMBOLS.has(s)) return "METALS";
  if (INDEX_SYMBOLS.has(s)) return "INDICES";
  if (CRYPTO_MARKET_SYMBOLS.has(s)) return "CRYPTO";
  return "FOREX";
}

type EmaSlot = {
  id: number;
  period: number;
  enabled: boolean;
  color: string;
  width: 1 | 2 | 3 | 4;
};

type EmaState = EmaSlot[];

const DEFAULT_EMA: EmaState = [
  { id: 1, period: 20, enabled: false, color: "#ef4444", width: 2 },
  { id: 2, period: 50, enabled: false, color: "#f97316", width: 2 },
  { id: 3, period: 100, enabled: false, color: "#22d3ee", width: 2 },
  { id: 4, period: 200, enabled: false, color: "#3b82f6", width: 2 },
];

function clampEmaPeriod(value: number) {
  if (!Number.isFinite(value)) return 1;
  return Math.max(1, Math.min(500, Math.round(value)));
}

type BbState = {
  enabled: boolean;
  length: number;
  maType: "SMA" | "EMA";
  source: "close";
  stdDev: number;
  offset: number;

  colors: {
    upper: string;
    basis: string;
    lower: string;
  };

  widths?: {
    upper?: 1 | 2 | 3 | 4;
    basis?: 1 | 2 | 3 | 4;
    lower?: 1 | 2 | 3 | 4;
  };

  background: {
    enabled: boolean;
    color: string;
    opacity: number;
  };
};

const DEFAULT_BB: BbState = {
  enabled: false,
  length: 20,
  maType: "SMA",
  source: "close",
  stdDev: 2,
  offset: 0,
  colors: {
    upper: "#84cc16",
    basis: "#f97316",
    lower: "#facc15",
  },
  widths: {
    upper: 2,
    basis: 2,
    lower: 2,
  },
  background: {
    enabled: true,
    color: "#2563eb",
    opacity: 0.12,
  },
};

function formatSyncUTC(ts: number) {
  try {
    return new Date(ts).toISOString().slice(11, 19) + " UTC";
  } catch {
    return "—";
  }
}

function tradeKey(symbol: string, tf: Timeframe) {
  return `${symbol}|${tf}`;
}

const ACTIVE_TRADES_KEY = "fx_active_trades_v1";
const CLOSED_TRADES_KEY = "fx_closed_trades_v1";
const WEEKLY_TELEGRAM_LAST_SENT_KEY = "fx_weekly_telegram_last_sent_v1";
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

type WeeklyTelegramRow = {
  instrument: string;
  wins: number;
  losses: number;
  value: number;
  unit: "pips" | "pts";
};

function resultDistanceForTrade(t: ClosedTrade) {
  const entry = Number(t.entry);
  if (!Number.isFinite(entry)) return null;

  if (t.exitPrice != null && Number.isFinite(t.exitPrice)) {
    return (t.direction === "BUY" ? 1 : -1) * (t.exitPrice - entry);
  }
  if (t.status === "SL") {
    const sl = Number(t.sl);
    return Number.isFinite(sl) ? -Math.abs(sl - entry) : null;
  }

  if (t.status === "TP2" || t.status === "TP3") {
    const target = Number(t.status === "TP2" ? t.tp2 : t.tp3);
    return Number.isFinite(target) ? Math.abs(target - entry) : null;
  }

  // No partial take-profit is recorded: a return to ENTRY is zero.
  return t.status === "TP1_BE" ? 0 : null;
}

function tradeResultUnits(t: ClosedTrade): { value: number; unit: "pips" | "pts" } | null {
  const distance = resultDistanceForTrade(t);
  if (distance == null) return null;

  const symbol = t.instrument.toUpperCase();

  // Forex: klasyczny pip. Metale: 0.01 jako pip. Crypto: ruch ceny w punktach.
  if (symbol === "XAUUSD" || symbol === "XAGUSD") {
    return { value: distance / 0.01, unit: "pips" };
  }

  if (!/^(BTC|ETH|SOL|XRP|LTC|BCH|ADA|DOGE|DOT|AVAX|LINK)/.test(symbol) && /^[A-Z]{6}$/.test(symbol)) {
    const pip = symbol.endsWith("JPY") ? 0.01 : 0.0001;
    return { value: distance / pip, unit: "pips" };
  }

  return { value: distance, unit: "pts" };
}

function buildWeeklyTelegramStats(trades: ClosedTrade[]) {
  const wins = trades.filter(t => (resultDistanceForTrade(t) ?? 0) > 0).length;
  const losses = trades.filter(t => (resultDistanceForTrade(t) ?? 0) < 0).length;
  const rowsMap = new Map<string, WeeklyTelegramRow>();

  let totalPips = 0;
  let totalPoints = 0;

  for (const t of trades) {
    const r = tradeResultUnits(t);
    const key = t.instrument.toUpperCase();
    const unit = r?.unit ?? (key.endsWith("USDT") ? "pts" : "pips");
    const row = rowsMap.get(key) ?? {
      instrument: key,
      wins: 0,
      losses: 0,
      value: 0,
      unit,
    };

    if (r && r.value < 0) row.losses += 1;
    else if (r && r.value > 0) row.wins += 1;

    if (r) {
      row.value += r.value;
      if (r.unit === "pips") totalPips += r.value;
      else totalPoints += r.value;
    }

    rowsMap.set(key, row);
  }

  const total = trades.length;
  return {
    total,
    wins,
    losses,
    winRate: total > 0 ? (wins / total) * 100 : 0,
    totalPips,
    totalPoints,
    rows: Array.from(rowsMap.values()).sort((a, b) => a.instrument.localeCompare(b.instrument)),
  };
}

function saveClosedTradesToStorage(trades: ClosedTrade[]) {
  try {
    localStorage.setItem(CLOSED_TRADES_KEY, JSON.stringify(trades)); 
  } catch {}
}

function loadClosedTradesFromStorage(): ClosedTrade[] {
  try {
    const raw = localStorage.getItem(CLOSED_TRADES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}
const SUPER_ATR_PERIOD = 10;
const SUPER_FACTOR = 3;



type TargetSettings = {
  atrPeriod: number;
  slMultiplier: number;
  tp1Multiplier: number;
  tp2Multiplier: number;
  tp3Multiplier: number;
};

const DEFAULT_TARGET_SETTINGS: TargetSettings = {
  atrPeriod: 14,
  slMultiplier: 1.0,
  tp1Multiplier: 1.0,
  tp2Multiplier: 1.5,
  tp3Multiplier: 2.0,
};
function getScannerSupertrendSignal(
  candles: Candle[],
  period = 90,
  factor = 12
): Signal {
  if (candles.length < period + 5) return "NONE";

  const atr = calcATR14(candles);
  if (!atr || !Number.isFinite(atr)) return "NONE";

  const last = lastClosedCandle(candles);
  if (!last) return "NONE";

  const hl2 = (last.high + last.low) / 2;
  const upperBand = hl2 + factor * atr;
  const lowerBand = hl2 - factor * atr;

  if (last.close > lowerBand) return "UP";
  if (last.close < upperBand) return "DOWN";

  return "NONE";
}
export default function MarketScannerPage() {
  const [source, setSource] = React.useState<DataSource>(DEFAULT_SOURCE);
  const [tf, setTf] = React.useState<Timeframe>("M5");
  const [selectedSymbol, setSelectedSymbol] = React.useState<string>("BTCUSDT");
  const [marketWatchCenterRevision, setMarketWatchCenterRevision] = React.useState(0);

  const [pocScanner, setPocScanner] = React.useState<PocScannerState>({
    symbol: "BTCUSDT",
    cells: [],
    loading: true,
    error: null,
  });

  const ZONE_TICKS = 12;
  



  const TELEGRAM_ON = false; // Telegram is sent only by the 24/7 server worker.
  const REFRESH_MS = 300000;

  // Deep history is loaded ONLY for the chart the user currently has open.
  // M1 is capped around 7 days to keep drawing/live interactions responsive;
  // H4/D1 keep 300 bars to allow the EMA 200 formation filter to warm up.
  const CHART_HISTORY_LIMIT: Record<Timeframe, number> = {
    M1: 10_080,
    M5: 8_640,
    M15: 2_880,
    M30: 1_440,
    H1: 720,
    H4: 300,
    D1: 300,
  };
  const [chartHistoryVersion, setChartHistoryVersion] = React.useState(0);

  const [heikinAshi, setHeikinAshi] = React.useState(false);
  const [renko, setRenko] = React.useState(false);
  const [renkoBoxSize, setRenkoBoxSize] = React.useState<number>(0);
  const [renkoPmoFilter, setRenkoPmoFilter] = React.useState(false);
  const [renkoDraftPmoFilter, setRenkoDraftPmoFilter] = React.useState(false);
  React.useEffect(() => {
    try { setRenkoPmoFilter(window.localStorage.getItem("fxtrade:renko:pmo-filter-v1") === "true"); } catch {}
  }, []);
  const [renkoPanelOpen, setRenkoPanelOpen] = React.useState(false);
  const [renkoDraftMode, setRenkoDraftMode] =
    React.useState<"AUTO" | "MANUAL">("AUTO");
  const [renkoDraftBoxSize, setRenkoDraftBoxSize] = React.useState<number>(0);
  const [renkoSource, setRenkoSource] = React.useState<RenkoSource>("CURRENT");
  const [renkoDraftSource, setRenkoDraftSource] = React.useState<RenkoSource>("M1");
  const [renkoHistory, setRenkoHistory] = React.useState<{key: string; candles: Candle[]}>({key: "", candles: []});
  const [renkoLoading, setRenkoLoading] = React.useState(false);
  const [supertrendEnabled, setSupertrendEnabled] = React.useState(false);
  const [patternsEnabled, setPatternsEnabled] = React.useState(false);
  const [ribbonEnabled, setRibbonEnabled] = React.useState(false);
  const [ribbonPanelOpen, setRibbonPanelOpen] = React.useState(false);
  const [ribbonSettings, setRibbonSettings] = React.useState<RibbonSettings>(() => normalizeRibbonSettings(DEFAULT_RIBBON));
  const [ribbonLoaded, setRibbonLoaded] = React.useState(false);
  const [ribbonMtfSnapshot, setRibbonMtfSnapshot] = React.useState<{symbol:string; bars:Partial<Record<RibbonTf, RibbonBar[]>>}>({symbol:"",bars:{}});
  React.useEffect(() => {
    try {
      const saved = window.localStorage.getItem("fxtrade:ribbon:settings-v1");
      if (saved) setRibbonSettings(normalizeRibbonSettings(JSON.parse(saved)));
    } catch {}
    setRibbonLoaded(true);
  }, []);
  React.useEffect(() => {
    if (!ribbonLoaded) return;
    try { window.localStorage.setItem("fxtrade:ribbon:settings-v1", JSON.stringify(ribbonSettings)); } catch {}
  }, [ribbonSettings, ribbonLoaded]);
  // Experimental only. Always start with the previous, separately verified V2.
  const [formationMode, setFormationMode] = React.useState<"V2" | "V3" | "V5">("V2");
  const [formationV5Settings, setFormationV5Settings] = React.useState<FormationV5Settings>({ ...DEFAULT_FORMATION_V5 });
  const [formationSettingsOpen, setFormationSettingsOpen] = React.useState(false);
  const [formationV5Draft, setFormationV5Draft] = React.useState<FormationV5Settings>({ ...DEFAULT_FORMATION_V5 });
  const [formationV5SaveError, setFormationV5SaveError] = React.useState("");
  // Restore only the eight known boolean options. Missing/corrupt values keep their defaults.
  // Never write on mount or on checkbox changes: only explicit Save commits the draft.
  React.useEffect(() => {
    try {
      const raw = window.localStorage.getItem("fxtrade:formations-v5:settings-v1");
      if (!raw) return;
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
      const saved = parsed as Partial<Record<keyof FormationV5Settings, unknown>>;
      const next: FormationV5Settings = { ...DEFAULT_FORMATION_V5 };
      for (const key of Object.keys(DEFAULT_FORMATION_V5) as (keyof FormationV5Settings)[]) {
        const value = saved[key];
        if (typeof value === "boolean") next[key] = value;
      }
      setFormationV5Settings(next);
      setFormationV5Draft({ ...next });
    } catch { /* retain safe defaults */ }
  }, []);
  const toggleFormationV5Settings = () => {
    if (formationSettingsOpen) {
      setFormationSettingsOpen(false);
      return;
    }
    setFormationV5Draft({ ...formationV5Settings });
    setFormationV5SaveError("");
    setFormationSettingsOpen(true);
  };
  const saveFormationV5Settings = () => {
    const next = { ...formationV5Draft };
    try {
      window.localStorage.setItem("fxtrade:formations-v5:settings-v1", JSON.stringify(next));
    } catch {
      setFormationV5SaveError("Nie udało się zapisać ustawień w przeglądarce. Zmiany nie zostały zastosowane.");
      return;
    }
    setFormationV5Settings(next);
    setFormationV5SaveError("");
    setFormationSettingsOpen(false);
  };
  const formationV3Available = tf === "M1" || tf === "M5";
  const formationV2Active = formationMode === "V2" || (formationMode === "V3" && !formationV3Available);
  const [formationV2Settings, setFormationV2Settings] = React.useState<V2Settings>({...DEFAULT_FORMATION_V2});
  const [formationV2Draft, setFormationV2Draft] = React.useState<V2Settings>({...DEFAULT_FORMATION_V2});
  const [formationV2Error, setFormationV2Error] = React.useState("");
  React.useEffect(() => {
    try {
      const saved = window.localStorage.getItem("fxtrade:formation-v2:settings-v2");
      if (saved !== null) setFormationV2Settings(normalizeV2Settings(JSON.parse(saved)));
      else setFormationV2Settings({...DEFAULT_FORMATION_V2, pmo:window.localStorage.getItem("fxtrade:formation-v2:pmo-v1") === "1"});
    } catch { /* Defaults if persisted data is unavailable. */ }
  }, []);
  React.useEffect(() => {
    if (formationSettingsOpen && formationV2Active) {
      setFormationV2Draft({...formationV2Settings});
      setFormationV2Error("");
    }
  }, [formationSettingsOpen, formationV2Active, formationV2Settings]);
  const [oscillatorMenuOpen, setOscillatorMenuOpen] = React.useState(false);
  const [oscillatorMenuPosition, setOscillatorMenuPosition] = React.useState({ top: 90, left: 24 });
  const [oscillatorTab, setOscillatorTab] = React.useState<"all" | "active" | "favorites">("all");
  const [activeOscillators, setActiveOscillators] = React.useState<OscillatorName[]>([]);
  const [oscillatorCrosshairTime, setOscillatorCrosshairTime] = React.useState<number|null>(null);
  const [oscillatorExternalTime, setOscillatorExternalTime] = React.useState<number|null>(null);
  const [oscillatorSnapshot, setOscillatorSnapshot] = React.useState<OscillatorChartSnapshot | null>(null);
  // Wheel is reserved for chart zoom on this scanner page.
  // Cancel the browser default without stopping chart wheel handlers.
  React.useEffect(() => {
    const preventPageWheel = (event: WheelEvent) => {
      // Keep page scrolling locked, but allow the settings panel to scroll
      // when its contents do not fit the screen.
      if (event.target instanceof Element && event.target.closest("[data-fx-settings-scroll], [data-renko-settings-scroll]")) return;
      if (!event.ctrlKey && event.cancelable) event.preventDefault();
    };
    window.addEventListener("wheel", preventPageWheel, { capture: true, passive: false });
    return () => window.removeEventListener("wheel", preventPageWheel, true);
  }, []);

  React.useEffect(() => {
    setOscillatorExternalTime(null);
    setOscillatorCrosshairTime(null);
  }, [selectedSymbol, tf, renko, heikinAshi, renkoBoxSize, renkoSource]);
  const onMainOscillatorCrosshair = React.useCallback((time: number | null) => {
    setOscillatorExternalTime(null);
    setOscillatorCrosshairTime(time);
  }, []);
  const [favoriteOscillators, setFavoriteOscillators] = React.useState<OscillatorName[]>(["RSI", "MACD", "Stochastic"]);
  React.useEffect(() => {
    try {
      const a = JSON.parse(localStorage.getItem("fxtrade:oscillators:active") || "[]");
      const f = JSON.parse(localStorage.getItem("fxtrade:oscillators:favorites") || "null");
      if (Array.isArray(a)) setActiveOscillators(OSCILLATORS.filter(n => a.includes(n)));
      if (Array.isArray(f)) setFavoriteOscillators(OSCILLATORS.filter(n => f.includes(n)));
    } catch { /* retain defaults */ }
  }, []);
  React.useEffect(() => { try { localStorage.setItem("fxtrade:oscillators:active", JSON.stringify(activeOscillators)); } catch {} }, [activeOscillators]);
  React.useEffect(() => { try { localStorage.setItem("fxtrade:oscillators:favorites", JSON.stringify(favoriteOscillators)); } catch {} }, [favoriteOscillators]);
  const [supertrendPanelOpen, setSupertrendPanelOpen] = React.useState(false);
  const [supertrendSettings, setSupertrendSettings] =
    React.useState<SupertrendSettings>(DEFAULT_SUPERTREND_SETTINGS);
  const [supertrendDraft, setSupertrendDraft] =
    React.useState<SupertrendSettings>(DEFAULT_SUPERTREND_SETTINGS);
  const [targetsPanelOpen, setTargetsPanelOpen] = React.useState(false);
  const [targetSettings, setTargetSettings] =
    React.useState<TargetSettings>(DEFAULT_TARGET_SETTINGS);
  const [targetDraft, setTargetDraft] =
    React.useState<TargetSettings>(DEFAULT_TARGET_SETTINGS);

  const [scannerEnabled, setScannerEnabled] = React.useState(true);
  const [toolsPanelOpen, setToolsPanelOpen] = React.useState(false);
  const toolsPanelRef = React.useRef<HTMLDivElement | null>(null);

  const rightPanelRef = React.useRef<HTMLDivElement | null>(null);
  const [isFullscreen, setIsFullscreen] = React.useState(false);
  const [settingsFullscreen, setSettingsFullscreen] = React.useState(false);
  const [fullscreenSettingsHost, setFullscreenSettingsHost] = React.useState<HTMLDialogElement | null>(null);
  const [isLandscape, setIsLandscape] = React.useState(false);
  const [viewportH, setViewportH] = React.useState(800);

  const [emaState, setEmaState] = React.useState<EmaState>(DEFAULT_EMA);
  const [emaPanelOpen, setEmaPanelOpen] = React.useState(false);
  const emaPanelWrapRef = React.useRef<HTMLDivElement | null>(null);

  const [bbState, setBbState] = React.useState<BbState>(DEFAULT_BB);
  const [bbSettingsLoaded, setBbSettingsLoaded] = React.useState(false);
  React.useEffect(() => {
    try {
      const saved = window.localStorage.getItem("fx-trade-scanner-bb-settings-v1");
      if (saved) {
        const parsed = JSON.parse(saved) as Partial<BbState>;
        setBbState({
          ...DEFAULT_BB,
          ...parsed,
          colors: { ...DEFAULT_BB.colors, ...parsed.colors },
          widths: { ...DEFAULT_BB.widths, ...parsed.widths },
          background: { ...DEFAULT_BB.background, ...parsed.background },
        });
      }
    } catch (error) { console.warn("BB settings restore failed", error); }
    setBbSettingsLoaded(true);
  }, []);
  React.useEffect(() => {
    if (!bbSettingsLoaded) return;
    try { window.localStorage.setItem("fx-trade-scanner-bb-settings-v1", JSON.stringify(bbState)); }
    catch (error) { console.warn("BB settings save failed", error); }
  }, [bbState, bbSettingsLoaded]);

  React.useEffect(() => {
    setBbState((prev) => ({
      ...DEFAULT_BB,
      ...prev,
      colors: {
        ...DEFAULT_BB.colors,
        ...(prev?.colors ?? {}),
      },
      widths: {
        ...DEFAULT_BB.widths,
        ...(prev?.widths ?? {}),
      },
      background: {
        ...DEFAULT_BB.background,
        ...(prev?.background ?? {}),
      },
    }));
  }, []);

  const [bbPanelOpen, setBbPanelOpen] = React.useState(false);
  const bbPanelWrapRef = React.useRef<HTMLDivElement | null>(null);

  const [activeDrawTool, setActiveDrawTool] = React.useState<DrawTool>("SELECT");
  const DRAW_TOOL_BUTTONS: Array<{
  tool: DrawTool;
  icon: React.ElementType;
  title: string;
}> = [
  { tool: "SELECT", icon: MousePointer2, title: "Select" },
  { tool: "HLINE", icon: Minus, title: "Horizontal line" },
  { tool: "VLINE", icon: MoveVertical, title: "Vertical line" },
  { tool: "TREND", icon: TrendingUp, title: "Trend line" },
  { tool: "RAY", icon: ArrowUpRight, title: "Ray" },
  { tool: "HORIZONTAL_RAY", icon: MoveHorizontal, title: "Horizontal ray" },
  { tool: "RECT", icon: RectangleHorizontal, title: "Rectangle" },
  { tool: "FIBO", icon: ChartNoAxesCombined, title: "Fibonacci" },
  { tool: "PATH", icon: Waves, title: "Path" },
  { tool: "BRUSH", icon: Brush, title: "Brush" },
  { tool: "LONG", icon: ArrowUpRight, title: "Long / BUY – pozycja długa" },
  { tool: "SHORT", icon: ArrowDownRight, title: "Short / SELL – pozycja krótka" },
];
  const [search, setSearch] = React.useState("");
  const [marketCategory, setMarketCategory] = React.useState<MarketCategory>("ALL");
  const [favorites, setFavorites] = React.useState<string[]>(() => {
    if (typeof window === "undefined") return [];
    try {
      const raw = localStorage.getItem("fx-trade-market-favorites");
      return raw ? JSON.parse(raw) : [];
    } catch {
      return [];
    }
  });

  React.useEffect(() => {
    try {
      localStorage.setItem("fx-trade-market-favorites", JSON.stringify(favorites));
    } catch {}
  }, [favorites]);

  const toggleFavorite = React.useCallback((symbol: string) => {
    setFavorites((prev) =>
      prev.includes(symbol) ? prev.filter((item) => item !== symbol) : [...prev, symbol]
    );
  }, []);

  const [panelH, setPanelH] = React.useState<number>(780);
  const [chartHeight, setChartHeight] = React.useState<number>(690);

  const candlesCache = React.useRef<Map<string, Candle[]>>(new Map());
  const sortedHistoryRef = React.useRef<{ source: Candle[]; sorted: Candle[] } | null>(null);
  const emptyHistoryRef = React.useRef<Candle[]>([]);

  // Cache must be isolated per symbol AND timeframe.
  // Otherwise e.g. GBPAUD M1 and GBPAUD M5 overwrite the same cache entry.
  const candleCacheKey = React.useCallback(
    (symbol: string, timeframe: Timeframe) =>
      `${symbol.toUpperCase()}:${timeframe}`,
    []
  );
  const [loading, setLoading] = React.useState(false);
  const [lastSync, setLastSync] = React.useState<number | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [closedTrades, setClosedTrades] = React.useState<ClosedTrade[]>([]);
  const [activeTrades, setActiveTrades] = React.useState<ActiveTrade[]>([]);
  const [tradesTab, setTradesTab] = React.useState<"active" | "closed">("active");
  const [previewTrade, setPreviewTrade] = React.useState<ActiveTrade | null>(null);
  const chartPreviewRef = React.useRef<HTMLDivElement | null>(null);
  const openTradePreview = React.useCallback((trade: ActiveTrade) => {
    setPreviewTrade(trade);
    setSelectedSymbol(trade.instrument.toUpperCase());
    if (trade.tf && TIMEFRAMES.includes(trade.tf.toUpperCase() as Timeframe)) {
      setTf(trade.tf.toUpperCase() as Timeframe);
    }
    window.requestAnimationFrame(() => chartPreviewRef.current?.scrollIntoView({ behavior: "smooth", block: "center" }));
  }, []);

  
  const closedTradesLoadedRef = React.useRef(false);

  const scannerPrevRef = React.useRef<Map<string, boolean>>(new Map());
  const setupPrevRef = React.useRef<Map<string, boolean>>(new Map());
  const tradesMemoryRef = React.useRef<Map<string, Partial<Row>>>(new Map());
  const flashMapRef = React.useRef<Map<string, number>>(new Map());

  const [flashKey, setFlashKey] = React.useState(0);
  const rowRefs = React.useRef<Record<string, HTMLDivElement | null>>({});

  const instruments = React.useMemo(() => MARKET_WATCH_SYMBOLS, []);

  // Master Collector is the source of truth for LIVE/OFFLINE.
  // A symbol without a current tick is OFFLINE and must always show 0%.
  const [masterHealthLoaded, setMasterHealthLoaded] = React.useState(false);
  const [masterLiveSymbols, setMasterLiveSymbols] = React.useState<Set<string>>(
    () => new Set()
  );

  React.useEffect(() => {
    let alive = true;

    const refreshMasterHealth = async () => {
      try {
        // Same-origin Next.js proxy -> Railway collector. This avoids browser CORS.
        const res = await fetch("/api/market_health", { cache: "no-store" });
        if (!res.ok) throw new Error(`Master health HTTP ${res.status}`);

        const data = await res.json();
        const ticks = data?.latestTicks && typeof data.latestTicks === "object"
          ? data.latestTicks
          : {};

        // LIVE only when the collector has a recent, valid tick.
        // A stale entry left in latestTicks must not keep an instrument online forever.
        const nowMs = Date.now();
        const MASTER_TICK_STALE_MS = 90_000;

        const live = new Set<string>(
          Object.entries(ticks)
            .filter(([, rawTick]) => {
              const tick = rawTick as { price?: number; timestamp?: number };
              const price = Number(tick?.price);
              const timestamp = Number(tick?.timestamp);
              const ageMs = nowMs - timestamp;

              return (
                Number.isFinite(price) &&
                price > 0 &&
                Number.isFinite(timestamp) &&
                ageMs >= -10_000 &&
                ageMs <= MASTER_TICK_STALE_MS
              );
            })
            .map(([symbol]) => symbol.toUpperCase())
        );

        if (!alive) return;
        setMasterLiveSymbols(live);
        setMasterHealthLoaded(true);

        // Immediately force every non-live row to OFFLINE semantics.
        setRows((prev) =>
          prev.map((row) =>
            live.has(row.symbol.toUpperCase())
              ? row
              : {
                  ...row,
                  liquidity: 0,
                  status: "CLOSE" as Status,
                  signal: "NONE" as Signal,
                  confirmationCount: 0,
                  confirmationSide: null,
                  autoScanAt: undefined,
                  autoReadyProof: undefined,
                  ...(row.tradeActive ? {} : { levels: undefined, side: undefined, signalCandleTime: undefined }),
                  higherTfSignal: "NONE" as Signal,
                }
          )
        );
      } catch (err) {
        console.error("Master Collector health error:", err);
        // Do not turn known live instruments offline because of one transient health failure.
        if (alive) setMasterHealthLoaded(true);
      }
    };

    void refreshMasterHealth();
    const id = window.setInterval(() => void refreshMasterHealth(), 60_000);

    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, []);

  const [rows, setRows] = React.useState<Row[]>(() => {
  try {
    const raw = localStorage.getItem(ACTIVE_TRADES_KEY);
    const saved = raw
  ? new Map<string, Partial<Row>>(JSON.parse(raw) as Array<[string, Partial<Row>]>)
  : new Map<string, Partial<Row>>();
const DRAW_TOOL_BUTTONS = [
  { tool: "SELECT", icon: MousePointer2, title: "Select" },
  { tool: "HLINE", icon: Minus, title: "Horizontal line" },
  { tool: "VLINE", icon: MoveVertical, title: "Vertical line" },
  { tool: "TREND", icon: TrendingUp, title: "Trend line" },
  { tool: "RAY", icon: ArrowUpRight, title: "Ray" },
  { tool: "HORIZONTAL_RAY", icon: MoveHorizontal, title: "Horizontal ray" },
  { tool: "RECT", icon: RectangleHorizontal, title: "Rectangle" },
  { tool: "FIBO", icon: ChartNoAxesCombined, title: "Fibonacci" },
  { tool: "PATH", icon: Waves, title: "Path" },
  { tool: "BRUSH", icon: Brush, title: "Brush" },
  { tool: "LONG", icon: ArrowUpRight, title: "Long / BUY – pozycja długa" },
  { tool: "SHORT", icon: ArrowDownRight, title: "Short / SELL – pozycja krótka" },
] as const;
    return instruments.map((s) => {
      const savedRow = saved.get(s);

      return {
        symbol: s,
        liquidity: 0,
        tf: "M5",
        status: "CLOSE" as Status,
        signal: "NONE" as Signal,

        tradeActive: savedRow?.tradeActive ?? false,
        side: savedRow?.side,
        levels: savedRow?.levels,
        hammerTime: savedRow?.hammerTime,
        signalCandleTime: savedRow?.signalCandleTime,
        signalPattern: (savedRow?.signalPattern ?? "NONE") as CandlePattern,
        patternSignalMode: savedRow?.patternSignalMode as PatternSignalMode | undefined,
confirmationCount: 0 as 0 | 1 | 2 | 3 | 4,
higherTfSignal: (savedRow?.higherTfSignal ?? "NONE") as Signal,
      };
    });
  } catch {
    return instruments.map((s) => ({
      symbol: s,
      liquidity: 0,
      tf: "M5",
      status: "CLOSE" as Status,
      signal: "NONE" as Signal,
      tradeActive: false,
      side: undefined,
      levels: undefined,
      hammerTime: undefined,
      signalCandleTime: undefined,
      signalPattern: "NONE" as CandlePattern,
      patternSignalMode: undefined,
      confirmationCount: 0,
      confirmationSide: null,
      higherTfSignal: "NONE",
      tp1Hit: false,
      tp2Hit: false,
    }));
  }
});
React.useEffect(() => {
    if (scannerEnabled) return;
    setRows((prev) => prev.map((row) => row.tradeActive ? row : ({
      ...row, status: "CLOSE" as Status, confirmationCount: 0, confirmationSide: null,
      autoScanAt: undefined, autoReadyProof: undefined, levels: undefined,
      side: undefined, signalCandleTime: undefined,
    })));
  }, [scannerEnabled]);
React.useEffect(() => {
    // Central AUTO SCANNER is the only source of Active/Closed trades.
    // Users only read these records; opening the UI never sends Telegram.
    let alive = true;

    const syncCentralTrades = async () => {
      try {
        const activeRes = await fetch("/api/fx-scanner/trades?status=ACTIVE&limit=300", { cache: "no-store" });
        if (!activeRes.ok) return;
        const activeJson = await activeRes.json();
        if (!alive) return;

        setActiveTrades((activeJson.trades ?? []).map((t: any) => ({
          id: String(t.id), date: String(t.openedAt ?? t.signalTime),
          instrument: String(t.instrument), direction: t.side as Side, tf: t.tf,
          entry: Number(t.entry), sl: Number(t.sl), tp1: Number(t.tp1),
          tp2: Number(t.tp2), tp3: Number(t.tp3), status: String(t.status),
          confirmation: confirmedAutoTrade(t) ? 4 : null,
          tp1Hit: !!t.tp1Hit, tp2Hit: !!t.tp2Hit,
        })));
        const activeBySymbol = new Map<string, any>();
        for (const t of activeJson.trades ?? []) {
          if (t.status !== "ACTIVE") continue;
          // Active trades are tied to symbol, not to the currently selected chart TF.
          // Prefer the current-TF trade when several independent signals exist.
          const key = String(t.instrument).toUpperCase();
          if (!activeBySymbol.has(key) || t.tf === tf) activeBySymbol.set(key, t);
        }
        setRows(prev => prev.map(row => {
          const t = activeBySymbol.get(row.symbol.toUpperCase());
          if (!t) {
            // Keep a genuine local 4/4 READY preview, but never turn a
            // closed (or stale cached) ACTIVE trade into a READY preview.
            if (row.tradeActive) {
              return {
                ...row,
                tradeActive: false,
                levels: undefined,
                side: undefined,
                signalCandleTime: undefined,
                hammerTime: undefined,
                confirmationCount: 0,
                confirmationSide: null,
                autoScanAt: undefined,
                autoReadyProof: undefined,
                status: "CLOSE" as Status,
                tp1Hit: false,
                tp2Hit: false,
              };
            }
            return { ...row, tradeActive: false, tp1Hit: false, tp2Hit: false };
          }
          if (!confirmedAutoTrade(t)) {
            return { ...row, tradeActive: true, side: undefined, levels: undefined,
              signalCandleTime: undefined, confirmationCount: (readTradeConfirmation(t) ?? 0) as Row["confirmationCount"],
              confirmationSide: null, autoReadyProof: undefined, status: "CLOSE" as Status };
          }
          const entry=Number(t.entry), sl=Number(t.sl), tp1=Number(t.tp1), tp2=Number(t.tp2), tp3=Number(t.tp3);
          const pad=Math.max(getTickSize(row.symbol)*2,Math.abs(entry-sl)*0.04);
          return {...row,tradeActive:true,tp1Hit:!!t.tp1Hit,tp2Hit:!!t.tp2Hit,side:t.side,signalCandleTime:(Math.floor(new Date(t.signalTime).getTime()/1000) as UTCTimestamp),confirmationCount:4,confirmationSide:t.side,autoReadyProof:undefined,status:"READY" as Status,levels:{side:t.side,entry,sl,tps:[tp1,tp2,tp3],rr:Number(t.rr),zones:[{label:"ENTRY",from:entry-pad,to:entry+pad},{label:"TP1",from:tp1-pad,to:tp1+pad},{label:"TP2",from:tp2-pad,to:tp2+pad},{label:"TP3",from:tp3-pad,to:tp3+pad},{label:"SL",from:sl-pad,to:sl+pad}]}};
        }));
      } catch {}
    };

    const syncClosedTrades = async () => {
      try {
        const res = await fetch("/api/fx-scanner/trades?status=CLOSED&limit=1000", { cache: "no-store" });
        if (!res.ok) return;
        const json = await res.json();
        if (!alive) return;
        const closed: ClosedTrade[] = (json.trades ?? []).map((t: any) => ({
          id: t.id, date: t.signalTime, closedAt: t.closedAt, instrument: t.instrument,
          direction: t.side, tf: t.tf, entry: Number(t.entry),
          tp1: Number(t.tp1), tp2: Number(t.tp2), tp3: Number(t.tp3), sl: Number(t.sl),
          status: t.status, tp1Hit: !!t.tp1Hit, tp2Hit: !!t.tp2Hit, tp3Hit: !!t.tp3Hit,
          exitPrice: t.exitPrice == null ? null : Number(t.exitPrice),
          resultR: t.resultR == null ? null : Number(t.resultR), closeReason: t.closeReason ?? null,
        }));
        setClosedTrades(closed);
      } catch {}
    };

    void syncCentralTrades();
    void syncClosedTrades();
    const activeId = window.setInterval(syncCentralTrades, 30_000);
    const closedId = window.setInterval(syncClosedTrades, 300_000);
    return () => {
      alive = false;
      window.clearInterval(activeId);
      window.clearInterval(closedId);
    };
  }, [tf]);

  React.useEffect(() => {
    const syncViewport = () => {
      setIsLandscape(window.innerWidth > window.innerHeight);
      setViewportH(window.innerHeight);
    };

    const onFsChange = () => {
      const fullscreen = document.fullscreenElement;
      const panel = rightPanelRef.current;
      setIsFullscreen(Boolean(fullscreen && panel && fullscreen === panel));
      setSettingsFullscreen(Boolean(fullscreen && panel && fullscreen.contains(panel)));
      requestAnimationFrame(syncViewport);
      window.setTimeout(syncViewport, 120);
    };

    onFsChange();
    document.addEventListener("fullscreenchange", onFsChange);
    window.addEventListener("resize", syncViewport);
    window.addEventListener("orientationchange", syncViewport);

    return () => {
      document.removeEventListener("fullscreenchange", onFsChange);
      window.removeEventListener("resize", syncViewport);
      window.removeEventListener("orientationchange", syncViewport);
    };
  }, []);

  const toggleFullscreen = React.useCallback(async () => {
    try {
      if (!document.fullscreenElement) {
        await rightPanelRef.current?.requestFullscreen?.();
      } else {
        await document.exitFullscreen?.();
      }
    } catch {}
  }, []);

  const landscapeFullscreen = isFullscreen;
  // Use one stable native top-layer host for indicator settings in fullscreen.
  // Normal mode retains the existing body portals and layout.
  const settingsPortalHost = typeof document === "undefined" ? null
    : settingsFullscreen ? fullscreenSettingsHost : document.body;
  const indicatorSettingsOpen = emaPanelOpen || bbPanelOpen || renkoPanelOpen
    || supertrendPanelOpen || targetsPanelOpen || oscillatorMenuOpen || formationSettingsOpen || ribbonPanelOpen;
  const closeIndicatorSettings = React.useCallback(() => {
    setEmaPanelOpen(false);
    setBbPanelOpen(false);
    setRenkoPanelOpen(false);
    setSupertrendPanelOpen(false);
    setTargetsPanelOpen(false);
    setOscillatorMenuOpen(false);
    setFormationSettingsOpen(false);
    setRibbonPanelOpen(false);
  }, []);
  React.useLayoutEffect(() => {
    syncFullscreenSettingsDialog(fullscreenSettingsHost, settingsFullscreen && indicatorSettingsOpen);
  }, [fullscreenSettingsHost, settingsFullscreen, indicatorSettingsOpen]);
  // Fullscreen = tryb CHART MODE na każdej orientacji.
  // Nie polegamy na orientation state, bo część mobilnych przeglądarek
  // aktualizuje fullscreen/orientation w różnej kolejności.
  const [fitBudget, setFitBudget] = React.useState<number | null>(null);
  React.useLayoutEffect(() => {
    const anchor = chartPreviewRef.current;
    const panel = rightPanelRef.current;
    if (!anchor || !panel) return;
    const measure = () => {
      // Measure the unscrolled layout, not the current viewport position.
      let top = anchor.getBoundingClientRect().top;
      if (landscapeFullscreen) {
        top -= panel.getBoundingClientRect().top;
      }
      for (let parent = anchor.parentElement; parent; parent = parent.parentElement) {
        if (parent === document.scrollingElement) break;
        top += parent.scrollTop;
        if (landscapeFullscreen && parent === panel) break;
      }
      if (!landscapeFullscreen) top += window.scrollY;
      const bottom = Math.min(window.innerHeight, window.visualViewport?.height ?? window.innerHeight);
      setFitBudget(Math.max(0, Math.floor(bottom - Math.max(0, top) - 24)));
    };
    measure();
    const frame = window.requestAnimationFrame(measure);
    window.addEventListener("resize", measure);
    window.visualViewport?.addEventListener("resize", measure);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("resize", measure);
      window.visualViewport?.removeEventListener("resize", measure);
    };
  }, [landscapeFullscreen, activeOscillators.length]);
  const availableChartSpace = fitBudget ?? Math.max(220, viewportH - 225);
  const oscillatorCount = activeOscillators.length;
  const oscillatorAutoPlotHeight = oscillatorCount ? Math.max(64, Math.min(200,
    Math.floor((availableChartSpace * (landscapeFullscreen ? 0.20 : 0.22)) / oscillatorCount - OSCILLATOR_PANEL_CHROME_HEIGHT))) : 0;
  // Reserve the compact automatic panels. Manually enlarged panels extend
  // downwards without repeatedly resizing or recentering the price chart.
  const fittedChartHeight = Math.max(180, Math.min(
    landscapeFullscreen ? availableChartSpace : Math.max(180, chartHeight),
    availableChartSpace - oscillatorCount * (oscillatorAutoPlotHeight + OSCILLATOR_PANEL_CHROME_HEIGHT) - (oscillatorCount ? 8 : 0)
  ));

  React.useEffect(() => {
    const onDown = (e: MouseEvent) => {
  const t = e.target as Node;

  // ❌ EMA NIE ZAMYKA SIĘ NA KLIK
  if (false) {}

  // ❌ BB NIE ZAMYKA SIĘ NA KLIK
  if (false) {}

  // ✅ tylko TOOLS się zamyka
  if (toolsPanelOpen && toolsPanelRef.current && !toolsPanelRef.current.contains(t)) {
    setToolsPanelOpen(false);
  }
};

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setEmaPanelOpen(false);
        setBbPanelOpen(false);
        setToolsPanelOpen(false);
        setRenkoPanelOpen(false);
        setSupertrendPanelOpen(false);
        setTargetsPanelOpen(false);
        setOscillatorMenuOpen(false);
        setRibbonPanelOpen(false);
      }
    };

    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);

    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [emaPanelOpen, bbPanelOpen, toolsPanelOpen]);

  React.useEffect(() => {
    setRows(
      instruments.map((s) => {
        const saved = tradesMemoryRef.current.get(tradeKey(s, tf));

        return {
          symbol: s,
          liquidity: 0,
          tf,
          status: "CLOSE" as Status,
          signal: "NONE" as Signal,
          tradeActive: saved?.tradeActive ?? false,
          side: saved?.side,
          levels: saved?.levels,
          hammerTime: saved?.hammerTime,
          signalCandleTime: saved?.signalCandleTime,
          signalPattern: (saved?.signalPattern ?? "NONE") as CandlePattern,
          patternSignalMode: saved?.patternSignalMode as PatternSignalMode | undefined,
          confirmationCount: 0,
          confirmationSide: null,
          higherTfSignal: "NONE",
        };
      })
    );
  }, [instruments, tf]);

  React.useEffect(() => {
    setSelectedSymbol((prev) =>
      prev && (instruments as readonly string[]).includes(prev) ? prev : instruments[0] ?? "BTCUSDT"
    );
  }, [instruments]);

  React.useEffect(() => {
    const HEADER_OFFSET = 130;
    const BOTTOM_PAD = 24;

    const compute = () => {
      const width = window.innerWidth;

      // MOBILE: mały panel instrumentów + duży wykres.
      if (width < 640) {
        // Telefon: panel instrumentów mały, wykres wygodny ale nie za wysoki.
        setPanelH(185);
        setChartHeight(Math.max(330, Math.min(420, window.innerHeight - 320)));
        return;
      }

      // Tablet: trochę większy wykres, nadal kompaktowe panele.
      if (width < 1280) {
        setPanelH(175);
        setChartHeight(Math.max(430, Math.min(540, window.innerHeight - 250)));
        return;
      }

      // DESKTOP: zachowujemy dotychczasowy układ.
      const h = Math.max(620, window.innerHeight - HEADER_OFFSET - BOTTOM_PAD);
      setPanelH(h);
      setChartHeight(
        Math.max(750, window.innerHeight - 280)
      );
    };

    compute();
    window.addEventListener("resize", compute);

    return () => window.removeEventListener("resize", compute);
  }, []);

  const emaConfigs = React.useMemo<EmaConfig[]>(
    () =>
      emaState
        .filter((cfg) => cfg.enabled)
        .map((cfg) => ({
          period: clampEmaPeriod(cfg.period),
          color: cfg.color,
          width: cfg.width,
        })),
    [emaState]
  );

  const bbConfig = React.useMemo<BbConfig>(
  () => ({
    enabled: bbState.enabled,
    length: bbState.length,
    maType: bbState.maType,
    source: bbState.source,
    stdDev: bbState.stdDev,
    offset: bbState.offset,
    colors: bbState.colors,
    widths: bbState.widths,
    background: bbState.background ?? DEFAULT_BB.background,
  }),
  [bbState]
);

  const filteredRows = React.useMemo(() => {
    const q = search.trim().toUpperCase();
    let base = q ? rows.filter((r) => r.symbol.toUpperCase().includes(q)) : rows;

    if (marketCategory === "FAV") {
      base = base.filter((r) => favorites.includes(r.symbol));
    } else if (marketCategory !== "ALL") {
      base = base.filter((r) => getMarketCategory(r.symbol) === marketCategory);
    }

    return [...base].sort((a, b) => {
      const aReady = a.status === "READY" ? 1 : 0;
      const bReady = b.status === "READY" ? 1 : 0;
      return bReady - aReady || b.liquidity - a.liquidity;
    });
  }, [rows, search, marketCategory, favorites]);

  const beep = React.useCallback(() => {
    try {
      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      if (!AudioCtx) return;

      const ctx = new AudioCtx();
      const o = ctx.createOscillator();
      const g = ctx.createGain();

      o.type = "sine";
      o.frequency.value = 880;
      g.gain.value = 0.0001;

      o.connect(g);
      g.connect(ctx.destination);
      o.start();

      const now = ctx.currentTime;
      g.gain.setValueAtTime(0.0001, now);
      g.gain.exponentialRampToValueAtTime(0.18, now + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, now + 0.18);
      o.stop(now + 0.2);

      setTimeout(() => {
        try {
          ctx.close();
        } catch {}
      }, 250);
    } catch {}
  }, []);

  const triggerFlash = React.useCallback((symbol: string) => {
    const prevTimeout = flashMapRef.current.get(symbol);
    if (prevTimeout) window.clearTimeout(prevTimeout);

    const id = window.setTimeout(() => {
      flashMapRef.current.delete(symbol);
      setFlashKey((k) => k + 1);
    }, 900);

    flashMapRef.current.set(symbol, id);
    setFlashKey((k) => k + 1);
  }, []);

  const scrollToRow = React.useCallback((symbol: string) => {
    const el = rowRefs.current[symbol];
    if (!el) return;
    el.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, []);

  const sendTelegram = React.useCallback(
    async (payload: {
      type: "SIGNAL" | "CLOSED" | "WEEKLY";
      instrument?: string;
      side?: Side;
      tf?: string;
      liquidity?: number;
      rr?: number;
      entry?: number;
      sl?: number;
      tp1?: number;
      tp2?: number;
      tp3?: number;
      status?: "TP2" | "TP3" | "SL" | "TP1_BE";
      tp1Hit?: boolean;
      tp2Hit?: boolean;
      tp3Hit?: boolean;
      timeISO: string;
      weekly?: {
        periodStartISO: string;
        periodEndISO: string;
        total: number;
        wins: number;
        losses: number;
        winRate: number;
        totalPips: number;
        totalPoints: number;
        rows: WeeklyTelegramRow[];
      };
    }) => {
      if (!TELEGRAM_ON) return;

      try {
        await fetch("/api/telegram/notify", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
      } catch {}
    },
    []
  );

  // Cotygodniowe podsumowanie Telegram.
  // Działa po 7 dniach i wysyła raport przy pierwszym uruchomieniu/odświeżeniu skanera po terminie.
  React.useEffect(() => {
    if (!TELEGRAM_ON) return;

    const checkWeeklyReport = async () => {
      try {
        const now = Date.now();
        const rawLast = localStorage.getItem(WEEKLY_TELEGRAM_LAST_SENT_KEY);
        const last = rawLast ? Number(rawLast) : NaN;

        if (!Number.isFinite(last) || last <= 0) {
          localStorage.setItem(WEEKLY_TELEGRAM_LAST_SENT_KEY, String(now));
          return;
        }

        if (now - last < WEEK_MS) return;

        const stored = loadClosedTradesFromStorage();
        const weekTrades = stored.filter((t) => {
          const ts = new Date(t.closedAt ?? t.date).getTime();
          return Number.isFinite(ts) && ts > last && ts <= now;
        });

        const stats = buildWeeklyTelegramStats(weekTrades);
        const response = await fetch("/api/telegram/notify", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            type: "WEEKLY",
            timeISO: new Date(now).toISOString(),
            weekly: {
              periodStartISO: new Date(last).toISOString(),
              periodEndISO: new Date(now).toISOString(),
              ...stats,
            },
          }),
        });

        if (response.ok) {
          localStorage.setItem(WEEKLY_TELEGRAM_LAST_SENT_KEY, String(now));
        }
      } catch (error) {
        console.error("Weekly Telegram report error:", error);
      }
    };

    void checkWeeklyReport();
    const weeklyTimer = window.setInterval(() => {
      void checkWeeklyReport();
    }, 10 * 60 * 1000);

    return () => window.clearInterval(weeklyTimer);
  }, []);

  React.useEffect(() => {
    let alive = true;

    async function refresh() {
      try {
        setError(null);
        setLoading(true);

        const scanSymbols = masterHealthLoaded
          ? instruments.filter((symbol) => masterLiveSymbols.has(symbol.toUpperCase()))
          : [];

        // V2: load all Market Watch histories in one CDN request.
        // The API keeps the same 300-candle history per symbol for indicators.
        const batchRows = await fetchBatchAutoCandles(scanSymbols, tf);
        const results = batchRows.map((value) => ({
          status: "fulfilled" as const,
          value,
        }));

        const scanSnapshotAt = Date.now();
        const metrics: Array<{
          symbol: string;
          atrPct: number;
          volume: number;
          candles: Candle[];
        }> = [];

        for (const res of results) {
          if (res.status !== "fulfilled") continue;

          const { symbol, candles } = res.value;
          const cacheKey = candleCacheKey(symbol, tf);

          // The 5-minute scanner refresh must not erase the deeper history of
          // the chart that is currently open. Merge its fresh 300 bars into the
          // existing deep cache; other Market Watch symbols remain lightweight.
          if (symbol === selectedSymbol) {
            const existing = candlesCache.current.get(cacheKey) ?? [];
            const merged = new Map<number, Candle>();
            for (const candle of existing) merged.set(Number(candle.time), candle);
            for (const candle of candles) {
              if (!merged.has(Number(candle.time))) merged.set(Number(candle.time), candle);
            }
            candlesCache.current.set(
              cacheKey,
              [...merged.values()]
                .sort((a, b) => Number(a.time) - Number(b.time))
                .slice(-CHART_HISTORY_LIMIT[tf])
            );
          } else {
            candlesCache.current.set(cacheKey, candles);
          }

          const metric = liquidityMetric(candles ?? [], tf, scanSnapshotAt);
          if (!metric) {
            metrics.push({ symbol, atrPct: NaN, volume: 0, candles: candles ?? [] });
            continue;
          }
          metrics.push({ symbol, ...metric, candles });
        }

        const eligible = metrics.filter(m => Number.isFinite(m.atrPct));
        const scoreMap = new Map(eligible.map((m, i) => [m.symbol, i] as const));
        const scores = sharedLiquidityScores(eligible.map(m => ({ atrPct: m.atrPct, volume: m.volume })));
        const liqs = metrics.map(m => { const i = scoreMap.get(m.symbol); return i === undefined ? 0 : scores[i]; });

        const patchMap = new Map<string, Partial<Row>>();
        const currentScanCandles = new Map(metrics.map((m) => [m.symbol, m.candles]));

        metrics.forEach((m, idx) => {
          const cs = m.candles ?? [];
          const supertrendSignal = getSupertrendSignal(
            cs,
            supertrendSettings.atrPeriod,
            supertrendSettings.factor,
            supertrendSettings.waitForClose
          );


const emaWmaSignal = getEmaWmaSignal(cs);

const signal: Signal = supertrendEnabled
  ? supertrendSignal !== "NONE" && supertrendSignal === emaWmaSignal
    ? supertrendSignal
    : "NONE"
  : emaWmaSignal;
          const liquidity = liqs[idx] ?? 0;
          // Liquidity jest filtrem aktywności rynku. READY ustawiamy dopiero po 4/4.
          const status: Status = "CLOSE";

          patchMap.set(m.symbol, { liquidity, tf, signal, status });
        });

        if (!alive) return;

        setRows((prev) => {
  const closedNow: ClosedTrade[] = [];

  const nextRows: Row[] = prev.map((r): Row => {
    const p = patchMap.get(r.symbol);

    const nextLiquidity = p?.liquidity ?? 0;
    const cs = currentScanCandles.get(r.symbol) ?? [];
    const tradeActive = !!r.tradeActive;
    const evaluated = evaluateAutoScanner(r.symbol, tf, cs, nextLiquidity);
    const levels = tradeActive ? r.levels : evaluated.levels;
    const sideOut: Row["side"] = tradeActive ? r.side : evaluated.autoReadyProof?.side;
    const signalCandleTime = tradeActive ? r.signalCandleTime : evaluated.signalCandleTime;
    const hammerTime = tradeActive ? r.hammerTime : undefined;
    const signalPattern = tradeActive ? r.signalPattern ?? "NONE" : "NONE";
    const patternSignalMode = tradeActive ? r.patternSignalMode : undefined;
    const tp1Hit = tradeActive && !!r.tp1Hit;
    const tp2Hit = tradeActive && !!r.tp2Hit;
    const autoReadyProof = tradeActive ? undefined : evaluated.autoReadyProof;
    const setupReadyNow = !tradeActive && !!autoReadyProof;
    const scoreSide: Side | null = evaluated.confirmationSide ?? r.side ?? null;
    const sweepResult = scoreSide ? scoreLiquiditySweep(cs.map(c => ({
      time: Number(c.time), open: c.open, high: c.high, low: c.low, close: c.close
    })), scoreSide) : null;

    scannerPrevRef.current.set(r.symbol, setupReadyNow);

    // A browser-only READY proof is informational, not an accepted trade.
    // Do not play the entry alert before the worker records ACTIVE.

    const setupReadyPrev = setupPrevRef.current.get(r.symbol) ?? false;
    setupPrevRef.current.set(r.symbol, setupReadyNow);

    // IMPORTANT: trade lifecycle is owned by the central Railway worker.
    // The browser scanner may calculate live confirmations for UI only, but it must
    // never open/close/replace a trade received from /api/fx-scanner/trades.

    if (tradeActive && levels && (sideOut === "BUY" || sideOut === "SELL")) {
      tradesMemoryRef.current.set(tradeKey(r.symbol, tf), {
        tradeActive,
        side: sideOut,
        levels,
        hammerTime,
        signalCandleTime,
        signalPattern,
        patternSignalMode,
        tp1Hit,
        tp2Hit,
      });
    } else {
      tradesMemoryRef.current.delete(tradeKey(r.symbol, tf));
    }

    const rowStatus: Status = (tradeActive && r.confirmationCount === 4 && !!levels) || setupReadyNow ? "READY" : "CLOSE";

    return {
      ...r,
      ...p,
      tf,
      liquidity: nextLiquidity,
      sweepScore: sweepResult?.score ?? 0,
      sweepConfirmed: sweepResult?.confirmed ?? false,
      status: rowStatus,
      tradeActive,
      side: sideOut,
      levels,
      hammerTime,
      signalCandleTime,
      signalPattern,
      patternSignalMode,
      tp1Hit,
      tp2Hit,
      confirmationCount: tradeActive ? r.confirmationCount ?? 0 : evaluated.confirmationCount,
      confirmationSide: tradeActive ? r.confirmationSide ?? null : evaluated.confirmationSide,
      autoScanAt: evaluated.fresh ? Date.now() : undefined,
      autoReadyProof,
      higherTfSignal: r.higherTfSignal ?? "NONE",
    };
  });

if (closedNow.length) {
  setClosedTrades((prevClosed) => {
    const stored = loadClosedTradesFromStorage();

    const existing = new Set([
      ...stored.map((t) => t.id),
      ...prevClosed.map((t) => t.id),
    ]);

    const unique = closedNow.filter((t) => !existing.has(t.id));
    const updated = [...unique, ...stored];

    saveClosedTradesToStorage(updated);

    return updated;
  });
}

  return nextRows;
});
      } catch (e: any) {
        if (!alive) return;
        setError(e?.message ?? "Błąd pobierania danych");
        setRows((prev) => prev.map((row) => row.tradeActive ? row : ({
          ...row, status: "CLOSE" as Status, liquidity: 0, confirmationCount: 0,
          confirmationSide: null, autoScanAt: undefined, autoReadyProof: undefined,
          levels: undefined, side: undefined, signalCandleTime: undefined,
        })));
      } finally {
        if (!alive) return;
        setLoading(false);
      }
    }

    // Prevent overlapping full scanner refreshes if a previous request is slow.
    // Keep the existing 5-minute cadence and live-data behavior unchanged.
    let refreshRunning = false;
    const refreshSafely = async () => {
      if (refreshRunning || !alive) return;
      refreshRunning = true;
      try {
        await refresh();
      } finally {
        refreshRunning = false;
      }
    };

    if (scannerEnabled) {
      void refreshSafely();
    }

    const id = window.setInterval(() => {
      if (scannerEnabled) {
        void refreshSafely();
      }
    }, REFRESH_MS);

    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, [source, tf, instruments, scannerEnabled, beep, triggerFlash, scrollToRow, sendTelegram, masterHealthLoaded, masterLiveSymbols, selectedSymbol]);


  React.useEffect(() => {
    let alive = true;

    async function refreshPoc() {
      setPocScanner((prev) => ({
        ...prev,
        symbol: selectedSymbol,
        loading: true,
        error: null,
      }));

      try {
        const results = await Promise.allSettled(
          POC_TIMEFRAMES.map(async (pocTf) => {
            const candles = await fetchPocCandles(selectedSymbol, pocTf);
            const poc = calcVolumePoc(candles);

            if (poc == null || !candles.length) {
              throw new Error(`${pocTf}: brak danych POC`);
            }

            const last = lastClosedCandle(candles)?.close ?? poc;

            return {
              tf: pocTf,
              poc,
              last,
              relation: getPocRelation(candles, poc),
              trend: getPocTrend(candles),
            } satisfies PocCell;
          })
        );

        if (!alive) return;

        const cells = results
          .filter(
            (result): result is PromiseFulfilledResult<PocCell> =>
              result.status === "fulfilled"
          )
          .map((result) => result.value);

        const rejected = results.filter(
          (result) => result.status === "rejected"
        ).length;

        setPocScanner({
          symbol: selectedSymbol,
          cells,
          loading: false,
          error:
            rejected === POC_TIMEFRAMES.length
              ? "Brak danych POC dla instrumentu"
              : rejected > 0
                ? `${rejected} TF bez danych`
                : null,
        });
      } catch (error) {
        if (!alive) return;

        setPocScanner({
          symbol: selectedSymbol,
          cells: [],
          loading: false,
          error:
            error instanceof Error
              ? error.message
              : "POC scanner error",
        });
      }
    }

    const period = 15 * 60 * 1000;
    const settle = 12_000;
    let timer: number | undefined;
    // Keep POC's 15-minute cadence, aligned to the same quarter-hour
    // as Ribbon, to share identical in-flight/cached candle requests.
    async function runPoc() {
      await refreshPoc();
      if (!alive) return;
      const now = Date.now();
      const next = (Math.floor((now - settle) / period) + 1) * period + settle;
      timer = window.setTimeout(() => { void runPoc(); }, Math.max(100, next - now));
    }
    void runPoc();

    return () => {
      alive = false;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [selectedSymbol, source]);

  React.useEffect(() => {
    if (!ribbonEnabled || !ribbonSettings.dashboard) return;
    let alive = true;
    // UTC boundaries, with a small grace period for the collector and the 8s request cache.
    const settleMs = 12_000;
    const retryMs = 20_000;
    type RefreshState = { boundary: number; inFlight: boolean; attempts: number; retryAt: number; clearedBoundary: number };
    const states = new Map<PocTimeframe, RefreshState>();
    for (const t of POC_TIMEFRAMES) {
      states.set(t, { boundary: -Infinity, inFlight: false, attempts: 0, retryAt: Infinity, clearedBoundary: -Infinity });
    }
    setRibbonMtfSnapshot({ symbol: selectedSymbol, bars: {} });

    const ribbonTf = (t: PocTimeframe): RibbonTf => t === "D" ? "D1" : t;
    const boundaryFor = (t: PocTimeframe, nowMs: number) => {
      const stepMs = POC_COINBASE_GRANULARITY[t] * 1000;
      return Math.floor((nowMs - settleMs) / stepMs) * stepMs;
    };
    const clearDue = (due: PocTimeframe[]) => {
      if (!due.length) return;
      setRibbonMtfSnapshot(prev => {
        if (!alive || prev.symbol !== selectedSymbol) return prev;
        const bars = { ...prev.bars };
        for (const t of due) delete bars[ribbonTf(t)];
        return { symbol: selectedSymbol, bars };
      });
    };
    async function refreshOne(t: PocTimeframe, state: RefreshState, boundary: number) {
      const step = POC_COINBASE_GRANULARITY[t];
      const expected = boundary / 1000 - step;
      let bars: RibbonBar[] | undefined;
      let retryable = true;
      try {
        const candles = await fetchPocCandles(selectedSymbol, t);
        // Freeze the cutoff at the scheduled boundary, never include the forming candle.
        const closed = candles.filter(b => Number(b.time) + step <= boundary / 1000)
          .map(b => ({ time: Number(b.time), open: b.open, high: b.high, low: b.low, close: b.close }));
        const last = closed.at(-1)?.time;
        if (last === expected) bars = closed;
        // A far older last candle often means a closed market. Avoid a futile extra
        // retry; a missing/just-one-bar-late response still gets one retry.
        retryable = last === undefined || last >= expected - step;
      } catch {
        // Brief network/collector failure: one bounded retry at the same boundary.
      }
      if (!alive) return;
      state.inFlight = false;
      // Do not publish a result for a superseded boundary if the network was slow
      // or the tab was suspended. The next tick will request the latest boundary.
      if (boundaryFor(t, Date.now()) !== boundary) return;
      if (bars) {
        const accepted = bars;
        setRibbonMtfSnapshot(prev => {
          if (!alive || prev.symbol !== selectedSymbol) return prev;
          return { symbol: selectedSymbol, bars: { ...prev.bars, [ribbonTf(t)]: accepted } };
        });
      }
      state.retryAt = !bars && retryable && state.attempts < 2 ? Date.now() + retryMs : Infinity;
    }
    function runDue() {
      if (!alive) return;
      const now = Date.now();
      const jobs: Array<{ t: PocTimeframe; state: RefreshState; boundary: number }> = [];
      const expired: PocTimeframe[] = [];
      for (const t of POC_TIMEFRAMES) {
        const state = states.get(t)!;
        const boundary = boundaryFor(t, now);
        if (state.inFlight) {
          // A hung/slow previous request must not keep an old trend looking current.
          if (boundary > state.clearedBoundary) { expired.push(t); state.clearedBoundary = boundary; }
          continue;
        }
        if (boundary > state.boundary) {
          state.boundary = boundary;
          state.attempts = 0;
          state.retryAt = Infinity;
          if (boundary > state.clearedBoundary) { expired.push(t); state.clearedBoundary = boundary; }
        } else if (boundary !== state.boundary || now < state.retryAt) continue;
        state.inFlight = true;
        state.attempts += 1;
        state.retryAt = Infinity;
        jobs.push({ t, state, boundary });
      }
      clearDue(expired);
      for (const { t, state, boundary } of jobs) void refreshOne(t, state, boundary);
    }
    runDue();
    // Cheap clock check only; no HTTP requests between actual close boundaries.
    const timer = window.setInterval(runDue, 1000);
    const onVisible = () => { if (document.visibilityState === "visible") runDue(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      alive = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [selectedSymbol, source, ribbonEnabled, ribbonSettings.dashboard]);

  const selected = React.useMemo(
    () => rows.find((r) => r.symbol === selectedSymbol) ?? rows[0],
    [rows, selectedSymbol]
  );

  // Load a deeper history only for the chart currently opened by the user.
  // This is intentionally separate from the 150-symbol scanner batch (300 bars).
  React.useEffect(() => {
    let alive = true;
    const symbol = selected?.symbol?.toUpperCase();
    if (!symbol) return;
    const limit = CHART_HISTORY_LIMIT[tf];
    const cacheKey = candleCacheKey(symbol, tf);
    const step = TIMEFRAME_SECONDS[tf];

    // The collector can return a stale PostgreSQL-only response for a large
    // history request while a small recent-window request succeeds. Always
    // refresh a small window independently, and never rewind a newer cache.
    const publish = (incoming: Candle[], label: string) => {
      if (!alive || !incoming.length) return;
      const existing = candlesCache.current.get(cacheKey) ?? [];
      const newestIncoming = Number(incoming[incoming.length - 1].time);
      const newestExisting = Number(existing[existing.length - 1]?.time ?? 0);
      // An older archive or temporarily degraded response cannot replace LIVE.
      if (label !== "archive" && newestExisting > newestIncoming + step * 3) return;
      const merged = new Map<number, Candle>();
      for (const candle of existing) merged.set(Number(candle.time), candle);
      for (const candle of incoming) {
        const timestamp = Number(candle.time);
        if (label !== "archive" || !merged.has(timestamp)) merged.set(timestamp, candle);
      }
      const ordered = [...merged.values()]
        .sort((a, b) => Number(a.time) - Number(b.time))
        .slice(-limit);
      candlesCache.current.set(cacheKey, ordered);
      setChartHistoryVersion((v) => v + 1);
    };

    const requestRecent = async () => {
      // Unique request key bypasses the 8s shared cache; the API itself still
      // uses no-store. Only the actively selected instrument is polled.
      const params = new URLSearchParams({
        symbol,
        interval: MARKET_INTERVAL[tf],
        limit: "100",
        _refresh: String(Date.now()),
      });
      const data = await fetchSharedMarketCandles(params);
      if (!alive || !Array.isArray(data?.values)) return;
      const candles = parseMarketCandleValues(data.values);
      publish(candles, "recent");
    };

    void requestRecent().catch((error) => console.warn(`[CHART LATEST] ${symbol} ${tf}:`, error));
    void fetchAutoCandles(symbol, tf, source, 500)
      .then((result) => publish(result.candles, "recent"))
      .catch((error) => console.warn(`[CHART RECENT] ${symbol} ${tf}:`, error));
    void fetchAutoCandles(symbol, tf, source, limit)
      .then((result) => publish(result.candles, "archive"))
      .catch((error) => console.warn(`[CHART ARCHIVE] ${symbol} ${tf}:`, error));

    const refreshId = window.setInterval(() => {
      void requestRecent().catch((error) => console.warn(`[CHART REFRESH] ${symbol} ${tf}:`, error));
    }, 20_000);
    return () => {
      alive = false;
      window.clearInterval(refreshId);
    };
  }, [selected?.symbol, tf, source]);

  // Live candle from the same-origin health proxy. The collector currently exposes
  // latestTicks in /health, while the old per-symbol SSE URL returns 404/CORS.
  const [liveState, setLiveState] = React.useState<{key: string; candle: Candle | null}>({key: "", candle: null});
  const liveKey = `${selected?.symbol?.toUpperCase()}|${tf}`;
  const liveCandle = liveState.key === liveKey ? liveState.candle : null;

  React.useEffect(() => {
    setLiveState({key: liveKey, candle: null});
    const setLiveCandle = (update: (prev: Candle | null) => Candle | null) => setLiveState(prev => ({key: liveKey, candle: update(prev.key === liveKey ? prev.candle : null)}));

    const symbol = selected?.symbol?.toUpperCase();
    if (!symbol) return;

    let alive = true;
    const intervalSeconds: Record<Timeframe, number> = {
      M1: 60,
      M5: 300,
      M15: 900,
      M30: 1800,
      H1: 3600,
      H4: 14400,
      D1: 86400,
    };
    const bucketSize = intervalSeconds[tf];

    // V3 SMOOTH LIVE: coalesce a burst of provider ticks into at most one React
    // state update per animation frame. The newest price is never delayed by a
    // polling timer and SSE stays fully real-time; this only prevents the huge
    // scanner page from re-rendering multiple times inside the same browser frame.
    let rafId: number | null = null;
    let queuedTick: { price: number; rawTimestamp: number } | null = null;

    const commitTick = (price: number, rawTimestamp: number) => {
      const timestampMs = rawTimestamp < 10_000_000_000 ? rawTimestamp * 1000 : rawTimestamp;
      const tickSeconds = Math.floor(timestampMs / 1000);
      const bucketTime = (Math.floor(tickSeconds / bucketSize) * bucketSize) as UTCTimestamp;

      setLiveCandle((prev) => {
        const cacheKey = candleCacheKey(symbol, tf);
        const history = candlesCache.current.get(cacheKey) ?? [];

        // Ignore delayed/out-of-order SSE ticks; never rewind the live bucket.
        if (prev && Number(bucketTime) < Number(prev.time)) return prev;
        const newestHistory = history[history.length - 1];
        if (newestHistory && Number(bucketTime) < Number(newestHistory.time)) return prev;

        if (prev && Number(prev.time) === Number(bucketTime)) {
          return { ...prev, high: Math.max(prev.high, price), low: Math.min(prev.low, price), close: price };
        }

        if (prev && Number(prev.time) < Number(bucketTime)) {
          const withoutPrev = history.filter((c) => Number(c.time) !== Number(prev.time));
          candlesCache.current.set(
            cacheKey,
            [...withoutPrev, prev].sort((a, b) => Number(a.time) - Number(b.time)).slice(-CHART_HISTORY_LIMIT[tf])
          );
        }

        const currentHistory = candlesCache.current.get(cacheKey) ?? history;
        const last = currentHistory[currentHistory.length - 1];
        if (last && Number(last.time) === Number(bucketTime)) {
          return { ...last, high: Math.max(last.high, price), low: Math.min(last.low, price), close: price };
        }

        return { time: bucketTime, open: price, high: price, low: price, close: price, volume: 0 };
      });
    };

    const applyTick = (price: number, rawTimestamp: number) => {
      queuedTick = { price, rawTimestamp };
      if (rafId != null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        const tick = queuedTick;
        queuedTick = null;
        if (!alive || !tick) return;
        commitTick(tick.price, tick.rawTimestamp);
      });
    };

    // Live chart data comes directly from the Railway Master Collector over SSE.
    // This replaces the old /api/market_health polling every 500 ms (120 Vercel requests/minute).
    const baseUrl = (process.env.NEXT_PUBLIC_US30_LIVE_URL ?? "").replace(/\/$/, "");
    let source: EventSource | null = null;

    if (baseUrl) {
      source = new EventSource(`${baseUrl}/api/market/${symbol.toLowerCase()}/stream`);
      source.addEventListener("tick", (event) => {
        try {
          const rawTick = JSON.parse((event as MessageEvent).data);
          const price = Number(rawTick?.price);
          const timestampMs = Number(rawTick?.timestamp);
          if (!alive || !Number.isFinite(price) || price <= 0 || !Number.isFinite(timestampMs)) return;
          applyTick(price, timestampMs);
        } catch {
          // Ignore a malformed tick; EventSource will keep the stream alive/reconnect automatically.
        }
      });
    }

    return () => {
      alive = false;
      source?.close();
      if (rafId != null) window.cancelAnimationFrame(rafId);
      rafId = null;
      queuedTick = null;
    };
  }, [selected?.symbol, tf]);

  if (!selected) return null;

  // Read the current cache on every render.
  // The old useMemo could keep the previous timeframe candles because
  // candlesCache is a mutable ref and lastSync is not updated by refresh().
  // rows/tf changes already re-render this component, so the chart now receives
  // the freshly fetched OHLC for M1/M5/M15/M30/H1/H4/D1.
  void chartHistoryVersion;
  const cachedSelectedCandles = candlesCache.current.get(candleCacheKey(selected.symbol, tf)) ?? emptyHistoryRef.current;
  // Preserve all genuine historical candles across gaps. The chart library
  // represents missing timestamps as gaps; never synthesize OHLC bars.
  // Previously this code discarded everything before the last >3-bucket gap,
  // making M1 history disappear even while PostgreSQL still returned it.
  if (sortedHistoryRef.current?.source !== cachedSelectedCandles) {
    sortedHistoryRef.current = { source: cachedSelectedCandles, sorted: [...cachedSelectedCandles].filter(c => Number.isFinite(Number(c.time))).sort((a,b) => Number(a.time)-Number(b.time)) };
  }
  const selectedCandles = sortedHistoryRef.current!.sorted;

  // RENKO ma własne źródło danych niezależne od głównego interwału wykresu.
  // CURRENT/AUTO = aktualny TF, dzięki czemu Renko zachowuje ten sam czas i live tick co wykres.
  React.useEffect(() => {
    let alive = true;

    async function refreshRenkoCandles() {
      if (!renko) {
        if (alive) setRenkoHistory({key: "", candles: []});
        return;
      }

      const renkoTf: Timeframe =
        renkoSource === "M5"
          ? "M5"
          : renkoSource === "M1"
            ? "M1"
            : tf;

      // Jeżeli Renko ma korzystać dokładnie z aktualnego TF,
      // nie robimy drugiego requestu.
      if (renkoTf === tf) {
        if (alive) setRenkoLoading(false);
        return;
      }

      try {
        setRenkoLoading(true);
        const result = await fetchAutoCandles(selected.symbol, renkoTf, source, renkoTf === "M1" ? 10_080 : 300);
        if (!alive) return;
        setRenkoHistory({key: `${selected.symbol}|${renkoTf}|${source}`, candles: result.candles ?? []});
      } catch (error) {
        console.error("RENKO SOURCE ERROR:", error);
        if (alive) setRenkoHistory({key: "", candles: []});
      } finally {
        if (alive) setRenkoLoading(false);
      }
    }

    void refreshRenkoCandles();

    // SSE drives live price; full alternate-TF Renko history only needs periodic resync.
    const id = window.setInterval(() => {
      void refreshRenkoCandles();
    }, 15 * 60 * 1000);

    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, [
    renko,
    renkoSource,
    tf,
    selected.symbol,
    source,
    lastSync,
  ]);


  // RENKO LIVE: gdy źródłem jest aktualny interwał, dokładamy bieżącą świecę
  // budowaną z ticków SSE. Dzięki temu cegły Renko aktualizują się na żywo
  // po przełączeniu M1 / M5 / M15 / M30 / H1 / H4 / D1, zamiast czekać
  // wyłącznie na cykliczny refresh danych historycznych.
  const effectiveRenkoCandles = React.useMemo(() => {
    const renkoTf: Timeframe =
      renkoSource === "M5" ? "M5" : renkoSource === "M1" ? "M1" : tf;

    const base = renkoTf === tf ? selectedCandles : renkoHistory.key === `${selected.symbol}|${renkoTf}|${source}` ? renkoHistory.candles : [];
    if (renkoTf !== tf || !liveCandle || !base.length) return base;

    const next = [...base];
    const last = next[next.length - 1];

    if (last && Number(last.time) === Number(liveCandle.time)) {
      next[next.length - 1] = liveCandle;
    } else {
      next.push(liveCandle);
    }

    return next;
  }, [renkoSource, tf, selectedCandles, renkoHistory, liveCandle, selected.symbol, source]);

  const selectedLiveForScanRef = React.useRef<Candle | null>(null);
  selectedLiveForScanRef.current = liveCandle;
  const selectedLiveBucket = liveCandle?.time;
  const selectedIsLive = masterHealthLoaded && masterLiveSymbols.has(selected.symbol.toUpperCase());
  const selectedScanRecent = !!selected.autoScanAt &&
    Date.now() - selected.autoScanAt <= AUTO_SCAN_PROOF_TTL_MS;

  // Same 4/4 calculation for the selected chart, updated on a new candle
  // rather than waiting five minutes or recalculating on every live tick.
  const selectedAutoResult = React.useMemo<AutoScanResult | undefined>(() => {
    if (!scannerEnabled || selected.tradeActive || !selectedIsLive || !selectedScanRecent || selected.tf !== tf) return undefined;
    const input = selectedCandles.slice(-300);
    const live = selectedLiveForScanRef.current;
    const last = input[input.length - 1];
    if (live && (!last || Number(live.time) > Number(last.time))) input.push(live);
    else if (live && last && Number(live.time) === Number(last.time)) input[input.length - 1] = live;
    return evaluateAutoScanner(selected.symbol, tf, input.slice(-300), selected.liquidity);
  }, [scannerEnabled, selected.tradeActive, selectedIsLive, selectedScanRecent, selected.tf, selected.symbol, tf, selectedCandles, selectedLiveBucket, selected.liquidity]);

  const selectedAutoRow: Row = selectedAutoResult ? {
    ...selected, ...selectedAutoResult,
    levels: selectedAutoResult.levels,
    signalCandleTime: selectedAutoResult.signalCandleTime,
    autoReadyProof: selectedAutoResult.autoReadyProof,
    status: selectedAutoResult.autoReadyProof ? "READY" : "CLOSE",
    side: selectedAutoResult.autoReadyProof?.side,
  } : selected;
  const currentAutoReady = !selected.tradeActive && !!selectedAutoResult?.autoReadyProof &&
    scannerEnabled && selectedIsLive && selectedScanRecent &&
    hasStrictAutoReady(selectedAutoRow, tf);

  const activePreviewTrade = activeTrades.find((t) =>
    t.id === previewTrade?.id &&
    confirmedAutoTrade(t) &&
    t.instrument.toUpperCase() === selected.symbol.toUpperCase() &&
    (!t.tf || t.tf.toUpperCase() === tf)
  );
  const previewLevels = React.useMemo<Levels | undefined>(() => {
    if (!activePreviewTrade) return undefined;
    const t = activePreviewTrade;
    const risk = Math.abs(t.entry - t.sl);
    if (!Number.isFinite(risk)) return undefined;
    return {
      side: t.direction, entry: t.entry, sl: t.sl,
      tps: [t.tp1, t.tp2, t.tp3],
      rr: risk > 0 ? Math.abs(t.tp2 - t.entry) / risk : 0,
      zones: [],
    };
  }, [activePreviewTrade]);
  const hasConfirmedActiveTrade =
    !!selected.tradeActive &&
    !!selected.levels &&
    activeTrades.some((t) =>
      confirmedAutoTrade(t) &&
      t.instrument.toUpperCase() === selected.symbol.toUpperCase() &&
      t.direction === selected.side &&
      t.entry === selected.levels?.entry &&
      t.sl === selected.levels?.sl
    );
  // This is the single source of levels sent to the chart. The gate never
  // authorizes a new zone on FORMATIONS, stale data, or fewer than four checks.
  const scannerChartLevels = previewLevels ??
    (hasConfirmedActiveTrade ? selected.levels : undefined);
  const displayConfirmationCount = (hasConfirmedActiveTrade || previewLevels) ? 4 :
    selected.tradeActive ? 0 : selectedAutoResult?.confirmationCount ?? 0;
  const displayConfirmationSide = (hasConfirmedActiveTrade || previewLevels)
    ? scannerChartLevels?.side ?? null : selectedAutoResult?.confirmationSide ?? null;
  const highlightTime: UTCTimestamp | null = hasConfirmedActiveTrade ? selected.hammerTime ?? null : null;

  const exportClosedTradesToXlsx = React.useCallback(() => {
    if (!closedTrades.length) return;

    const reportDate = new Intl.DateTimeFormat("pl-PL", {
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
    }).format(new Date());

    const sortedTrades = [...closedTrades].sort((a, b) =>
      String(b.date).localeCompare(String(a.date))
    );

    const getStatus = (t: any) =>
      typeof t.status === "object" ? t.status?.status : t.status;

    const totalTrades = sortedTrades.length;

    // Target reach stats (cumulative):
    const tp1Reached = sortedTrades.filter((t) => {
      const s = getStatus(t);
      return Boolean(t.tp1Hit) || s === "TP1_BE" || s === "TP2" || s === "TP3";
    }).length;

    const tp2Reached = sortedTrades.filter((t) => {
      const s = getStatus(t);
      return Boolean(t.tp2Hit) || s === "TP2" || s === "TP3";
    }).length;

    const tp3Reached = sortedTrades.filter((t) => getStatus(t) === "TP3").length;
    const distance = (t: ClosedTrade) => resultDistanceForTrade(t);
    const outcome = (t: ClosedTrade) => { const d = distance(t); return d == null ? "BRAK DANYCH" : d > 0 ? "ZYSK" : d < 0 ? "STRATA" : "BE"; };
    const beCount = sortedTrades.filter(t => outcome(t) === "BE").length;
    const slCount = sortedTrades.filter(t => outcome(t) === "STRATA").length;
    const profitableTrades = sortedTrades.filter(t => outcome(t) === "ZYSK").length;
    const successRate = totalTrades ? profitableTrades / totalTrades : 0;
    const beRate = totalTrades ? beCount / totalTrades : 0;
    const slRate = totalTrades ? slCount / totalTrades : 0;
    const tp1Rate = totalTrades ? tp1Reached / totalTrades : 0;
    const tp2Rate = totalTrades ? tp2Reached / totalTrades : 0;
    const tp3Rate = totalTrades ? tp3Reached / totalTrades : 0;
    // Add signed R, not the number of winners or touched milestones.
    const allR = sortedTrades.map(t => {
      if (t.resultR != null && Number.isFinite(t.resultR)) return t.resultR;
      const d = distance(t), risk = Math.abs(t.entry - t.sl);
      return d == null || !Number.isFinite(risk) || risk <= 0 ? null : d / risk;
    });
    const sumR = allR.reduce<number>((n,r) => n + (r ?? 0), 0);
    const isProfitable = !allR.some(r => r == null) && sumR > 0;
    const assessment = allR.some(r => r == null) ? "BRAK DANYCH" : sumR > 0 ? "DODATNI R" : sumR < 0 ? "UJEMNY R" : "ZERO R";

    const tradeRows = sortedTrades.map((t) => {
      const result = outcome(t);

      const dateValue = (() => {
        try {
          return new Date(t.date).toISOString().slice(0, 16).replace("T", " ");
        } catch {
          return String(t.date ?? "");
        }
      })();

      return [
        dateValue,
        t.instrument,
        t.direction,
        formatTradePrice(t.instrument, t.entry),
        formatTradePrice(t.instrument, t.tp1),
        formatTradePrice(t.instrument, t.tp2),
        formatTradePrice(t.instrument, t.tp3),
        formatTradePrice(t.instrument, t.sl),
        result,
      ];
    });

    const rows: (string | number)[][] = [
      ["FX TRADE", "", "", "", "TRADE LOG", "", "", "", ""],
      ["PROFESSIONAL TRADING", "", "", "", "CLOSED TRADES PERFORMANCE REPORT", "", "", "", ""],
      ["Data raportu", reportDate, "", "", "", "", "", "", ""],
      [],
      ["PODSUMOWANIE", "", "", "", "", "", "", "", ""],
      ["WSZYSTKIE TRADE'Y", totalTrades, "", "TP1 OSIĄGNIĘTE", tp1Reached, "", "TP1 %", tp1Rate, ""],
      ["ZYSKOWNE TRADE'Y", profitableTrades, "", "TP2 OSIĄGNIĘTE", tp2Reached, "", "TP2 %", tp2Rate, ""],
      ["BREAK EVEN", beCount, "", "TP3 OSIĄGNIĘTE", tp3Reached, "", "TP3 %", tp3Rate, ""],
      ["STRATNE / SL", slCount, "", "SKUTECZNOŚĆ", successRate, "", "SL %", slRate, ""],
      ["OCENA WYNIKU", assessment, "", "DEFINICJA", "Zyskowny = wynik > 0", "", "BE %", beRate, ""],
      [],
      ["CLOSED TRADES", "", "", "", "", "", "", "", ""],
      ["Data", "Instrument", "Kierunek", "Wejście", "TP1", "TP2", "TP3", "SL", "Wynik"],
      ...tradeRows,
    ];

    const summaryStart = rows.length + 1;

    rows.push(
      [],
      ["STATYSTYKI KOŃCOWE", "", "", "", "", "", "", "", ""],
      ["Metryka", "Ilość", "Procent", "", "Metryka", "Ilość", "Procent", "", ""],
      ["TP1 osiągnięte", tp1Reached, tp1Rate, "", "Zyskowne trady", profitableTrades, successRate, "", ""],
      ["TP2 osiągnięte", tp2Reached, tp2Rate, "", "Break Even", beCount, beRate, "", ""],
      ["TP3 osiągnięte", tp3Reached, tp3Rate, "", "SL / Strata", slCount, slRate, "", ""],
      ["Skuteczność", profitableTrades, successRate, "", "Ocena", assessment, "", "", ""],
      [],
      ["Jak liczymy skuteczność?", "", "", "", "", "", "", "", ""],
      [
        "Każdy trade liczymy raz. TP1 bez realizacji częściowej nie jest zyskiem. BE = 0, skuteczność = dodatnie wyniki / wszystkie trade’y. Wynik R brutto, bez kosztów.",
        "",
        "",
        "",
        "",
        "",
        "",
        "",
        "",
      ]
    );

    const ws = XLSX.utils.aoa_to_sheet(rows);

    ws["!cols"] = [
      { wch: 22 },
      { wch: 16 },
      { wch: 15 },
      { wch: 16 },
      { wch: 18 },
      { wch: 16 },
      { wch: 16 },
      { wch: 16 },
      { wch: 18 },
    ];

    ws["!merges"] = [
      { s: { r: 0, c: 0 }, e: { r: 0, c: 3 } },
      { s: { r: 0, c: 4 }, e: { r: 0, c: 8 } },
      { s: { r: 1, c: 0 }, e: { r: 1, c: 3 } },
      { s: { r: 1, c: 4 }, e: { r: 1, c: 8 } },
      { s: { r: 4, c: 0 }, e: { r: 4, c: 8 } },
      { s: { r: 11, c: 0 }, e: { r: 11, c: 8 } },
      { s: { r: summaryStart, c: 0 }, e: { r: summaryStart, c: 8 } },
      { s: { r: summaryStart + 7, c: 0 }, e: { r: summaryStart + 7, c: 8 } },
      { s: { r: summaryStart + 8, c: 0 }, e: { r: summaryStart + 8, c: 8 } },
    ];

    const BG = "06192E";
    const PANEL = "0B315C";
    const PANEL2 = "0A2749";
    const PANEL3 = "0D3159";
    const CYAN = "22D3EE";
    const WHITE = "FFFFFF";
    const TEXT = "E0F2FE";
    const MUTED = "94A3B8";
    const GREEN = "34D399";
    const BLUE = "60A5FA";
    const YELLOW = "FACC15";
    const RED = "FB7185";
    const BORDER = "1E5A87";

    const border = {
      top: { style: "thin", color: { rgb: BORDER } },
      bottom: { style: "thin", color: { rgb: BORDER } },
      left: { style: "thin", color: { rgb: BORDER } },
      right: { style: "thin", color: { rgb: BORDER } },
    };

    for (let r = 0; r < rows.length; r += 1) {
      for (let c = 0; c < 9; c += 1) {
        const ref = XLSX.utils.encode_cell({ r, c });
        if (!ws[ref]) ws[ref] = { t: "s", v: "" };
        ws[ref].s = {
          fill: { fgColor: { rgb: BG } },
          font: { color: { rgb: TEXT }, sz: 10 },
          alignment: { vertical: "center" },
        };
      }
    }

    ws["A1"].s = {
      fill: { fgColor: { rgb: BG } },
      font: { color: { rgb: CYAN }, bold: true, sz: 24 },
      alignment: { horizontal: "left", vertical: "center" },
    };

    ws["E1"].s = {
      fill: { fgColor: { rgb: BG } },
      font: { color: { rgb: WHITE }, bold: true, sz: 22 },
      alignment: { horizontal: "center", vertical: "center" },
    };

    ws["A2"].s = {
      fill: { fgColor: { rgb: BG } },
      font: { color: { rgb: MUTED }, bold: true, sz: 9 },
      alignment: { horizontal: "left" },
    };

    ws["E2"].s = {
      fill: { fgColor: { rgb: BG } },
      font: { color: { rgb: CYAN }, italic: true, sz: 10 },
      alignment: { horizontal: "center" },
    };

    for (const ref of ["A3", "B3"]) {
      ws[ref].s = {
        fill: { fgColor: { rgb: PANEL2 } },
        font: { color: { rgb: ref === "B3" ? WHITE : MUTED }, bold: true },
        alignment: { horizontal: "center", vertical: "center" },
        border,
      };
    }

    for (const ref of ["A5", "A12"]) {
      ws[ref].s = {
        fill: { fgColor: { rgb: PANEL } },
        font: { color: { rgb: WHITE }, bold: true, sz: 13 },
        alignment: { horizontal: "center", vertical: "center" },
        border: {
          bottom: { style: "medium", color: { rgb: CYAN } },
        },
      };
    }

    // Top summary blocks.
    for (let r = 5; r <= 9; r += 1) {
      for (let c = 0; c < 9; c += 1) {
        const ref = XLSX.utils.encode_cell({ r, c });
        ws[ref].s = {
          fill: { fgColor: { rgb: r % 2 === 0 ? PANEL2 : PANEL3 } },
          font: { color: { rgb: TEXT }, bold: true, sz: 10 },
          alignment: { horizontal: "center", vertical: "center" },
          border,
        };
      }
    }

    const topValueColors: Record<string, string> = {
      B6: WHITE,
      B7: GREEN,
      B8: YELLOW,
      B9: RED,
      B10: isProfitable ? GREEN : RED,
      E6: GREEN,
      E7: BLUE,
      E8: GREEN,
      E9: GREEN,
      E10: CYAN,
      H6: GREEN,
      H7: BLUE,
      H8: GREEN,
      H9: RED,
      H10: YELLOW,
    };

    Object.entries(topValueColors).forEach(([ref, color]) => {
      if (!ws[ref]) return;
      ws[ref].s = {
        ...ws[ref].s,
        font: { color: { rgb: color }, bold: true, sz: 12 },
      };
    });

    for (const ref of ["H6", "H7", "H8", "E9", "H9", "H10"]) {
      if (ws[ref] && typeof ws[ref].v === "number") {
        ws[ref].z = "0.0%";
      }
    }

    // Table header.
    for (let c = 0; c < 9; c += 1) {
      const ref = XLSX.utils.encode_cell({ r: 12, c });
      ws[ref].s = {
        fill: { fgColor: { rgb: PANEL } },
        font: { color: { rgb: WHITE }, bold: true, sz: 10 },
        alignment: { horizontal: "center", vertical: "center" },
        border,
      };
    }

    const firstTradeRow = 13;
    const lastTradeRow = firstTradeRow + sortedTrades.length - 1;

    for (let r = firstTradeRow; r <= lastTradeRow; r += 1) {
      for (let c = 0; c < 9; c += 1) {
        const ref = XLSX.utils.encode_cell({ r, c });
        ws[ref].s = {
          fill: { fgColor: { rgb: r % 2 === 0 ? PANEL2 : PANEL3 } },
          font: { color: { rgb: TEXT }, sz: 9 },
          alignment: {
            horizontal: c <= 2 || c === 8 ? "center" : "right",
            vertical: "center",
          },
          border: {
            bottom: { style: "thin", color: { rgb: BORDER } },
          },
        };
      }

      const sideRef = XLSX.utils.encode_cell({ r, c: 2 });
      const side = String(ws[sideRef]?.v ?? "");
      ws[sideRef].s = {
        ...ws[sideRef].s,
        font: {
          color: { rgb: side === "BUY" ? GREEN : RED },
          bold: true,
        },
      };

      const resultRef = XLSX.utils.encode_cell({ r, c: 8 });
      const result = String(ws[resultRef]?.v ?? "");
      ws[resultRef].s = {
        ...ws[resultRef].s,
        font: {
          bold: true,
          color: {
            rgb:
              result === "ZYSK"
                ? GREEN
                : result === "BE"
                  ? YELLOW
                  : RED,
          },
        },
      };
    }

    // Bottom stats.
    const summaryTitleRow = summaryStart;
    const summaryHeaderRow = summaryStart + 1;
    const summaryDataStart = summaryStart + 2;
    const summaryDataEnd = summaryStart + 5;

    for (let c = 0; c < 9; c += 1) {
      const ref = XLSX.utils.encode_cell({ r: summaryTitleRow, c });
      ws[ref].s = {
        fill: { fgColor: { rgb: PANEL } },
        font: { color: { rgb: WHITE }, bold: true, sz: 13 },
        alignment: { horizontal: "center", vertical: "center" },
        border: {
          top: { style: "medium", color: { rgb: CYAN } },
          bottom: { style: "medium", color: { rgb: CYAN } },
        },
      };
    }

    for (let c = 0; c < 9; c += 1) {
      const ref = XLSX.utils.encode_cell({ r: summaryHeaderRow, c });
      ws[ref].s = {
        fill: { fgColor: { rgb: PANEL2 } },
        font: { color: { rgb: MUTED }, bold: true, sz: 9 },
        alignment: { horizontal: "center", vertical: "center" },
        border,
      };
    }

    for (let r = summaryDataStart; r <= summaryDataEnd; r += 1) {
      for (let c = 0; c < 9; c += 1) {
        const ref = XLSX.utils.encode_cell({ r, c });
        ws[ref].s = {
          fill: { fgColor: { rgb: r % 2 === 0 ? PANEL3 : PANEL2 } },
          font: { color: { rgb: TEXT }, bold: true, sz: 10 },
          alignment: { horizontal: "center", vertical: "center" },
          border,
        };
      }

      for (const c of [2, 6]) {
        const ref = XLSX.utils.encode_cell({ r, c });
        if (typeof ws[ref]?.v === "number") ws[ref].z = "0.0%";
      }
    }

    // Final assessment.
    const ratingRow = summaryStart + 5;
    const ratingRef = XLSX.utils.encode_cell({ r: ratingRow, c: 5 });
    if (ws[ratingRef]) {
      ws[ratingRef].s = {
        ...ws[ratingRef].s,
        fill: { fgColor: { rgb: isProfitable ? "073B32" : "4A1522" } },
        font: {
          color: { rgb: isProfitable ? GREEN : RED },
          bold: true,
          sz: 13,
        },
      };
    }

    const infoTitleRow = summaryStart + 7;
    const infoTextRow = summaryStart + 8;

    for (const rr of [infoTitleRow, infoTextRow]) {
      for (let c = 0; c < 9; c += 1) {
        const ref = XLSX.utils.encode_cell({ r: rr, c });
        ws[ref].s = {
          fill: { fgColor: { rgb: BG } },
          font: {
            color: { rgb: rr === infoTitleRow ? CYAN : MUTED },
            bold: rr === infoTitleRow,
            sz: 9,
          },
          alignment: { horizontal: "left", vertical: "center", wrapText: true },
        };
      }
    }

    ws["!rows"] = Array.from({ length: rows.length }, (_, idx) => {
      if (idx === 0) return { hpt: 30 };
      if (idx === 1) return { hpt: 20 };
      if (idx === 4 || idx === 11 || idx === summaryTitleRow) return { hpt: 24 };
      if (idx >= 5 && idx <= 9) return { hpt: 26 };
      if (idx === 12 || idx === summaryHeaderRow) return { hpt: 22 };
      if (idx === infoTextRow) return { hpt: 36 };
      return { hpt: 18 };
    });

    ws["!freeze"] = { xSplit: 0, ySplit: 13 };

    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, ws, "Trade Log");

    const filenameDate = new Date().toISOString().slice(0, 10);
    XLSX.writeFile(workbook, `FX-TRADE-Trade-Log-${filenameDate}.xlsx`);
  }, [closedTrades]);



  

  return (
    <main
      className="min-h-[100dvh] w-full max-w-full space-y-3 overflow-x-hidden bg-[#041325] bg-cover bg-center bg-fixed bg-no-repeat px-2 py-2 text-sky-50 sm:space-y-4 sm:px-3 sm:py-3 xl:px-4 xl:py-4"
      style={{
        backgroundImage:
          "linear-gradient(rgba(2, 14, 34, 0.48), rgba(2, 18, 42, 0.58)), url('/images/fx-scanner-bg.png')",
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-1.5 sm:gap-2">
        <div>
          <h1 className="text-lg font-extrabold tracking-tight text-white drop-shadow-[0_0_16px_rgba(56,189,248,.20)] sm:text-xl md:text-2xl xl:text-3xl">Skaner rynku</h1>
        </div>

        <div className="flex items-center gap-2">
          <Pill className="border-sky-300/20 bg-[#0b315c]/80 text-sky-100 shadow-[inset_0_1px_0_rgba(255,255,255,.05)]">Market Scanner</Pill>

          <button
            onClick={() => setScannerEnabled((v) => !v)}
            className={cn(
              "rounded-xl border px-2.5 py-1.5 text-[10px] font-semibold transition sm:px-3 sm:py-2 sm:text-xs xl:rounded-2xl xl:text-sm",
              scannerEnabled
                ? "border-emerald-300/30 bg-emerald-500/20 text-emerald-100 shadow-[0_0_16px_rgba(16,185,129,.16)]"
                : "border-red-300/30 bg-red-500/20 text-red-100"
            )}
            type="button"
          >
            {scannerEnabled ? "SCANNER ON" : "SCANNER OFF"}
          </button>
        </div>
      </div>

      <div className="flex w-full min-w-0 flex-col gap-3 xl:flex-row xl:gap-4">
        <Card className="w-full min-w-0 shrink-0 overflow-hidden border-sky-300/20 xl:w-[380px] bg-[linear-gradient(180deg,rgba(20,74,128,.96)_0%,rgba(12,54,101,.96)_52%,rgba(8,40,78,.98)_100%)] shadow-[0_18px_45px_rgba(0,10,35,.34),0_0_28px_rgba(14,165,233,.10),inset_0_1px_0_rgba(255,255,255,.06)]" style={{ height: panelH }}>
          <CardContent className="flex h-full flex-col gap-1.5 p-2.5 sm:gap-2 sm:p-3 xl:gap-3 xl:p-5">
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="text-sm font-black tracking-[0.08em] text-white xl:text-base">MARKET WATCH</p>
                <p className="text-[10px] text-sky-100/45 xl:text-xs">{filteredRows.length} instruments</p>
              </div>
              <div className="text-right text-[10px] text-sky-100/45 xl:text-xs">
                {loading ? "Sync…" : lastSync ? `Sync: ${formatSyncUTC(lastSync)}` : "—"}
              </div>
            </div>

            <div className="relative">
              <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sky-100/35">⌕</span>
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Szukaj EURUSD, BTC..."
                className="w-full rounded-xl border border-sky-300/20 bg-[#061c37]/85 py-2 pl-8 pr-3 text-xs text-white outline-none placeholder:text-sky-100/30 focus:border-cyan-300/45 focus:ring-2 focus:ring-cyan-400/10 xl:py-2.5 xl:text-sm"
              />
            </div>

            <div className="grid grid-cols-5 gap-1 rounded-xl border border-sky-300/10 bg-[#061c37]/45 p-1">
              {MARKET_CATEGORY_LABELS.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => setMarketCategory(item.key)}
                  className={cn(
                    "rounded-lg px-1 py-1.5 text-[9px] font-extrabold transition xl:text-[10px]",
                    marketCategory === item.key
                      ? "border border-cyan-300/35 bg-sky-500/25 text-white shadow-[0_0_14px_rgba(14,165,233,.16)]"
                      : "border border-transparent text-sky-100/60 hover:bg-sky-400/10 hover:text-white"
                  )}
                >
                  {item.label}
                </button>
              ))}
            </div>

            <div className="grid grid-cols-1 gap-1.5">
              <button
                type="button"
                aria-pressed={marketCategory === "FAV"}
                onClick={() => setMarketCategory((prev) => (prev === "FAV" ? "ALL" : "FAV"))}
                className={cn(
                  "rounded-xl border px-2 py-2 text-[10px] font-extrabold transition xl:text-xs",
                  marketCategory === "FAV"
                    ? "border-amber-300/45 bg-amber-500/15 text-amber-200 shadow-[0_0_16px_rgba(245,158,11,.12)]"
                    : "border-sky-300/15 bg-[#0b315c]/75 text-sky-100/75 hover:border-amber-300/30 hover:text-amber-100"
                )}
              >
                ★ Ulubione <span className="opacity-60">({favorites.length})</span>
              </button>
            </div>

            <div className="grid grid-cols-[minmax(0,1fr)_28px_51px_40px_42px] gap-2 border-b border-sky-300/10 px-2 pb-1 text-[9px] font-bold uppercase tracking-wider text-sky-100/35 xl:text-[10px]">
              <span>Instrument</span><span>TF</span><span>Signal</span><span className="text-right">Setup</span><span className="text-right text-cyan-300">Sweep</span>
            </div>

            {error && (
              <div className="rounded-2xl border border-red-400/20 bg-red-500/10 px-4 py-3 text-sm text-red-100">
                {error}
              </div>
            )}

            <div className="min-h-0 flex-1 overflow-auto rounded-xl border border-sky-300/10 bg-[#061c37]/35 [scrollbar-width:thin]">
              {filteredRows.map((baseRow) => {
                const r = baseRow.symbol === selected.symbol && !baseRow.tradeActive
                  ? { ...selectedAutoRow,
                      confirmationCount: selectedAutoResult?.confirmationCount ?? 0,
                      confirmationSide: selectedAutoResult?.confirmationSide ?? null,
                      status: currentAutoReady ? "READY" as Status : "CLOSE" as Status }
                  : baseRow;
                const active = r.symbol === selectedSymbol;
                const isOffline = masterHealthLoaded && !masterLiveSymbols.has(r.symbol.toUpperCase());
                // BUY/SELL = komplet 4/4 + Setup Score minimum 70%.
                // 4/4 przy wyniku poniżej 70% nadal pokazuje WAIT.
                const scannerOn =
                  !isOffline &&
                  (r.tradeActive
                    ? r.confirmationCount === 4 && !!r.levels && r.status === "READY" &&
                      activeTrades.some((t) => confirmedAutoTrade(t) && t.instrument.toUpperCase() === r.symbol.toUpperCase() &&
                        t.direction === r.side && t.entry === r.levels?.entry && t.sl === r.levels?.sl)
                    : false);
                const waitLiquidity =
                  !isOffline &&
                  (r.confirmationCount ?? 0) === 4 &&
                  !!r.confirmationSide &&
                  r.liquidity < LIQ_THRESHOLD_HIGH;
                const isFlashing = flashMapRef.current.has(r.symbol);
                const rowSide = scannerOn && r.tradeActive ? r.confirmationSide : null;

                return (
                  <div
                    key={r.symbol}
                    ref={(el) => {
                      rowRefs.current[r.symbol] = el;
                    }}
                    onClick={() => { setSelectedSymbol(r.symbol); setMarketWatchCenterRevision(v => v + 1); }}
                    className={cn(
                      "group grid cursor-pointer grid-cols-[minmax(0,1fr)_28px_51px_40px_42px] items-center gap-2 border-b border-sky-300/[0.07] px-2 py-1.5 text-[11px] transition last:border-b-0 xl:min-h-[36px] xl:px-2.5 xl:py-1.5 xl:text-xs",
                      active
                        ? "bg-cyan-400/15 shadow-[inset_3px_0_0_rgba(34,211,238,.9)]"
                        : "hover:bg-sky-400/[0.08]",
                      isFlashing && "bg-emerald-400/10 ring-1 ring-inset ring-emerald-400/35"
                    )}
                  >
                    <div className="flex min-w-0 items-center gap-1.5">
                      <button
                        type="button"
                        aria-label={favorites.includes(r.symbol) ? `Usuń ${r.symbol} z ulubionych` : `Dodaj ${r.symbol} do ulubionych`}
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleFavorite(r.symbol);
                        }}
                        className={cn(
                          "w-4 shrink-0 text-sm leading-none transition hover:scale-110",
                          favorites.includes(r.symbol) ? "text-amber-300" : "text-sky-100/35 hover:text-amber-200"
                        )}
                      >
                        {favorites.includes(r.symbol) ? "★" : "☆"}
                      </button>
                      <span className={cn("truncate font-bold", active ? "text-white" : "text-sky-50/90")}>{r.symbol}</span>
                      {r.tradeActive && r.side ? (
                        <span className="hidden h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-400 shadow-[0_0_7px_rgba(52,211,153,.75)] xl:block" title={`Aktywny setup ${r.side}`} />
                      ) : null}
                    </div>

                    <span className="text-center font-semibold text-sky-100/55">{r.tf ?? tf}</span>

                    <div className="flex justify-center">
                      {isOffline ? (
                        <span className="min-w-[50px] rounded-full border border-slate-300/10 bg-slate-300/[0.05] px-1.5 py-0.5 text-center text-[9px] font-black text-sky-100/30 xl:text-[10px]">OFFLINE</span>
                      ) : rowSide ? (
                        <span className={cn(
                          "min-w-[50px] rounded-full border px-1.5 py-0.5 text-center text-[9px] font-black xl:text-[10px]",
                          rowSide === "BUY"
                            ? "border-emerald-300/25 bg-emerald-500/20 text-emerald-200"
                            : "border-red-300/25 bg-red-500/20 text-red-200"
                        )}>
                          {rowSide}
                        </span>
                      ) : waitLiquidity ? (
                        <span className="min-w-[50px] rounded-full border border-amber-300/20 bg-amber-500/10 px-1.5 py-0.5 text-center text-[9px] font-black text-amber-200 xl:text-[10px]">WAIT</span>
                      ) : (
                        <span className="min-w-[50px] rounded-full border border-sky-300/10 bg-sky-300/[0.06] px-1.5 py-0.5 text-center text-[9px] font-bold text-sky-100/40 xl:text-[10px]">WAIT</span>
                      )}
                    </div>

                    <span className={cn(
                      "text-right font-black tabular-nums",
                      scannerOn ? "text-emerald-300" : waitLiquidity ? "text-amber-200" : "text-sky-100/55"
                    )}>
                      {isOffline ? 0 : Math.round(r.liquidity)}%
                    </span>
                    <span className="text-right text-[10px] font-black tabular-nums text-cyan-300" title="Liquidity Sweep Score 0–100; wynik informacyjny, nie prawdopodobieństwo wygranej">
                      {isOffline ? 0 : (r.sweepScore ?? 0)}%
                    </span>
                  </div>
                );
              })}

              {!filteredRows.length ? (
                <div className="px-3 py-8 text-center text-xs text-sky-100/40">Brak instrumentów dla wybranego filtra.</div>
              ) : null}
            </div>
          </CardContent>
        </Card>

        <div
          ref={rightPanelRef}
          className={cn(
            "w-full min-w-0 flex-1",
            landscapeFullscreen && "h-[100dvh] overflow-y-auto overflow-x-hidden [overflow-anchor:none] scroll-auto bg-[#071f3e] p-1"
          )}
        >
          <Card className={cn(
            "overflow-visible border-sky-300/18 bg-[linear-gradient(180deg,rgba(17,66,117,.94)_0%,rgba(10,48,91,.97)_45%,rgba(7,35,69,.98)_100%)] shadow-[0_18px_50px_rgba(0,10,35,.34),0_0_30px_rgba(14,165,233,.08),inset_0_1px_0_rgba(255,255,255,.05)]",
            landscapeFullscreen && "min-h-full rounded-xl"
          )}>
            <CardContent className={cn(
              "flex min-w-0 flex-col gap-2 p-2 sm:p-2.5 md:p-3 xl:gap-4 xl:p-5",
              landscapeFullscreen && "min-h-full gap-1 p-2 sm:p-2"
            )}>
              <div className="flex min-w-0 flex-col gap-2 sm:gap-3 xl:flex-row xl:items-center xl:justify-between">
                <div className="min-w-0">
                  <div className="mb-2 flex items-center justify-between gap-2 xl:mb-0 xl:inline-flex">
                    <h2 className="text-base font-extrabold tracking-tight text-white sm:text-lg xl:text-xl">{selected.symbol}</h2>
                  </div>

                  <div className="fx-indicator-toolbar flex w-full min-w-0 flex-wrap items-center overflow-visible">
{TIMEFRAMES.map((t) => (
                      <button data-fx-toolbar-control="true" aria-pressed={tf === t}
                        key={t}
                        onClick={() => setTf(t)}
                        className={cn(
                          "shrink-0 rounded-full border px-2 py-1 text-[10px] font-semibold transition sm:px-2.5 sm:text-xs xl:px-3 xl:text-sm",
                          tf === t
                            ? "border-cyan-300/45 bg-[linear-gradient(135deg,#0ea5e9_0%,#2563eb_100%)] text-white shadow-[0_0_18px_rgba(14,165,233,.22)]"
                            : "border-sky-300/15 bg-[#0b315c]/75 text-sky-100/75 hover:border-sky-300/30 hover:bg-[#12477f] hover:text-white"
                        )}
                        type="button"
                      >
                        {t}
                      </button>
                    ))}
<div data-fx-toolbar-poc="true" className="hidden max-w-full shrink-0 overflow-x-auto lg:block">
                      <PocMiniScanner
                        compact
                        state={pocScanner}
                        confirmationCount={displayConfirmationCount}
                        confirmationSide={displayConfirmationSide}
                        liquidity={selected.liquidity}
                      /></div>
                    <div data-fx-indicator="ema" className="fx-indicator-group" >
<button data-fx-toolbar-control="true" aria-pressed={emaState.some((cfg) => cfg.enabled)}
                      type="button"
              onClick={() => {
  setEmaState((prev) => {
    const anyEnabled = prev.some((cfg) => cfg.enabled);

    return prev.map((cfg) => ({
      ...cfg,
      enabled: !anyEnabled,
    }));
  });
}}
                      className={cn(
                        "shrink-0 inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1.5 text-[10px] font-semibold transition sm:ml-1 sm:gap-2 sm:px-3 sm:py-1 sm:text-sm",
                        emaState.some((cfg) => cfg.enabled) ? FX_GLOW_ON : FX_GLOW_OFF
                      )}
                    >
                      <Activity className="h-3.5 w-3.5" strokeWidth={2.2} /> EMA
                    </button>
<button data-fx-toolbar-gear="true"
  type="button" title="Ustawienia EMA" aria-label="Ustawienia EMA" aria-expanded={emaPanelOpen}
  onClick={(e) => {
  e.stopPropagation();
  setEmaPanelOpen((v) => !v);
}}
  className={cn(FX_GEAR_BASE, emaPanelOpen ? FX_GEAR_ON : FX_GEAR_OFF)}
>
  <GearIcon />
</button>
                    </div>
                    <div data-fx-indicator="ribbon" className="fx-indicator-group" >
<button data-fx-toolbar-control="true" type="button" aria-pressed={ribbonEnabled} onClick={() => setRibbonEnabled(v => !v)}
  title="FX TRADE Trend Ribbon PRO"
  className={cn("shrink-0 inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1.5 text-[10px] font-semibold sm:text-sm",ribbonEnabled?FX_GLOW_ON:FX_GLOW_OFF)}>
  <Waves className="h-3.5 w-3.5"/> RIBBON
</button>
<button data-fx-toolbar-gear="true" type="button" title="Ustawienia Trend Ribbon" aria-label="Ustawienia Trend Ribbon" aria-expanded={ribbonPanelOpen}
  onClick={() => setRibbonPanelOpen(v => !v)} className={cn(FX_GEAR_BASE,ribbonPanelOpen?FX_GEAR_ON:FX_GEAR_OFF)}><GearIcon/></button>
                    </div>
                    <div data-fx-indicator="bb" className="fx-indicator-group" ref={bbPanelWrapRef}>
<button data-fx-toolbar-control="true" aria-pressed={bbState.enabled}
    type="button"
    onClick={() => setBbState((p) => ({ ...p, enabled: !p.enabled }))}
    className={cn(
      "shrink-0 inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1.5 text-[10px] font-semibold transition sm:ml-1 sm:gap-2 sm:px-3 sm:py-1 sm:text-sm",
      bbState.enabled ? FX_GLOW_ON : FX_GLOW_OFF
    )}
  >
    <Activity className="h-3.5 w-3.5" strokeWidth={2.2} /> BB
  </button>
<button data-fx-toolbar-gear="true"
    type="button"
    title="Ustawienia Bollinger Bands"
    aria-label="Ustawienia Bollinger Bands"
    aria-expanded={bbPanelOpen}
    onClick={(e) => {
      e.stopPropagation();
      setBbPanelOpen((v) => !v);
    }}
    className={cn(FX_GEAR_BASE, bbPanelOpen ? FX_GEAR_ON : FX_GEAR_OFF)}
  >
    <GearIcon />
  </button>
                    </div>
                    <div data-fx-indicator="renko" className="fx-indicator-group" >
<button data-fx-toolbar-control="true" aria-pressed={renko}
                      type="button"
                      onClick={() => {
                        setRenko((v) => {
                          const next = !v;
                          if (next) setHeikinAshi(false);
                          return next;
                        });
                      }}
                      className={cn(
                        "shrink-0 inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1.5 text-[10px] font-semibold transition sm:ml-1 sm:gap-2 sm:px-3 sm:py-1 sm:text-sm",
                        renko ? FX_GLOW_ON : FX_GLOW_OFF
                      )}
                    >
                      <BarChart3 className="h-3.5 w-3.5" strokeWidth={2.2} /> RENKO
                    </button>
<button data-fx-toolbar-gear="true"
                      type="button" aria-label="Ustawienia Renko" aria-expanded={renkoPanelOpen}
                      onClick={() => {
                        setRenkoDraftMode(renkoBoxSize > 0 ? "MANUAL" : "AUTO");
                        setRenkoDraftBoxSize(renkoBoxSize > 0 ? renkoBoxSize : 0);
                        setRenkoDraftSource(renkoSource);
                        setRenkoDraftPmoFilter(renkoPmoFilter);
                        setRenkoPanelOpen(true);
                      }}
                      title="Ustawienia Renko"
                      className={cn(FX_GEAR_BASE, renkoPanelOpen ? FX_GEAR_ON : FX_GEAR_OFF)}
                    >
                      <GearIcon className="h-[18px] w-[18px]" />
                    </button>
                    </div>
                    <div data-fx-indicator="supertrend" className="fx-indicator-group" >
<button data-fx-toolbar-control="true" aria-pressed={supertrendEnabled}
                      type="button"
                      onClick={() => setSupertrendEnabled((v) => !v)}
                      title={
                        supertrendEnabled ? FX_GLOW_ON : FX_GLOW_OFF
                      }
                      className={cn(
                        "shrink-0 inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1.5 text-[10px] font-semibold transition sm:ml-1 sm:gap-2 sm:px-3 sm:py-1 sm:text-sm",
                        supertrendEnabled ? FX_GLOW_ON : FX_GLOW_OFF
                      )}
                    >
                      <Activity className="h-3.5 w-3.5" strokeWidth={2.2} /> SUPERTREND
                    </button>
<button data-fx-toolbar-gear="true"
                      type="button" aria-label="Ustawienia SuperTrend" aria-expanded={supertrendPanelOpen}
                      onClick={() => {
                        setSupertrendDraft({ ...supertrendSettings });
                        setSupertrendPanelOpen(true);
                      }}
                      title="Ustawienia SuperTrend"
                      className={cn(FX_GEAR_BASE, supertrendPanelOpen ? FX_GEAR_ON : FX_GEAR_OFF)}
                    >
                      <GearIcon className="h-[18px] w-[18px]" />
                    </button>
                    </div>
<button data-fx-toolbar-control="true" aria-pressed={heikinAshi}
                      type="button"
                      onClick={() => {
                        setHeikinAshi((v) => {
                          const next = !v;
                          if (next) setRenko(false);
                          return next;
                        });
                      }}
                      className={cn(
                        "shrink-0 inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1.5 text-[10px] font-semibold transition sm:ml-1 sm:gap-2 sm:px-3 sm:py-1 sm:text-sm",
                        heikinAshi ? FX_GLOW_ON : FX_GLOW_OFF
                      )}
                    >
                      <CandlestickChart className="h-3.5 w-3.5" strokeWidth={2.2} /> HA
                    </button>
                    <div data-fx-indicator="formations" className="fx-indicator-group" >
<button data-fx-toolbar-control="true" aria-pressed={patternsEnabled}
                      type="button"
                      onClick={() => setPatternsEnabled((v) => !v)}
                      title={patternsEnabled ? FX_GLOW_ON : FX_GLOW_OFF}
                      className={cn(
                        "shrink-0 inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1.5 text-[10px] font-semibold transition sm:ml-1 sm:gap-2 sm:px-3 sm:py-1 sm:text-sm",
                        patternsEnabled ? FX_GLOW_ON : FX_GLOW_OFF
                      )}
                    >
                      <Shapes className="h-3.5 w-3.5" strokeWidth={2.2} /> FORMACJE
                    </button>
<button data-fx-toolbar-gear="true" type="button" aria-label="Ustawienia formacji" aria-expanded={formationSettingsOpen}
                          title="Ustawienia formacji" onClick={toggleFormationV5Settings}
                          className={cn(FX_GEAR_BASE, formationSettingsOpen ? FX_GEAR_ON : FX_GEAR_OFF)}>
                          <GearIcon className="h-[18px] w-[18px]" />
                        </button>
{patternsEnabled && (
<select aria-label="Tryb formacji" title="Tryb formacji" value={!formationV3Available && formationMode === "V3" ? "V2" : formationMode}
                          onChange={e => setFormationMode(e.target.value as "V2" | "V3" | "V5")}
                          className="shrink-0 rounded-full border border-sky-400/40 bg-[#0d192e] px-2 py-1.5 text-xs font-bold text-sky-100">
                          <option value="V2">V2 PRO</option>
                          {formationV3Available && <option value="V3">V3 TEST</option>}
                          <option value="V5">V5 PRO TEST</option>
                        </select>
)}
                    </div>
                    <div data-fx-indicator="oscillators" className="fx-indicator-group" >
<button data-fx-toolbar-control="true" type="button" aria-expanded={oscillatorMenuOpen} onClick={(e) => {
                          const rect = e.currentTarget.getBoundingClientRect();
                          const menuWidth = Math.min(420, window.innerWidth - 24);
                          setOscillatorMenuPosition({
                            top: Math.min(rect.bottom + 8, Math.max(12, window.innerHeight - 420)),
                            left: Math.max(12, Math.min(rect.left, window.innerWidth - menuWidth - 12)),
                          });
                          setOscillatorMenuOpen(v => !v);
                        }}
                        className={cn("inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-[10px] font-bold sm:text-sm", oscillatorMenuOpen || activeOscillators.length ? FX_GLOW_ON : FX_GLOW_OFF)}>
                        <Activity className="h-3.5 w-3.5"/> OSCYLATORY {activeOscillators.length ? `(${activeOscillators.length})` : ""} ▾
                      </button>
<button data-fx-toolbar-gear="true" type="button" title="Zarządzaj oscylatorami" aria-label="Ustawienia oscylatorów"
  aria-expanded={oscillatorMenuOpen}
  onClick={(e) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const menuWidth = Math.min(420, window.innerWidth - 24);
    setOscillatorMenuPosition({
      top: Math.min(rect.bottom + 8, Math.max(12, window.innerHeight - 420)),
      left: Math.max(12, Math.min(rect.left, window.innerWidth - menuWidth - 12)),
    });
    setOscillatorTab(activeOscillators.length ? "active" : "all");
    setOscillatorMenuOpen(v => !v);
  }}
  className={cn(FX_GEAR_BASE, oscillatorMenuOpen ? FX_GEAR_ON : FX_GEAR_OFF)}><GearIcon /></button>
                    </div>
                  </div>
{ribbonPanelOpen && settingsPortalHost ? createPortal(
  <div className="fixed inset-0 z-[11000] flex items-center justify-center bg-[#020b1b]/75 p-3 backdrop-blur-sm" onMouseDown={() => setRibbonPanelOpen(false)}>
    <div data-fx-settings-scroll role="dialog" aria-modal="true" aria-label="FX TRADE Trend Ribbon PRO" className="max-h-[92dvh] w-full max-w-[500px] overflow-y-auto overscroll-contain rounded-2xl border border-cyan-400/40 bg-[#0b2440] p-4 text-slate-100 shadow-2xl" onMouseDown={e=>e.stopPropagation()}>
      <div className="flex items-center justify-between border-b border-white/10 pb-3">
        <div><p className="text-sm font-bold text-cyan-100">FX TREND RIBBON PRO</p><p className="text-xs text-slate-400">Niezależny wskaźnik wykresu</p></div>
        <button type="button" aria-label="Zamknij ustawienia Ribbon" className="rounded px-2 py-1 hover:bg-white/10" onClick={()=>setRibbonPanelOpen(false)}>✕</button>
      </div>
      <div className="mt-3 space-y-3">
        <label className="flex items-center justify-between gap-3 text-sm">Czułość <span className="flex items-center gap-2"><input type="range" min={1} max={10} value={ribbonSettings.sensitivity} onChange={e=>setRibbonSettings(v=>({...v,sensitivity:Number(e.target.value)}))} className="w-[116px] accent-cyan-400"/><strong className="w-5 text-right tabular-nums">{ribbonSettings.sensitivity}</strong></span></label>
        <p className="text-xs text-slate-400">Wyższa czułość skraca potwierdzenie i zmniejsza wymagany rozstęp EMA.</p>
        <label className="flex items-center justify-between gap-3 text-sm">Sygnały
          <select className="rounded border border-white/15 bg-[#071b30] px-2 py-1" value={ribbonSettings.signalMode} onChange={e=>setRibbonSettings(v=>({...v,signalMode:e.target.value as RibbonSettings["signalMode"]}))}>
            <option value="ALL">BUY + SELL</option><option value="BUY">Tylko BUY</option><option value="SELL">Tylko SELL</option><option value="OFF">Wyłączone</option>
          </select>
        </label>
        <label className="flex items-center justify-between gap-3 text-sm">Zestaw EMA
          <select className="rounded border border-white/15 bg-[#071b30] px-2 py-1 text-xs" value={ribbonSettings.preset} onChange={e=>setRibbonSettings(v=>({...v,preset:e.target.value as RibbonSettings["preset"]}))}>
            {Object.entries(RIBBON_PRESETS).map(([k,periods])=><option key={k} value={k}>{k==="FAST"?"Szybki":k==="SLOW"?"Wolny":"Standard"} · {periods.join("/")}</option>)}
          </select>
        </label>
        <div className="grid gap-2 border-t border-white/10 pt-3 sm:grid-cols-2">
          {([["showRibbon","Wstęga EMA"],["showMain","Linia trendu"],["dashboard","Dashboard MTF"],["mainFilter","Filtr średniej"],["adxFilter","Filtr ADX"],["axisValue","Wartość EMA na osi"]] as const).map(([key,label])=>(
            <label key={key} className="flex items-center gap-2 rounded-md bg-[#081a2d] px-2 py-2 text-xs"><input type="checkbox" className="accent-cyan-400" checked={ribbonSettings[key]} onChange={e=>setRibbonSettings(v=>({...v,[key]:e.target.checked}))}/>{label}</label>
          ))}
        </div>
        <div className="grid grid-cols-2 gap-3">
          <label className="text-xs text-slate-300">Okres głównej EMA
            <input type="number" min={10} max={300} key={ribbonSettings.mainPeriod} defaultValue={ribbonSettings.mainPeriod} className="mt-1 w-full rounded border border-white/15 bg-[#071b30] px-2 py-1.5"
              onBlur={e=>{const value=Number(e.currentTarget.value);const next=normalizeRibbonSettings({...ribbonSettings,mainPeriod:value||ribbonSettings.mainPeriod}).mainPeriod;e.currentTarget.value=String(next);setRibbonSettings(v=>({...v,mainPeriod:next}));}} onKeyDown={e=>{if(e.key==="Enter")e.currentTarget.blur();}}/>
          </label>
          <label className="text-xs text-slate-300">Minimalny ADX
            <input type="number" min={10} max={50} key={ribbonSettings.adxMin} defaultValue={ribbonSettings.adxMin} className="mt-1 w-full rounded border border-white/15 bg-[#071b30] px-2 py-1.5"
              onBlur={e=>{const value=Number(e.currentTarget.value);const next=normalizeRibbonSettings({...ribbonSettings,adxMin:value||ribbonSettings.adxMin}).adxMin;e.currentTarget.value=String(next);setRibbonSettings(v=>({...v,adxMin:next}));}} onKeyDown={e=>{if(e.key==="Enter")e.currentTarget.blur();}}/>
          </label>
        </div>
        <div className="grid grid-cols-3 gap-2 border-t border-white/10 pt-3">
          {([["upColor","Wzrost"],["downColor","Spadek"],["neutralColor","Neutralny"]] as const).map(([key,label])=>(
            <label key={key} className="flex flex-col gap-1 text-xs">{label}<input type="color" className="h-8 w-full rounded bg-[#071b30]" value={ribbonSettings[key]} onChange={e=>setRibbonSettings(v=>({...v,[key]:e.target.value}))}/></label>
          ))}
        </div>
        <label className="flex items-center justify-between text-xs">Grubość linii trendu
          <select value={ribbonSettings.mainWidth} onChange={e=>setRibbonSettings(v=>normalizeRibbonSettings({...v,mainWidth:Number(e.target.value) as 2|3|4}))} className="rounded border border-white/15 bg-[#071b30] px-2 py-1">
            {[2,3,4].map(n=><option key={n} value={n}>{n} px</option>)}
          </select>
        </label>
        <div className="border-t border-white/10 pt-3">
          <p className="mb-2 text-xs font-bold text-slate-300">Widoczność na interwałach</p>
          <div className="flex flex-wrap gap-1.5">{RIBBON_TFS.map(t=><label key={t} className="flex items-center gap-1 rounded bg-[#071b30] px-2 py-1 text-xs"><input type="checkbox" className="accent-cyan-400" checked={ribbonSettings.visibleTfs.includes(t)} onChange={e=>setRibbonSettings(v=>({...v,visibleTfs:e.target.checked?[...v.visibleTfs,t]:v.visibleTfs.filter(x=>x!==t)}))}/>{t}</label>)}</div>
        </div>
        <div className="flex justify-between border-t border-white/10 pt-3">
          <button type="button" onClick={()=>setRibbonSettings(normalizeRibbonSettings(DEFAULT_RIBBON))} className="rounded-lg border border-white/15 px-3 py-2 text-xs hover:bg-white/10">Domyślne</button>
          <button type="button" onClick={()=>{setRibbonEnabled(true);setRibbonPanelOpen(false);}} className="rounded-lg bg-cyan-600 px-4 py-2 text-xs font-bold text-white">Włącz / zamknij</button>
        </div>
      </div>
    </div>
  </div>,settingsPortalHost) : null}
{emaPanelOpen && settingsPortalHost ? createPortal(
  <div className="fixed inset-0 z-[11000] flex items-center justify-center bg-[#020b1b]/75 p-3 backdrop-blur-sm" onMouseDown={() => setEmaPanelOpen(false)}>
    <div data-fx-settings-scroll role="dialog" aria-modal="true" aria-label="EMA SETTINGS" className="max-h-[92dvh] w-full max-w-[440px] overflow-y-auto overscroll-contain rounded-3xl border border-cyan-400/40 bg-[linear-gradient(180deg,#103e70,#071b36)] p-5 shadow-[0_24px_80px_rgba(0,0,0,.7),0_0_24px_rgba(14,165,233,.2)]" onMouseDown={(e) => e.stopPropagation()}>
    <div className="flex items-center justify-between">
      <div>
        <div className="text-sm font-semibold text-slate-100">EMA SETTINGS</div>
        <div className="mt-0.5 text-[10px] text-sky-100/40">
          Wybierz dowolny okres EMA od 1 do 500
        </div>
      </div>

      <button
        type="button"
        onClick={() => setEmaPanelOpen(false)}
        className="rounded-full border border-sky-300/15 bg-[#0b315c]/75 px-2 py-1 text-xs text-sky-100/75 hover:border-sky-300/30 hover:bg-[#12477f] hover:text-white"
      >
        ✕
      </button>
    </div>

    <div className="mt-3 space-y-2">
      {emaState.map((cfg, index) => (
        <div
          key={cfg.id}
          className="rounded-2xl border border-sky-300/15 bg-[#061c37]/75 px-3 py-3"
        >
          <div className="flex items-center gap-2.5">
            <input
              type="checkbox"
              checked={cfg.enabled}
              onChange={() =>
                setEmaState((prev) =>
                  prev.map((item) =>
                    item.id === cfg.id
                      ? { ...item, enabled: !item.enabled }
                      : item
                  )
                )
              }
              className="h-4 w-4 shrink-0 accent-sky-400"
            />

            <span className="w-9 shrink-0 text-xs font-black text-sky-100/65">
              EMA
            </span>

            <input
              type="number"
              min={1}
              max={500}
              step={1}
              value={cfg.period}
              onChange={(e) => {
                const value = Number(e.target.value);

                setEmaState((prev) =>
                  prev.map((item) =>
                    item.id === cfg.id
                      ? {
                          ...item,
                          period: Number.isFinite(value) ? value : 1,
                        }
                      : item
                  )
                );
              }}
              onBlur={() =>
                setEmaState((prev) =>
                  prev.map((item) =>
                    item.id === cfg.id
                      ? {
                          ...item,
                          period: clampEmaPeriod(item.period),
                        }
                      : item
                  )
                )
              }
              className="h-9 w-[78px] rounded-xl border border-sky-300/20 bg-[#04172e] px-2 text-center text-sm font-bold text-white outline-none transition focus:border-cyan-400/60 focus:ring-2 focus:ring-cyan-400/10"
            />

            <input
              type="color"
              value={cfg.color}
              onChange={(e) => {
                const color = e.target.value;

                setEmaState((prev) =>
                  prev.map((item) =>
                    item.id === cfg.id
                      ? { ...item, color }
                      : item
                  )
                );
              }}
              className="h-9 w-10 cursor-pointer rounded-lg border border-sky-300/20 bg-transparent"
              title="Kolor EMA"
            />

            <select
              value={cfg.width}
              onChange={(e) => {
                const width = Number(e.target.value) as 1 | 2 | 3 | 4;

                setEmaState((prev) =>
                  prev.map((item) =>
                    item.id === cfg.id
                      ? { ...item, width }
                      : item
                  )
                );
              }}
              className="h-9 rounded-xl border border-sky-300/20 bg-[#04172e] px-2 text-xs font-bold text-sky-100 outline-none"
            >
              <option value={1}>1px</option>
              <option value={2}>2px</option>
              <option value={3}>3px</option>
              <option value={4}>4px</option>
            </select>
          </div>

          <div className="mt-2 flex items-center gap-2 pl-7">
            <div
              className="h-1 flex-1 rounded-full"
              style={{
                background: cfg.enabled
                  ? cfg.color
                  : "rgba(148,163,184,0.22)",
              }}
            />

            <span className="min-w-[54px] text-right text-[10px] font-bold text-sky-100/45">
              EMA {clampEmaPeriod(cfg.period)}
            </span>

            <span
              className={cn(
                "rounded-full px-2 py-0.5 text-[9px] font-black",
                cfg.enabled
                  ? "bg-emerald-500/15 text-emerald-300"
                  : "bg-white/5 text-sky-100/30"
              )}
            >
              {cfg.enabled ? "ON" : "OFF"}
            </span>
          </div>

          <div className="mt-1 pl-7 text-[9px] text-sky-100/25">
            Slot {index + 1} • zakres 1–500
          </div>
        </div>
      ))}
    </div>
    </div>
  </div>, settingsPortalHost
) : null}
{bbPanelOpen && settingsPortalHost ? createPortal(
  <div
    data-fx-settings-scroll
    className="fixed right-3 top-20 z-[999999] max-h-[calc(100dvh-6rem)] w-[calc(100vw-1.5rem)] max-w-[420px] overflow-y-auto overscroll-contain rounded-3xl border border-sky-300/20 bg-[linear-gradient(180deg,#10477f_0%,#0b315c_48%,#082749_100%)] p-5 shadow-[0_24px_60px_rgba(0,0,0,.45),0_0_28px_rgba(14,165,233,.12)] sm:right-5 sm:top-24"
    onClick={(e) => e.stopPropagation()}
    onMouseDown={(e) => e.stopPropagation()}
  >
    <div className="flex items-center justify-between">
      <div className="text-2xl font-bold text-white">Bollinger Bands</div>

      <button
        type="button"
        onClick={() => setBbPanelOpen(false)}
        className="text-4xl font-bold leading-none text-slate-300 hover:text-white"
      >
        ×
      </button>
    </div>

    <div className="mt-4">
  <div className="rounded-2xl border border-sky-400 bg-sky-500/20 px-6 py-2 text-lg font-bold text-white text-center">
    Ustawienia BB
  </div>
</div>

    <div className="mt-6 space-y-4">
      <label className="flex items-center justify-between text-lg font-semibold text-white">
        <span>Okres</span>
        <input
          type="number"
          value={bbState.length}
          onChange={(e) =>
            setBbState((p) => ({ ...p, length: Number(e.target.value) }))
          }
          className="h-11 w-36 rounded-lg border border-sky-300/20 bg-[#061c37]/85 px-4 text-lg text-white outline-none focus:border-cyan-300/45"
        />
      </label>

      <label className="flex items-center justify-between text-lg font-semibold text-white">
        <span>Odstępstwo</span>
        <input
          type="number"
          step="0.1"
          value={bbState.stdDev}
          onChange={(e) =>
            setBbState((p) => ({ ...p, stdDev: Number(e.target.value) }))
          }
          className="h-11 w-36 rounded-lg border border-sky-300/20 bg-[#061c37]/85 px-4 text-lg text-white outline-none focus:border-cyan-300/45"
        />
      </label>
    </div>

    <div className="mt-8 space-y-4">
      {[
        ["top", "upper", "#84cc16"],
        ["middle", "basis", "#f97316"],
        ["bottom", "lower", "#facc15"],
      ].map(([label, key, fallback]) => (
        <div key={key} className="flex items-center justify-between">
          <label className="flex items-center gap-3 text-xl font-semibold text-white">
            <input type="checkbox" defaultChecked className="h-5 w-5 accent-sky-400" />
            <span>{label}</span>
          </label>

          <div className="flex items-center gap-3 rounded-lg border border-sky-300/20 bg-[#061c37]/85 px-2 py-2">
            <input
              type="color"
              value={(bbState.colors as any)?.[key] ?? fallback}
              onChange={(e) =>
                setBbState((p) => ({
                  ...p,
                  colors: {
                    ...(p.colors ?? {}),
                    [key]: e.target.value,
                  },
                }))
              }
              className="h-8 w-12 rounded border-0 bg-transparent"
            />

            <select
              value={(bbState.widths as any)?.[key] ?? 2}
              onChange={(e) =>
                setBbState((p) => ({
                  ...p,
                  widths: {
                    ...(p.widths ?? {}),
                    [key]: Number(e.target.value) as 1 | 2 | 3 | 4,
                  },
                }))
              }
              className="bg-transparent text-lg font-bold text-white outline-none"
            >
              <option value={1}>1px</option>
              <option value={2}>2px</option>
              <option value={3}>3px</option>
              <option value={4}>4px</option>
            </select>
          </div>
        </div>
      ))}

      <div className="rounded-2xl border border-sky-300/12 bg-[#061c37]/55 px-3 py-3">
        <div className="flex items-center justify-between">
          <label className="flex items-center gap-3 text-xl font-semibold text-white">
            <input
              type="checkbox"
              checked={bbState.background?.enabled ?? DEFAULT_BB.background.enabled}
              onChange={() =>
                setBbState((p) => ({
                  ...p,
                  background: {
                    ...(p.background ?? DEFAULT_BB.background),
                    enabled: !(p.background?.enabled ?? DEFAULT_BB.background.enabled),
                  },
                }))
              }
              className="h-5 w-5 accent-sky-400"
            />
            <span>background</span>
          </label>

          <input
            type="color"
            value={bbState.background?.color ?? DEFAULT_BB.background.color}
            onChange={(e) =>
              setBbState((p) => ({
                ...p,
                background: {
                  ...(p.background ?? DEFAULT_BB.background),
                  color: e.target.value,
                },
              }))
            }
            className="h-10 w-12 rounded-lg border border-white/15 bg-transparent"
            title="Kolor tła Bollinger Bands"
          />
        </div>

        <div className="mt-3 flex items-center gap-3">
          <span className="w-20 text-sm font-semibold text-sky-100/60">
            Krycie
          </span>
          <input
            type="range"
            min={3}
            max={35}
            step={1}
            value={Math.round((bbState.background?.opacity ?? DEFAULT_BB.background.opacity) * 100)}
            onChange={(e) =>
              setBbState((p) => ({
                ...p,
                background: {
                  ...(p.background ?? DEFAULT_BB.background),
                  opacity: Number(e.target.value) / 100,
                },
              }))
            }
            className="flex-1 accent-sky-400"
          />
          <span className="w-10 text-right text-sm font-bold text-white">
            {Math.round((bbState.background?.opacity ?? DEFAULT_BB.background.opacity) * 100)}%
          </span>
        </div>
      </div>
    </div>

    <div className="mt-8 flex gap-3">
      <button
        type="button"
        onClick={() => setBbState(DEFAULT_BB)}
        className="rounded-xl border border-sky-300/20 bg-[#0b315c]/80 px-6 py-3 text-lg font-bold text-white hover:bg-[#12477f]"
      >
        Usuń
      </button>

      <button
        type="button"
        onClick={() => setBbPanelOpen(false)}
        className="rounded-xl border border-red-400/40 bg-red-500/10 px-6 py-3 text-lg font-bold text-white"
      >
        Anuluj
      </button>

      <button
        type="button"
        onClick={() => setBbPanelOpen(false)}
        className="rounded-xl border border-emerald-400/40 bg-emerald-500/10 px-6 py-3 text-lg font-bold text-white"
      >
        Zapisz
      </button>
    </div>
  </div>,
  settingsPortalHost
) : null}
{formationSettingsOpen && formationV2Active && settingsPortalHost && createPortal(
                      <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/50 p-4" onClick={() => setFormationSettingsOpen(false)}>
                        <div role="dialog" aria-modal="true" aria-label="Formacje V2 PRO" data-fx-settings-scroll
                          className="max-h-[calc(100dvh-32px)] w-full max-w-[400px] overflow-y-auto rounded-2xl border border-sky-400/40 bg-[#17243d] p-4 text-white shadow-xl"
                          onClick={e => e.stopPropagation()}>
                          <div className="mb-3 flex items-center justify-between">
                            <span className="font-bold">FORMACJE V2 PRO</span>
                            <button type="button" aria-label="Zamknij ustawienia V2" onClick={() => setFormationSettingsOpen(false)}>✕</button>
                          </div>
                          <p className="mb-2 text-xs text-slate-300">Candles / HA. Zmiany zostaną zastosowane po zapisaniu.</p>
                          {([
                            ["trend","Trend Continuation PRO (HH/HL, LL/LH)"],
                            ["reversal","Pin Bar Reversal PRO (Candles / HA)"],
                            ["ema","EMA 50 + nachylenie (kontynuacja)"],
                            ["pmo","PMO 35/20/10"],
                            ["adx","ADX ≥ 20 + przewaga DI ≥ 3 (kontynuacja)"],
                            ["sweep","Liquidity Sweep (reversal)"],
                            ["choch","CHoCH (reversal)"],
                            ["fvg","Detector FVG (Retest + Continuation PRO)"],
                          ] as const).map(([key,label]) => (
                            <label key={key} className="flex items-center justify-between gap-3 border-b border-white/10 py-2 text-sm">
                              <span>{label}</span>
                              <input className="shrink-0 accent-sky-500" type="checkbox" checked={formationV2Draft[key]}
                                onChange={e => setFormationV2Draft(v => ({...v, [key]:e.target.checked}))}/>
                            </label>
                          ))}
                          <p className="mt-3 text-xs text-slate-300">Tylko zamknięte świece OHLC. FVG: retest boxa lub płytka korekta bez dotknięcia FVG i wybicie ekstremum impulsu. Osobna świeca potwierdzająca do 3 świec. Przebicie boxa unieważnia strefę. Oddzielne sygnały wizualne. Renko pozostaje osobne.</p>
                          {formationV2Error && <p role="alert" className="mt-2 text-xs text-rose-300">{formationV2Error}</p>}
                          <div className="mt-3 flex items-center justify-between gap-2">
                            <button type="button" className="rounded border border-sky-400/40 px-3 py-1.5 text-xs" onClick={() => setFormationV2Draft({...DEFAULT_FORMATION_V2})}>Przywróć domyślne</button>
                            <button type="button" className="rounded border border-teal-400/50 bg-teal-900 px-4 py-1.5 text-xs font-bold hover:bg-teal-800" onClick={() => {
                              try {
                                window.localStorage.setItem("fxtrade:formation-v2:settings-v2", JSON.stringify(formationV2Draft));
                                setFormationV2Settings({...formationV2Draft});
                                setFormationSettingsOpen(false);
                              } catch { setFormationV2Error("Nie udało się zapisać ustawień w przeglądarce."); }
                            }}>Zapisz</button>
                          </div>
                        </div>
                      </div>, settingsPortalHost)}
{formationSettingsOpen && !formationV2Active && settingsPortalHost && createPortal(
                      <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/50 p-4" onClick={() => setFormationSettingsOpen(false)}>
                        <div role="dialog" aria-modal="true" aria-label="Formacje V5 PRO" data-fx-settings-scroll
                          className="max-h-[calc(100dvh-32px)] w-full max-w-[400px] overflow-y-auto rounded-2xl border border-sky-400/40 bg-[#17243d] p-4 text-white shadow-xl"
                          onClick={e => e.stopPropagation()}>
                          <div className="mb-3 flex items-center justify-between">
                            <span className="font-bold">FORMACJE V5 PRO TEST</span>
                            <button type="button" aria-label="Zamknij ustawienia formacji" onClick={() => setFormationSettingsOpen(false)}>✕</button>
                          </div>
                          <p className="mb-2 text-xs text-slate-300">Ustawienia dotyczą trybu V5. Zmiany zostaną zastosowane po zapisaniu.</p>
                          {([
                            ["trend","Trend Continuation PRO (HH/HL, LL/LH)"],
                            ["reversal","Pin Bar Reversal PRO (Candles / HA)"],
                            ["renko","Renko PRO (2 zamknięte cegły)"],
                            ["ema","EMA 200 (kontynuacja)"],
                            ["pmo","PMO 35/20/10"],
                            ["adx","ADX ≥ 25 (kontynuacja)"],
                            ["sweep","Liquidity Sweep (reversal)"],
                            ["choch","CHoCH (reversal)"],
                          ] as const).map(([key,label]) => (
                            <label key={key} className="flex items-center justify-between gap-3 border-b border-white/10 py-2 text-sm">
                              {label}
                              <input className="accent-sky-500" type="checkbox" checked={formationV5Draft[key]}
                                onChange={e => {
                                  const checked = e.currentTarget.checked;
                                  setFormationV5Draft(v => ({ ...v, [key]: checked }));
                                  setFormationV5SaveError("");
                                }}/>
                            </label>
                          ))}
                          <p className="mt-3 text-xs text-slate-300">Tylko zamknięte świece i cegły. Sygnały nie uruchamiają stref. Renko AUTO może przebudowywać historyczne cegły po zmianie Box Size.</p>
                          {formationV5SaveError && (
                            <p role="alert" className="mt-3 rounded-md border border-red-400/40 bg-red-500/10 px-2 py-1.5 text-xs text-red-200">{formationV5SaveError}</p>
                          )}
                          <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                            <button type="button" className="rounded border border-sky-400/40 px-3 py-1.5 text-xs hover:bg-sky-400/10"
                              onClick={() => { setFormationV5Draft({ ...DEFAULT_FORMATION_V5 }); setFormationV5SaveError(""); }}>Przywróć domyślne</button>
                            <button type="button" className="ml-auto rounded border border-emerald-400/50 bg-emerald-500/20 px-4 py-1.5 text-xs font-bold text-emerald-100 hover:bg-emerald-500/35"
                              onClick={saveFormationV5Settings}>Zapisz</button>
                          </div>
                        </div>
                      </div>, settingsPortalHost)}
{oscillatorMenuOpen && settingsPortalHost && createPortal(
                        <>
                        <div className="fixed inset-0 z-[9998]" onClick={() => setOscillatorMenuOpen(false)} aria-hidden="true" />
                        <div data-fx-settings-scroll role="dialog" aria-label="Wybór oscylatorów" className="fixed z-[9999] w-[min(420px,calc(100vw-24px))] max-h-[calc(100dvh-24px)] overflow-y-auto overscroll-contain rounded-2xl border border-sky-400/40 bg-[#17243d] p-3 text-white shadow-[0_24px_65px_rgba(0,0,0,.7)]" style={{ top: oscillatorMenuPosition.top, left: oscillatorMenuPosition.left }} onClick={e => e.stopPropagation()}>
                        <div className="mb-2 flex items-center justify-between"><span className="text-xs font-bold text-sky-100">OSCYLATORY PRO</span><button type="button" aria-label="Zamknij oscylatory" onClick={() => setOscillatorMenuOpen(false)} className="rounded px-2 py-1 text-slate-300 hover:bg-white/10">✕</button></div>
                        <div className="mb-3 flex gap-1">{(["favorites","active","all"] as const).map(t => <button type="button" key={t} onClick={() => setOscillatorTab(t)} className={cn("flex-1 rounded-lg border px-2 py-2 text-xs font-semibold", oscillatorTab===t ? "border-sky-400 bg-sky-600 text-white" : "border-white/10 bg-[#0d192e] text-slate-300")}>{t==="favorites"?"★ Ulubione":t==="active"?"Aktywne":"Wszystkie"}</button>)}</div>
                        <div className="grid max-h-[320px] grid-cols-2 gap-1 overflow-y-auto">
                          {OSCILLATORS.filter(n => oscillatorTab==="all" || (oscillatorTab==="active" ? activeOscillators.includes(n) : favoriteOscillators.includes(n))).map(n => <div key={n} className="flex items-center gap-1 rounded-lg px-1 py-1.5 hover:bg-white/5">
                            <button type="button" aria-label={`Ulubione ${n}`} onClick={() => setFavoriteOscillators(p => p.includes(n)?p.filter(x=>x!==n):[...p,n])} className={favoriteOscillators.includes(n)?"text-amber-400":"text-slate-500"}>{favoriteOscillators.includes(n)?"★":"☆"}</button>
                            <label className="flex min-w-0 cursor-pointer items-center gap-1.5 text-xs text-slate-200"><input type="checkbox" className="accent-sky-500" checked={activeOscillators.includes(n)} onChange={e => setActiveOscillators(p => e.target.checked?[...p,n]:p.filter(x=>x!==n))}/><span>{n}</span></label>
                          </div>)}
                        </div>
                        <button type="button" onClick={() => setActiveOscillators([])} className="mt-3 w-full py-1 text-center text-sm text-red-400 hover:text-red-300">Usuń wszystkie ({activeOscillators.length})</button>
                      </div>
                        </>, settingsPortalHost)}

                  <style jsx>{`
                    /* Stable indicator groups. Never style or order by positional child index. */
                    .fx-indicator-toolbar {
                      display: flex; flex-wrap: wrap; align-items: center;
                      gap: 7px; padding: 5px 2px 12px;
                    }
                    .fx-indicator-group {
                      display: inline-flex; flex: 0 0 auto; align-items: center;
                      flex-wrap: nowrap; gap: 4px; white-space: nowrap;
                    }
                    .fx-indicator-toolbar [data-fx-toolbar-control],
                    .fx-indicator-toolbar [data-fx-toolbar-gear] {
                      position: relative; flex-shrink: 0;
                      height: 35px; min-height: 35px; margin: 0;
                      border-radius: 10px;
                      border: 1px solid rgba(85,174,246,.28);
                      background: linear-gradient(160deg,#164674 0%,#0b294d 58%,#071b36 100%);
                      color: #c7e6ff; font-size: 11px; font-weight: 800;
                      letter-spacing: .025em; white-space: nowrap;
                      box-shadow: inset 0 1px 0 rgba(200,235,255,.10),0 3px 10px rgba(0,7,28,.23);
                      transition: border-color .16s ease,box-shadow .16s ease,transform .16s ease,background .16s ease;
                    }
                    .fx-indicator-toolbar [data-fx-toolbar-control]:hover,
                    .fx-indicator-toolbar [data-fx-toolbar-gear]:hover {
                      border-color: rgba(91,209,255,.85); color: #fff;
                      box-shadow: 0 0 16px rgba(15,166,255,.25),inset 0 1px 0 rgba(255,255,255,.16);
                    }
                    .fx-indicator-toolbar [data-fx-toolbar-control][aria-pressed="true"] {
                      border-color: rgba(76,211,255,.90);
                      box-shadow: 0 0 18px rgba(0,158,255,.32),inset 0 1px 0 rgba(255,255,255,.20);
                    }
                    .fx-indicator-toolbar > button[aria-pressed="true"] {
                      background: linear-gradient(135deg,#167ec9,#174eac 70%,#0c397c); color: white;
                    }
                    .fx-indicator-toolbar [data-fx-toolbar-gear] {
                      width: 35px; min-width: 35px; padding: 0;
                      display: inline-flex; align-items: center; justify-content: center;
                      color: #7bd5ff; background: linear-gradient(145deg,#164a77,#092442);
                    }
                    .fx-indicator-toolbar [data-fx-toolbar-control]:focus-visible,
                    .fx-indicator-toolbar [data-fx-toolbar-gear]:focus-visible {
                      outline: 2px solid #67e8f9; outline-offset: 2px;
                    }
                    @media (max-width: 640px) {
                      .fx-indicator-toolbar { gap: 5px; }
                      .fx-indicator-toolbar [data-fx-toolbar-control],
                      .fx-indicator-toolbar [data-fx-toolbar-gear] { height: 32px; min-height: 32px; font-size: 10px; }
                      .fx-indicator-toolbar [data-fx-toolbar-gear] { width: 32px; min-width: 32px; }
                    }
                  `}</style>

                  {targetsPanelOpen && settingsPortalHost
                    ? createPortal(
                        <div className="fixed inset-0 z-[10000] flex items-center justify-center bg-black/60 p-4" onMouseDown={() => setTargetsPanelOpen(false)}>
                          <div data-fx-settings-scroll className="max-h-[calc(100dvh-2rem)] w-full max-w-md overflow-y-auto overscroll-contain rounded-2xl border border-sky-300/20 bg-[#071a31] p-5 shadow-2xl" onMouseDown={(e) => e.stopPropagation()}>
                            <div className="mb-4">
                              <div className="text-xs font-semibold uppercase tracking-[0.18em] text-sky-200/55">Targets</div>
                              <div className="mt-1 text-lg font-bold text-white">ATR • Stop Loss • Take Profit</div>
                            </div>
                            {[
                              ["ATR period", "atrPeriod", 1],
                              ["Stop Loss ATR Multiplier", "slMultiplier", 0.1],
                              ["TP1 Multiplier", "tp1Multiplier", 0.1],
                              ["TP2 Multiplier", "tp2Multiplier", 0.1],
                              ["TP3 Multiplier", "tp3Multiplier", 0.1],
                            ].map(([label, key, step]) => (
                              <label key={String(key)} className="mb-3 flex items-center justify-between gap-4 text-sm text-sky-50/85">
                                <span>{String(label)}</span>
                                <input
                                  type="number"
                                  min={key === "atrPeriod" ? 2 : 0.1}
                                  step={Number(step)}
                                  value={targetDraft[key as keyof TargetSettings]}
                                  onChange={(e) => setTargetDraft((prev) => ({
                                    ...prev,
                                    [key as keyof TargetSettings]: Number(e.target.value),
                                  }))}
                                  className="w-28 rounded-lg border border-sky-300/20 bg-[#0b315c] px-3 py-2 text-right font-semibold text-white outline-none focus:border-sky-300/50"
                                />
                              </label>
                            ))}
                            <div className="mt-5 flex justify-between gap-3">
                              <button type="button" onClick={() => setTargetDraft(DEFAULT_TARGET_SETTINGS)} className="rounded-xl border border-sky-300/20 px-4 py-2 text-sm font-semibold text-sky-100">Domyślne</button>
                              <div className="flex gap-2">
                                <button type="button" onClick={() => setTargetsPanelOpen(false)} className="rounded-xl border border-red-400/30 px-4 py-2 text-sm font-semibold text-red-100">Anuluj</button>
                                <button type="button" onClick={() => {
                                  setTargetSettings({
                                    atrPeriod: Math.max(2, Math.round(targetDraft.atrPeriod || 14)),
                                    slMultiplier: Math.max(0.1, targetDraft.slMultiplier || 1),
                                    tp1Multiplier: Math.max(0.1, targetDraft.tp1Multiplier || 1),
                                    tp2Multiplier: Math.max(0.1, targetDraft.tp2Multiplier || 1.5),
                                    tp3Multiplier: Math.max(0.1, targetDraft.tp3Multiplier || 2),
                                  });
                                  setTargetsPanelOpen(false);
                                }} className="rounded-xl border border-emerald-400/35 bg-emerald-500/10 px-4 py-2 text-sm font-semibold text-emerald-100">Zapisz</button>
                              </div>
                            </div>
                          </div>
                        </div>,
                        settingsPortalHost
                      )
                    : null}
                </div>

                <div className={cn(
                  "flex items-center gap-2 self-start overflow-hidden sm:gap-3 xl:self-auto",
                  landscapeFullscreen && "hidden"
                )}>
                  <LiquidityBar value={selected.liquidity} />
                  <SignalDot s={selected.signal} />
                  <ConfirmationBadge count={displayConfirmationCount} side={displayConfirmationSide} />
                </div>
              </div>

              <div className="min-w-0 shrink-0">

<div className={cn(
  "mb-2 flex w-full min-w-0 items-center gap-1.5 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden sm:mb-3 sm:gap-2",
  landscapeFullscreen && "mb-1 shrink-0 sm:mb-1"
)}>
  <button
    type="button"
    onClick={toggleFullscreen}
    title={isFullscreen ? "Wyjdź z pełnego ekranu" : "Pełny ekran"}
    className={cn(
      "grid h-8 w-8 shrink-0 place-items-center rounded-lg border text-sm font-black transition sm:h-9 sm:w-9 xl:h-10 xl:w-10 xl:rounded-xl xl:text-lg",
      isFullscreen
        ? "border-cyan-300/50 bg-[linear-gradient(135deg,#0ea5e9,#2563eb)] text-white shadow-[0_0_16px_rgba(14,165,233,.18)]"
        : "border-sky-300/15 bg-[#0b315c]/75 text-sky-100/75 hover:border-sky-300/30 hover:bg-[#12477f] hover:text-white"
    )}
  >
    ⛶
  </button>

  <button
    type="button"
    data-fx-text-tool="true"
    title="Tekst - kliknij na wykresie, aby dodać notatkę"
    aria-label="Dodaj tekst na wykresie"
    aria-pressed={activeDrawTool === "TEXT"}
    onClick={() => setActiveDrawTool(current => current === "TEXT" ? "SELECT" : "TEXT")}
    className={cn(
      "inline-flex h-8 min-w-[72px] shrink-0 items-center justify-center gap-1.5 rounded-lg border px-2.5 text-xs font-extrabold leading-none transition sm:h-9 xl:h-10 xl:rounded-xl",
      activeDrawTool === "TEXT"
        ? "border-cyan-300/70 bg-[linear-gradient(135deg,#0ea5e9,#2563eb)] text-white shadow-[0_0_16px_rgba(14,165,233,.28)]"
        : "border-cyan-400/40 bg-[#103d65] text-cyan-100 hover:border-cyan-300/80 hover:bg-[#185589] hover:text-white"
    )}
  >
    <span className="text-base font-black leading-none" aria-hidden="true">T</span>
    <span>TEKST</span>
  </button>

  {DRAW_TOOL_BUTTONS.map(({ tool, icon: Icon, title }) => (
    <button
      key={tool}
      type="button"
      title={title}
      aria-label={title}
      aria-pressed={activeDrawTool === tool}
      onClick={() => setActiveDrawTool(current => current === tool ? "SELECT" : tool)}
      className={`grid h-8 w-8 shrink-0 place-items-center rounded-lg border transition sm:h-9 sm:w-9 xl:h-10 xl:w-10 xl:rounded-xl ${
        activeDrawTool === tool
          ? "border-cyan-300/50 bg-[linear-gradient(135deg,#0ea5e9,#2563eb)] text-white shadow-[0_0_16px_rgba(14,165,233,.18)]"
          : "border-sky-300/15 bg-[#0b315c]/75 text-sky-100/75 hover:border-sky-300/30 hover:bg-[#12477f] hover:text-white"
      }`}
    >
      <Icon size={18} strokeWidth={2.4} />
    </button>
  ))}
</div>
                <div ref={chartPreviewRef} />
                <MarketChart
                  key={`${selected.symbol}-${tf}-${marketWatchCenterRevision}`}
                  symbol={selected.symbol}
                  tf={tf}
                  candles={selectedCandles as any}
                  liveCandle={liveCandle as any}
                  height={fittedChartHeight}
                  emaConfigs={emaConfigs}
                  bbConfig={bbConfig}
                  heikinAshi={heikinAshi}
                  renko={renko}
                  renkoCandles={effectiveRenkoCandles as any}
                  renkoSourceTf={renkoSource === "M1" || renkoSource === "M5" ? renkoSource : tf}
                  renkoBoxSize={renkoBoxSize > 0 ? renkoBoxSize : undefined}
                  renkoPmoFilter={renkoPmoFilter}
                  showTradeLines={!!scannerChartLevels}
                  levels={scannerChartLevels}
                  highlightTime={highlightTime}
                  activeDrawTool={activeDrawTool}
                  onDrawToolChange={setActiveDrawTool}
                  showSignalPanel={false}
                  supertrendEnabled={supertrendEnabled}
                  supertrendPeriod={supertrendSettings.atrPeriod}
                  supertrendMultiplier={supertrendSettings.factor}
                  supertrendUpLineEnabled={supertrendSettings.upTrend}
                  supertrendDownLineEnabled={supertrendSettings.downTrend}
                  supertrendUpBackground={supertrendSettings.upBackground}
                  supertrendDownBackground={supertrendSettings.downBackground}
                  supertrendUpColor={supertrendSettings.upColor}
                  supertrendDownColor={supertrendSettings.downColor}
                  ribbonEnabled={ribbonEnabled && ribbonSettings.visibleTfs.includes(tf)}
                  ribbonSettings={ribbonSettings}
                  ribbonMtf={ribbonMtfSnapshot.symbol.toUpperCase()===selected.symbol.toUpperCase()?ribbonMtfSnapshot.bars:undefined}
                  patternsEnabled={patternsEnabled}
                  formationMode={!formationV3Available && formationMode === "V3" ? "V2" : formationMode}
                  formationV2Settings={formationV2Settings}
                  formationV5Settings={formationV5Settings}
                  onOscillatorSnapshot={activeOscillators.length ? setOscillatorSnapshot : undefined}
                  onCrosshairTimeChange={onMainOscillatorCrosshair}
                  externalCrosshairTime={oscillatorExternalTime}
                />
                <OscillatorPanels
                  snapshot={oscillatorSnapshot?.key === chartSyncKey(selected.symbol, tf, renko, heikinAshi) ? oscillatorSnapshot : null}
                  active={activeOscillators}
                  autoPlotHeight={oscillatorAutoPlotHeight || undefined}
                  crosshairTime={oscillatorExternalTime ?? oscillatorCrosshairTime}
                  onCrosshairTimeChange={t=>{setOscillatorExternalTime(t);setOscillatorCrosshairTime(t);}}
                  onRemove={n => setActiveOscillators(p => p.filter(x => x !== n))}
                />
              </div>

              <div className={cn("mt-1 w-full min-w-0 lg:hidden", landscapeFullscreen && "hidden")}>
                <PocMiniScanner
                  state={pocScanner}
                  confirmationCount={displayConfirmationCount}
                  confirmationSide={displayConfirmationSide}
                  liquidity={selected.liquidity}
                />
              </div>

              <div className={cn("mt-2 w-full min-w-0", landscapeFullscreen && "hidden")}>
                <div className="mb-2 flex flex-wrap items-center gap-2 rounded-xl border border-cyan-300/15 bg-[#082647]/70 p-2">
                  <button type="button" onClick={() => setTradesTab("active")}
                    aria-pressed={tradesTab === "active"}
                    className={cn("rounded-lg border px-4 py-2 text-xs font-bold transition sm:text-sm", tradesTab === "active" ? "border-cyan-400/70 bg-sky-600 text-white shadow-[0_0_16px_rgba(14,165,233,.25)]" : "border-sky-400/20 bg-[#092b4d] text-sky-200 hover:bg-[#12416b]")}>ACTIVE TRADES <span className="ml-1 rounded-full bg-white/10 px-2 py-0.5">{activeTrades.length}</span></button>
                  <button type="button" onClick={() => setTradesTab("closed")}
                    aria-pressed={tradesTab === "closed"}
                    className={cn("rounded-lg border px-4 py-2 text-xs font-bold transition sm:text-sm", tradesTab === "closed" ? "border-cyan-400/70 bg-sky-600 text-white shadow-[0_0_16px_rgba(14,165,233,.25)]" : "border-sky-400/20 bg-[#092b4d] text-sky-200 hover:bg-[#12416b]")}>CLOSED TRADES <span className="ml-1 rounded-full bg-white/10 px-2 py-0.5">{closedTrades.length}</span></button>
                </div>
                {tradesTab === "active" && <div className="w-full min-w-0 overflow-hidden rounded-2xl border border-cyan-300/25 bg-[#061c37]/80">
                  <div className="border-b border-cyan-300/15 bg-[#0b315c]/75 px-3 py-2 text-sm font-semibold text-white">
                    Active Trades <span className="ml-2 rounded-full bg-cyan-500/20 px-2 py-0.5 text-xs text-cyan-200">{activeTrades.length}</span>
                  </div>
                  <div className="h-[170px] overflow-auto sm:h-[200px] xl:h-[250px]">
                    <table className="w-full min-w-[900px] text-xs sm:text-sm">
                      <thead className="sticky top-0 bg-[#082749] text-sky-100/80"><tr className="border-b border-sky-300/15">
                        {['Data','Instrument','Kierunek','Wejście','SL','TP1','TP2','TP3','Status','Action'].map(h => <th key={h} className="px-2 py-2 text-left">{h}</th>)}
                      </tr></thead>
                      <tbody>
                        {activeTrades.length ? activeTrades.map(t => <tr key={t.id} className="border-b border-sky-300/10 text-sky-50 hover:bg-sky-400/[0.06]">
                          <td className="whitespace-nowrap px-2 py-2">{Number.isFinite(new Date(t.date).getTime()) ? new Intl.DateTimeFormat('pl-PL', {timeZone:'Europe/Amsterdam',day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'}).format(new Date(t.date)) : '—'}</td>
                          <td className="px-2 py-2 font-semibold">{t.instrument} <span className="text-sky-200/50">{t.tf}</span></td>
                          <td className={cn('px-2 py-2 font-bold',t.direction === 'BUY' ? 'text-emerald-300' : 'text-rose-300')}>{t.direction}</td>
                          <td className="px-2 py-2">{formatTradePrice(t.instrument,t.entry)}</td>
                          <td className="px-2 py-2">{formatTradePrice(t.instrument,t.sl)}</td>
                          <td className="px-2 py-2">{formatTradePrice(t.instrument,t.tp1)}</td>
                          <td className="px-2 py-2">{formatTradePrice(t.instrument,t.tp2)}</td>
                          <td className="px-2 py-2">{formatTradePrice(t.instrument,t.tp3)}</td>
                          <td className="px-2 py-2"><span className="rounded-full bg-cyan-500/15 px-2 py-1 font-bold text-cyan-200">{t.tp2Hit ? 'TP2 HIT' : t.tp1Hit ? 'TP1 / BE ACTIVE' : 'OPEN'}</span>{!confirmedAutoTrade(t) && <span className="ml-1 text-[10px] font-semibold text-amber-300" title="Brak potwierdzonego 4/4 w danych API. Strefy są zablokowane.">BRAK 4/4</span>}</td>
                          <td className="px-2 py-2"><button type="button" disabled={!confirmedAutoTrade(t)} onClick={() => openTradePreview(t)} title={confirmedAutoTrade(t) ? `Pokaż ${t.instrument} na wykresie` : "Brak potwierdzonego 4/4 w API"} aria-label={`Podgląd transakcji ${t.instrument}`} className="inline-flex h-7 w-8 items-center justify-center rounded-lg border border-cyan-400/35 bg-cyan-500/10 text-cyan-200 transition hover:bg-cyan-500/25 hover:text-white disabled:cursor-not-allowed disabled:opacity-40"><Eye size={15} /></button></td>
                        </tr>) : <tr><td colSpan={10} className="px-3 py-6 text-center text-sky-100/45">Brak aktywnych transakcji</td></tr>}
                      </tbody>
                    </table>
                  </div>
                </div>}
              {tradesTab === "closed" && <div className={cn(
                "mt-1 w-full overflow-hidden rounded-2xl border border-sky-300/16 bg-[#061c37]/78 shadow-[inset_0_1px_0_rgba(255,255,255,.03)]",
                landscapeFullscreen && "hidden"
              )}>
                <div className="border-b border-sky-300/12 bg-[#0b315c]/75 px-3 py-2 sm:px-4 sm:py-2.5 xl:py-3">
                  <div className="text-sm font-semibold text-white">Closed Trades</div>
                </div>

                <div className="h-[150px] overflow-auto rounded-b-2xl sm:h-[170px] xl:h-[250px]">
                  <table className="min-w-[840px] w-full text-xs sm:text-sm">
                    <thead className="sticky top-0 bg-[#082749] text-sky-100/80">
                      <tr className="border-b border-sky-300/12">
                        <th className="px-3 py-2 text-left">Data</th>
                        <th className="px-3 py-2 text-left">Instrument</th>
                        <th className="px-3 py-2 text-left">Kierunek</th>
                        <th className="px-3 py-2 text-left">Wejście</th>
                        <th className="px-3 py-2 text-left">TP1</th>
                        <th className="px-3 py-2 text-left">TP2</th>
                        <th className="px-3 py-2 text-left">TP3</th>
                        <th className="px-3 py-2 text-left">SL</th>
                        <th className="px-3 py-2 text-left">Status</th>
                      </tr>
                    </thead>

                    <tbody>
                      {closedTrades.length ? (
closedTrades.map((t) => (
  <tr key={t.id} className="border-b border-sky-300/8 text-sky-50 transition hover:bg-sky-400/[0.05]">
    <td className="whitespace-nowrap px-3 py-2">
      {new Intl.DateTimeFormat("pl-PL", {
        timeZone: "Europe/Amsterdam",
        year: "numeric", month: "2-digit", day: "2-digit",
        hour: "2-digit", minute: "2-digit", hour12: false,
      }).format(new Date(t.closedAt ?? t.date)).replace(",", "")}
    </td>

    <td className="px-3 py-2">{t.instrument}</td>

    {/* 🔥 KIERUNEK */}
    <td className="px-3 py-2">
      <span
        className={cn(
          "rounded-full px-2 py-1 text-xs font-bold",
          t.direction === "BUY"
            ? "bg-emerald-500/15 text-emerald-300"
            : "bg-red-500/15 text-red-300"
        )}
      >
        {t.direction}
      </span>
    </td>

    <td className="px-3 py-2">{formatTradePrice(t.instrument, t.entry)}</td>
    <td className="px-3 py-2">{formatTradePrice(t.instrument, t.tp1)}</td>
    <td className="px-3 py-2">{formatTradePrice(t.instrument, t.tp2)}</td>
    <td className="px-3 py-2">{formatTradePrice(t.instrument, t.tp3)}</td>
    <td className="px-3 py-2">{formatTradePrice(t.instrument, t.sl)}</td>

    {/* 🔥 STATUS */}
    <td className="px-3 py-2">
      {(() => {
        const safeStatus =
          typeof t.status === "object" ? (t.status as any).status : t.status;

        return (
          <span
            className={cn(
  "rounded-full px-3 py-1 text-xs font-bold",

  (safeStatus === "TP2" || safeStatus === "TP3")
    ? "bg-emerald-500/25 text-emerald-200"

    : safeStatus === "TP1_BE"
    ? "bg-yellow-500/20 text-yellow-300"

    : "bg-red-500/20 text-red-300"
)}
          >
            {safeStatus || "—"}
          </span>
        );
      })()}
    </td>
  </tr>
))
                      ) : (
                        <tr>
                          <td colSpan={9} className="px-3 py-6 text-center text-sky-100/45">
                            Brak zamkniętych trade’ów
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>}

              </div>

              <div className={cn(
                "flex items-center justify-end gap-2 border-t border-sky-300/10 px-4 py-3",
                landscapeFullscreen && "hidden"
              )}>
                <Button
                  variant="outline"
                  onClick={exportClosedTradesToXlsx}
                  disabled={!closedTrades.length}
                  className="gap-2 border-cyan-300/35 bg-cyan-500/10 text-cyan-100 shadow-[0_0_18px_rgba(34,211,238,.12)] hover:border-cyan-300/65 hover:bg-cyan-500/15 disabled:cursor-not-allowed disabled:opacity-40"
                  title="Eksportuj Closed Trades do pliku XLSX"
                >
                  <FileSpreadsheet className="h-4 w-4" />
                  Trade log
                </Button>

                {/* Clean log intentionally hidden from the normal scanner UI.
                    Destructive clearing should be exposed only from an authenticated admin surface. */}
              </div>

            </CardContent>
          </Card>
          <dialog
            ref={setFullscreenSettingsHost}
            aria-label="Ustawienia wskaźników"
            data-fx-settings-portal="fullscreen"
            className="fixed inset-0 z-[2147483647] m-0 h-[100dvh] w-screen max-h-none max-w-none overflow-visible border-0 bg-transparent p-0 text-inherit backdrop:bg-transparent"
            onCancel={(event) => {
              event.preventDefault();
              closeIndicatorSettings();
            }}
            onClick={(event) => {
              if (event.target === event.currentTarget) closeIndicatorSettings();
            }}
          />
        </div>
      </div>

      <div className="hidden">{flashKey}</div>
    
      {renkoPanelOpen && settingsPortalHost ? createPortal(
        <div data-fx-settings-scroll className="fixed inset-0 z-[11001] flex items-start justify-center overflow-y-auto overscroll-contain bg-black/25 p-2 pt-16 backdrop-blur-[2px] sm:justify-end sm:p-4 sm:pt-20">
          <div className="flex max-h-[calc(100dvh-5rem)] w-full max-w-[620px] flex-col overflow-hidden rounded-[18px] sm:max-h-[calc(100dvh-6rem)] sm:rounded-[22px] border border-emerald-300/35 bg-[#07182c] text-white shadow-[0_30px_90px_rgba(0,0,0,.55),0_0_35px_rgba(34,197,94,.10)]">
            <div className="flex shrink-0 items-center justify-between border-b border-white/10 px-5 py-4">
              <div>
                <div className="text-lg font-black">Renko</div>
                <div className="mt-0.5 text-[11px] text-sky-100/45">
                  Wielkość cegły i potwierdzenie formacji
                </div>
              </div>

              <button
                type="button"
                onClick={() => setRenkoPanelOpen(false)}
                className="grid h-9 w-9 place-items-center rounded-xl border border-white/10 bg-white/[0.03] text-xl text-sky-100/70 transition hover:bg-white/[0.08] hover:text-white"
              >
                ×
              </button>
            </div>

            <div data-renko-settings-scroll className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-5">
              <div className="mb-5">
                <div className="mb-3 text-[10px] font-black uppercase tracking-[.15em] text-sky-100/35">
                  Tryb Box Size
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <button
                    type="button"
                    onClick={() => setRenkoDraftMode("AUTO")}
                    className={cn(
                      "rounded-xl border px-4 py-3 text-left transition",
                      renkoDraftMode === "AUTO"
                        ? "border-emerald-300/40 bg-emerald-500/12 text-emerald-100"
                        : "border-white/10 bg-white/[0.025] text-sky-100/65 hover:bg-white/[0.05]"
                    )}
                  >
                    <div className="text-sm font-black">AUTO ATR</div>
                    <div className="mt-1 text-[10px] leading-4 opacity-60">
                      ATR(14) × 0.8, stała wielkość cegły po wczytaniu wykresu.
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => setRenkoDraftMode("MANUAL")}
                    className={cn(
                      "rounded-xl border px-4 py-3 text-left transition",
                      renkoDraftMode === "MANUAL"
                        ? "border-sky-300/40 bg-sky-500/12 text-sky-100"
                        : "border-white/10 bg-white/[0.025] text-sky-100/65 hover:bg-white/[0.05]"
                    )}
                  >
                    <div className="text-sm font-black">MANUAL</div>
                    <div className="mt-1 text-[10px] leading-4 opacity-60">
                      Sam ustawiasz stałą wielkość każdej cegły Renko.
                    </div>
                  </button>
                </div>
              </div>

              <div className="mb-4 rounded-2xl border border-white/10 bg-white/[0.025] p-4">
                <div className="mb-3 text-sm font-black">Źródło danych Renko</div>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  {([
                    ["M1", "M1"],
                    ["M5", "M5"],
                    ["CURRENT", "Aktualny TF"],
                    ["AUTO", "AUTO"],
                  ] as const).map(([value, label]) => (
                    <button
                      key={value}
                      type="button"
                      onClick={() => setRenkoDraftSource(value)}
                      className={cn(
                        "rounded-xl border px-3 py-2 text-xs font-black transition",
                        renkoDraftSource === value
                          ? "border-emerald-300/45 bg-emerald-500/15 text-emerald-100"
                          : "border-white/10 bg-white/[0.025] text-sky-100/60 hover:bg-white/[0.06]"
                      )}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <div className="mt-3 text-[10px] leading-4 text-sky-100/40">
                  Źródło M1 pozwala budować Renko ze świec M1 również na wykresie M15.
                </div>
              </div>

              <div className="rounded-2xl border border-white/10 bg-white/[0.025] p-4">
                <div className="flex items-center justify-between gap-4">
                  <div>
                    <div className="text-sm font-black">Box Size</div>
                    <div className="mt-1 text-[10px] text-sky-100/40">
                      {renkoDraftMode === "AUTO"
                        ? "AUTO — wartość wyliczana z ATR."
                        : "Wpisz ręczną wielkość cegły dla aktualnego instrumentu."}
                    </div>
                  </div>

                  <input
                    type="number"
                    min={0}
                    step="any"
                    disabled={renkoDraftMode === "AUTO"}
                    value={renkoDraftMode === "AUTO" ? 0 : renkoDraftBoxSize}
                    onChange={(e) =>
                      setRenkoDraftBoxSize(
                        Math.max(0, Number(e.target.value) || 0)
                      )
                    }
                    className="h-11 w-36 rounded-xl border border-sky-300/20 bg-[#0b315c]/75 px-3 text-sm font-black text-white outline-none transition focus:border-emerald-300/45 disabled:cursor-not-allowed disabled:opacity-40"
                  />
                </div>
              </div>

              <label className="mt-3 flex cursor-pointer items-start gap-3 rounded-xl border border-white/10 bg-white/[0.025] px-3 py-2.5">
                <input
                  type="checkbox"
                  checked={renkoDraftPmoFilter}
                  onChange={(e) => setRenkoDraftPmoFilter(e.target.checked)}
                  className="mt-0.5 h-4 w-4 shrink-0 accent-emerald-400"
                />
                <span>
                  <span className="block text-xs font-bold text-sky-100">Filtr PMO 35/20/10 – tylko Renko</span>
                  <span className="mt-1 block text-[10px] leading-4 text-sky-100/55">
                    Opcjonalnie ogranicza formacje BUY/SELL do zgodnego momentum. Nie zmienia Candles, HA ani skanera AUTO 4/4.
                  </span>
                </span>
              </label>
            </div>

            <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-white/10 bg-[#061425] px-5 py-4">
              <button
                type="button"
                onClick={() => {
                  setRenkoDraftMode("AUTO");
                  setRenkoDraftBoxSize(0);
                  setRenkoDraftSource("M1");
                  setRenkoDraftPmoFilter(false);
                }}
                className="rounded-xl border border-white/10 bg-white/[0.035] px-4 py-2 text-sm font-bold text-sky-100/75 transition hover:bg-white/[0.07] hover:text-white"
              >
                Domyślne
              </button>

              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setRenkoPanelOpen(false)}
                  className="rounded-xl border border-white/10 bg-white/[0.035] px-5 py-2 text-sm font-bold text-sky-100/75 transition hover:bg-white/[0.07] hover:text-white"
                >
                  Anuluj
                </button>

                <button
                  type="button"
                  onClick={() => {
                    const nextBox =
                      renkoDraftMode === "AUTO"
                        ? 0
                        : Math.max(0, renkoDraftBoxSize);

                    setRenkoBoxSize(nextBox);
                    setRenkoSource(renkoDraftSource);
                    setRenkoPmoFilter(renkoDraftPmoFilter);
                    try { window.localStorage.setItem("fxtrade:renko:pmo-filter-v1", String(renkoDraftPmoFilter)); } catch {}
                    setRenko(true);
                    setHeikinAshi(false);
                    setRenkoPanelOpen(false);
                  }}
                  className="rounded-xl border border-emerald-300/35 bg-emerald-500/15 px-5 py-2 text-sm font-black text-emerald-100 shadow-[0_0_18px_rgba(34,197,94,.12)] transition hover:bg-emerald-500/25"
                >
                  Zapisz
                </button>
              </div>
            </div>
          </div>
        </div>, settingsPortalHost
      ) : null}

      {supertrendPanelOpen && settingsPortalHost ? createPortal(
        <div data-fx-settings-scroll className="fixed inset-0 z-[11001] flex items-start justify-end overflow-y-auto overscroll-contain bg-black/25 p-4 pt-20 backdrop-blur-[2px]">
          <div className="w-full max-w-[760px] overflow-hidden rounded-[22px] border border-emerald-300/35 bg-[#07182c] text-white shadow-[0_30px_90px_rgba(0,0,0,.55),0_0_35px_rgba(34,197,94,.10)]">
            <div className="flex items-center justify-between border-b border-white/10 px-5 py-4">
              <div>
                <div className="text-lg font-black">SuperTrend</div>
                <div className="mt-0.5 text-[11px] text-sky-100/45">
                  Parametry i styl wskaźnika
                </div>
              </div>

              <button
                type="button"
                onClick={() => setSupertrendPanelOpen(false)}
                className="grid h-9 w-9 place-items-center rounded-xl border border-white/10 bg-white/[0.03] text-xl text-sky-100/70 transition hover:bg-white/[0.08] hover:text-white"
              >
                ×
              </button>
            </div>

            <div className="grid gap-0 md:grid-cols-2">
              <section className="border-b border-white/10 p-5 md:border-b-0 md:border-r">
                <div className="mb-5 flex items-center gap-2">
                  <span className="h-1.5 w-1.5 rounded-full bg-sky-400" />
                  <h3 className="text-sm font-black">Argumenty</h3>
                </div>

                <div className="space-y-4">
                  <label className="flex items-center justify-between gap-4">
                    <span className="text-sm text-sky-100/80">Długość ATR</span>
                    <input
                      type="number"
                      min={2}
                      max={200}
                      value={supertrendDraft.atrPeriod}
                      onChange={(e) =>
                        setSupertrendDraft((prev) => ({
                          ...prev,
                          atrPeriod: Math.max(2, Math.min(200, Number(e.target.value) || 10)),
                        }))
                      }
                      className="h-10 w-28 rounded-xl border border-sky-300/20 bg-[#0b315c]/75 px-3 text-sm font-bold text-white outline-none focus:border-emerald-300/45"
                    />
                  </label>

                  <label className="flex items-center justify-between gap-4">
                    <span className="text-sm text-sky-100/80">Współczynnik</span>
                    <input
                      type="number"
                      min={0.1}
                      max={20}
                      step={0.1}
                      value={supertrendDraft.factor}
                      onChange={(e) =>
                        setSupertrendDraft((prev) => ({
                          ...prev,
                          factor: Math.max(0.1, Math.min(20, Number(e.target.value) || 3)),
                        }))
                      }
                      className="h-10 w-28 rounded-xl border border-sky-300/20 bg-[#0b315c]/75 px-3 text-sm font-bold text-white outline-none focus:border-emerald-300/45"
                    />
                  </label>

                  <div className="mt-6 border-t border-white/10 pt-5">
                    <div className="mb-3 text-[10px] font-black uppercase tracking-[.15em] text-sky-100/35">
                      Obliczenie
                    </div>

                    <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-white/8 bg-white/[0.025] p-3">
                      <input
                        type="checkbox"
                        checked={supertrendDraft.waitForClose}
                        onChange={(e) =>
                          setSupertrendDraft((prev) => ({
                            ...prev,
                            waitForClose: e.target.checked,
                          }))
                        }
                        className="mt-0.5 h-4 w-4 accent-emerald-500"
                      />
                      <span>
                        <span className="block text-sm font-bold">
                          Poczekaj na zamknięcie świecy
                        </span>
                        <span className="mt-1 block text-[10px] leading-4 text-sky-100/40">
                          Sygnał SuperTrend jest liczony z ostatniej zamkniętej świecy.
                        </span>
                      </span>
                    </label>
                  </div>
                </div>
              </section>

              <section className="p-5">
                <div className="mb-5 flex items-center gap-2">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                  <h3 className="text-sm font-black">Styl</h3>
                </div>

                <div className="space-y-3">
                  {[
                    {
                      key: "upTrend" as const,
                      label: "Up Trend",
                      colorKey: "upColor" as const,
                    },
                    {
                      key: "downTrend" as const,
                      label: "Down Trend",
                      colorKey: "downColor" as const,
                    },
                  ].map((item) => (
                    <div
                      key={item.key}
                      className="flex items-center justify-between rounded-xl border border-white/8 bg-white/[0.025] px-3 py-2.5"
                    >
                      <label className="flex cursor-pointer items-center gap-3">
                        <input
                          type="checkbox"
                          checked={supertrendDraft[item.key]}
                          onChange={(e) =>
                            setSupertrendDraft((prev) => ({
                              ...prev,
                              [item.key]: e.target.checked,
                            }))
                          }
                          className="h-4 w-4 accent-emerald-500"
                        />
                        <span className="text-sm font-bold">{item.label}</span>
                      </label>

                      <div className="flex items-center gap-2">
                        <input
                          type="color"
                          value={supertrendDraft[item.colorKey]}
                          onChange={(e) =>
                            setSupertrendDraft((prev) => ({
                              ...prev,
                              [item.colorKey]: e.target.value,
                            }))
                          }
                          className="h-8 w-11 cursor-pointer rounded-lg border border-white/15 bg-transparent p-1"
                        />
                        <span
                          className="h-[2px] w-8 rounded-full"
                          style={{ background: supertrendDraft[item.colorKey] }}
                        />
                      </div>
                    </div>
                  ))}

                  <label className="flex cursor-pointer items-center justify-between rounded-xl border border-white/8 bg-white/[0.025] px-3 py-3">
                    <span className="flex items-center gap-3">
                      <input
                        type="checkbox"
                        checked={supertrendDraft.upBackground}
                        onChange={(e) =>
                          setSupertrendDraft((prev) => ({
                            ...prev,
                            upBackground: e.target.checked,
                          }))
                        }
                        className="h-4 w-4 accent-emerald-500"
                      />
                      <span className="text-sm font-bold">Uptrend background</span>
                    </span>
                    <span className="grid h-7 w-7 place-items-center rounded-lg border border-emerald-300/20 bg-emerald-500/10">
                      <span className="h-3.5 w-3.5 rounded-sm bg-emerald-400/35" />
                    </span>
                  </label>

                  <label className="flex cursor-pointer items-center justify-between rounded-xl border border-white/8 bg-white/[0.025] px-3 py-3">
                    <span className="flex items-center gap-3">
                      <input
                        type="checkbox"
                        checked={supertrendDraft.downBackground}
                        onChange={(e) =>
                          setSupertrendDraft((prev) => ({
                            ...prev,
                            downBackground: e.target.checked,
                          }))
                        }
                        className="h-4 w-4 accent-emerald-500"
                      />
                      <span className="text-sm font-bold">Downtrend background</span>
                    </span>
                    <span className="grid h-7 w-7 place-items-center rounded-lg border border-red-300/20 bg-red-500/10">
                      <span className="h-3.5 w-3.5 rounded-sm bg-red-400/30" />
                    </span>
                  </label>
                </div>

                <div className="mt-5 rounded-xl border border-emerald-300/15 bg-emerald-500/[0.045] px-3 py-2.5 text-[10px] leading-4 text-sky-100/50">
                  Zielona linia jest rysowana pod świecami w trendzie wzrostowym,
                  a czerwona nad świecami w trendzie spadkowym.
                </div>
              </section>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/10 bg-[#061425] px-5 py-4">
              <button
                type="button"
                onClick={() =>
                  setSupertrendDraft({ ...DEFAULT_SUPERTREND_SETTINGS })
                }
                className="rounded-xl border border-white/10 bg-white/[0.035] px-4 py-2 text-sm font-bold text-sky-100/75 transition hover:bg-white/[0.07] hover:text-white"
              >
                Domyślne
              </button>

              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setSupertrendPanelOpen(false)}
                  className="rounded-xl border border-white/10 bg-white/[0.035] px-5 py-2 text-sm font-bold text-sky-100/75 transition hover:bg-white/[0.07] hover:text-white"
                >
                  Anuluj
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSupertrendSettings({ ...supertrendDraft });
                    setSupertrendEnabled(true);
                    setSupertrendPanelOpen(false);
                  }}
                  className="rounded-xl border border-emerald-300/35 bg-emerald-500/15 px-5 py-2 text-sm font-black text-emerald-100 shadow-[0_0_18px_rgba(34,197,94,.12)] transition hover:bg-emerald-500/25"
                >
                  Zapisz
                </button>
              </div>
            </div>
          </div>
        </div>, settingsPortalHost
      ) : null}

</main>
  );
}
