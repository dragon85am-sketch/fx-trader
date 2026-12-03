// V5.8.5 candidate: distinguish verified SQL presence from full data integrity.
// Pure function: no queries, no provider calls, no trading gate, no writes.
import { SYMBOLS, FRAMES } from './sql-gap-verifier';
const KEYS = ['SQL_PRESENT','SQL_MISSING','SESSION_UNKNOWN','POTENTIAL_SESSION_CLOSED','PENDING_GRACE'] as const;
type Counts = Record<typeof KEYS[number], number>;
type Audit = {status:string; lastSuccessAt:number|null; ageMs:number|null; result:unknown};
function record(v:unknown): Record<string,unknown> | null { return typeof v==='object' && v!==null && !Array.isArray(v) ? v as Record<string,unknown> : null; }
export function databasePresenceHealth(audit:Audit, now=Date.now()) {
  const base = {auditStatus:audit.status,lastSuccessAt:audit.lastSuccessAt,ageMs:audit.ageMs,executionAllowed:false as const,providerEvidenceVerified:false as const};
  const unknown = (reason:string) => ({...base,status:'UNKNOWN' as const,reason,from:null,to:null,totals:null,scope:0,calendarVerified:false});
  if(audit.status!=='SQL_READ_OK') return unknown(audit.status);
  if(audit.lastSuccessAt===null || !Number.isFinite(audit.lastSuccessAt) || audit.lastSuccessAt>now || audit.ageMs===null || !Number.isFinite(audit.ageMs) || audit.ageMs<0 || audit.ageMs>1800000 || now-audit.lastSuccessAt>1800000) return unknown('STALE_OR_INVALID_CLOCK');
  const r=record(audit.result);
  if(!r || r.combinations!==SYMBOLS.length*FRAMES.length || typeof r.from!=='string' || typeof r.to!=='string') return unknown('INVALID_SCOPE');
  const from=Date.parse(r.from),to=Date.parse(r.to);
  if(!Number.isFinite(from)||!Number.isFinite(to)||from>=to||to-from>7*86400000||to>audit.lastSuccessAt||now-to>1800000) return unknown('STALE_OR_INVALID_WINDOW');
  const raw=record(r.totals);
  if(!raw) return unknown('INVALID_TOTALS');
  const totals={} as Counts;
  for(const key of KEYS){const n=raw[key]; if(typeof n!=='number'||!Number.isSafeInteger(n)||n<0)return unknown('INVALID_TOTALS');totals[key]=n;}
  const expected=SYMBOLS.length*FRAMES.reduce((n,[,d])=>n+Math.ceil(to/d)-Math.ceil(from/d),0);
  if(Object.values(totals).reduce((a,b)=>a+b,0)!==expected) return unknown('INVALID_TOTALS');
  const grace=SYMBOLS.length*FRAMES.reduce((n,[,d])=>{
    const slots=Math.ceil(to/d)-Math.ceil(from/d);
    const settled=Math.max(0,Math.floor((to-d-600000)/d)-Math.ceil(from/d)+1);
    return n+slots-Math.min(slots,settled);
  },0);
  if(totals.PENDING_GRACE!==grace) return unknown('INVALID_GRACE_TOTALS');
  const status=totals.SQL_MISSING>0?'SQL_MISSING':totals.SESSION_UNKNOWN>0||totals.POTENTIAL_SESSION_CLOSED>0?'UNVERIFIED_SESSIONS':totals.SQL_PRESENT===0?'UNKNOWN':'PRESENCE_COMPLETE';
  return {...base,status,reason:status==='PRESENCE_COMPLETE'?'CLOSED_SLOTS_PRESENT':status==='UNKNOWN'?'NO_SETTLED_SLOTS':status,from:r.from,to:r.to,totals,scope:SYMBOLS.length*FRAMES.length,calendarVerified:r.providerCalendarVerified===true};
}
