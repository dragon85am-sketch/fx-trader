import { databasePresenceHealth } from "../lib/market/database-presence-health";
import { createSqlHealthAudit } from "../lib/market/sql-health-audit";
import { PrismaClient } from "@prisma/client";
import { io } from "socket.io-client";
import dotenv from "dotenv";
import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { performance, monitorEventLoopDelay } from "node:perf_hooks";
import { getCollectorSymbols, normalizeMarketSymbol, toLiveRatesSymbol } from "../lib/market/master-symbols";
import { LiveCandleEngine } from "../lib/market/live-candle-engine";
import { chooseNextChunk } from "../lib/market/history-priority";

dotenv.config({ path: ".env.local" });
dotenv.config({ path: ".env" });
const v582Audit = createSqlHealthAudit();
function v584RecoveryHealth() {
  const audit = v582Audit.snapshot();
  return { version: "5.8.4", mode: "DRY_RUN", executionAllowed: false,
    status: audit.status, lastSuccessAt: audit.lastSuccessAt, ageMs: audit.ageMs,
    current: audit.status === "SQL_READ_OK", summary: audit.result?.recovery ?? null };
}

// V5.2: passive Prisma/pool diagnostics. Never expose the connection string.
function safeDbPoolConfig() {
  try {
    const url = new URL(process.env.DATABASE_URL || "");
    return {
      poolerHost: url.hostname.endsWith(".pooler.supabase.com"),
      port: url.port || "default",
      connectionLimit: url.searchParams.get("connection_limit") || "default",
      pgbouncer: url.searchParams.get("pgbouncer") || "unset",
      sslEnabled: url.searchParams.get("sslmode") !== "disable",
    };
  } catch { return { configured: Boolean(process.env.DATABASE_URL), validUrl: false }; }
}
const dbPoolConfig = safeDbPoolConfig();
const prismaErrorCounts: Record<string, number> = {};
let lastPrismaError: { at: number; code: string; durationMs: number; rows: number } | null = null;
function recordPrismaError(error: unknown, durationMs: number, rows: number) {
  const e = error as { code?: unknown; name?: unknown } | null;
  const code = typeof e?.code === "string" && /^P\d{4}$/.test(e.code) ? e.code :
    (typeof e?.name === "string" && /^[A-Za-z]+Error$/.test(e.name) ? e.name : "UnknownError");
  prismaErrorCounts[code] = (prismaErrorCounts[code] || 0) + 1;
  lastPrismaError = { at: Date.now(), code, durationMs, rows };
  console.warn(`[MASTER V5.2] PRISMA_ERROR code=${code} durationMs=${durationMs} rows=${rows} count=${prismaErrorCounts[code]}`);
}
// V5.3: passive latency correlation only. No extra DB queries or connections.
const v53EventLoop = monitorEventLoopDelay({ resolution: 20 });
v53EventLoop.enable();
let v53SlowSamples = 0;
let v53SlowWithLoopDelay = 0;
let v53SlowWithoutLoopDelay = 0;
let v53LastSlow: { at: number; sqlMs: number; rows: number; loopMaxMs: number; loopMeanMs: number; eventLoopUtilization: number; interpretation: string } | null = null;
let v53MaxObservedLoopDelayMs = 0;
function v53LatencyDiagnostics() {
  return { version: "5.3-passive-latency-correlation", slowThresholdMs: 5000,
    slowSamples: v53SlowSamples, slowWithLoopDelay: v53SlowWithLoopDelay,
    slowWithoutLoopDelay: v53SlowWithoutLoopDelay,
    maxObservedLoopDelayMs: Math.round(v53MaxObservedLoopDelayMs), lastSlow: v53LastSlow,
    note: "SQL duration includes Prisma queue/pool/network/database; loop metrics are correlation, not attribution" };
}
// V5.4: passive synchronous-I/O and CPU correlation. Existing durability is unchanged.
let v54WalSyncTotalMs = 0;
let v54WalSlowCount = 0;
let v54CheckpointTotalMs = 0;
let v54CheckpointSlowCount = 0;
let v54LastCheckpointParts: { serializeMs: number; fileSyncMs: number; dirSyncMs: number; walTruncateMs: number; totalMs: number } | null = null;
let v54LastSlowSql: { at: number; sqlMs: number; cpuMs: number; cpuShare: number; walSyncMsDuringSql: number; checkpointMsDuringSql: number; loopMaxMs: number; rows: number } | null = null;
function v54Diagnostics() {
  return { version: "5.4-passive-io-cpu-correlation", walSyncTotalMs: v54WalSyncTotalMs,
    walSlowCount: v54WalSlowCount, checkpointTotalMs: v54CheckpointTotalMs,
    checkpointSlowCount: v54CheckpointSlowCount, lastCheckpointParts: v54LastCheckpointParts,
    lastSlowSql: v54LastSlowSql,
    note: "WAL wall time is asynchronous in V5.6; correlation is not causation." };
}
// V5.5: attribution of synchronous WAL phases, measured without changing I/O ordering.
let v55WalOpenMs = 0;
let v55WalWriteMs = 0;
let v55WalFsyncMs = 0;
let v55WalCloseMs = 0;
let v55WalSamples = 0;
let v55WalDuringSql = 0;
let v55WalMaxFsyncMs = 0;
let v55LastWalSlow: { at: number; openMs: number; writeMs: number; fsyncMs: number; closeMs: number; totalMs: number } | null = null;
let v55LastSql: { at: number; sqlWallMs: number; walWallMs: number; walFsyncMs: number; walCount: number; checkpointWallMs: number; cpuMs: number; loopMaxMs: number; residualWallMs: number } | null = null;
function v55Diagnostics() {
  return {
    version: "5.5-passive-wal-phase-attribution",
    walSamples: v55WalSamples, walDuringSql: v55WalDuringSql,
    walOpenTotalMs: Math.round(v55WalOpenMs), walWriteTotalMs: Math.round(v55WalWriteMs),
    walFsyncTotalMs: Math.round(v55WalFsyncMs), walCloseTotalMs: Math.round(v55WalCloseMs),
    walMaxFsyncMs: Math.round(v55WalMaxFsyncMs), lastWalSlow: v55LastWalSlow, lastSql: v55LastSql,
    note: "Legacy counters now measure async WAL wall time; overlap is not blocking or causal attribution. residualWallMs is unadjusted SQL wall time."
  };
}

const prisma = new PrismaClient();
const key = process.env.LIVE_RATES_API_KEY;
if (!key) throw new Error("Missing LIVE_RATES_API_KEY");

const PORT = Number(process.env.PORT || 8080);
const PROVIDER_INSTRUMENTS = getCollectorSymbols(process.env.LIVE_RATES_INSTRUMENTS);
const PROVIDER_SET = new Set(PROVIDER_INSTRUMENTS);
const LIVE_RATES_SUBSCRIPTIONS = Array.from(new Set(PROVIDER_INSTRUMENTS.map(toLiveRatesSymbol)));

const frames = [
  ["1min", 60_000], ["5min", 300_000], ["15min", 900_000],
  ["30min", 1_800_000], ["1h", 3_600_000], ["4h", 14_400_000], ["1day", 86_400_000],
] as const;

type Tick = { symbol: string; price: number; timestamp: number };
type TickBatch = { symbol: string; interval: string; bucket: number; open: number; high: number; low: number; close: number; firstAt: number; lastAt: number; ticks: number };

const latestTicks: Record<string, Tick> = {};
const liveCandleEngine = new LiveCandleEngine();
// Reject out-of-order events that would overwrite the latest candle close.
const lastAcceptedTimestamp = new Map<string, number>();
let staleTicksRejected = 0;
const staleTicksBySymbol = new Map<string, number>();
const acceptedTicksBySymbol = new Map<string, number>();
let invalidTimestampsRejected = 0;
let futureTimestampsRejected = 0;
let invalidPricesRejected = 0;
let shutdownFlushFailed = false;
// FAZA 3.0.1: passive diagnostics. No changes to tick acceptance or SQL writes.
let acceptedTicks = 0;
let lastAcceptedTickAt: number | null = null;
let lastProviderTickTimestamp: number | null = null;
let maxProviderTickLagMs = 0;
let lastProviderTickLagMs: number | null = null;
const acceptedByMinute = new Map<number, Set<string>>();
// FAZA 3.0.3: provider-arrival monitoring (independent of accepted tick timestamps).
let lastProviderPriceArrivalAt: number | null = null;
// BTCUSD-specific feed supervision. Global feed activity can hide a stalled BTC stream.
let lastBtcPriceArrivalAt: number | null = null;
let btcGapEvents = 0;
let btcMissingM1Slots = 0;
let btcMissingM5Slots = 0;
let lastBtcGap: { from: number; to: number; missingM1: number; missingM5: number } | null = null;
let lastBtcBucketM1: number | null = null;
let lastBtcBucketM5: number | null = null;
function observeBtcTick(t: Tick) {
  if (t.symbol !== "BTCUSD") return;
  const now = Date.now();
  lastBtcPriceArrivalAt = now;
  const m1 = Math.floor(t.timestamp / 60_000) * 60_000;
  const m5 = Math.floor(t.timestamp / 300_000) * 300_000;
  if (lastBtcBucketM1 !== null && m1 > lastBtcBucketM1 + 60_000) {
    const missingM1 = Math.floor((m1 - lastBtcBucketM1) / 60_000) - 1;
    const missingM5 = lastBtcBucketM5 === null ? 0 :
      Math.max(0, Math.floor((m5 - lastBtcBucketM5) / 300_000) - 1);
    btcGapEvents++;
    btcMissingM1Slots += missingM1;
    btcMissingM5Slots += missingM5;
    lastBtcGap = { from: lastBtcBucketM1, to: m1, missingM1, missingM5 };
    console.warn(`[MASTER] BTC_FEED_GAP missing M1=${missingM1}, M5=${missingM5}; from=${new Date(lastBtcBucketM1).toISOString()} to=${new Date(m1).toISOString()}; historical backfill required`);
  }
  if (lastBtcBucketM1 === null || m1 > lastBtcBucketM1) lastBtcBucketM1 = m1;
  if (lastBtcBucketM5 === null || m5 > lastBtcBucketM5) lastBtcBucketM5 = m5;
}

let marketDataGapEvents = 0;
let longestProviderSilenceMs = 0;
let lastProviderGapMs: number | null = null;
const PROVIDER_GAP_THRESHOLD_MS = 30_000;
let tickArrivalLagMs: number | null = null;
let maxTickArrivalLagMs = 0;
let negativeTickArrivalLagCount = 0;
function observeProviderPrice(timestamp: number) {
  const now = Date.now();
  if (lastProviderPriceArrivalAt !== null) {
    const gap = now - lastProviderPriceArrivalAt;
    if (gap >= PROVIDER_GAP_THRESHOLD_MS) {
      marketDataGapEvents++;
      lastProviderGapMs = gap;
      longestProviderSilenceMs = Math.max(longestProviderSilenceMs, gap);
      console.warn(`[MASTER] provider price arrival gap: ${gap}ms`);
    }
  }
  lastProviderPriceArrivalAt = now;
  tickArrivalLagMs = now - timestamp;
  maxTickArrivalLagMs = Math.max(maxTickArrivalLagMs, tickArrivalLagMs);
  if (tickArrivalLagMs < 0) negativeTickArrivalLagCount++;
}

function recordAcceptedTick(t: Tick) {
  acceptedTicks++;
  acceptedTicksBySymbol.set(t.symbol, (acceptedTicksBySymbol.get(t.symbol) || 0) + 1);
  lastAcceptedTickAt = Date.now();
  lastProviderTickTimestamp = t.timestamp;
  lastProviderTickLagMs = Date.now() - t.timestamp;
  maxProviderTickLagMs = Math.max(maxProviderTickLagMs, lastProviderTickLagMs);
  const minute = Math.floor(t.timestamp / 60_000) * 60_000;
  let symbols = acceptedByMinute.get(minute);
  if (!symbols) { symbols = new Set<string>(); acceptedByMinute.set(minute, symbols); }
  symbols.add(t.symbol);
  const cutoff = Date.now() - 30 * 60_000;
  for (const k of acceptedByMinute.keys()) if (k < cutoff) acceptedByMinute.delete(k);
}
function oldestQueueBucket() {
  let oldest = Infinity;
  for (const b of pending.values()) oldest = Math.min(oldest, b.bucket);
  for (const chunk of retryChunks) for (const row of chunk) oldest = Math.min(oldest, row.batch.bucket);
  return Number.isFinite(oldest) ? oldest : null;
}
function ingestionDiagnostics() {
  const oldest = oldestQueueBucket();
  return {
    providerSilenceSeconds: lastProviderPriceArrivalAt === null ? null : Math.floor((Date.now() - lastProviderPriceArrivalAt) / 1000),
    marketDataGapEvents, lastProviderGapMs, longestProviderSilenceMs,
    tickArrivalLagMs, maxTickArrivalLagMs, negativeTickArrivalLagCount,
    lastProviderPriceArrivalAt,
    acceptedTicks, lastAcceptedTickAt, lastProviderTickTimestamp,
    lastProviderTickLagMs, maxProviderTickLagMs,
    oldestQueuedBucket: oldest,
    oldestQueuedBucketAgeMs: oldest === null ? null : Date.now() - oldest,
    acceptedMinuteCoverage: [...acceptedByMinute.entries()].sort((a,b)=>b[0]-a[0]).slice(0, 15)
      .map(([minute, symbols]) => ({ minute, symbols: symbols.size })),
  };
}
const MAX_FUTURE_TICK_MS = 60_000;

