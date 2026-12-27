// AUTO 4/4 common directional engine. No imports from React, Prisma or chart APIs.
// The four directional checks are copied from deployed V4.12.25; the unfinished
// bar is an internal sentinel, never used as evidence.
export type Side = "BUY" | "SELL";
type Signal = "UP" | "DOWN" | "NONE";
type CandlePattern = "NONE";
export type Candle = {time:number;open:number;high:number;low:number;close:number;volume?:number};
export type Timeframe = "M1"|"M5"|"M15"|"M30"|"H1"|"H4"|"D1";
export const FRAME_SECONDS: Record<Timeframe,number> = {M1:60,M5:300,M15:900,M30:1800,H1:3600,H4:14400,D1:86400};
const EMA_FAST=14,WMA_SLOW=40,ADX_PERIOD=14,ADX_MIN=22;
export const LIQ_THRESHOLD_HIGH=70;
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

export function calcATR14(candles: Array<{ high: number; low: number; close: number }>) {
  return calcATR(candles, 14);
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

export function computeLiquidityScores(items: Array<{ atrPct: number; volume: number }>) {
  const atrs = items.map((i) => i.atrPct);
  const vols = items.map((i) => Math.log(1 + Math.max(0, i.volume)));
  const atrN = normalize01(atrs);
  const volN = normalize01(vols);

  return items.map((_, idx) => {
    const score01 = clamp01(0.55 * volN[idx] + 0.45 * atrN[idx]);
    return clamp0_100(Math.round(score01 * 100));
  });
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


// Work with explicitly completed UTC buckets on both server and client.
// Require the latest expected completed bucket, not a stale penultimate bar.
export function closedWindow(candles: Candle[], tf: Timeframe, nowMs=Date.now()): Candle[] {
  const step = FRAME_SECONDS[tf];
  if (!step || !Number.isFinite(nowMs)) return [];
  const boundary = Math.floor(nowMs / 1000 / step) * step;
  const byTime = new Map<number,Candle>();
  for (const c of candles) {
    if (!Number.isInteger(c.time) || c.time % step ||
        c.time >= boundary || ![c.open,c.high,c.low,c.close].every(v=>Number.isFinite(v)&&v>0) ||
        c.high < Math.max(c.open,c.close) || c.low > Math.min(c.open,c.close)) continue;
    byTime.set(c.time,c);
  }
  const closed = [...byTime.values()].sort((a,b)=>a.time-b.time).slice(-299);
  if (closed.length < 44 || closed.at(-1)?.time !== boundary-step) return [];
  // Do not mistake a gap in recent source candles for a sweep or momentum.
  for (let i=closed.length-5;i<closed.length-1;i++) if (closed[i+1].time-closed[i].time!==step) return [];
  return closed;
}
export function withSentinel(closed: Candle[], tf: Timeframe): Candle[] {
  const last = closed.at(-1);
  if (!last) return [];
  const p = last.close;
  return [...closed,{time:last.time+FRAME_SECONDS[tf],open:p,high:p,low:p,close:p,volume:0}];
}
export function liquidityMetric(candles: Candle[],tf:Timeframe,nowMs=Date.now()) {
  const closed=closedWindow(candles,tf,nowMs);
  if (!closed.length) return null;
  const atr=calcATR14(closed);
  const close=closed[closed.length-1].close;
  const volume=closed.reduce((n,c)=>n+(Number.isFinite(c.volume)?Math.max(0,c.volume??0):0),0);
  return {atrPct:atr/close,volume};
}
export function evaluateAuto4(candles:Candle[],tf:Timeframe,liquidity:number,nowMs=Date.now()) {
  const closed=closedWindow(candles,tf,nowMs);
  if (!closed.length) return {fresh:false, count:0 as 0|1|2|3|4,side:null as Side|null,ready:false,closed,signalTime:undefined as number|undefined};
  const input=withSentinel(closed,tf);
  const best=getBestConfirmation({candles:input,emaWmaSignal:getEmaWmaSignal(input),adxDiSignal:getAdxDiSignal(input).signal});
  return {fresh:true,count:best.count,side:best.side,ready:best.count===4&&!!best.side&&Number.isFinite(liquidity)&&liquidity>=LIQ_THRESHOLD_HIGH,closed,signalTime:closed[closed.length-1].time};
}
