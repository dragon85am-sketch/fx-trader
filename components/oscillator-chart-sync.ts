// Shared display timeline; never reconstruct an independent candle stream.
export type SyncCandle = { time: number; open: number; high: number; low: number; close: number };
export type OscillatorChartSnapshot = {
  key: string;
  candles: SyncCandle[];
  x: (number | null)[];
  plotWidth: number;
  chartWidth: number;
  barSpacing: number;
  // DOM anchor for mapping chart CSS coordinates to the real oscillator SVG.
  chartElement?: HTMLElement;
  plotOffset?: number;
};
export function chartSyncKey(symbol: string, tf: string | undefined, renko: boolean, ha: boolean) {
  return JSON.stringify([symbol, tf ?? "", renko ? "RENKO" : ha ? "HA" : "CANDLES"]);
}
export function syncCandleIndex(snapshot: OscillatorChartSnapshot, time: number | null): number {
  return time === null ? -1 : snapshot.candles.findIndex(c => c.time === time);
}
// Do not snap to a non-existent bar in the right margin or a whitespace slot.
export function syncTimeAtX(snapshot: OscillatorChartSnapshot, x: number): number | null {
  if (!Number.isFinite(x) || x < 0 || x >= snapshot.plotWidth || snapshot.barSpacing <= 0) return null;
  let best = -1, distance = Infinity;
  snapshot.x.forEach((v, i) => { if (v !== null && Math.abs(v - x) < distance) { best = i; distance = Math.abs(v - x); } });
  return best >= 0 && distance <= snapshot.barSpacing / 2 + 0.01 ? snapshot.candles[best].time : null;
}
export function syncVisibleIndices(snapshot: OscillatorChartSnapshot): [number, number] {
  let first = -1, last = -1;
  const margin = Math.max(1, snapshot.barSpacing);
  snapshot.x.forEach((v, i) => { if (v !== null && v >= -margin && v <= snapshot.plotWidth + margin) { if (first < 0) first = i; last = i; } });
  // Retain one neighbour on each side so a line can cross the clip boundary.
  return first < 0 ? [0, -1] : [Math.max(0, first - 1), Math.min(snapshot.candles.length - 1, last + 1)];
}

// The panel can have different borders, width or CSS scale than the chart.
// Map from chart-plot coordinates into the actual panel viewBox, not a
// proportional range of candle indices. Coordinates beyond the last bar stay blank.
export type SyncProjection = { width: number; origin: number; scale: number };
export function syncProjection(chartLeft: number, chartRectWidth: number, chartWidth: number, plotOffset: number, panelLeft: number, panelWidth: number): SyncProjection | null {
  if (![chartLeft,chartRectWidth,chartWidth,plotOffset,panelLeft,panelWidth].every(Number.isFinite) || chartRectWidth <= 0 || chartWidth <= 0 || panelWidth <= 0) return null;
  const scale = chartRectWidth / chartWidth;
  return { width: panelWidth, origin: chartLeft - panelLeft + plotOffset * scale, scale };
}
export function syncProjectX(p: SyncProjection, x: number | null): number {
  return x === null || !Number.isFinite(x) ? NaN : p.origin + x * p.scale;
}
export function syncUnprojectX(p: SyncProjection, x: number): number {
  return (x - p.origin) / p.scale;
}
export function syncClipBounds(p: SyncProjection, snapshot: OscillatorChartSnapshot): [number, number] {
  const left = Math.max(0, Math.min(p.width, p.origin));
  const right = Math.max(left, Math.min(p.width, syncProjectX(p,snapshot.plotWidth)));
  return [left,right];
}