const clientsBySymbol = new Map<string, Set<http.ServerResponse>>();
const pending = new Map<string, TickBatch>();
// Immutable failed chunks keep stable IDs for idempotent SQL retries.
const retryChunks: Array<Array<{ id: string; batch: TickBatch }>> = [];
// Synchronous, crash-safe checkpoint on the mounted Railway Volume.
// Checkpoint BEFORE acknowledging a tick or submitting SQL, preserving stable ledger IDs.
// Fresh-start mode is opt-in and NEVER removes the legacy durable queue.
// Deploy with OHLC_FRESH_START=true and a NEW OHLC_QUEUE_DIR on the SAME mounted volume.
const FRESH_START = (process.env.OHLC_FRESH_START || "").trim().toLowerCase() === "true";
const LEGACY_QUEUE_DIR = "/data/ohlc-queue";
const QUEUE_DIR = process.env.OHLC_QUEUE_DIR || LEGACY_QUEUE_DIR;
if (FRESH_START && (path.resolve(QUEUE_DIR) === path.resolve(LEGACY_QUEUE_DIR) ||
    !path.resolve(QUEUE_DIR).startsWith("/data/"))) {
  throw new Error("FRESH START requires a separate OHLC_QUEUE_DIR under /data/ (e.g. /data/ohlc-fresh-20261106); legacy queue is protected");
}
// Prevent replayed provider ticks from rebuilding pre-restart history.
const FRESH_START_AT = Date.now();
const QUEUE_FILE = path.join(QUEUE_DIR, "state.json");
// V2.1: small fsynced append-only WAL per tick; large snapshots only at flush boundaries.
const WAL_FILE = path.join(QUEUE_DIR, "ticks.wal");
let walSequence = 0;
let walBytes = 0;
let walRecoveredTicks = 0;
let lastWalSyncMs: number | null = null;
const MAX_WAL_BYTES = 16 * 1024 * 1024;
const MAX_QUEUE_BYTES = 128 * 1024 * 1024; // Temporary recovery headroom; keep WAL 16 MiB guard.
let queueCheckpointAt: number | null = null;
let queueCheckpointBytes = 0;
let lastQueueCheckpointMs: number | null = null;
let maxQueueCheckpointMs = 0;
let slowQueueCheckpoints = 0;
let queueRecoveredRows = 0;
let queueFatalError: string | null = null;

function validateBatch(value: any): value is TickBatch {
  return !!value && typeof value.symbol === "string" && typeof value.interval === "string" &&
    [value.bucket, value.open, value.high, value.low, value.close, value.firstAt, value.lastAt, value.ticks]
      .every((n: unknown) => typeof n === "number" && Number.isFinite(n)) &&
    value.bucket > 0 && value.firstAt > 0 && value.lastAt >= value.firstAt &&
    value.open > 0 && value.close > 0 && value.high >= Math.max(value.open, value.close) &&
    value.low <= Math.min(value.open, value.close) && value.ticks > 0;
}

// V5.6: single FIFO owner for WAL append + durable acceptance + checkpoints.
// SQL awaits stay outside this queue. Checkpoint remains synchronous in this stage.
let v56Tail: Promise<void> = Promise.resolve();
let v56Queued = 0;
let v56Peak = 0;
const V56_MAX_QUEUED = 10000;
function v56Serial(work: () => void | Promise<void>): Promise<void> {
  v56Queued++;
  v56Peak = Math.max(v56Peak, v56Queued);
  const job = v56Tail.then(work).catch(e => fatalQueueError(e));
  v56Tail = job.then(() => { v56Queued--; });
  return v56Tail;
}
function v56Diagnostics() {
  return { version: "5.6-async-wal", queued: v56Queued, peakQueued: v56Peak,
    maxQueued: V56_MAX_QUEUED, checkpointMode: "serialized-sync",
    note: "Async WAL wall time overlaps SQL; it is not event-loop blocking time" };
}

