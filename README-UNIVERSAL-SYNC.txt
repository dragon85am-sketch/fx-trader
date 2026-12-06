FX TRADE - Universal Chart & Oscillator Sync PRO
Base: RENKO-SYNC-PRO.zip (MarketChart.tsx) and RENKO-SYNC-INTEGRATION.zip (app/skaner/fx/page.tsx, ScannerOscillators.tsx).

Before replacing the 3 existing files, back them up outside the repository. Preserve directory structure when extracting. The archive adds components/oscillator-chart-sync.ts and scripts/test-universal-oscillator-sync.ts.

One source: actual Lightweight Charts candlestick series (standard OHLC, Heikin Ashi, Renko AUTO/MANUAL). A frame-coalesced snapshot includes bar OHLC, timestamp and real x coordinates; data changes, logical/time range changes and size changes trigger a refresh. All 20 oscillators consume the snapshot. No separate oscillator OHLC stream; no interpolation of x from candle count. Crosshair uses exact rendered timestamps and clears in blank space. Main chart drives zoom/pan of all panels. Existing formulas, settings, colors and storage remain unchanged; no formula equivalence certification. Renko keeps its existing synthetic unique timestamps and forming brick behavior. Oscillator values can change until the current bar closes. No DB, feed, signal engine or collector change.

Verification in this environment: TypeScript syntax/transpilation of all five code files; strict type check of pure sync helper; execution of the test with a React import stub (no UI hooks called). PASS for synthetic standard/HA/Renko inputs, all 20 oscillator lengths and finite final values, simulated append, sparse coordinates, hover/margins, pan, zoom and context keys. This is NOT a full Next.js build or an interactive browser test.

Local validation (PowerShell from project root):
  npx tsc --noEmit
  npx tsx scripts/test-universal-oscillator-sync.ts
  npm run dev
Browser: enable several oscillators, change Candle/HA/Renko modes, switch AUTO/MANUAL and source TF, switch symbol and TF, zoom/pan main chart, hover chart and oscillator, resize/fullscreen, inspect live tick/current bar. Check values/positions, blank space, crosshair leave, and frozen trade levels. Test all 20 before deployment. No git push before validation. Only deploy fx-trader after verifying other auto-deploy settings.
