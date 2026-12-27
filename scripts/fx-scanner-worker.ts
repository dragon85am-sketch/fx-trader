import dotenv from "dotenv";
import crypto from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { FX_SCANNER_SYMBOLS, fxScannerStorageSymbol } from "../lib/fx-scanner/symbols";
import { advanceTrade, buildLevels, type Candle, type Levels, type Side } from "../lib/fx-scanner/engine";
import { evaluateAuto4, liquidityMetric, computeLiquidityScores, withSentinel, type Timeframe } from "../lib/fx-scanner/auto4-core";
import { acceptEntry, replayTrade, type Replay } from "../lib/fx-scanner/auto4-execution";
dotenv.config({path:".env.local"}); dotenv.config({path:".env"});
const prisma=new PrismaClient();
const INTERVALS:{tf:string;db:string;seconds:number}[]=[
  {tf:"M1",db:"1min",seconds:60},
  {tf:"M5",db:"5min",seconds:300},
  {tf:"M15",db:"15min",seconds:900},
  {tf:"M30",db:"30min",seconds:1800},
  {tf:"H1",db:"1h",seconds:3600},
  {tf:"H4",db:"4h",seconds:14400},
  {tf:"D1",db:"1day",seconds:86400},
];
const STALE_MULTIPLIER=Math.max(2,Number(process.env.FX_SCANNER_STALE_MULTIPLIER||3));
const staleLog=new Map<string,number>();
function isFresh(cs:Candle[],tfSeconds:number){
  const latest=cs[cs.length-1];
  if(!latest)return false;
  const ageSec=Math.max(0,Math.floor(Date.now()/1000)-latest.time);
  return ageSec<=tfSeconds*(STALE_MULTIPLIER+1);
}
function logStaleOnce(key:string,message:string){
  const now=Date.now(),prev=staleLog.get(key)||0;
  if(now-prev>=300_000){console.warn(message);staleLog.set(key,now);}
}
const EVERY=Math.max(10_000,Number(process.env.FX_SCANNER_INTERVAL_MS||30_000));
const APP=(process.env.FXTRADE_APP_URL||process.env.NEXT_PUBLIC_APP_URL||"").replace(/\/$/,"");
const KEY=process.env.FX_SCANNER_WORKER_KEY||"";
async function clearReadySetup(storageSymbol:string,tf:string){
  await prisma.fxScannerReadySetup.deleteMany({where:{storageSymbol,tf}});
}
type DbC={bucket:Date;open:number|string;high:number|string;low:number|string;close:number|string;ticks:number};

const WEEKLY_TZ = "Europe/Amsterdam";
const WEEKLY_LOG_TYPE = "FX_WEEKLY_TELEGRAM";

type WeeklyTrade = {
  instrument: string;
  status: string;
  entry: number;
  sl: number;
  tp1: number;
  tp2: number;
  tp3: number;
  tp1Hit: boolean;
  tp2Hit: boolean;
  tp3Hit: boolean;
  closedAt: Date | null;
  exitPrice?: number | null;
  resultR?: number | null;
};

function zonedParts(date: Date, timeZone = WEEKLY_TZ) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
    hourCycle: "h23", weekday: "short",
  }).formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return {
    year: Number(get("year")), month: Number(get("month")), day: Number(get("day")),
    hour: Number(get("hour")), minute: Number(get("minute")), second: Number(get("second")),
    weekday: get("weekday"),
  };
}

function zonedLocalToUtc(year: number, month: number, day: number, hour: number, minute = 0, second = 0, timeZone = WEEKLY_TZ) {
  const target = Date.UTC(year, month - 1, day, hour, minute, second);
  let guess = target;
  for (let i = 0; i < 3; i++) {
    const p = zonedParts(new Date(guess), timeZone);
    const represented = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
    guess += target - represented;
  }
  return new Date(guess);
}

function mondayStartForFriday(now: Date) {
  const p = zonedParts(now);
  const localMidnight = new Date(Date.UTC(p.year, p.month - 1, p.day));
  localMidnight.setUTCDate(localMidnight.getUTCDate() - 4);
  return zonedLocalToUtc(
    localMidnight.getUTCFullYear(),
    localMidnight.getUTCMonth() + 1,
    localMidnight.getUTCDate(),
    0, 0, 0,
  );
}