function saveQueue(): void {
  const checkpointStarted = Date.now();
  const payload = JSON.stringify({ version: 2, walSequence, pending: [...pending.entries()], retryChunks });
  const v54SerializedAt = Date.now();
  const bytes = Buffer.byteLength(payload);
  if (bytes > MAX_QUEUE_BYTES) throw new Error(`OHLC queue exceeds 128 MiB (${bytes} bytes)`);
  const tmp = `${QUEUE_FILE}.${process.pid}.tmp`;
  try {
    const fd = fs.openSync(tmp, "w", 0o600);
    try { fs.writeFileSync(fd, payload); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    const v54FileSyncedAt = Date.now();
    fs.renameSync(tmp, QUEUE_FILE);
    // Ensure the directory entry survives a host crash where supported.
    const dirfd = fs.openSync(QUEUE_DIR, "r");
    try { fs.fsyncSync(dirfd); } finally { fs.closeSync(dirfd); }
    const v54DirSyncedAt = Date.now();
    // Snapshot is now durable. WAL records <= walSequence are covered by it.
    // A crash before WAL truncation is safe: recovery skips those sequences.
    const walFd = fs.openSync(WAL_FILE, fs.existsSync(WAL_FILE) ? "r+" : "w+", 0o600);
    try { fs.ftruncateSync(walFd, 0); fs.fsyncSync(walFd); } finally { fs.closeSync(walFd); }
    const v54WalTruncatedAt = Date.now();
    walBytes = 0;
    queueCheckpointAt = Date.now();
    queueCheckpointBytes = bytes;
    lastQueueCheckpointMs = Date.now() - checkpointStarted;
    maxQueueCheckpointMs = Math.max(maxQueueCheckpointMs, lastQueueCheckpointMs);
    v54CheckpointTotalMs += lastQueueCheckpointMs;
    if (lastQueueCheckpointMs > 250) {
      v54CheckpointSlowCount++;
      v54LastCheckpointParts = { serializeMs: v54SerializedAt-checkpointStarted,
        fileSyncMs: v54FileSyncedAt-v54SerializedAt,
        dirSyncMs: v54DirSyncedAt-v54FileSyncedAt,
        walTruncateMs: v54WalTruncatedAt-v54DirSyncedAt,
        totalMs: lastQueueCheckpointMs };
    }
    if (lastQueueCheckpointMs > 250) {
      slowQueueCheckpoints++;
      if (slowQueueCheckpoints <= 5 || slowQueueCheckpoints % 100 === 0)
        console.warn(`[MASTER] slow durable queue checkpoint: ${lastQueueCheckpointMs}ms, bytes=${bytes}, pending=${pending.size}, retries=${retryChunks.length}`);
    }
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch {}
    throw err;
  }
}

function recoverQueue(): void {
  fs.mkdirSync(QUEUE_DIR, { recursive: true });
  if (!fs.existsSync(QUEUE_FILE)) {
    if (fs.existsSync(WAL_FILE) && fs.statSync(WAL_FILE).size > 0)
      throw new Error("WAL exists but state.json is missing; refusing unsafe recovery");
    saveQueue(); return;
  }
  const state = JSON.parse(fs.readFileSync(QUEUE_FILE, "utf8"));
  if (![1, 2].includes(state?.version) || !Array.isArray(state.pending) || !Array.isArray(state.retryChunks))
    throw new Error("Invalid OHLC durable queue version or structure");
  for (const entry of state.pending) {
    if (!Array.isArray(entry) || entry.length !== 2 || typeof entry[0] !== "string" || !validateBatch(entry[1]) || entry[0] !== batchKey(entry[1]))
      throw new Error("Corrupt OHLC pending entry");
    if (pending.has(entry[0])) throw new Error("Duplicate OHLC pending key");
    pending.set(entry[0], entry[1]);
  }
  const recoveredIds = new Set<string>();
  for (const chunk of state.retryChunks) {
    if (!Array.isArray(chunk) || !chunk.every((row: any) => row && typeof row.id === "string" && validateBatch(row.batch)))
      throw new Error("Corrupt OHLC retry chunk");
    for (const row of chunk) {
      if (recoveredIds.has(row.id)) throw new Error("Duplicate durable batch ID");
      recoveredIds.add(row.id);
    }
    retryChunks.push(chunk);
  }
  walSequence = state.version === 2 ? state.walSequence : 0;
  if (!Number.isSafeInteger(walSequence) || walSequence < 0) throw new Error("Invalid WAL sequence");
  if (fs.existsSync(WAL_FILE)) {
    let raw = fs.readFileSync(WAL_FILE, "utf8");
    // Never silently discard an incomplete record: it may contain an acknowledged tick.
    // Preserve the WAL intact for inspection or recovery from the external backup.
    if (raw.length && !raw.endsWith("\n"))
      throw new Error("Incomplete WAL tail; refusing automatic truncation to protect queued ticks");
    walBytes = Buffer.byteLength(raw);
    const lines = raw.split("\n");
    // A final partial record can be caused by a crash during append; ignore only that tail.
    for (let i = 0; i < lines.length; i++) {
      if (!lines[i]) continue;
      let entry: { seq: number; tick: Tick; sha256?: string };
      try { entry = JSON.parse(lines[i]); }
      catch (e) { throw new Error(`Invalid WAL JSON at line ${i + 1}`); }
      if (!Number.isSafeInteger(entry.seq) || entry.seq <= 0 ||
          !entry.tick || typeof entry.tick.symbol !== "string" ||
          !Number.isFinite(entry.tick.price) || entry.tick.price <= 0 ||
          !Number.isFinite(entry.tick.timestamp) || entry.tick.timestamp <= 0)
        throw new Error("Invalid durable WAL record");
      if (entry.sha256 !== undefined) {
        const expected = crypto.createHash("sha256")
          .update(JSON.stringify({ seq: entry.seq, tick: entry.tick })).digest("hex");
        if (entry.sha256 !== expected) throw new Error(`WAL checksum mismatch at line ${i + 1}`);
      }
      if (entry.seq <= walSequence) continue;
      if (entry.seq !== walSequence + 1) throw new Error("WAL sequence gap");
      aggregateTick(entry.tick);
      walSequence = entry.seq;
      walRecoveredTicks++;
    }
  }
  queueRecoveredRows = pending.size + retryChunks.reduce((n, c) => n + c.length, 0);
  queueCheckpointBytes = fs.statSync(QUEUE_FILE).size;
  queueCheckpointAt = Date.now();
  console.log(`[MASTER] durable OHLC queue recovered ${queueRecoveredRows} rows from ${QUEUE_FILE}`);
}

function fatalQueueError(error: unknown): never {
  queueFatalError = error instanceof Error ? error.message : String(error);
  console.error("[MASTER] FATAL durable OHLC queue error; stopping to avoid unprotected writes", queueFatalError);
  // Do not process any further provider events after a failed durable write.
  socket.disconnect();
  process.exit(1);
}

let flushTimer: NodeJS.Timeout | null = null;
let flushDueAt: number | null = null;
let acceleratedDrainSchedules = 0;
let lastBacklogDrainAt: number | null = null;
let dbWriting = false;
// V2.2: in-flight diagnostics; no changes to WAL, batch identity or SQL semantics.
let dbSqlStartedAt: number | null = null;
let dbSqlRowsInFlight = 0;
// Recovery watchdog: an unresolved Prisma promise must not stall durable SQL draining forever.
// The SQL chunk and its stable ledger IDs were checkpointed before writeBatches().
// On a process restart, recoverQueue() replays the same IDs, making an uncertain
// commit idempotent. This is NOT a SQL cancellation or a fix for DB latency.
const DB_STALL_RESTART_MS = Math.max(120_000, Math.min(900_000,
  Number(process.env.OHLC_DB_STALL_RESTART_MS || 180_000) || 180_000));
const dbStallWatchdog = setInterval(() => {
  if (shuttingDown || dbSqlStartedAt === null) return;
  const ageMs = Date.now() - dbSqlStartedAt;
  if (ageMs < DB_STALL_RESTART_MS) return;
  console.error(`[MASTER] FATAL stalled Prisma SQL for ${ageMs}ms (${dbSqlRowsInFlight} rows). ` +
    `Preserved durable queue; exiting for Railway restart and idempotent replay.`);
  // Do not call shutdown(): it waits for the same stuck promise and could stall.
  // No in-memory queue rows are discarded: the current SQL batch is durable.
  process.exit(1);
}, 15_000);
dbStallWatchdog.unref();
let dbFlushStartedAt: number | null = null;
let liveRatesConnected = false;
let providerInfo = "";
let providerError = "";
const unrecognizedSymbols = new Map<string, number>();
const receivedCount = new Map<string, number>();

// V5.7.1: passive, process-local feed diagnostics; no additional SQL or WAL I/O.
const V571_SYMBOLS = "AUDCAD AUDCHF AUDJPY AUDNZD AUDUSD BTCUSD EURAUD EURCAD EURCHF EURGBP EURJPY EURNZD EURPLN EURUSD GBPAUD GBPCAD GBPCHF GBPNZD GBPUSD NZDUSD US100 US30 USDCAD USDCHF USDJPY USDPLN WTIUSD XAGUSD XAUUSD".split(" ");
const v571StartedAt = Date.now();
type FeedReject = "invalidPrice" | "invalidTimestamp" | "futureTimestamp" | "beforeStart" | "outOfOrder" | "shutdown";
const v571Feed = new Map(V571_SYMBOLS.map(symbol => [symbol, {
  lastReceivedAt: null as number | null,
  lastDurableAt: null as number | null,
  rejected: { invalidPrice: 0, invalidTimestamp: 0, futureTimestamp: 0, beforeStart: 0, outOfOrder: 0, shutdown: 0 } as Record<FeedReject, number>,
}]));
function v571Reject(symbol: string, reason: FeedReject) {
  const row = v571Feed.get(symbol);
  if (row) row.rejected[reason]++;
}
function v571Diagnostics(now = Date.now()) {
  const symbols = V571_SYMBOLS.map(symbol => {
    const row = v571Feed.get(symbol)!;
    const received = receivedCount.get(symbol) || 0;
    const accepted = acceptedTicksBySymbol.get(symbol) || 0;
    const rejected = Object.values(row.rejected).reduce((a,b) => a+b, 0);
    return { symbol, subscribed: PROVIDER_SET.has(symbol), received, accepted, rejected,
      rejectionReasons: { ...row.rejected }, awaitingDisposition: received-accepted-rejected,
      lastReceivedAt: row.lastReceivedAt, lastDurableAt: row.lastDurableAt,
      lastAcceptedProviderTimestamp: lastAcceptedTimestamp.get(symbol) ?? null,
      silenceMs: row.lastReceivedAt === null ? null : Math.max(0, now-row.lastReceivedAt) };
  });
  return { version: "5.7.1-passive-feed-monitor", startedAt: v571StartedAt, generatedAt: now,
    scope: symbols.length, subscribed: symbols.filter(s=>s.subscribed).length,
    receivedSymbols: symbols.filter(s=>s.received>0).length,
    acceptedSymbols: symbols.filter(s=>s.accepted>0).length,
    received: symbols.reduce((n,s)=>n+s.received,0), accepted: symbols.reduce((n,s)=>n+s.accepted,0),
    rejected: symbols.reduce((n,s)=>n+s.rejected,0),
    awaitingDisposition: symbols.reduce((n,s)=>n+s.awaitingDisposition,0), symbols,
    note: "Process-local counters reset on restart. Awaiting disposition includes queued/in-flight ticks, not SQL backlog. Silence is not a verified candle gap or session fault." };
}


// V5.7.2: bounded observations of durable accepted tick buckets, not SQL gaps.
const V572_RECENT_LIMIT = 10;
type V572Gap = { from: number; toExclusive: number; missing: number };
const v572Rows = new Map(V571_SYMBOLS.map(symbol => [symbol, frames.map(([interval, duration]) => ({
  interval, duration, firstBucket: null as number | null, lastBucket: null as number | null,
  gapEvents: 0, missingSlots: 0, recentGaps: [] as V572Gap[],
}))]));
function v572Observe(t: Tick) {
  const rows = v572Rows.get(t.symbol);
  if (!rows) return;
  for (const row of rows) {
    const bucket = Math.floor(t.timestamp / row.duration) * row.duration;
    if (row.lastBucket === null) { row.firstBucket = bucket; row.lastBucket = bucket; continue; }
    if (bucket <= row.lastBucket) continue;
    const missing = (bucket - row.lastBucket) / row.duration - 1;
    if (missing > 0) {
      row.gapEvents++; row.missingSlots += missing;
      row.recentGaps.push({ from: row.lastBucket + row.duration, toExclusive: bucket, missing });
      if (row.recentGaps.length > V572_RECENT_LIMIT) row.recentGaps.shift();
    }
    row.lastBucket = bucket;
  }
}
function v572Diagnostics(full = false, now = Date.now()) {
  const cutoff = now - 120_000;
  const symbols = V571_SYMBOLS.map(symbol => ({ symbol, subscribed: PROVIDER_SET.has(symbol),
    frames: v572Rows.get(symbol)!.map(row => ({ interval: row.interval, firstBucket: row.firstBucket,
      lastBucket: row.lastBucket, gapEvents: row.gapEvents, missingSlots: row.missingSlots,
      ongoingMissingSlots: row.lastBucket === null ? null : Math.max(0, Math.floor(cutoff / row.duration) - row.lastBucket / row.duration - 1),
      ...(full ? { recentGaps: row.recentGaps.slice() } : {}) })) }));
  const all = symbols.flatMap(s => s.frames);
  const summary = { version: "5.7.2-passive-candle-gap-detection", startedAt: v571StartedAt, generatedAt: now,
    scope: symbols.length, combinations: all.length, observedCombinations: all.filter(r => r.lastBucket !== null).length,
    graceMs: 120000, byInterval: frames.map(([interval]) => {
      const rows = all.filter(r => r.interval === interval);
      return { interval, gapEvents: rows.reduce((n,r)=>n+r.gapEvents,0), missingSlots: rows.reduce((n,r)=>n+r.missingSlots,0),
        ongoingMissingSlots: rows.reduce((n,r)=>n+(r.ongoingMissingSlots ?? 0),0), unobserved: rows.filter(r=>r.lastBucket===null).length };
    }), note: "Process-local durable tick coverage only; resets on restart. Includes session breaks and holidays. No SQL verification or historical backfill. Ongoing slots are provisional; no pre-first-tick inference." };
  return full ? { ...summary, symbols } : summary;
}

// V5.7.3: bounded, process-local evidence by provider minute. No extra I/O.
const V573_WINDOW_MS = 120 * 60_000;
type V573Evidence = { received: number; rejected: number; pending: number; durable: number; reasons: Partial<Record<FeedReject, number>> };
const v573Minutes = new Map(V571_SYMBOLS.map(symbol => [symbol, new Map<number, V573Evidence>()]));
const v573Unattributed = new Map<string, number>();
function v573Receive(symbol: string, timestamp: number | null): V573Evidence | undefined {
  const rows = v573Minutes.get(symbol);
  if (!rows) return;
  const now = Date.now();
  if (timestamp === null) { v573Unattributed.set(symbol, (v573Unattributed.get(symbol) || 0) + 1); return; }
  const bucket = Math.floor(timestamp / 60_000) * 60_000;
  if (bucket < Math.floor((now - V573_WINDOW_MS) / 60_000) * 60_000 || timestamp > now + MAX_FUTURE_TICK_MS) return;
  let row = rows.get(bucket);
  if (!row) {
    for (const k of rows.keys()) if (k < Math.floor((now - V573_WINDOW_MS) / 60_000) * 60_000) rows.delete(k);
    row = { received: 0, rejected: 0, pending: 0, durable: 0, reasons: {} };
    rows.set(bucket, row);
  }
  row.received++;
  return row;
}
function v573Reject(row: V573Evidence | undefined, reason: FeedReject) {
  if (row) { row.rejected++; row.reasons[reason] = (row.reasons[reason] || 0) + 1; }
}
function v573Classify(received: number, rejected: number, pending: number, durable: number, covered: boolean, unattributed: number) {
  if (!covered || durable > 0) return "UNKNOWN";
  if (pending > 0) return "WAL_PENDING";
  if (received > 0 && received === rejected) return "TICKS_REJECTED";
  if (received === 0 && unattributed === 0) return "NO_PROVIDER_TICKS";
  return "UNKNOWN";
}
function v573Diagnostics(full = false, now = Date.now()) {
  const start = Math.ceil(Math.max(now - V573_WINDOW_MS, v571StartedAt, lastConnectAt ?? now) / 60_000) * 60_000;
  const end = Math.floor((now - 120_000) / 60_000) * 60_000;
  const counts = { NO_PROVIDER_TICKS: 0, TICKS_REJECTED: 0, WAL_PENDING: 0, UNKNOWN: 0 };
  const symbols = V571_SYMBOLS.map(symbol => {
    const rows = v573Minutes.get(symbol)!;
    const unattributed = v573Unattributed.get(symbol) || 0;
    const gaps = [] as Array<{ bucket: number; received: number; rejected: number; pending: number; classification: keyof typeof counts; reasons: Partial<Record<FeedReject, number>> }>;
    const first = v572Rows.get(symbol)![0].firstBucket;
    for (let bucket = start; bucket < end; bucket += 60_000) {
      if (first === null || bucket <= first) continue;
      const row = rows.get(bucket);
      if (row?.durable) continue;
      const received = row?.received ?? 0, rejected = row?.rejected ?? 0, pending = row?.pending ?? 0;
      const classification = v573Classify(received, rejected, pending, 0, liveRatesConnected && PROVIDER_SET.has(symbol), unattributed);
      counts[classification]++;
      if (full) gaps.push({ bucket, received, rejected, pending, classification, reasons: { ...row?.reasons } });
    }
    return { symbol, unattributedTimestampTicks: unattributed, ...(full ? { gaps } : {}) };
  });
  return { version: "5.7.3-passive-gap-classification", generatedAt: now, windowMs: V573_WINDOW_MS, graceMs: 120000, from: start, toExclusive: end, interval: "1min", counts,
    ...(full ? { symbols } : {}), note: "M1 only; observed collector ingress, not proof of provider fault. Current connection and process only, after first durable bucket. Invalid timestamps conservatively prevent no-tick inference. Session and SQL verification excluded. Classifications may change with late ticks." };
}

// V5.7.4: indicative session context only; no provider calendar verified.
const v574Clock = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
function v574Session(symbol: string, at: number) {
  if (symbol === "BTCUSD") return { state: "EXPECTED_OPEN", profile: "BTC_24_7", verified: false };
  if (!V571_SYMBOLS.includes(symbol)) return { state: "UNKNOWN", profile: "UNKNOWN", verified: false };
  const parts = v574Clock.formatToParts(new Date(at));
  const day = parts.find(p => p.type === "weekday")?.value;
  const minute = Number(parts.find(p => p.type === "hour")?.value) * 60 + Number(parts.find(p => p.type === "minute")?.value);
  const futures = ["XAUUSD", "XAGUSD", "US100", "US30", "WTIUSD"].includes(symbol);
  const profile = futures ? "US_FUTURES_PROXY" : "FOREX_NY_PROXY";
  const reopen = futures ? 1080 : 1020;
  const weekend = day === "Sat" || (day === "Fri" && minute >= 1020) || (day === "Sun" && minute < reopen);
  const dailyBreak = futures && ["Mon", "Tue", "Wed", "Thu"].includes(day ?? "") && minute >= 1020 && minute < 1080;
  return { state: weekend || dailyBreak ? "POTENTIAL_SESSION_CLOSED" : "SCHEDULE_UNKNOWN", profile, verified: false };
}
function v574Diagnostics(full = false, now = Date.now(), feed = v573Diagnostics(true, now)) {
  const counts = { potentialSessionClosed: 0, expectedOpen: 0, scheduleUnknown: 0 };
  // Cache local-time classification by minute and profile for this request only.
  const cache = new Map<string, ReturnType<typeof v574Session>>();
  const symbols = (feed.symbols ?? []).map(row => {
    const gaps = (row.gaps ?? []).map(gap => {
      const profile = row.symbol === "BTCUSD" ? "btc" : ["XAUUSD", "XAGUSD", "US100", "US30", "WTIUSD"].includes(row.symbol) ? "futures" : "fx";
      const key = `${profile}:${gap.bucket}`;
      let session = cache.get(key);
      if (!session) { session = v574Session(row.symbol, gap.bucket); cache.set(key, session); }
      if (session.state === "POTENTIAL_SESSION_CLOSED") counts.potentialSessionClosed++;
      else if (session.state === "EXPECTED_OPEN") counts.expectedOpen++;
      else counts.scheduleUnknown++;
      return { ...gap, session };
    });
    return { symbol: row.symbol, current: v574Session(row.symbol, now), ...(full ? { gaps } : {}) };
  });
  return { version: "5.7.4-passive-session-guard", generatedAt: now, from: feed.from, toExclusive: feed.toExclusive, interval: "1min", timezone: "America/New_York", providerCalendarVerified: false, holidayCalendarStatus: "UNAVAILABLE", counts, ...(full ? { symbols } : {}), note: "Indicative schedules only, including DST. Holidays and early closes unverified. No gaps suppressed; original feed classification retained. No SQL verification or trading gate." };
}

// V5.7.5: passive summary; statuses are diagnostic, never a trading gate.
function v575Integrity(full = false, now = Date.now(), feed = v571Diagnostics(now), gaps = v572Diagnostics(true, now), sessions = v574Diagnostics(true, now)) {
  const wal = v56Diagnostics();
  const sql = dbSqlLatencyDiagnostics();
  type Status = "OK" | "WARNING" | "CRITICAL" | "UNKNOWN";
  const symbols = feed.symbols.map((s, i) => {
    const observed = ("symbols" in gaps ? gaps.symbols?.find(row => row.symbol === s.symbol)?.frames : undefined) ?? [];
    const session = sessions.symbols?.[i];
    const reasons = (session?.gaps ?? []).reduce((a,g) => { a[g.classification]++; return a; }, { NO_PROVIDER_TICKS: 0, TICKS_REJECTED: 0, WAL_PENDING: 0, UNKNOWN: 0 });
    const missing = observed.reduce((n,r)=>n+(r.ongoingMissingSlots ?? 0),0);
    const historicalMissing = observed.reduce((n,r)=>n+r.missingSlots,0);
    const status: Status = !s.subscribed || !liveRatesConnected ? "WARNING" : s.accepted === 0 ? "UNKNOWN" : missing > 0 || historicalMissing > 0 || s.rejected > 0 || s.awaitingDisposition < 0 ? "WARNING" : "OK";
    return { symbol:s.symbol, status, observedFrames:observed.filter(r=>r.lastBucket!==null).length, ongoingMissingSlots:missing, historicalMissingSlots:historicalMissing, reasons, session:session?.current ?? null, ...(full ? { frames:observed } : {}) };
  });
  const backlog = pending.size + retryChunks.reduce((n,c)=>n+c.length,0);
  const walStatus: Status = queueFatalError ? "CRITICAL" : wal.queued >= wal.maxQueued * 0.8 ? "WARNING" : "OK";
  const sqlAge = lastDbSuccessAt === null ? null : Math.max(0,now-lastDbSuccessAt);
  const sqlStatus: Status = HISTORY_PAUSED || DB_PROBE_ONCE ? "UNKNOWN" : consecutiveDbFailures > 0 || (sql.inFlightAgeMs ?? 0) > 30000 || (backlog > 0 && sqlAge !== null && sqlAge > Math.max(120000,3*DB_FLUSH_MS)) ? "WARNING" : lastDbSuccessAt === null ? "UNKNOWN" : "OK";
  const counts = { OK:0, WARNING:0, CRITICAL:0, UNKNOWN:0 };
  for (const s of symbols) counts[s.status]++;
  const databasePresence = databasePresenceHealth(v582Audit.snapshot(), now);
  const warningReasons: string[] = [];
  if (!liveRatesConnected) warningReasons.push("FEED_DISCONNECTED");
  if (walStatus === "WARNING") warningReasons.push("WAL_QUEUE_HIGH");
  if (sqlStatus === "WARNING") warningReasons.push("SQL_WRITE_WARNING");
  if (counts.WARNING > 0) warningReasons.push("LOCAL_SYMBOL_WARNINGS");
  if (databasePresence.status === "SQL_MISSING") warningReasons.push("SQL_MISSING_SLOTS");
  if (databasePresence.status === "UNVERIFIED_SESSIONS") warningReasons.push("SQL_SESSION_REVIEW");
  // Presence is not proof of correct OHLC or complete provider tick history.
  const status: Status = walStatus === "CRITICAL" ? "CRITICAL" : warningReasons.length > 0 ? "WARNING" : "UNKNOWN";
  return { version:"5.7.5-passive-health-integrity", generatedAt:now, status, scope:feed.scope, combinations:gaps.combinations, observedCombinations:gaps.observedCombinations, counts, connected:liveRatesConnected, sessionCounts:sessions.counts, providerCalendarVerified:false, wal:{status:walStatus,...wal}, sql:{status:sqlStatus,backlog,lastDbSuccessAt,successAgeMs:sqlAge,failedDbWrites,consecutiveDbFailures,historyPaused:HISTORY_PAUSED,probeOnce:DB_PROBE_ONCE,...sql}, databaseIntegrity:"UNKNOWN", databasePresence, warningReasons, ...(full ? {symbols} : {}), note:"Process-local evidence only. Historical and ongoing gaps include unverified session closures; OK per symbol is not SQL completeness. SQL presence is reported separately from full integrity; no automatic recovery or trading gate. Thresholds are provisional; no trading gate or extra I/O." };
}

// V5.8.2.2: one synchronous, request-local diagnostic snapshot; no extra I/O.
function v582HealthDiagnostics(full: boolean) {
  const started = performance.now();
  const now = Date.now();
  const feed = v571Diagnostics(now);
  const gaps = v572Diagnostics(true, now);
  const classification = v573Diagnostics(true, now);
  const sessions = v574Diagnostics(true, now, classification);
  const integrity = v575Integrity(full, now, feed, gaps, sessions);
  function summary<T extends { symbols?: unknown }>(value: T) {
    const { symbols, ...rest } = value;
    return rest;
  }
  return {
    v571Feed: full ? feed : summary(feed),
    v572Gaps: full ? gaps : ("symbols" in gaps ? summary(gaps) : gaps),
    v573Classification: full ? classification : summary(classification),
    v574Sessions: full ? sessions : summary(sessions),
    v575Integrity: integrity,
    v582Performance: { version: "5.8.2.2", diagnosticMs: Math.round((performance.now() - started) * 1000) / 1000, classificationRuns: 1, sessionRuns: 1 },
  };
}

let failedDbWrites = 0;
let successfulDbWrites = 0;
let lastDbWriteMs: number | null = null;
let lastDbSuccessAt: number | null = null;
let lastDbFailureAt: number | null = null;
let consecutiveDbFailures = 0;
// V2: aggregate incoming ticks for longer before creating immutable SQL chunks.
// The durable queue is still checkpointed on every accepted tick, so this
// does not discard tick data. Configure OHLC_DB_FLUSH_MS on Railway if needed.
// 60s default reduces repeated UPSERTs of the same active candle compared
// with the previous 15s interval. Existing retry chunks are never rewritten.
const DB_FLUSH_MS = FRESH_START ? 15_000 : Math.max(15_000, Math.min(120_000, Number(process.env.OHLC_DB_FLUSH_MS || 60_000) || 60_000));
// Fewer database round-trips. Existing durable retry chunks retain their original IDs.
// Keep bounded to avoid excessively large SQL statements.
const DB_CHUNK_ROWS = Math.max(1, Math.min(64, Number(process.env.OHLC_DB_CHUNK_ROWS || 42) || 42));
// V2: adaptive sizing applies ONLY to newly created chunks. Persisted retry
// chunks retain their exact contents and IDs to preserve ledger idempotency.
const DB_MIN_CHUNK_ROWS = Math.min(DB_CHUNK_ROWS, 12);
let adaptiveChunkRows = DB_CHUNK_ROWS;
let consecutiveFastBatches = 0;
let slowDbBatches = 0;
let adaptiveReductions = 0;
let adaptiveIncreases = 0;
const DB_SLOW_MS = 5000;
const DB_FAST_MS = 1500;
const DB_MAX_FLUSH_WORK_MS = 12000;
// V5.1: passive SQL latency diagnostics. No changes to write ordering, WAL or retry IDs.
let dbSqlSamples = 0;
let dbSqlOver5s = 0;
let dbSqlOver15s = 0;
let dbSqlOver30s = 0;
let dbSqlTotalMs = 0;
let dbSqlLastSlowAt: number | null = null;
const dbSqlRecentMs: number[] = [];
function recordDbSqlLatency(durationMs: number, rows: number) {
  dbSqlSamples++;
  dbSqlTotalMs += durationMs;
  if (durationMs >= 5000) { dbSqlOver5s++; dbSqlLastSlowAt = Date.now(); }
  if (durationMs >= 15000) dbSqlOver15s++;
  if (durationMs >= 30000) dbSqlOver30s++;
  dbSqlRecentMs.push(durationMs);
  if (dbSqlRecentMs.length > 120) dbSqlRecentMs.shift();
  if (durationMs >= 15000) {
    console.warn(`[MASTER V5.1] SQL_LATENCY durationMs=${durationMs} rows=${rows} ` +
      `retryChunks=${retryChunks.length} pending=${pending.size} ` +
      `dbFailures=${consecutiveDbFailures} samples=${dbSqlSamples}`);
  }
}
function dbSqlLatencyDiagnostics() {
  const sorted = [...dbSqlRecentMs].sort((a, b) => a - b);
  const pct = (p: number) => sorted.length ? sorted[Math.ceil(sorted.length * p) - 1] : null;
  return {
    samples: dbSqlSamples, averageMs: dbSqlSamples ? Math.round(dbSqlTotalMs / dbSqlSamples) : null,
    recentSamples: sorted.length, recentP50Ms: pct(0.5), recentP95Ms: pct(0.95),
    recentP99Ms: pct(0.99), over5s: dbSqlOver5s, over15s: dbSqlOver15s,
    over30s: dbSqlOver30s, lastSlowAt: dbSqlLastSlowAt,
    inFlightAgeMs: dbSqlStartedAt === null ? null : Date.now() - dbSqlStartedAt,
    inFlightRows: dbSqlRowsInFlight
  };
}
let lastDbSqlMs: number | null = null;
let lastDbCheckpointMs: number | null = null;
let maxDbSqlMs = 0;
let lastDbBatchRows = 0;
let lastDbBatchAt: number | null = null;
// V4 history priority is opt-in until production recovery/latency tests pass.
// One SQL writer and one durable queue remain the source of truth.
const V4_HISTORY_PRIORITY = (process.env.OHLC_V4_HISTORY_PRIORITY || "true").trim().toLowerCase() === "true";
const V4_RECENT_WINDOW_MS = Math.max(60_000, Math.min(3_600_000, Number(process.env.OHLC_V4_RECENT_WINDOW_MS || 300_000) || 300_000));
const V4_HISTORY_QUOTA = Math.max(1, Math.min(20, Number(process.env.OHLC_V4_HISTORY_QUOTA || 3) || 3));
let historyWritesSinceLive = 0;
let priorityLiveWrites = 0;
let historyWrites = 0;
// V4 stage 4a: drain persisted backlog faster while keeping SQL work bounded.
// This changes scheduling only; WAL format, chunk IDs and SQL semantics are unchanged.
const DB_DRAIN_MS = Math.max(500, Math.min(30_000, Number(process.env.OHLC_DB_DRAIN_MS || 750) || 750));
const DB_DRAIN_BACKLOG_ROWS = Math.max(1, Math.min(1_000_000, Number(process.env.OHLC_DB_DRAIN_BACKLOG_ROWS || 250) || 250));
let drainSchedules = 0;
// Stage 4B: opt-in two independent asynchronous SQL lanes; one queue owner.
// No second process touches state.json/ticks.wal. Disabled by default.
// Production safety: writes stay paused unless explicitly enabled.
const HISTORY_PAUSED = (process.env.HISTORY_PAUSED || "true").trim().toLowerCase() !== "false";
// Controlled database probe: at most ONE already-durable SQL chunk per process lifetime.
// Never split immutable chunks: their ledger IDs must remain unchanged.
const DB_PROBE_ONCE = (process.env.OHLC_DB_PROBE_ONCE || "").trim().toLowerCase() === "true";
const DB_PROBE_MAX_ROWS = 64; // Existing immutable chunks may contain up to 64 rows; never split them.
let dbProbeAttempted = false;
let dbProbeSucceeded = false;
const V4_DUAL_WRITER = (process.env.OHLC_V4_DUAL_WRITER || "").trim().toLowerCase() === "true";
let v4LiveInFlight = 0;
let v4HistoryInFlight = 0;
let v4LiveCommitted = 0;
let v4HistoryCommitted = 0;
let v4ConflictDeferrals = 0;
let v4WriterErrors = 0;
// Safe backlog recovery: one SQL writer, bounded work per flush, no queue ID rewrites.
const RECOVERY_MAX_BATCHES = Math.max(1, Math.min(8, Number(process.env.OHLC_RECOVERY_MAX_BATCHES || 8) || 8));
const RECOVERY_NEW_ROWS = FRESH_START ? 512 : Math.max(1, Math.min(512, Number(process.env.OHLC_RECOVERY_NEW_ROWS || 128) || 128));
const RECOVERY_RETRY_THRESHOLD = Math.max(0, Math.min(10000, Number(process.env.OHLC_RECOVERY_RETRY_THRESHOLD || 1000) || 1000));
// V5: Freeze fewer new rows than the previous flush actually committed.
// This prevents a 512-row inflow from outrunning 8 legacy SQL chunks.
// Existing retry chunks remain immutable, and all pending ticks remain in WAL.
const V5_BACKLOG_FREEZE_CAP = Math.max(1, Math.min(64, Number(process.env.OHLC_V5_BACKLOG_FREEZE_CAP || 16) || 16));
const V5_FREEZE_SHARE = Math.max(0.1, Math.min(0.75, Number(process.env.OHLC_V5_FREEZE_SHARE || 0.5) || 0.5));
let v5PreviousCommittedRows = V5_BACKLOG_FREEZE_CAP;
let v5LastFrozenRows = 0;
let v5TotalFrozenRows = 0;
let v5TotalCommittedRows = 0;
let v5LastCommittedRows = 0;
let v5BacklogLimitedFlushes = 0;
let recoveryBatchesThisFlush = 0;
let recoveryCheckpointGroups = 0;
let recoveryCheckpointSaved = 0;
const DB_RETRY_MAX_MS = 60000;
let shuttingDown = false;
// Bounded, sanitized diagnostics; never expose API keys or complete raw payloads.
const rawEventCounts = new Map<string, number>();
const rawSymbolCounts = new Map<string, number>();
const rawMessageShapes = new Map<string, number>();
let lastRateAt: number | null = null;
let lastConnectAt: number | null = null;
let lastDisconnectAt: number | null = null;
const forexSlashSubscriptions = process.env.LIVE_RATES_FOREX_SLASH === "true";
function summarizeRawRate(raw: unknown) {
  const msg = typeof raw === "string" ? JSON.parse(raw) : raw;
  if (Array.isArray(msg)) { rawMessageShapes.set("array", (rawMessageShapes.get("array") || 0) + 1); return msg; }
  if (!msg || typeof msg !== "object") { rawMessageShapes.set(typeof msg, (rawMessageShapes.get(typeof msg) || 0) + 1); return []; }
  const shape = Object.keys(msg).filter(k => !/key|token|secret|auth/i.test(k)).sort().join(",").slice(0, 180);
  rawMessageShapes.set(shape, (rawMessageShapes.get(shape) || 0) + 1);
  return [msg];
}
function logRawSymbol(rawSymbol: string) {
  const safe = rawSymbol.slice(0, 40).replace(/[^A-Za-z0-9/_-]/g, "");
  if (!safe) return;
  const count = (rawSymbolCounts.get(safe) || 0) + 1;
  rawSymbolCounts.set(safe, count);
  if (count === 1) console.log(`[MASTER] incoming Live Rates symbol: ${safe} -> ${normalizeMarketSymbol(safe)}`);
}
function providerSubscriptions() {
  if (!forexSlashSubscriptions) return LIVE_RATES_SUBSCRIPTIONS;
  return LIVE_RATES_SUBSCRIPTIONS.map(s => /^[A-Z]{6}$/.test(s) && !["BTCUSD", "ETHUSD", "XAUUSD", "XAGUSD"].includes(s) ? `${s.slice(0, 3)}/${s.slice(3)}` : s);
}


function clientSet(symbol: string) {
  let set = clientsBySymbol.get(symbol);
  if (!set) { set = new Set(); clientsBySymbol.set(symbol, set); }
  return set;
}
function totalClients() { let n=0; for (const s of clientsBySymbol.values()) n+=s.size; return n; }
function normalizeTimestamp(value: unknown): number | null {
  // Never fabricate candle timestamps from invalid provider data.
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return null;
  return n < 10_000_000_000 ? n * 1000 : n;
}

function batchKey(b: Pick<TickBatch, "symbol" | "interval" | "bucket">) {
  return `${b.symbol}|${b.interval}|${b.bucket}`;
}

function mergeBatch(a: TickBatch, b: TickBatch): TickBatch {
  return {
    ...a,
    high: Math.max(a.high, b.high),
    low: Math.min(a.low, b.low),
    open: a.firstAt <= b.firstAt ? a.open : b.open,
    close: a.lastAt >= b.lastAt ? a.close : b.close,
    firstAt: Math.min(a.firstAt, b.firstAt),
    lastAt: Math.max(a.lastAt, b.lastAt),
    ticks: a.ticks + b.ticks,
  };
}

function scheduleFlush(delayMs = DB_FLUSH_MS) {
  if (shuttingDown || HISTORY_PAUSED || (DB_PROBE_ONCE && dbProbeAttempted)) return;
  const desiredAt = Date.now() + Math.max(0, delayMs);
  // A new tick must not postpone an already scheduled flush. Conversely, a
  // backlog-drain request may bring a pending normal flush forward safely.
  if (flushTimer && flushDueAt !== null && flushDueAt <= desiredAt) return;
  if (flushTimer) clearTimeout(flushTimer);
  flushDueAt = desiredAt;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    flushDueAt = null;
    if (dbWriting) return; // in-flight writer schedules the next drain in finally
    void flushDb();
  }, Math.max(0, desiredAt - Date.now()));
}

