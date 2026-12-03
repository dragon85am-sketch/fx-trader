import { SYMBOLS, FRAMES } from './sql-gap-verifier';
const statuses = ['SQL_MISSING','SESSION_UNKNOWN','POTENTIAL_SESSION_CLOSED'] as const;
type Status = typeof statuses[number];
export function planRecovery(input: any) {
 if(input?.version !== '5.8.1' || input.status !== 'SQL_READ_OK' || !Array.isArray(input.results)) throw new Error('Invalid audit');
 const from=Date.parse(input.from), to=Date.parse(input.to);
 if(!Number.isFinite(from)||!Number.isFinite(to)||from>=to||to-from>7*86400000) throw new Error('Invalid audit window');
 const seen=new Set<string>();
 const groups:{symbol:string;interval:string;status:Status;from:string;toExclusive:string;slots:number;action:string;priority:number}[]=[];
 for(const r of input.results){
  const frame=FRAMES.find(f=>f[0]===r.interval), key=`${r.symbol}:${r.interval}`;
  if(!SYMBOLS.includes(r.symbol)||!frame||seen.has(key)||!Array.isArray(r.gaps)) throw new Error('Invalid scope');
  seen.add(key); const duration=frame[1];
  const expected=Math.ceil(to/duration)-Math.ceil(from/duration);
  const keys=['SQL_PRESENT','SQL_MISSING','SESSION_UNKNOWN','POTENTIAL_SESSION_CLOSED','PENDING_GRACE'];
  if(!r.counts || keys.some(k=>!Number.isSafeInteger(r.counts[k])||r.counts[k]<0)||keys.reduce((n,k)=>n+r.counts[k],0)!==expected) throw new Error('Invalid slot totals');
  // The verifier applies the grace period before checking presence.
  const settled=Math.max(0,Math.floor((to-duration-600000)/duration)-Math.ceil(from/duration)+1);
  if(r.counts.PENDING_GRACE!==expected-Math.min(expected,settled)) throw new Error('Invalid grace totals');
  const counts:Record<string,number>={}; const times=new Set<number>();
  const gaps=r.gaps.map((g:any)=>{const t=Date.parse(g.bucket); if(!statuses.includes(g.status)||!Number.isFinite(t)||t<from||t+duration+600000>to||t%duration!==0||times.has(t)) throw new Error('Invalid gap'); times.add(t); counts[g.status]=(counts[g.status]??0)+1; return {t,status:g.status as Status};}).sort((a:any,b:any)=>a.t-b.t);
  for(const s of statuses) if((counts[s]??0)!==r.counts?.[s]) throw new Error('Gap count mismatch');
  let last:typeof groups[number]|undefined;
  for(const g of gaps){
   if(last&&last.status===g.status&&Date.parse(last.toExclusive)===g.t){last.toExclusive=new Date(g.t+duration).toISOString();last.slots++;continue;}
   last={symbol:r.symbol,interval:r.interval,status:g.status,from:new Date(g.t).toISOString(),toExclusive:new Date(g.t+duration).toISOString(),slots:1,action:g.status==='SQL_MISSING'?'VERIFY_SOURCE_AND_RECHECK_SQL':g.status==='SESSION_UNKNOWN'?'VERIFY_SESSION_AND_SOURCE':'HOLD_SESSION_REVIEW',priority:g.status==='SQL_MISSING'?1:g.status==='SESSION_UNKNOWN'?(['EURPLN','USDPLN'].includes(r.symbol)?2:3):4}; groups.push(last);
  }
 }
 if(seen.size!==SYMBOLS.length*FRAMES.length) throw new Error('Incomplete audit scope');
 groups.sort((a,b)=>a.priority-b.priority||b.slots-a.slots||a.from.localeCompare(b.from)||a.symbol.localeCompare(b.symbol)||a.interval.localeCompare(b.interval));
 return {version:'5.8.3',mode:'DRY_RUN',sourceFrom:input.from,sourceTo:input.to,providerCalendarVerified:input.providerCalendarVerified===true,executionAllowed:false,scope:seen.size,totals:Object.fromEntries(statuses.map(s=>[s,groups.filter(g=>g.status===s).reduce((n,g)=>n+g.slots,0)])),groupCount:groups.length,groups};
}