function weeklyTradeUnits(t: WeeklyTrade): { value: number; unit: "pips" | "pts" } | null {
  const entry = Number(t.entry);
  if (!Number.isFinite(entry)) return null;
  let distance: number | null = null;
  if (t.status === "SL") distance = Number.isFinite(Number(t.sl)) ? -Math.abs(Number(t.sl) - entry) : null;
  else if (t.status === "TP2") distance = Number.isFinite(Number(t.tp2)) ? Math.abs(Number(t.tp2) - entry) : null;
  else if (t.status === "TP3") distance = Number.isFinite(Number(t.tp3)) ? Math.abs(Number(t.tp3) - entry) : null;
  else if (t.status === "TP1_BE") distance = 0;
  if (t.exitPrice != null && Number.isFinite(t.exitPrice)) {
    // Existing resultR is authoritative for direction; see weekly SELECT below.
    if (t.resultR != null && Number.isFinite(t.resultR)) distance = Math.sign(t.resultR) * Math.abs(t.exitPrice - entry);
  }
  if (distance == null) return null;
  const symbol = t.instrument.toUpperCase();
  if (symbol === "XAUUSD" || symbol === "XAGUSD") return { value: distance / 0.01, unit: "pips" };
  if (!isCryptoInstrument(symbol) && /^[A-Z]{6}$/.test(symbol)) return { value: distance / (symbol.endsWith("JPY") ? 0.01 : 0.0001), unit: "pips" };
  return { value: distance, unit: "pts" };
}

function buildWeeklyStats(trades: WeeklyTrade[]) {
  const rows = new Map<string, { instrument: string; wins: number; losses: number; value: number; unit: "pips" | "pts" }>();
  let wins = 0, losses = 0, totalPips = 0, totalPoints = 0;
  for (const t of trades) {
    const outcome = t.resultR != null && Number.isFinite(t.resultR)
      ? Math.sign(t.resultR) : t.status === "TP2" || t.status === "TP3" ? 1 : t.status === "SL" ? -1 : 0;
    const win = outcome > 0;
    if (win) wins++; else if (outcome < 0) losses++;
    const r = weeklyTradeUnits(t);
    const key = t.instrument.toUpperCase();
    const unit = r?.unit ?? (key.endsWith("USDT") ? "pts" : "pips");
    const row = rows.get(key) ?? { instrument: key, wins: 0, losses: 0, value: 0, unit };
    if (win) row.wins++; else if (outcome < 0) row.losses++;
    if (r) {
      row.value += r.value;
      if (r.unit === "pips") totalPips += r.value; else totalPoints += r.value;
    }
    rows.set(key, row);
  }
  const total = trades.length;
  return { total, wins, losses, winRate: total ? (wins / total) * 100 : 0, totalPips, totalPoints, rows: [...rows.values()].sort((a,b)=>a.instrument.localeCompare(b.instrument)) };
}