function aggregateTick(t: Tick) {
  // Aggregate by the *actual* candle bucket, not just by symbol.
  // A batch crossing 1m/5m/etc boundaries must never be assigned to one candle.
  for (const [interval, size] of frames) {
    const bucket = Math.floor(t.timestamp / size) * size;
    const incoming: TickBatch = {
      symbol: t.symbol, interval, bucket, open: t.price, high: t.price,
      low: t.price, close: t.price, firstAt: t.timestamp,
      lastAt: t.timestamp, ticks: 1,
    };
    const k = batchKey(incoming);
    const existing = pending.get(k);
    pending.set(k, existing ? mergeBatch(existing, incoming) : incoming);
  }
}

async function queueDbTick(t: Tick) {
  try {
    // Checkpoint first, then derive the next sequence from the durable state.
    // Include a checksum for new records; legacy WAL lines remain readable.
    const nextBytesEstimate = Buffer.byteLength(JSON.stringify({ seq: walSequence + 1, tick: t, sha256: "0".repeat(64) }) + "\n");
    if (walBytes + nextBytesEstimate > MAX_WAL_BYTES) saveQueue();
    const seq = walSequence + 1;
    const sha256 = crypto.createHash("sha256").update(JSON.stringify({ seq, tick: t })).digest("hex");
    const record = JSON.stringify({ seq, tick: t, sha256 }) + "\n";
    const bytes = Buffer.byteLength(record);
    const started = performance.now();
    const fd = await fs.promises.open(WAL_FILE, "a", 0o600);
    const openedAt = performance.now();
    let writtenAt = openedAt;
    let syncedAt = openedAt;
    try {
      await fd.writeFile(record);
      writtenAt = performance.now();
      await fd.sync();
      syncedAt = performance.now();
    } finally { await fd.close(); }
    const closedAt = performance.now();
    const walOpenMs = openedAt - started;
    const walWriteMs = writtenAt - openedAt;
    const walFsyncMs = syncedAt - writtenAt;
    const walCloseMs = closedAt - syncedAt;
    v55WalSamples++;
    if (dbSqlStartedAt !== null) v55WalDuringSql++;
    v55WalOpenMs += walOpenMs;
    v55WalWriteMs += walWriteMs;
    v55WalFsyncMs += walFsyncMs;
    v55WalCloseMs += walCloseMs;
    v55WalMaxFsyncMs = Math.max(v55WalMaxFsyncMs, walFsyncMs);
    lastWalSyncMs = Math.round(closedAt - started);
    if (lastWalSyncMs > 100) v55LastWalSlow = {
      at: Date.now(), openMs: Math.round(walOpenMs), writeMs: Math.round(walWriteMs),
      fsyncMs: Math.round(walFsyncMs), closeMs: Math.round(walCloseMs), totalMs: lastWalSyncMs
    };
    v54WalSyncTotalMs += lastWalSyncMs;
    if (lastWalSyncMs > 100) v54WalSlowCount++;
    walBytes += bytes;
    walSequence = seq;
    aggregateTick(t);
    // Publish LIVE only after the tick has been fsynced to the WAL.
    liveCandleEngine.accept(t);
  } catch (e) { fatalQueueError(e); }
  // Keep normal aggregation for healthy queues. Under backlog, request a
  // faster drain without changing WAL, candle buckets or durable batch IDs.
  const backlog = pending.size + retryChunks.reduce((n, c) => n + c.length, 0);
  const accelerated = backlog >= DB_DRAIN_BACKLOG_ROWS && retryChunks.length > 0;
  if (accelerated) {
    acceleratedDrainSchedules++;
    scheduleFlush(DB_DRAIN_MS);
  } else scheduleFlush();
}

