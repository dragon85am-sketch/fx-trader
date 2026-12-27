import { FRAME_SECONDS, type Candle, type Side, type Timeframe } from "./auto4-core";
export type Levels = {side:Side;entry:number;sl:number;tps:[number,number,number];rr:number};
export type Quote = {price:number;lastAtMs:number;bucket:number};
export const MAX_QUOTE_AGE_MS=15_000;
export const MAX_ENTRY_DELAY_MS=60_000;
export const MAX_ENTRY_DEVIATION_R=0.25;
export function validLevels(l:Levels): boolean {
  const d=l.side==="BUY"?1:l.side==="SELL"?-1:0;
  return !!d && [l.entry,l.sl,...l.tps].every(x=>Number.isFinite(x)&&x>0) &&
    d*(l.entry-l.sl)>0 && d*(l.tps[0]-l.entry)>0 && d*(l.tps[1]-l.tps[0])>0 && d*(l.tps[2]-l.tps[1])>0;
}
export function freshQuote(q:Quote, nowMs:number): boolean {
  return Number.isFinite(q.price)&&q.price>0&&Number.isFinite(q.lastAtMs)&&
    q.lastAtMs<=nowMs&&nowMs-q.lastAtMs<=MAX_QUOTE_AGE_MS&&
    q.bucket===Math.floor(nowMs/60_000)*60&&
    q.lastAtMs>=q.bucket*1000&&q.lastAtMs<(q.bucket+60)*1000;
}
export function acceptEntry(args:{plan:Levels;tf:Timeframe;signalTime:number;quote:Quote;nowMs:number;sinceSignal:Candle[]}) {
  const {plan,tf,signalTime,quote,nowMs,sinceSignal}=args;
  const deny=(reason:string)=>({ok:false as const,reason});
  if (!validLevels(plan)) return deny("INVALID_PLAN");
  const closedAtMs=(signalTime+FRAME_SECONDS[tf])*1000;
  const age=nowMs-closedAtMs;
  if (!Number.isFinite(age)||signalTime%FRAME_SECONDS[tf]!==0||age<0||age>=Math.min(MAX_ENTRY_DELAY_MS,FRAME_SECONDS[tf]*1000)) return deny("LATE_SIGNAL");
  if (!freshQuote(quote,nowMs)||quote.lastAtMs<closedAtMs) return deny("STALE_QUOTE");
  const d=plan.side==="BUY"?1:-1;
  const initialRisk=d*(plan.entry-plan.sl);
  const p=quote.price;
  if (d*(p-plan.sl)<=0||d*(p-plan.tps[0])>=0) return deny("PASSED_STOP_OR_TARGET");
  if (Math.abs(p-plan.entry)>initialRisk*MAX_ENTRY_DEVIATION_R) return deny("ENTRY_DRIFT");
  // No entry after the planned SL or TP1 has already traded since the setup closed.
  // Because delay is under 60 s and TF boundaries align, this is the current M1.
  if (sinceSignal.length!==1||sinceSignal[0].time!==closedAtMs/1000||sinceSignal[0].time!==quote.bucket) return deny("MISSING_ENTRY_MINUTE");
  const m=sinceSignal[0];
  if (![m.open,m.high,m.low,m.close].every(v=>Number.isFinite(v)&&v>0)||
      m.high<Math.max(m.open,m.close,p)||m.low>Math.min(m.open,m.close,p)) return deny("INVALID_ENTRY_MINUTE");
  if (d*(d===1?m.low-plan.sl:m.high-plan.sl)<=0 || d*(d===1?m.high-plan.tps[0]:m.low-plan.tps[0])>=0) return deny("LEVEL_ALREADY_TOUCHED");
  // Keep the worker's stop and original target multiples; re-anchor only once.
  const risk=d*(p-plan.sl);
  const ratios=plan.tps.map(t=>d*(t-plan.entry)/initialRisk);
  const levels:Levels={side:plan.side,entry:p,sl:plan.sl,tps:ratios.map(r=>p+d*risk*r) as Levels["tps"],rr:ratios[1]};
  if (!validLevels(levels)) return deny("INVALID_FILL");
  if (d*((d===1?m.high:m.low)-levels.tps[0])>=0) return deny("REBASED_TARGET_ALREADY_TOUCHED");
  return {ok:true as const,levels,openedAtMs:nowMs};
}
export type CloseStatus="SL"|"TP1_BE"|"TP2";
export type Replay={status:CloseStatus|null;tp1Hit:boolean;tp2Hit:boolean;tp3Hit:false;exitPrice?:number;resultR?:number;closeReason?:string;closedAtMs?:number;blocked?:string};
export function replayTrade(l:Levels,openedAtMs:number,completedM1:Candle[],nowMs:number,allowedGap:(from:number,to:number)=>boolean=()=>false):Replay {
  let tp1Hit=false;
  const active=():Replay=>({status:null,tp1Hit,tp2Hit:false,tp3Hit:false});
  if (!validLevels(l)||!Number.isFinite(openedAtMs)) return {...active(),blocked:"INVALID_TRADE"};
  const d=l.side==="BUY"?1:-1;
  const risk=d*(l.entry-l.sl);
  const first=Math.floor(openedAtMs/60_000)*60;
  const cutoff=Math.floor(nowMs/60_000)*60;
  const close=(status:CloseStatus,exitPrice:number,m:Candle,reason:string=status):Replay=>({
    status,tp1Hit:status!=="SL"&&tp1Hit,tp2Hit:status==="TP2",tp3Hit:false,exitPrice,
    resultR:exitPrice===l.entry?0:d*(exitPrice-l.entry)/risk,closeReason:reason,closedAtMs:(m.time+60)*1000
  });
  let expected=first;
  for (const m of completedM1) {
    if (m.time<first||m.time>=cutoff) continue;
    if (m.time<expected|| (m.time>expected&&!allowedGap(expected,m.time))) return {...active(),blocked:"M1_GAP_OR_DUPLICATE"};
    if (![m.open,m.high,m.low,m.close].every(v=>Number.isFinite(v)&&v>0)||
        m.high<Math.max(m.open,m.close)||m.low>Math.min(m.open,m.close)) return {...active(),blocked:"INVALID_M1"};
    expected=m.time+60;
    const low=d===1?m.low:m.high, high=d===1?m.high:m.low;
    const stop=l.sl,be=l.entry;
    if (m.time===first && openedAtMs>m.time*1000) {
      // At acceptance the observed minute had not touched the initial SL or
      // *rebased* TP1. A later closed bar crossing these levels can be used
      // conservatively, but the order of intraminute prices is unknown and
      // its OPEN is not the entry. Never use that OPEN as an exit or credit
      // TP2 if a return to entry cannot be excluded.
      if (d*(low-stop)<=0) return close("SL",stop,m,"SL_OPENING_MINUTE_AMBIGUOUS");
      if (d*(high-l.tps[0])>=0) {
        tp1Hit=true;
        if (d*(low-be)<=0) return close("TP1_BE",be,m,"TP1_BE_OPENING_MINUTE_AMBIGUOUS");
        if (d*(high-l.tps[1])>=0) return close("TP2",l.tps[1],m);
      }
      continue;
    }
    const protective=tp1Hit?be:stop;
    if (d*(low-protective)<=0) {
      const px=d*(m.open-protective)<0?m.open:protective;
      return close(tp1Hit?"TP1_BE":"SL",px,m,px===protective?undefined:"PROTECTIVE_GAP");
    }
    if (!tp1Hit&&d*(high-l.tps[0])>=0) {
      tp1Hit=true;
      if (d*(low-be)<=0) return close("TP1_BE",be,m,"TP1_BE_INTRABAR_AMBIGUOUS");
    }
    if (tp1Hit&&d*(high-l.tps[1])>=0) return close("TP2",l.tps[1],m);
  }
  if (expected<cutoff&&!allowedGap(expected,cutoff)) return {...active(),blocked:"M1_TAIL_MISSING"};
  return active();
}
