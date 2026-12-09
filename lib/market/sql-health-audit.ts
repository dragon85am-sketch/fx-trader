import pg from 'pg';
import { summarizeRecovery } from './recovery-health-summary';
import { SYMBOLS, FRAMES, verify } from './sql-gap-verifier';
import { createAuditCache } from './sql-audit-cache';
export function createSqlHealthAudit(){
 const enabled=process.env.SQL_GAP_HEALTH_ENABLED==='true';
 return createAuditCache(enabled,async()=>{
  const url=process.env.SQL_GAP_DATABASE_URL;if(!url)throw Object.assign(new Error('Missing audit connection'),{code:'MISSING_AUDIT_URL'});
  const now=Date.now(),from=now-48*3600000;
  const client=new pg.Client({connectionString:url,connectionTimeoutMillis:5000,query_timeout:12000});
  const rows:{symbol:string;interval:string;bucket:Date}[]=[];
  try{
   await client.connect();await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
   await client.query("SET LOCAL statement_timeout = '8s'");await client.query("SET LOCAL lock_timeout = '1s'");
   // V5.8.6: bounded, sequential reads on the same consistent snapshot.
   const started=performance.now();
   const checkBudget=()=>{if(performance.now()-started>=60000)throw Object.assign(new Error('Audit read budget exceeded'),{code:'AUDIT_READ_BUDGET'});};
   const intervals=FRAMES.map(f=>f[0]);
   for(const symbol of SYMBOLS){
    checkBudget();
    const r=await client.query('SELECT symbol, interval, bucket FROM public."MarketCandle" WHERE symbol = $1 AND interval = ANY($2::text[]) AND bucket >= $3 AND bucket < $4',[symbol,intervals,new Date(from),new Date(now)]);
    checkBudget();
    for(const row of r.rows)rows.push(row);
   }
   // Only a fully successful read can reach the verifier and the audit cache.
   await client.query('ROLLBACK');
  }catch(error){
   try{await client.query('ROLLBACK');}catch{/* Connection may already be closed. */}
   throw error;
  }finally{await client.end();}
  const by=new Map<string,Set<number>>();for(const row of rows){const key=row.symbol+':'+row.interval;let set=by.get(key);if(!set){set=new Set();by.set(key,set);}set.add(new Date(row.bucket).getTime());}
  const totals:Record<string,number>={};const symbols=[]; const results=[];
  for(const symbol of SYMBOLS){const frames=[];for(const [interval,duration] of FRAMES){const {counts,gaps}=verify(symbol,duration,from,now,now,by.get(symbol+':'+interval)??new Set());for(const [key,n] of Object.entries(counts))totals[key]=(totals[key]??0)+n;frames.push({interval,counts});results.push({symbol,interval,counts,gaps});}symbols.push({symbol,frames});await new Promise<void>(resolve=>setImmediate(resolve));}
  const recovery=summarizeRecovery({version:'5.8.1',status:'SQL_READ_OK',from:new Date(from).toISOString(),to:new Date(now).toISOString(),providerCalendarVerified:false,results});
  return {recovery,from:new Date(from).toISOString(),to:new Date(now).toISOString(),graceMs:600000,combinations:SYMBOLS.length*FRAMES.length,totals,symbols,providerCalendarVerified:false,note:'Presence only; unknown sessions are not confirmed gaps. No automatic repair.'};
 });
}