type DurableBatch = { id: string; batch: TickBatch };

async function writeBatches(rows: DurableBatch[]) {
  if (!rows.length) return;
  const params: unknown[] = [];
  const values = rows.map(({ id, batch: b }) => {
    const base = params.length;
    params.push(id, crypto.randomUUID(), b.symbol, b.interval, new Date(b.bucket),
      b.open, b.high, b.low, b.close, b.ticks, new Date(b.firstAt), new Date(b.lastAt));
    const p = Array.from({ length: 12 }, (_, i) => `$${base + i + 1}`);
    return `(${p.join(",")})`;
  }).join(",");
  // One atomic SQL statement: only previously unseen batch IDs may update candles.
  // A timed-out but committed batch cannot be applied twice.
  await prisma.$executeRawUnsafe(`
    WITH incoming(batch_id, id, symbol, interval, bucket, open, high, low, close, ticks, first_at, last_at) AS
      (VALUES ${values}),
    accepted AS (
      INSERT INTO public."MarketCandleBatchLedger" ("batchId")
      SELECT batch_id::text FROM incoming
      ON CONFLICT ("batchId") DO NOTHING
      RETURNING "batchId"
    )
    INSERT INTO public."MarketCandle"
      ("id","symbol","interval","bucket","open","high","low","close","ticks","firstAt","lastAt","createdAt","updatedAt")
    SELECT i.id::text,i.symbol::text,i.interval::text,i.bucket::timestamptz,
      i.open::float8,i.high::float8,i.low::float8,i.close::float8,i.ticks::integer,
      i.first_at::timestamptz,i.last_at::timestamptz,NOW(),NOW()
    FROM incoming i JOIN accepted a ON a."batchId" = i.batch_id::text
    ON CONFLICT ("symbol","interval","bucket") DO UPDATE SET
      "high"=GREATEST("MarketCandle"."high",EXCLUDED."high"),
      "low"=LEAST("MarketCandle"."low",EXCLUDED."low"),
      "open"=CASE WHEN "MarketCandle"."firstAt" IS NULL OR EXCLUDED."firstAt" < "MarketCandle"."firstAt"
        THEN EXCLUDED."open" ELSE "MarketCandle"."open" END,
      "close"=CASE WHEN "MarketCandle"."lastAt" IS NULL OR EXCLUDED."lastAt" >= "MarketCandle"."lastAt"
        THEN EXCLUDED."close" ELSE "MarketCandle"."close" END,
      "firstAt"=LEAST(COALESCE("MarketCandle"."firstAt", EXCLUDED."firstAt"), EXCLUDED."firstAt"),
      "lastAt"=GREATEST(COALESCE("MarketCandle"."lastAt", EXCLUDED."lastAt"), EXCLUDED."lastAt"),
      "ticks"="MarketCandle"."ticks"+EXCLUDED."ticks",
      "updatedAt"=NOW()
  `, ...params);
}