async function maybeSendWeeklyReport() {
  const now = new Date();
  const p = zonedParts(now);
  if (p.weekday !== "Fri" || p.hour < 23) return;

  const start = mondayStartForFriday(now);
  const weekKey = `${zonedParts(start).year}-${String(zonedParts(start).month).padStart(2,"0")}-${String(zonedParts(start).day).padStart(2,"0")}`;
  const marker = `weekly:${weekKey}`;
  const alreadySent = await prisma.activityLog.findFirst({ where: { type: WEEKLY_LOG_TYPE, message: marker } });
  if (alreadySent) return;

  const trades = await prisma.fxScannerTrade.findMany({
    where: { status: { in: ["TP2", "TP3", "TP1_BE", "SL"] }, closedAt: { gte: start, lte: now } },
    orderBy: { closedAt: "asc" },
    select: { instrument:true,status:true,entry:true,sl:true,tp1:true,tp2:true,tp3:true,tp1Hit:true,tp2Hit:true,tp3Hit:true,closedAt:true,exitPrice:true,resultR:true },
  });
  const stats = buildWeeklyStats(trades as WeeklyTrade[]);
  const ok = await telegram({
    type: "WEEKLY",
    timeISO: now.toISOString(),
    weekly: { periodStartISO: start.toISOString(), periodEndISO: now.toISOString(), ...stats },
  });
  if (ok) {
    await prisma.activityLog.create({ data: { type: WEEKLY_LOG_TYPE, message: marker } });
    console.log(`[FX-WORKER] WEEKLY ${weekKey} sent: ${stats.total} closed trades, WR=${stats.winRate.toFixed(1)}%`);
  }
}
function rowCandle(r:DbC):Candle {return {time:Math.floor(new Date(r.bucket).getTime()/1000),open:Number(r.open),high:Number(r.high),low:Number(r.low),close:Number(r.close),volume:r.ticks};}
async function candles(symbol:string,interval:string,seconds:number,nowMs=Date.now()){
  const cutoff=new Date(Math.floor(nowMs/1000/seconds)*seconds*1000);
  const rows=await prisma.$queryRaw<DbC[]>`SELECT "bucket","open","high","low","close","ticks" FROM "MarketCandle" WHERE "symbol"=${symbol} AND "interval"=${interval} AND "bucket" < ${cutoff} ORDER BY "bucket" DESC LIMIT 299`;
  return rows.reverse().map(rowCandle);
}
async function readEntryMinute(symbol:string,nowMs:number) {
  const bucket=new Date(Math.floor(nowMs/60_000)*60_000);
  const rows=await prisma.$queryRaw<(DbC & {lastAt:Date|null})[]>`SELECT "bucket","open","high","low","close","ticks","lastAt" FROM "MarketCandle" WHERE "symbol"=${symbol} AND "interval"='1min' AND "bucket"=${bucket} LIMIT 1`;
  const r=rows[0];
  if(!r||!r.lastAt||!(r.ticks>0))return null;
  const candle=rowCandle(r);
  return {candle,quote:{price:candle.close,lastAtMs:new Date(r.lastAt).getTime(),bucket:candle.time}};
}
const v2Id=(storage:string,tf:string,side:Side,signalTime:Date)=>crypto.createHash("sha1").update(`${storage}|${tf}|${side}|${signalTime.toISOString()}|AUTO4_EXECUTION_V2`).digest("hex");
async function replayNewTrade(storage:string,display:string,levels:Levels,openedAt:Date):Promise<Replay>{
  const from=new Date(Math.floor(openedAt.getTime()/60_000)*60_000);
  const nowMs=Date.now();
  const to=new Date(Math.floor(nowMs/60_000)*60_000);
  const rows=await prisma.$queryRaw<DbC[]>`SELECT "bucket","open","high","low","close","ticks" FROM "MarketCandle" WHERE "symbol"=${storage} AND "interval"='1min' AND "bucket">=${from} AND "bucket"<${to} ORDER BY "bucket" ASC LIMIT 50001`;
  if(rows.length>50000)return {status:null,tp1Hit:false,tp2Hit:false,tp3Hit:false,blocked:"REPLAY_LIMIT_MANUAL_REVIEW"};
  return replayTrade(levels,openedAt.getTime(),rows.map(rowCandle),nowMs,(start,end)=>{
    if(isCryptoInstrument(display))return false;
    for(let t=start;t<end;t+=60)if(!isFxWeeklyClosed(new Date(t*1000)))return false;
    return true;
  });
}
async function telegram(payload:any){
  const tag=`${payload?.type||"UNKNOWN"} ${payload?.instrument||""} ${payload?.tf||""}`.trim();
  if(!APP||!KEY){console.error(`[FX-WORKER] TELEGRAM ${tag} ERROR: FXTRADE_APP_URL/FX_SCANNER_WORKER_KEY missing`);return false;}
  try{
    const r=await fetch(`${APP}/api/telegram/notify`,{method:"POST",headers:{"content-type":"application/json","x-fx-scanner-worker-key":KEY},body:JSON.stringify(payload)});
    const body=await r.text();
    if(r.status===409){console.warn(`[FX-WORKER] TELEGRAM ${tag} held for manual reconciliation: ${body.slice(0,240)}`);return false;}
     if(!r.ok){console.error(`[FX-WORKER] TELEGRAM ${tag} ERROR HTTP ${r.status}: ${body}`);return false;}
    console.log(`[FX-WORKER] TELEGRAM ${tag} OK${body?`: ${body.slice(0,240)}`:""}`);
    return true;
  }catch(e:any){console.error(`[FX-WORKER] TELEGRAM ${tag} ERROR:`,e?.message||e);return false;}
}
// Weekly session policy: crypto continues 24/7; other instruments pause during the FX weekend.
// Other markets are paused; existing positions and READY records are not deleted.
const CRYPTO_BASES = new Set(["BTC", "ETH", "SOL", "XRP", "LTC", "BCH", "ADA", "DOGE", "DOT", "AVAX", "LINK"]);
function isCryptoInstrument(symbol: string): boolean {
  const normalized = symbol.toUpperCase().replace(/[^A-Z0-9]/g, "");
  return [...CRYPTO_BASES].some(base => normalized.startsWith(base) && normalized.length > base.length);
}
// Standard FX weekly session: Sunday 17:00 through Friday 17:00 New York time.
// America/New_York handles US DST automatically (Polish clock can shift during DST mismatch weeks).
// Fresh OHLC is still required before any signal; this is only a session gate.
function isFxWeeklyClosed(date = new Date()): boolean {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York", weekday: "short", hour: "2-digit", hourCycle: "h23",
  }).formatToParts(date);
  const weekday = parts.find(p => p.type === "weekday")?.value;
  const hour = Number(parts.find(p => p.type === "hour")?.value ?? "0");
  return weekday === "Sat" || (weekday === "Fri" && hour >= 17) || (weekday === "Sun" && hour < 17);
}
// Faza 3.2: modelowe rozliczenie poziomow skanera (nie broker fill).
function tradeCloseMetrics(
  status: string,
  levels: Levels
): { exitPrice: number; resultR: number; closeReason: string } {
  const risk = Math.abs(levels.entry - levels.sl);
  const exitPrice =
    status === "TP2" ? levels.tps[1] :
    status === "TP3" ? levels.tps[2] :
    status === "TP1_BE" ? levels.entry :
    levels.sl;
  const direction = levels.side === "BUY" ? 1 : -1;
  const resultR = risk > 0 ? direction * (exitPrice - levels.entry) / risk : 0;
  return { exitPrice, resultR, closeReason: status };
}

