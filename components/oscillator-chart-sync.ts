// Shared display timeline; never reconstruct an independent candle stream.
export type SyncCandle = { time: number; open: number; high: number; low: number; close: number };
export type OscillatorChartSnapshot = {
  key: string;
  candles: SyncCandle[];
  x: (number | null)[];
  plotWidth: number;
  chartWidth: number;
  barSpacing: number;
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