async function flushDb() {
  if (HISTORY_PAUSED || (DB_PROBE_ONCE && dbProbeAttempted)) return;
  if (dbWriting) return;
  dbWriting = true;
  const flushStarted = Date.now();
  dbFlushStartedAt = flushStarted;
  let committedSinceCheckpoint = 0;
  let committedRowsThisFlush = 0;
  try {
    // Retry immutable failed chunks first. Never merge them with fresh ticks.
    // Drain durable legacy chunks before moving pending rows into new chunks.
    // This avoids a large one-shot queue rewrite near the snapshot size guard.
    // Keep only a bounded number of newly frozen rows per flush.
    // V4: Freeze a bounded number of pending candles even with a large retry
    // backlog. Previously the threshold could indefinitely starve fresh candles.
    // Only one SQL writer is used; immutable chunks and ledger IDs stay intact.
    {
      // Under backlog, freeze at most half the rows committed during the
      // previous flush. On SQL failure the next cycle freezes zero new rows
      // until persisted retry chunks can be committed again.
      const backlogMode = !DB_PROBE_ONCE && retryChunks.length > 0 &&
         (retryChunks.reduce((n, c) => n + c.length, 0) + pending.size >= DB_DRAIN_BACKLOG_ROWS);
      const freezeBudget = backlogMode
        ? Math.min(V5_BACKLOG_FREEZE_CAP, Math.floor(v5PreviousCommittedRows * V5_FREEZE_SHARE))
        : RECOVERY_NEW_ROWS;
      const limit = DB_PROBE_ONCE ? pending.size : Math.min(pending.size, freezeBudget);
      if (backlogMode) v5BacklogLimitedFlushes++;
      const snapshot: Array<[string, TickBatch]> = [];
      // Recent keys first, with stable ordering within each group. An older
      // immutable chunk touching the same key still commits first because
      // chooseNextChunk refuses to overtake overlapping keys.
      const pendingEntries = [...pending.entries()];
      if (V4_HISTORY_PRIORITY && !DB_PROBE_ONCE) {
        const recentCutoff = Date.now() - V4_RECENT_WINDOW_MS;
        pendingEntries.sort((a, b) =>
          Number(b[1].bucket >= recentCutoff) - Number(a[1].bucket >= recentCutoff));
      }
      for (const entry of pendingEntries) {
        if (snapshot.length >= limit) break;
        snapshot.push(entry);
      }
      for (const [key] of snapshot) pending.delete(key);
      v5LastFrozenRows = snapshot.length;
      v5TotalFrozenRows += snapshot.length;
      const chunkRowsForThisFlush = adaptiveChunkRows;
      for (let i = 0; i < snapshot.length; i += chunkRowsForThisFlush)
        retryChunks.push(snapshot.slice(i, i + chunkRowsForThisFlush).map(([, batch]) => ({ id: crypto.randomUUID(), batch })));
      // Persist IDs before any SQL; on error stop rather than risk unprotected writes.
      if (snapshot.length) try { await v56Serial(saveQueue); } catch (e) { fatalQueueError(e); }
    }
    recoveryBatchesThisFlush = 0;
    while (retryChunks.length) {
      if (!DB_PROBE_ONCE && recoveryBatchesThisFlush >= RECOVERY_MAX_BATCHES) break;
      if (DB_PROBE_ONCE && dbProbeAttempted) break;
      // Never split or mutate immutable chunks. Only choose a recent chunk when
      // it cannot overtake an older write to the same symbol/interval/bucket.
      const selectedIndex = V4_HISTORY_PRIORITY
        ? chooseNextChunk(retryChunks, Date.now(), V4_RECENT_WINDOW_MS, historyWritesSinceLive, V4_HISTORY_QUOTA)
        : 0;
      const part = retryChunks[selectedIndex];
      if (DB_PROBE_ONCE) {
        // Refuse oversized legacy chunks instead of modifying durable batch IDs.
        if (part.length > DB_PROBE_MAX_ROWS) {
          dbProbeAttempted = true;
          console.error(`[MASTER PROBE] refused: chunk has ${part.length} rows; limit=${DB_PROBE_MAX_ROWS}; no SQL sent`);
          break;
        }
        dbProbeAttempted = true; // before SQL, including on timeout/error
        console.warn(`[MASTER PROBE] one SQL attempt: ${part.length} durable rows`);
      }
      const isPriorityLive = selectedIndex > 0;
      const started = Date.now();
      dbSqlStartedAt = started;
      dbSqlRowsInFlight = part.length;
      // Event-loop activity during this awaited SQL; no network probes are added.
      const v54CpuStart = process.cpuUsage();
      const v54WalStart = v54WalSyncTotalMs;
      const v55WalFsyncStart = v55WalFsyncMs;
      const v55WalCountStart = v55WalSamples;
      const v54CheckpointStart = v54CheckpointTotalMs;
      const v53LoopStart = performance.eventLoopUtilization();
      v53EventLoop.reset();
      try {
        await writeBatches(part);
        const sqlFinished = Date.now();
        const v53Loop = performance.eventLoopUtilization(v53LoopStart);
        const v53LoopMaxMs = Number(v53EventLoop.max) / 1e6;
        const v53LoopMeanMs = Number(v53EventLoop.mean) / 1e6;
        if (Number.isFinite(v53LoopMaxMs)) v53MaxObservedLoopDelayMs = Math.max(v53MaxObservedLoopDelayMs, v53LoopMaxMs);
        if (sqlFinished - started >= 5000) {
          v53SlowSamples++;
          const loopBusy = v53LoopMaxMs >= 250 || v53Loop.utilization >= 0.8;
          if (loopBusy) v53SlowWithLoopDelay++; else v53SlowWithoutLoopDelay++;
          v53LastSlow = { at: sqlFinished, sqlMs: sqlFinished-started, rows: part.length,
            loopMaxMs: Math.round(v53LoopMaxMs), loopMeanMs: Math.round(v53LoopMeanMs),
            eventLoopUtilization: Math.round(v53Loop.utilization * 1000)/1000,
            interpretation: loopBusy ? "event-loop pressure observed" : "no significant event-loop pressure observed" };
          const v54Cpu = process.cpuUsage(v54CpuStart);
          const v54CpuMs = (v54Cpu.user + v54Cpu.system) / 1000;
          v54LastSlowSql = { at: sqlFinished, sqlMs: sqlFinished-started,
            cpuMs: Math.round(v54CpuMs), cpuShare: Math.round(v54CpuMs / Math.max(1,sqlFinished-started)*1000)/1000,
            walSyncMsDuringSql: v54WalSyncTotalMs-v54WalStart,
            checkpointMsDuringSql: v54CheckpointTotalMs-v54CheckpointStart,
            loopMaxMs: Math.round(v53LoopMaxMs), rows: part.length };
          const walWall = v54WalSyncTotalMs - v54WalStart;
          const checkpointWall = v54CheckpointTotalMs - v54CheckpointStart;
          v55LastSql = {
            at: sqlFinished, sqlWallMs: sqlFinished-started, walWallMs: walWall,
            walFsyncMs: Math.round(v55WalFsyncMs-v55WalFsyncStart),
            walCount: v55WalSamples-v55WalCountStart, checkpointWallMs: checkpointWall,
            cpuMs: Math.round(v54CpuMs), loopMaxMs: Math.round(v53LoopMaxMs),
            residualWallMs: sqlFinished-started
          };
          console.warn(`[MASTER V5.6] ASYNC_IO_OVERLAP sqlMs=${v55LastSql.sqlWallMs} walMs=${v55LastSql.walWallMs} fsyncMs=${v55LastSql.walFsyncMs} walCount=${v55LastSql.walCount} checkpointMs=${v55LastSql.checkpointWallMs} unadjustedSqlMs=${v55LastSql.residualWallMs}`);
          console.warn(`[MASTER V5.4] SQL_CORRELATION sqlMs=${v54LastSlowSql.sqlMs} cpuMs=${v54LastSlowSql.cpuMs} walSyncMs=${v54LastSlowSql.walSyncMsDuringSql} checkpointMs=${v54LastSlowSql.checkpointMsDuringSql} loopMaxMs=${v54LastSlowSql.loopMaxMs} rows=${part.length}`);
          console.warn(`[MASTER V5.3] SQL_WAIT sqlMs=${v53LastSlow.sqlMs} loopMaxMs=${v53LastSlow.loopMaxMs} loopUtil=${v53LastSlow.eventLoopUtilization} rows=${part.length}`);
        }
        lastDbSqlMs = sqlFinished - started;
        recordDbSqlLatency(lastDbSqlMs, part.length);
        maxDbSqlMs = Math.max(maxDbSqlMs, lastDbSqlMs);
        lastDbBatchRows = part.length;
        lastDbBatchAt = sqlFinished;
        retryChunks.splice(selectedIndex, 1);
        if (isPriorityLive) { priorityLiveWrites++; historyWritesSinceLive = 0; }
        else { historyWrites++; historyWritesSinceLive++; }
        // SQL is committed. Defer the expensive full state.json fsync until the
        // bounded group ends. If the process crashes first, replaying the older
        // durable checkpoint is safe: the SQL ledger deduplicates batch IDs.
        // Never change IDs or split existing retry chunks.
        committedSinceCheckpoint++;
        lastDbWriteMs = Date.now() - started;
        lastDbSuccessAt = Date.now();
        successfulDbWrites++;
        committedRowsThisFlush += part.length;
        v5TotalCommittedRows += part.length;
        recoveryBatchesThisFlush++;
        if (DB_PROBE_ONCE) dbProbeSucceeded = true;
        consecutiveDbFailures = 0;
        if (lastDbSqlMs > DB_SLOW_MS) {
          slowDbBatches++;
          consecutiveFastBatches = 0;
          const smaller = Math.max(DB_MIN_CHUNK_ROWS, Math.floor(adaptiveChunkRows / 2));
          if (smaller < adaptiveChunkRows) {
            adaptiveChunkRows = smaller;
            adaptiveReductions++;
            console.warn(`[MASTER] adaptive DB chunk reduced to ${adaptiveChunkRows} after ${lastDbSqlMs}ms SQL`);
          }
        } else if (lastDbSqlMs < DB_FAST_MS) {
          consecutiveFastBatches++;
          if (consecutiveFastBatches >= 12 && adaptiveChunkRows < DB_CHUNK_ROWS) {
            adaptiveChunkRows = Math.min(DB_CHUNK_ROWS, adaptiveChunkRows + 4);
            adaptiveIncreases++;
            consecutiveFastBatches = 0;
          }
        } else {
          consecutiveFastBatches = 0;
        }
        if ((lastDbSqlMs ?? 0) > 5000)
          console.warn(`[MASTER] slow DB upsert: sql=${lastDbSqlMs}ms, checkpoint=${lastDbCheckpointMs}ms, total=${lastDbWriteMs}ms, rows=${part.length}, retryChunks=${retryChunks.length}, pending=${pending.size}`);
        // Yield between chunks during overload. Keep all remaining chunks durable.
        if (!shuttingDown && Date.now() - flushStarted >= DB_MAX_FLUSH_WORK_MS) break;
      } catch (e: any) {
        failedDbWrites++;
        consecutiveDbFailures++;
        lastDbFailureAt = Date.now();
        lastDbWriteMs = Date.now() - started;
        recordDbSqlLatency(lastDbWriteMs, part.length);
        recordPrismaError(e, lastDbWriteMs, part.length);
        console.error(`[MASTER] DB batch failed; queued retry (${part.length} rows), duration=${lastDbWriteMs}ms`, e?.message || e);
        break;
      }
    }
  } finally {
    // Exactly one full durable checkpoint per bounded group of committed SQL
    // chunks, instead of one 60+ MiB rewrite per successful SQL statement.
    // WAL fsync remains per accepted tick and is unchanged.
    if (committedSinceCheckpoint > 0) {
      const checkpointStarted = Date.now();
      try { await v56Serial(saveQueue); } catch (e) { fatalQueueError(e); }
      lastDbCheckpointMs = Date.now() - checkpointStarted;
      recoveryCheckpointGroups++;
      recoveryCheckpointSaved += committedSinceCheckpoint;
    }
    v5LastCommittedRows = committedRowsThisFlush;
    v5PreviousCommittedRows = committedRowsThisFlush;
    dbWriting = false;
    dbSqlStartedAt = null;
    dbSqlRowsInFlight = 0;
    dbFlushStartedAt = null;
    if (pending.size || retryChunks.length) {
      lastBacklogDrainAt = Date.now();
      const retryMs = consecutiveDbFailures
        ? Math.min(DB_RETRY_MAX_MS, DB_FLUSH_MS * 2 ** Math.min(consecutiveDbFailures - 1, 3))
        : (retryChunks.reduce((n, c) => n + c.length, 0) + pending.size >= DB_DRAIN_BACKLOG_ROWS ? DB_DRAIN_MS : DB_FLUSH_MS);
      if (!consecutiveDbFailures && retryMs === DB_DRAIN_MS) drainSchedules++;
      scheduleFlush(retryMs);
    }
  }
}

// Stage 4B: parallel SQL *lanes* (not separate processes).
// The collector remains the only owner of the durable queue and checkpoint.
// A chunk is never removed until its SQL transaction commits. In-flight chunks
// stay in the checkpoint and retain the same batch IDs for crash replay.
async function flushDbV4() {
  if (HISTORY_PAUSED || DB_PROBE_ONCE) return; // probe always uses the single SQL lane
  if (dbWriting) return;
  dbWriting = true;
  dbFlushStartedAt = Date.now();
  const startedAt = Date.now();
  const lockedKeys = new Set<string>();
  const inFlight = new Set<DurableBatch[]>();
  let failure = false;
  try {
    const snapshot = [...pending.entries()];
    pending.clear();
    const chunkSize = adaptiveChunkRows;
    for (let i = 0; i < snapshot.length; i += chunkSize)
      retryChunks.push(snapshot.slice(i, i + chunkSize).map(([, batch]) => ({ id: crypto.randomUUID(), batch })));
    // Persist immutable IDs before starting either lane.
    try { await v56Serial(saveQueue); } catch (e) { fatalQueueError(e); }

    const rowKey = (row: DurableBatch) => batchKey(row.batch);
    const recent = (chunk: DurableBatch[]) => chunk.some(row =>
      row.batch.bucket >= Date.now() - V4_RECENT_WINDOW_MS);

    function claim(lane: "live" | "history"): DurableBatch[] | null {
      // Check every earlier chunk (including in-flight) to prevent a later
      // batch for the same candle from overtaking an earlier one.
      for (let i = 0; i < retryChunks.length; i++) {
        const chunk = retryChunks[i];
        if (inFlight.has(chunk)) continue;
        if (recent(chunk) !== (lane === "live")) continue;
        const keys = new Set(chunk.map(rowKey));
        if ([...keys].some(key => lockedKeys.has(key))) { v4ConflictDeferrals++; continue; }
        let overtakes = false;
        for (let j = 0; j < i && !overtakes; j++) {
          for (const row of retryChunks[j]) {
            if (keys.has(rowKey(row))) { overtakes = true; break; }
          }
        }
        if (overtakes) { v4ConflictDeferrals++; continue; }
        inFlight.add(chunk);
        for (const key of keys) lockedKeys.add(key);
        if (lane === "live") v4LiveInFlight++;
        else v4HistoryInFlight++;
        return chunk;
      }
      return null;
    }

    async function laneLoop(lane: "live" | "history") {
      while (!failure && Date.now() - startedAt < DB_MAX_FLUSH_WORK_MS) {
        const chunk = claim(lane);
        if (!chunk) return;
        const keys = new Set(chunk.map(rowKey));
        const started = Date.now();
        try {
          await writeBatches(chunk);
          const duration = Date.now() - started;
          lastDbSqlMs = duration;
          recordDbSqlLatency(duration, chunk.length);
          maxDbSqlMs = Math.max(maxDbSqlMs, duration);
          lastDbWriteMs = duration;
          lastDbBatchRows = chunk.length;
          lastDbBatchAt = Date.now();
          lastDbSuccessAt = Date.now();
          successfulDbWrites++;
          consecutiveDbFailures = 0;
          if (lane === "live") { v4LiveCommitted++; priorityLiveWrites++; }
          else { v4HistoryCommitted++; historyWrites++; }
          const idx = retryChunks.indexOf(chunk);
          if (idx < 0) throw new Error("V4 durable chunk disappeared during SQL write");
          retryChunks.splice(idx, 1);
          // The SQL ledger makes a crash before this checkpoint idempotent.
          const checkpointStarted = Date.now();
          try { await v56Serial(saveQueue); } catch (e) { fatalQueueError(e); }
          lastDbCheckpointMs = Date.now() - checkpointStarted;
          if (duration > DB_SLOW_MS) {
            slowDbBatches++;
            consecutiveFastBatches = 0;
            const smaller = Math.max(DB_MIN_CHUNK_ROWS, Math.floor(adaptiveChunkRows / 2));
            if (smaller < adaptiveChunkRows) { adaptiveChunkRows = smaller; adaptiveReductions++; }
          } else if (duration < DB_FAST_MS) {
            consecutiveFastBatches++;
            if (consecutiveFastBatches >= 12 && adaptiveChunkRows < DB_CHUNK_ROWS) {
              adaptiveChunkRows = Math.min(DB_CHUNK_ROWS, adaptiveChunkRows + 4);
              adaptiveIncreases++; consecutiveFastBatches = 0;
            }
          } else consecutiveFastBatches = 0;
        } catch (e: any) {
          failure = true;
          v4WriterErrors++;
          recordDbSqlLatency(Date.now() - started, chunk.length);
          recordPrismaError(e, Date.now() - started, chunk.length);
          failedDbWrites++;
          consecutiveDbFailures++;
          lastDbFailureAt = Date.now();
          console.error(`[MASTER V4] ${lane} SQL failed; durable chunk retained (${chunk.length} rows)`, e?.message || e);
        } finally {
          inFlight.delete(chunk);
          for (const key of keys) lockedKeys.delete(key);
          if (lane === "live") v4LiveInFlight--;
          else v4HistoryInFlight--;
        }
      }
    }
    await Promise.all([laneLoop("live"), laneLoop("history")]);
  } finally {
    dbWriting = false;
    dbFlushStartedAt = null;
    dbSqlStartedAt = null;
    dbSqlRowsInFlight = 0;
    if (pending.size || retryChunks.length) {
      const remaining = pending.size + retryChunks.reduce((n, c) => n + c.length, 0);
      const delay = failure || consecutiveDbFailures
        ? Math.min(DB_RETRY_MAX_MS, DB_FLUSH_MS * 2 ** Math.min(Math.max(consecutiveDbFailures - 1, 0), 3))
        : remaining >= DB_DRAIN_BACKLOG_ROWS ? DB_DRAIN_MS : DB_FLUSH_MS;
      if (!failure && delay === DB_DRAIN_MS) drainSchedules++;
      scheduleFlush(delay);
    }
  }
}

