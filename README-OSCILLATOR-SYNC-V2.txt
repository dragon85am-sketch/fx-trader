FX TRADE - Universal Oscillator Sync PRO V2 (alignment hotfix)
Base: oscillator-sync-pro commit aff8b18 / first Universal Oscillator Sync ZIP.
Scope: MarketChart, ScannerOscillators, sync helper, regression tests only.

The oscillator uses actual rendered candle-series OHLC and timeToCoordinate.
V2 maps each chart coordinate into the actual SVG screen rectangle (including
width, borders, left scale and CSS scaling). The last point is not stretched
into future space. Crosshair uses the inverse projection. Data writes explicitly
invalidate snapshots; a 150 ms geometry reconciliation runs only with active
oscillators, deduplicating identical snapshots. Header displays SYNC V2 so an
old browser bundle can be distinguished from the new version.

Back up the 4 existing files, then extract into C:\fx-trader preserving paths.
Run from that directory (on oscillator-sync-pro):
  npx tsc --noEmit
  npx tsx scripts/test-universal-oscillator-sync.ts
  npm run dev
Browser: use BTCUSD M5 Renko; turn on PMO, RSI and MACD. Pan until the last
brick is near the middle of the price plot. Oscillator lines must end at that
same X coordinate; the future space must contain no oscillator data trace.
Check SYNC V2 label, zoom, hover in blank margin, toggle HA/candles, resize,
change symbol/TF and confirm live updates. Test all enabled oscillator types.

Verification in this environment: syntax transpilation of changed code files,
strict TypeScript check of the pure helper, execution of numerical tests for
20 oscillators with 3 synthetic chart modes and V2 projection regressions
(React import stub; no UI hooks executed). Full app build and browser test
not executed here. The exact cause of the production screenshot has not been
reproduced; prior deployment aff8b18 is reported SUCCESS by Railway.
No database, collector, feed, signal engine, or server configuration changes.
Do not push main. Only deploy fx-trader after local validation. The service
was pinned to aff8b18: a new branch push alone will not update production.
