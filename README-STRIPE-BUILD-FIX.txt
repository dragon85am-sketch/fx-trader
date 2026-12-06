FX TRADE - STRIPE BUILD FIX PRO

Base: user-supplied FX-TRADE-BUILD-FIX.zip (10 affected source files).
Cause: Stripe SDK instantiated at module scope during Next.js Collecting page data.
Fix: defer reading STRIPE_SECRET_KEY and creating Stripe until the authenticated
request/render actually needs Stripe. Missing key remains an error at runtime.
Admin page explicitly uses dynamic rendering. Webhook already initializes Stripe
inside POST and is unchanged. No dummy credentials, no changes to payment logic,
auth checks, database schema, oscillator files, or deployment variables.

Install into C:\fx-trader, preserving directories; back up changed files first.
Review git diff. Do not copy any .env file or change keys.
Run from project root:
  node scripts/test-stripe-build-fix.cjs
  npx tsc --noEmit
  npm run build
Check each exit code. Test uses stubbed dependencies, isolated VM env and a mock
Stripe client; it performs no network, payment, database, or email operations.
Full application dependencies are not provided here; full build and runtime
integration tests remain required. Do not trigger real payout for testing.
This patch does not address OHLC history settings or Renko alignment.