function broadcastTick(t: Tick) {
  const body=`event: tick\ndata: ${JSON.stringify(t)}\n\n`;
  for (const c of clientSet(t.symbol)) try { c.write(body); } catch { clientSet(t.symbol).delete(c); }
}
function broadcastStatus(payload: unknown) {
  const body=`event: status\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const set of clientsBySymbol.values()) for (const c of set) try { c.write(body); } catch { set.delete(c); }
}

const socket=io("https://wss.live-rates.com",{transports:["websocket"],reconnection:true,reconnectionAttempts:Infinity,reconnectionDelay:5000,reconnectionDelayMax:30000,randomizationFactor:.5,forceNew:true,multiplex:false,autoConnect:false,timeout:20000});
socket.on("connect",()=>{ lastConnectAt=Date.now(); liveRatesConnected=true; providerError=""; console.log(`[MASTER] connected; subscribing ${providerSubscriptions().length} symbols (forexSlash=${forexSlashSubscriptions})`); socket.emit("instruments",providerSubscriptions()); socket.emit("key",{key}); broadcastStatus({provider:"live-rates",connected:true,mode:"MASTER_150"}); });
socket.on("rates",(raw:any)=>{ try {
  lastRateAt = Date.now();
  for (const msg of summarizeRawRate(raw)) {
    if (msg?.info) { providerInfo=String(msg.info);broadcastStatus({provider:"live-rates",connected:liveRatesConnected,info:providerInfo,mode:"MASTER_150"});continue; }
    if (msg?.error) { providerError=String(msg.error);broadcastStatus({provider:"live-rates",connected:liveRatesConnected,error:providerError,mode:"MASTER_150"});continue; }
    const rawSymbol=String(msg?.currency??msg?.symbol??"");
    logRawSymbol(rawSymbol);
    const symbol=normalizeMarketSymbol(rawSymbol);
    if(!PROVIDER_SET.has(symbol)) { if(rawSymbol){const count=(unrecognizedSymbols.get(rawSymbol)||0)+1;unrecognizedSymbols.set(rawSymbol,count);if(count===1) console.warn(`[MASTER] ignored provider symbol ${rawSymbol.slice(0,40)} -> ${symbol} (not subscribed)`);} continue; }
    receivedCount.set(symbol,(receivedCount.get(symbol)||0)+1);
    const feedRow = v571Feed.get(symbol);
    if (feedRow) feedRow.lastReceivedAt = Date.now();
    const evidence = v573Receive(symbol, normalizeTimestamp(msg?.timestamp));
    const price=Number(msg?.bid??msg?.price);
    if(!Number.isFinite(price)||price<=0){ invalidPricesRejected++; v571Reject(symbol,"invalidPrice"); v573Reject(evidence,"invalidPrice"); continue; }
    const timestamp=normalizeTimestamp(msg?.timestamp);
    if(timestamp === null){ invalidTimestampsRejected++; v571Reject(symbol,"invalidTimestamp"); v573Reject(evidence,"invalidTimestamp"); continue; }
    observeProviderPrice(timestamp);
    if(timestamp > Date.now() + MAX_FUTURE_TICK_MS){ futureTimestampsRejected++; v571Reject(symbol,"futureTimestamp"); v573Reject(evidence,"futureTimestamp"); continue; }
    // Fresh-start guard: ignore historical/replayed provider ticks from before this process started.
    if (FRESH_START && timestamp < FRESH_START_AT) { staleTicksRejected++; v571Reject(symbol,"beforeStart"); v573Reject(evidence,"beforeStart"); continue; }
    if (shuttingDown) { v571Reject(symbol,"shutdown"); v573Reject(evidence,"shutdown"); continue; }
    if (v56Queued >= V56_MAX_QUEUED) fatalQueueError(new Error("V5.6 WAL ingress queue limit exceeded; unaccepted ticks require provider backfill"));
    if (evidence) evidence.pending++;
    void v56Serial(async () => {
      const last=lastAcceptedTimestamp.get(symbol);
      if(last !== undefined && timestamp < last){ staleTicksRejected++; staleTicksBySymbol.set(symbol, (staleTicksBySymbol.get(symbol) || 0) + 1); v571Reject(symbol,"outOfOrder"); v573Reject(evidence,"outOfOrder"); if (evidence) evidence.pending--; return; }
      const tick={symbol,price,timestamp};
      // Durability first: do not expose or acknowledge a tick before WAL fsync.
      // queueDbTick stops the process if the durable write fails.
      await queueDbTick(tick);
      lastAcceptedTimestamp.set(symbol,timestamp);
      latestTicks[symbol]=tick;
      recordAcceptedTick(tick);
      if (evidence) { evidence.pending--; evidence.durable++; }
      v572Observe(tick);
      if (feedRow) feedRow.lastDurableAt = Date.now();
      observeBtcTick(tick);
      broadcastTick(tick);
    });
  }
} catch(e){console.error("[MASTER] parse",e);} });
// Count event names only, not raw payloads (which might contain credentials).
socket.onAny((event:string)=>{ rawEventCounts.set(event,(rawEventCounts.get(event)||0)+1); });
// Socket.IO automatically retries transport failures, but an explicit server-side
// disconnect ("io server disconnect") disables automatic reconnection. Reconnect
// that case ourselves, without creating another socket or another API-key session.
let providerReconnectTimer: NodeJS.Timeout | null = null;
function scheduleProviderReconnect(delayMs = 5000) {
  if (shuttingDown || providerReconnectTimer || socket.connected) return;
  providerReconnectTimer = setTimeout(() => {
    providerReconnectTimer = null;
    if (!shuttingDown && !socket.connected) {
      console.warn("[MASTER] retrying Live-Rates streaming connection");
      socket.connect();
    }
  }, delayMs);
  providerReconnectTimer.unref();
}
socket.on("disconnect", reason => {
  lastDisconnectAt = Date.now();
  liveRatesConnected = false;
  broadcastStatus({provider:"live-rates",connected:false,reason,mode:"MASTER_150"});
  if (reason === "io server disconnect") scheduleProviderReconnect();
});
socket.on("connect_error", e => {
  liveRatesConnected = false;
  providerError = e.message;
  console.error("[MASTER] connect", e.message);
});
// Backstop for a connection that remains down despite Socket.IO's own retries.
// Only one socket is ever used, so the provider's one-connection-per-key rule holds.
// FX TRADE FEED-GAP GUARD (2026-11-14): detection is always on; recovery is opt-in.
// Do not fabricate OHLC candles: a reconnect cannot reconstruct missing provider ticks.
const FEED_SILENCE_ALERT_MS = Math.max(30_000, Number(process.env.FEED_SILENCE_ALERT_MS || 60_000));
const FEED_SILENCE_RECONNECT = process.env.FEED_SILENCE_RECONNECT === "true";
// BTCUSD is expected to trade continuously. Reconnect only when BTC is subscribed
// and has previously delivered a valid tick; never restart merely because FX is closed.
const BTC_SILENCE_RECONNECT = process.env.BTC_SILENCE_RECONNECT !== "false";
const BTC_SILENCE_RECONNECT_MS = Math.max(90_000, Number(process.env.BTC_SILENCE_RECONNECT_MS || 90_000));
let btcSilenceReconnects = 0;
let lastBtcSilenceReconnectAt: number | null = null;

const FEED_SILENCE_RECONNECT_COOLDOWN_MS = Math.max(300_000, Number(process.env.FEED_SILENCE_RECONNECT_COOLDOWN_MS || 600_000));
let feedSilenceAlerts = 0;
let feedSilenceReconnects = 0;
let lastFeedSilenceAlertAt: number | null = null;
let lastFeedSilenceReconnectAt: number | null = null;
// Weekend and feed-wide idle periods can be normal. Only enable reconnect after
// confirming the provider is expected to stream continuously (e.g. BTCUSD).
const feedSilenceWatchdog = setInterval(() => {
  if (shuttingDown || !socket.connected) return;
  const btcSilentFor = lastBtcPriceArrivalAt === null ? null : Date.now() - lastBtcPriceArrivalAt;
  if (BTC_SILENCE_RECONNECT && PROVIDER_SET.has("BTCUSD") &&
      btcSilentFor !== null && btcSilentFor >= BTC_SILENCE_RECONNECT_MS &&
      (lastBtcSilenceReconnectAt === null ||
       Date.now() - lastBtcSilenceReconnectAt >= FEED_SILENCE_RECONNECT_COOLDOWN_MS)) {
    lastBtcSilenceReconnectAt = Date.now();
    btcSilenceReconnects++;
    console.warn(`[MASTER] BTC_SILENCE_RECONNECT BTCUSD silent ${btcSilentFor}ms; count=${btcSilenceReconnects}; no synthetic candles`);
    socket.disconnect();
    socket.connect();
    return;
  }
  if (lastProviderPriceArrivalAt === null) return;
  const now = Date.now();
  const silentFor = now - lastProviderPriceArrivalAt;
  if (silentFor < FEED_SILENCE_ALERT_MS) return;
  if (lastFeedSilenceAlertAt === null || now - lastFeedSilenceAlertAt >= FEED_SILENCE_ALERT_MS) {
    feedSilenceAlerts++;
    lastFeedSilenceAlertAt = now;
    console.warn(`[MASTER] FEED_SILENCE_ALERT no valid provider price for ${silentFor}ms; connected=${socket.connected}`);
  }
  if (FEED_SILENCE_RECONNECT &&
      (lastFeedSilenceReconnectAt === null || now - lastFeedSilenceReconnectAt >= FEED_SILENCE_RECONNECT_COOLDOWN_MS)) {
    lastFeedSilenceReconnectAt = now;
    feedSilenceReconnects++;
    console.warn(`[MASTER] FEED_SILENCE_RECONNECT after ${silentFor}ms; no candle synthesis`);
    socket.disconnect();
    socket.connect();
  }
}, 15_000);
feedSilenceWatchdog.unref();

const providerReconnectWatchdog = setInterval(() => {
  if (!shuttingDown && !socket.connected && !socket.active)
    scheduleProviderReconnect(1000);
}, 30_000);
providerReconnectWatchdog.unref();

const server=http.createServer((req,res)=>{
  const origin=req.headers.origin||"*"; res.setHeader("Access-Control-Allow-Origin",origin);res.setHeader("Vary","Origin");res.setHeader("Access-Control-Allow-Methods","GET, OPTIONS");res.setHeader("Access-Control-Allow-Headers","Content-Type");
  if(req.method==="OPTIONS"){res.writeHead(204);res.end();return;}
  const url=new URL(req.url||"/",`http://${req.headers.host||"localhost"}`);
  // V4: independent, read-only LIVE OHLC view. Never mutates WAL or retry chunks.
  // Read-only durable tail: bridge SQL backlog to the chart without mutating WAL,
  // retry IDs, pending batches or the checkpoint. No synthetic candles.
  if(url.pathname==="/api/market/durable-candles") {
    const secret=process.env.OHLC_LIVE_READ_TOKEN;
    if(secret && req.headers["x-ohlc-live-token"]!==secret){res.writeHead(401);res.end();return;}
    const symbol=normalizeMarketSymbol(url.searchParams.get("symbol")||"");
    const interval=url.searchParams.get("interval")||"1min";
    const frame=frames.find(f=>f[0]===interval);
    if(!PROVIDER_SET.has(symbol)||!frame){res.writeHead(400,{"Content-Type":"application/json"});res.end(JSON.stringify({status:"error",message:"Invalid symbol or interval"}));return;}
    const requested=Number(url.searchParams.get("limit")||"300");
    const limit=Math.max(1,Math.min(2000,Number.isFinite(requested)?Math.floor(requested):300));
    // A recent-window filter keeps this endpoint bounded in response size.
    const cutoff=Date.now()-Math.min(7*86_400_000,Math.max(6*3_600_000,limit*frame[1]*2));
    const merged=new Map<number,TickBatch>();
    const accept=(b:TickBatch)=>{
      if(b.symbol!==symbol||b.interval!==interval||b.bucket<cutoff)return;
      const old=merged.get(b.bucket);
      merged.set(b.bucket,old?mergeBatch(old,b):b);
    };
    for(const b of pending.values())accept(b);
    for(const chunk of retryChunks)for(const row of chunk)accept(row.batch);
    const values=[...merged.values()].sort((a,b)=>a.bucket-b.bucket).slice(-limit).map(b=>({
      datetime:new Date(b.bucket).toISOString().replace("T"," ").slice(0,19),
      open:String(b.open),high:String(b.high),low:String(b.low),close:String(b.close),volume:String(b.ticks),
    }));
    res.writeHead(200,{"Content-Type":"application/json","Cache-Control":"no-store"});
    res.end(JSON.stringify({status:"ok",source:"collector-durable-queue",symbol,interval,count:values.length,values}));return;
  }
  if(url.pathname==="/api/market/live-candles") {
    const secret=process.env.OHLC_LIVE_READ_TOKEN;
    if(secret && req.headers["x-ohlc-live-token"]!==secret){res.writeHead(401);res.end();return;}
    const symbol=normalizeMarketSymbol(url.searchParams.get("symbol")||"");
    const interval=url.searchParams.get("interval")||"1min";
    const frame=frames.find(f=>f[0]===interval);
    if(!PROVIDER_SET.has(symbol)||!frame){res.writeHead(400,{"Content-Type":"application/json"});res.end(JSON.stringify({status:"error",message:"Invalid symbol or interval"}));return;}
    const now=Date.now();
    const currentBucket=Math.floor(now/frame[1])*frame[1];
    // Independent live state: no retry queue scan and no SQL dependency.
    const live = liveCandleEngine.current(symbol, interval as import("../lib/market/live-candle-engine").LiveInterval, now);
    res.writeHead(200,{"Content-Type":"application/json","Cache-Control":"no-store"});
    res.end(JSON.stringify({status:"ok",source:"collector-memory",symbol,interval,
      connected:liveRatesConnected,generatedAt:new Date(now).toISOString(),
      lastTickAgeMs:live?now-live.lastAt:null,
      candle:live?{datetime:new Date(live.bucket).toISOString().replace("T"," ").slice(0,19),
        open:String(live.open),high:String(live.high),low:String(live.low),
        close:String(live.close),volume:String(live.ticks),firstAt:live.firstAt,lastAt:live.lastAt}:null}));return;
  }
  if(url.pathname==="/health/quick") {
    res.writeHead(200,{"Content-Type":"application/json","Cache-Control":"no-store"});
    res.end(JSON.stringify({ok:true,buildTag:"fx-v5.8.5-integrity-presence-candidate-20261203",...v582HealthDiagnostics(false),v582SqlVerification:v582Audit.snapshot(),v584Recovery:v584RecoveryHealth(),freshStart:FRESH_START,freshStartAt:FRESH_START?FRESH_START_AT:null,connected:liveRatesConnected,historyPaused:HISTORY_PAUSED,dbProbeOnce:DB_PROBE_ONCE,dbProbeAttempted,dbProbeSucceeded,dbWriting,
      pendingRows:pending.size,retryChunks:retryChunks.length,recoveryMaxBatches:RECOVERY_MAX_BATCHES,recoveryNewRows:RECOVERY_NEW_ROWS,recoveryCheckpointGroups,recoveryCheckpointSaved,acceleratedDrainSchedules,lastBacklogDrainAt,flushDueAt,dbDrainMs:DB_DRAIN_MS,
      v5LastFrozenRows,v5LastCommittedRows,v5TotalFrozenRows,v5TotalCommittedRows,v5BacklogLimitedFlushes,adaptiveChunkRows,lastDbBatchRows,lastDbCheckpointMs,dbRetryRows:retryChunks.reduce((n,c)=>n+c.length,0),dbBacklogRows:pending.size+retryChunks.reduce((n,c)=>n+c.length,0),liveCandles:liveCandleEngine.size,
      successfulDbWrites,failedDbWrites,lastDbSqlMs,lastDbSuccessAt,sqlLatency:dbSqlLatencyDiagnostics(),v53Latency:v53LatencyDiagnostics(),v54Diagnostics:v54Diagnostics(),v55Diagnostics:v55Diagnostics(),v56Diagnostics:v56Diagnostics(),dbPoolConfig,prismaErrorCounts,lastPrismaError,btcFeed:{lastPriceArrivalAt:lastBtcPriceArrivalAt,silenceMs:lastBtcPriceArrivalAt===null?null:Date.now()-lastBtcPriceArrivalAt,reconnectCount:btcSilenceReconnects,gapEvents:btcGapEvents,missingM1Slots:btcMissingM1Slots,missingM5Slots:btcMissingM5Slots},
      walBytes,walSequence,walRecoveredTicks,lastWalSyncMs,
      checkpointAt:queueCheckpointAt,checkpointBytes:queueCheckpointBytes}));return;
  }
  if(url.pathname==="/health"){res.writeHead(200,{"Content-Type":"application/json","Cache-Control":"no-store"});res.end(JSON.stringify({ok:true,mode:"MASTER_150",...v582HealthDiagnostics(true),v582SqlVerification:v582Audit.snapshot(),v584Recovery:v584RecoveryHealth(),freshStart:FRESH_START,freshStartAt:FRESH_START?FRESH_START_AT:null,connected:liveRatesConnected,historyPaused:HISTORY_PAUSED,configured:PROVIDER_INSTRUMENTS.length,providerSubscriptions:providerSubscriptions(),forexSlashSubscriptions,diagnostics:{rawEventCounts:Object.fromEntries(rawEventCounts),rawSymbolCounts:Object.fromEntries(rawSymbolCounts),rawMessageShapes:Object.fromEntries(rawMessageShapes),lastRateAt,lastConnectAt,lastDisconnectAt},clients:totalClients(),receivedSymbols:Object.keys(latestTicks).length,latestTicks,dbWriting,dbPending:[...new Set([...pending.values()].map(b=>b.symbol))],dbPendingRows:pending.size,dbRetryRows:retryChunks.reduce((n,c)=>n+c.length,0),durableQueue:{directory:QUEUE_DIR,checkpointAt:queueCheckpointAt,checkpointBytes:queueCheckpointBytes,lastCheckpointMs:lastQueueCheckpointMs,maxCheckpointMs:maxQueueCheckpointMs,slowCheckpoints:slowQueueCheckpoints,recoveredRows:queueRecoveredRows,walBytes,walSequence,walRecoveredTicks,lastWalSyncMs,fatalError:queueFatalError},dbMetrics:{version:"5.6-async-wal",v5BacklogFreezeCap:V5_BACKLOG_FREEZE_CAP,v5FreezeShare:V5_FREEZE_SHARE,v5PreviousCommittedRows,v5LastFrozenRows,v5LastCommittedRows,v5TotalFrozenRows,v5TotalCommittedRows,v5BacklogLimitedFlushes,v4HistoryPriority:V4_HISTORY_PRIORITY,v4DualWriter:V4_DUAL_WRITER,historyPaused:HISTORY_PAUSED,dbProbeOnce:DB_PROBE_ONCE,dbProbeAttempted,dbProbeSucceeded,v4LiveInFlight,v4HistoryInFlight,v4LiveCommitted,v4HistoryCommitted,v4ConflictDeferrals,v4WriterErrors,dbDrainMs:DB_DRAIN_MS,dbDrainBacklogRows:DB_DRAIN_BACKLOG_ROWS,drainSchedules,acceleratedDrainSchedules,lastBacklogDrainAt,flushDueAt,recoveryCheckpointGroups,recoveryCheckpointSaved,v4RecentWindowMs:V4_RECENT_WINDOW_MS,v4HistoryQuota:V4_HISTORY_QUOTA,priorityLiveWrites,historyWrites,dbSqlStartedAt,dbSqlAgeMs:dbSqlStartedAt===null?null:Date.now()-dbSqlStartedAt,dbSqlRowsInFlight,dbFlushStartedAt,dbFlushAgeMs:dbFlushStartedAt===null?null:Date.now()-dbFlushStartedAt,flushMs:DB_FLUSH_MS,chunkRows:DB_CHUNK_ROWS,adaptiveChunkRows,slowDbBatches,adaptiveReductions,adaptiveIncreases,successfulDbWrites,failedDbWrites,consecutiveDbFailures,lastDbWriteMs,lastDbSqlMs,lastDbCheckpointMs,maxDbSqlMs,lastDbBatchRows,lastDbBatchAt,lastDbSuccessAt,lastDbFailureAt,sqlLatency:dbSqlLatencyDiagnostics(),v53Latency:v53LatencyDiagnostics(),v54Diagnostics:v54Diagnostics(),v55Diagnostics:v55Diagnostics(),v56Diagnostics:v56Diagnostics(),dbPoolConfig,prismaErrorCounts,lastPrismaError,shutdownFlushFailed},ingestionDiagnostics:ingestionDiagnostics(),ohlcMetrics:{staleTicksRejected,staleTicksBySymbol:Object.fromEntries(staleTicksBySymbol),acceptedTicksBySymbol:Object.fromEntries(acceptedTicksBySymbol),invalidTimestampsRejected,futureTimestampsRejected,invalidPricesRejected,activeCandles:[...pending.values()].filter(b=>b.bucket+Number(frames.find(f=>f[0]===b.interval)?.[1]??0)>Date.now()).length,closedPendingCandles:[...pending.values()].filter(b=>b.bucket+Number(frames.find(f=>f[0]===b.interval)?.[1]??0)<=Date.now()).length},btcFeed:{lastPriceArrivalAt:lastBtcPriceArrivalAt,silenceMs:lastBtcPriceArrivalAt===null?null:Date.now()-lastBtcPriceArrivalAt,reconnectEnabled:BTC_SILENCE_RECONNECT,reconnectThresholdMs:BTC_SILENCE_RECONNECT_MS,reconnectCount:btcSilenceReconnects,lastReconnectAt:lastBtcSilenceReconnectAt,gapEvents:btcGapEvents,missingM1Slots:btcMissingM1Slots,missingM5Slots:btcMissingM5Slots,lastGap:lastBtcGap,backfillStatus:"requires real historical provider data"},feedSilence:{thresholdMs:FEED_SILENCE_ALERT_MS,alertCount:feedSilenceAlerts,lastAlertAt:lastFeedSilenceAlertAt,silenceMs:lastProviderPriceArrivalAt===null?null:Date.now()-lastProviderPriceArrivalAt,reconnectEnabled:FEED_SILENCE_RECONNECT,reconnectCount:feedSilenceReconnects,lastReconnectAt:lastFeedSilenceReconnectAt},providerInfo:providerInfo||null,providerError:providerError||null,failedDbWrites,receivedCount:Object.fromEntries(receivedCount),unrecognizedSymbols:Object.fromEntries(unrecognizedSymbols),missingConfiguredSymbols:PROVIDER_INSTRUMENTS.filter(s=>!latestTicks[s])}));return;}
  const m=url.pathname.match(/^\/api\/(?:market\/)?([a-z0-9]+)\/stream$/i);
  if(m){ const symbol=normalizeMarketSymbol(m[1]); if(!PROVIDER_SET.has(symbol)){res.writeHead(404,{"Content-Type":"application/json"});res.end(JSON.stringify({ok:false,error:"Unknown symbol"}));return;} res.writeHead(200,{"Content-Type":"text/event-stream; charset=utf-8","Cache-Control":"no-cache, no-transform",Connection:"keep-alive","X-Accel-Buffering":"no","Access-Control-Allow-Origin":origin,Vary:"Origin"});res.write("retry: 3000\n\n");res.write(`event: status\ndata: ${JSON.stringify({provider:"live-rates",connected:liveRatesConnected,symbol,mode:"MASTER_150"})}\n\n`);if(latestTicks[symbol])res.write(`event: tick\ndata: ${JSON.stringify(latestTicks[symbol])}\n\n`);const set=clientSet(symbol);set.add(res);const keep=setInterval(()=>{try{res.write(`: keepalive ${Date.now()}\n\n`);}catch{}},15000);req.on("close",()=>{clearInterval(keep);set.delete(res);});return; }
  res.writeHead(200,{"Content-Type":"application/json"});res.end(JSON.stringify({ok:true,service:"FX Trade Master Market Collector",mode:"MASTER_150",configured:PROVIDER_INSTRUMENTS.length,health:"/health",streamPattern:"/api/market/{symbol}/stream"}));
});
// Fail startup if the persistent volume is absent, read-only, or contains invalid data.
try { recoverQueue(); } catch (e) { fatalQueueError(e); }
server.listen(PORT,"0.0.0.0",()=>{
  v582Audit.start();
  console.log(`[MASTER] build=fx-v5.8.5-integrity-presence-candidate-20261203; HTTP/SSE :${PORT}; OHLC flush=${DB_FLUSH_MS}ms; chunk max=${DB_CHUNK_ROWS}`);
  if (HISTORY_PAUSED) console.warn("[MASTER] HISTORY_PAUSED=true: SQL writes disabled; WAL and LIVE remain active");
  else if (DB_PROBE_ONCE) console.warn("[MASTER PROBE] one durable chunk (max 64 rows) then SQL stops until restart");
  if (!HISTORY_PAUSED && !DB_PROBE_ONCE) console.warn(`[MASTER RECOVERY] bounded SQL drain enabled; maxBatches=${RECOVERY_MAX_BATCHES}; newRows=${RECOVERY_NEW_ROWS}; dualWriter=${V4_DUAL_WRITER}`);
  if (FRESH_START) console.warn(`[MASTER FRESH START] new queue=${QUEUE_DIR}; start=${new Date(FRESH_START_AT).toISOString()}; old queue preserved`);
  if (pending.size || retryChunks.length) scheduleFlush(1000);
  socket.connect();
});
async function shutdown(signal:string){
  console.log(`[MASTER] ${signal}: stopping new ticks and flushing pending candles`);
  if (shuttingDown) return;
  shuttingDown=true;
  v582Audit.stop();
  clearInterval(dbStallWatchdog);
  if (providerReconnectTimer) { clearTimeout(providerReconnectTimer); providerReconnectTimer=null; }
  clearInterval(providerReconnectWatchdog);
  clearInterval(feedSilenceWatchdog);
  socket.removeAllListeners("rates");
  socket.disconnect();
  if(flushTimer){clearTimeout(flushTimer);flushTimer=null;flushDueAt=null;}
  // Drain received but not yet accepted ticks before final SQL flush.
  await v56Tail;
  // An in-flight flush must finish before a final snapshot is taken.
  const waitUntil=Date.now()+20_000;
  while(dbWriting && Date.now()<waitUntil) await new Promise(r=>setTimeout(r,100));
  if(dbWriting){shutdownFlushFailed=true;console.error("[MASTER] shutdown: DB write still in progress");}
  else {
    // Flush pending batches once; any failures remain durable on the mounted volume.
    if (!HISTORY_PAUSED && !DB_PROBE_ONCE)
      await flushDb();
    else
      console.log("[MASTER] shutdown: SQL disabled by pause/probe guard; preserving durable queue");
    if(!HISTORY_PAUSED && !DB_PROBE_ONCE && (pending.size || retryChunks.length)){shutdownFlushFailed=true;console.error(`[MASTER] shutdown: ${pending.size} pending candles, ${retryChunks.length} retry chunks`);}
  }
  for(const set of clientsBySymbol.values())for(const c of set)try{c.end();}catch{}
  await new Promise<void>(r=>server.close(()=>r()));
  await prisma.$disconnect();
  process.exit(shutdownFlushFailed?1:0);
}
process.on("SIGINT",()=>void shutdown("SIGINT"));process.on("SIGTERM",()=>void shutdown("SIGTERM"));