async function scanOne(display:string,tf:Timeframe,db:string,tfSeconds:number,cs:Candle[],liquidity:number,snapshotAt:number){
  if(isFxWeeklyClosed()&&!isCryptoInstrument(display)){
    logStaleOnce(`${display}|${tf}|MARKET_CLOSED`,`[FX-WORKER] MARKET CLOSED ${display} ${tf}`);return;
  }
  const storage=fxScannerStorageSymbol(display);
  const active=await prisma.fxScannerTrade.findFirst({where:{storageSymbol:storage,tf,status:"ACTIVE"},orderBy:{openedAt:"desc"}});
  if(active){
  if(!active.telegramSignal){
    const sent=await telegram({type:"SIGNAL",deliveryKey:`SIGNAL:${active.id}`,instrument:active.instrument,side:active.side,tf:active.tf,rr:active.rr,entry:active.entry,sl:active.sl,tp1:active.tp1,tp2:active.tp2,tp3:active.tp3,timeISO:active.openedAt.toISOString()});
    if(sent)await prisma.fxScannerTrade.update({where:{id:active.id},data:{telegramSignal:true}});
  }
  // Levels come exclusively from the persisted trade; never rebuild on subsequent candles.
  const levels: Levels = {
    side: active.side as Side,
    entry: active.entry,
    sl: active.sl,
    tps: [active.tp1, active.tp2, active.tp3],
    rr: active.rr,
  };
  // Existing active trades retain their pre-upgrade lifecycle; new trades
  // are replayed from their actual recorded opening time on complete M1 only.
  const isNew=active.id===v2Id(storage,tf,active.side as Side,active.signalTime);
  if(!isNew && (cs.length<45||!isFresh(cs,tfSeconds)))return;
  const modernResult=isNew?await replayNewTrade(storage,display,levels,active.openedAt):null;
  if(modernResult?.blocked){
    logStaleOnce(`${storage}|${tf}|REPLAY`,`[FX-WORKER] REPLAY WAIT ${display} ${tf} ${modernResult.blocked}`);return;
  }
  if (modernResult && ((active.tp1Hit&&!modernResult.tp1Hit)||(active.tp2Hit&&!modernResult.tp2Hit))) {
    logStaleOnce(`${storage}|${tf}|REPLAY_REVISION`,`[FX-WORKER] REPLAY REVISION ${display} ${tf} — do not regress persisted milestones`);return;
  }
  const result=modernResult??advanceTrade(cs.slice(-260),active.side as Side,levels,Math.floor(active.signalTime.getTime()/1000),active.tp1Hit,active.tp2Hit);
  if (result.status) {
    // Optimistic guard: a second worker/overlapping scan cannot close the same trade twice.
    const changed = await prisma.fxScannerTrade.updateMany({
      where: { id: active.id, status: "ACTIVE" },
      data: {
        status: result.status,
        tp1Hit: result.tp1Hit,
        tp2Hit: result.tp2Hit,
        tp3Hit: String(result.status) === "TP3",
        ...(modernResult && modernResult.exitPrice!=null && modernResult.resultR!=null
            ? {exitPrice:modernResult.exitPrice,resultR:modernResult.resultR,closeReason:modernResult.closeReason??result.status}
            : tradeCloseMetrics(result.status,levels)),
        closedAt: modernResult?.closedAtMs ? new Date(modernResult.closedAtMs) : new Date(),
      },
    });
    if (changed.count === 1) {
      const closed = await prisma.fxScannerTrade.findUnique({ where: { id: active.id } });
      if (closed && !closed.telegramClosed) {
        const ok = await telegram({
          type: "CLOSED", deliveryKey:`CLOSED:${closed.id}`, instrument: closed.instrument, side: closed.side, tf: closed.tf,
          entry: closed.entry, sl: closed.sl, tp1: closed.tp1, tp2: closed.tp2,
          tp3: closed.tp3, status: closed.status, tp1Hit: closed.tp1Hit,
          tp2Hit: closed.tp2Hit, tp3Hit: closed.tp3Hit,
          timeISO: closed.closedAt?.toISOString(),
        });
        if (ok) await prisma.fxScannerTrade.update({
          where: { id: closed.id }, data: { telegramClosed: true },
        });
      }
    }
  } else if (result.tp1Hit !== active.tp1Hit || result.tp2Hit !== active.tp2Hit) {
    if (isNew && (active.tp1Hit && !result.tp1Hit || active.tp2Hit && !result.tp2Hit)) return;
    // TP1 is an ACTIVE milestone. Keep Entry/initial SL/TPs immutable in the DB.
    await prisma.fxScannerTrade.updateMany({
      where: { id: active.id, status: "ACTIVE" },
      data: { tp1Hit: result.tp1Hit, tp2Hit: result.tp2Hit },
    });
  }
  return;
}
  // Old READY rows must never become ACTIVE using their historical price.
  await clearReadySetup(storage,tf);
  const nowMs=Date.now();
  const found=evaluateAuto4(cs,tf,liquidity,nowMs);
  if(!found.ready||!found.side||found.signalTime===undefined)return;
  // Do not mix normalization across two different closed TF buckets.
  if(Math.floor(snapshotAt/1000/tfSeconds)!==Math.floor(nowMs/1000/tfSeconds))return;
  const signalTime=new Date(found.signalTime*1000);
  const id=v2Id(storage,tf,found.side,signalTime);
  const existing=await prisma.fxScannerTrade.findFirst({where:{storageSymbol:storage,tf,side:found.side,signalTime}});
  if(existing)return;
  // Preserve the deployed engine's SL / TP distances; the shared core owns
  // confirmation only. Sentinel supplies the expected forming-bar convention.
  const plan=buildLevels(withSentinel(found.closed,tf),found.side);
  if(!plan)return;
  const snapshot=await readEntryMinute(storage,Date.now());
  if(!snapshot)return;
  const accepted=acceptEntry({plan,tf,signalTime:found.signalTime,quote:snapshot.quote,nowMs:Date.now(),sinceSignal:[snapshot.candle]});
  if(!accepted.ok){
    logStaleOnce(`${storage}|${tf}|${accepted.reason}`,`[FX-WORKER] ENTRY WAIT ${display} ${tf} ${accepted.reason}`);
    return;
  }
  let trade;
  try {
    trade=await prisma.$transaction(async tx=>{
      // Serialize new entries for this symbol/TF across new worker replicas.
      // Non-blocking lock also prevents a waiting transaction accepting an old quote.
      const lock=await tx.$queryRaw<{locked:boolean}[]>`SELECT pg_try_advisory_xact_lock(hashtext(${storage}),hashtext(${tf})) AS locked`;
      if(!lock[0]?.locked)return null;
      const duplicate=await tx.fxScannerTrade.findFirst({where:{storageSymbol:storage,tf,OR:[{status:"ACTIVE"},{side:found.side!,signalTime}]}});
      if(duplicate)return null;
      const final=acceptEntry({plan,tf,signalTime:found.signalTime!,quote:snapshot.quote,nowMs:Date.now(),sinceSignal:[snapshot.candle]});
      if(!final.ok)return null;
      const lv=final.levels;
      return tx.fxScannerTrade.create({data:{id,instrument:display,storageSymbol:storage,tf,side:found.side!,confirmation:4,signalTime,openedAt:new Date(final.openedAtMs),entry:lv.entry,sl:lv.sl,tp1:lv.tps[0],tp2:lv.tps[1],tp3:lv.tps[2],rr:lv.rr}});
    });
  }catch(e:any){if(e?.code!=="P2002")console.error(`[FX-WORKER] TRADE CREATE ERROR ${display} ${tf}`,e?.message||e);return;}
  if(!trade)return;
  const ok=await telegram({type:"SIGNAL",deliveryKey:`SIGNAL:${trade.id}`,instrument:trade.instrument,side:trade.side,tf:trade.tf,rr:trade.rr,entry:trade.entry,sl:trade.sl,tp1:trade.tp1,tp2:trade.tp2,tp3:trade.tp3,timeISO:trade.openedAt.toISOString()});
  if(ok)await prisma.fxScannerTrade.update({where:{id:trade.id},data:{telegramSignal:true}});
  console.log(`[FX-WORKER] ACTIVE V2 ${display} ${tf} ${found.side} ENTRY=${trade.entry} quoteAge=${trade.openedAt.getTime()-snapshot.quote.lastAtMs}ms 4/4 liquidity=${liquidity}`);
}
// Limit catch-up notifications after a restart; never mark an unsent notification as sent.
// This does not provide exactly-once delivery across crashes or multiple worker replicas.
const CLOSED_RETRY_BATCH_SIZE = 2;
async function retryClosedTelegram(){
  const rows=await prisma.fxScannerTrade.findMany({
    where:{status:{in:["TP2","TP3","SL","TP1_BE"]},telegramClosed:false},
    orderBy:{closedAt:"asc"},
    take:CLOSED_RETRY_BATCH_SIZE,
  });
  for(const t of rows){
    console.log(`[FX-WORKER] CLOSED RETRY attempt tradeId=${t.id} ${t.instrument} ${t.tf} status=${t.status}`);
    const ok=await telegram({type:"CLOSED",deliveryKey:`CLOSED:${t.id}`,instrument:t.instrument,side:t.side,tf:t.tf,entry:t.entry,sl:t.sl,tp1:t.tp1,tp2:t.tp2,tp3:t.tp3,status:t.status,tp1Hit:t.tp1Hit,tp2Hit:t.tp2Hit,tp3Hit:t.tp3Hit,timeISO:t.closedAt?.toISOString()});
    if(ok){
      await prisma.fxScannerTrade.update({where:{id:t.id},data:{telegramClosed:true}});
      console.log(`[FX-WORKER] CLOSED RETRY marked sent tradeId=${t.id}`);
    }else{
      console.warn(`[FX-WORKER] CLOSED RETRY failed tradeId=${t.id}; will retry later`);
      break;
    }
  }
}

