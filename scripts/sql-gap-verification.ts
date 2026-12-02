import 'dotenv/config';
import pg from 'pg';
import { SYMBOLS, FRAMES, verify } from '../lib/market/sql-gap-verifier';
async function main(){
 const url=process.env.SQL_GAP_DATABASE_URL; if(!url) throw new Error('Set SQL_GAP_DATABASE_URL to a read-only PostgreSQL connection');
 const now=Date.now(); const hours=Number(process.env.SQL_GAP_HOURS??48); if(!Number.isInteger(hours)||hours<1||hours>168) throw new Error('SQL_GAP_HOURS must be 1..168');
 const from=now-hours*3600000; const client=new pg.Client({connectionString:url,connectionTimeoutMillis:5000,query_timeout:12000});
 const results=[]; let connected=false;
 try {await client.connect(); connected=true; await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY'); await client.query("SET LOCAL statement_timeout = '8s'"); await client.query("SET LOCAL lock_timeout = '1s'");
 for(const [interval,duration] of FRAMES){
 const r=await client.query('SELECT symbol, bucket FROM public."MarketCandle" WHERE symbol = ANY($1::text[]) AND interval = $2 AND bucket >= $3 AND bucket < $4',[SYMBOLS,interval,new Date(from),new Date(now)]);
 const by=new Map<string,Set<number>>(); for(const row of r.rows){if(!by.has(row.symbol))by.set(row.symbol,new Set());by.get(row.symbol)!.add(new Date(row.bucket).getTime());}
 for(const symbol of SYMBOLS) results.push({symbol,interval,...verify(symbol,duration,from,now,now,by.get(symbol)??new Set())});
 } await client.query('ROLLBACK');
 console.log(JSON.stringify({version:'5.8.1',status:'SQL_READ_OK',from:new Date(from),to:new Date(now),providerCalendarVerified:false,results},null,2));
 } finally {if(connected) await client.end();}
}
main().catch((e:unknown)=>{console.error(JSON.stringify({status:'SQL_UNAVAILABLE',code:typeof e==='object'&&e!==null&&'code' in e?String(e.code):'UNKNOWN'}));process.exitCode=1;});