async function cycle(){
  try{await retryClosedTelegram();}catch(e:any){console.error("[FX-WORKER] CLOSED TELEGRAM RETRY ERROR",e?.message||e);}
  try{await maybeSendWeeklyReport();}catch(e:any){console.error("[FX-WORKER] WEEKLY ERROR",e?.message||e);}
  const symbols=FX_SCANNER_SYMBOLS.filter(s=>!isFxWeeklyClosed()||isCryptoInstrument(s));
  for(const x of INTERVALS){
    const tf=x.tf as Timeframe;
    const at=Date.now();
    const snapshots:{display:string;cs:Candle[];metric:ReturnType<typeof liquidityMetric>}[]=[];
    for(let i=0;i<symbols.length;i+=6) {
      const loaded=await Promise.all(symbols.slice(i,i+6).map(async display=>{
        try{
          const cs=await candles(fxScannerStorageSymbol(display),x.db,x.seconds,at);
          return {display,cs,metric:liquidityMetric(cs,tf,at)};
        }catch(e:any){console.error("[FX-WORKER] SNAPSHOT ERROR",display,tf,e?.message||e);return {display,cs:[] as Candle[],metric:null};}
      }));
      snapshots.push(...loaded);
    }
    const eligible=snapshots.filter(s=>s.metric!==null);
    const scores=computeLiquidityScores(eligible.map(s=>s.metric!));
    const scoreMap=new Map(eligible.map((s,i)=>[s.display,scores[i]]));
    for(let i=0;i<snapshots.length;i+=4){
      await Promise.all(snapshots.slice(i,i+4).map(async s=>{
        try{await scanOne(s.display,tf,x.db,x.seconds,s.cs,scoreMap.get(s.display)??0,at);}
        catch(e:any){console.error("[FX-WORKER]",s.display,tf,e?.message||e);}
      }));
    }
  }
}
// FAZA 3.5: graceful shutdown. Do not disconnect Prisma while a scan is in flight.
// Railway must allow enough termination grace time for the current cycle to finish.
let running = false;
let stopping = false;
let inFlight: Promise<void> | null = null;
let stopPromise: Promise<void> | null = null;

function run(): Promise<void> {
  if (stopping || running) return inFlight ?? Promise.resolve();
  running = true;
  const task = (async () => {
    try {
      await cycle();
    } catch (error) {
      console.error("[FX-WORKER] CYCLE ERROR", error);
    } finally {
      running = false;
    }
  })();
  inFlight = task;
  void task.finally(() => {
    if (inFlight === task) inFlight = null;
  });
  return task;
}

console.log(`[FX-WORKER] 24/7 start: ${FX_SCANNER_SYMBOLS.length} configured symbols, ${INTERVALS.length} TF, every ${EVERY}ms`);
void run();
const timer = setInterval(() => { void run(); }, EVERY);

function stop(signal: string): Promise<void> {
  if (stopPromise) return stopPromise;
  stopping = true;
  clearInterval(timer);
  stopPromise = (async () => {
    console.log(`[FX-WORKER] ${signal}: stopping; waiting for active cycle`);
    try {
      if (inFlight) await inFlight;
      await prisma.$disconnect();
      console.log("[FX-WORKER] shutdown complete");
      process.exitCode = 0;
    } catch (error) {
      console.error("[FX-WORKER] shutdown failed", error);
      process.exitCode = 1;
    }
  })();
  return stopPromise;
}
process.once("SIGINT", () => { void stop("SIGINT"); });
process.once("SIGTERM", () => { void stop("SIGTERM"); });

