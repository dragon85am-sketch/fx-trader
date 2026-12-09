// No database, environment credentials, or live collector are accessed.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const root = path.join(__dirname,'../lib/market');
const modules = new Map();
const fixedNow = Date.parse('2026-12-04T01:00:00Z');
class FixedDate extends Date { static now(){return fixedNow;} }
let calls=[], failAt=0, batch=0, elapsed=0, advance=1, closed=0, active=0, peak=0;
class Client {
 constructor(options){assert.equal(options.connectionString,'mock-only');assert.equal(options.connectionTimeoutMillis,5000);assert.equal(options.query_timeout,12000);}
 async connect(){calls.push('CONNECT');}
 async query(sql,args){
  calls.push(sql);
  if (!args) return {rows:[]};
  active++;peak=Math.max(peak,active);
  try {
   batch++;elapsed+=advance;
   if(batch===failAt)throw Object.assign(new Error('simulated timeout'),{code:'57014'});
   const {SYMBOLS,FRAMES}=load('sql-gap-verifier');
   assert.equal(args[0],SYMBOLS[batch-1]);
   assert.match(sql,/symbol = \$1 AND interval = ANY/);
   assert.deepEqual(Array.from(args[1]),Array.from(FRAMES,f=>f[0]));
   assert.equal(+args[2],fixedNow-48*3600000);assert.equal(+args[3],fixedNow);
   const rows=[];
   for(const [interval,d] of FRAMES){for(let t=Math.ceil(+args[2]/d)*d;t<+args[3];t+=d){rows.push({symbol:args[0],interval,bucket:new Date(t)});}}
   return {rows};
  } finally {active--;}
 }
 async end(){closed++;}
}
const env={SQL_GAP_HEALTH_ENABLED:'true',SQL_GAP_DATABASE_URL:'mock-only'};
function load(name){
 if(modules.has(name))return modules.get(name).exports;
 const m={exports:{}};modules.set(name,m);
 const source=fs.readFileSync(path.join(root,name+'.ts'),'utf8');
 const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText;
 vm.runInNewContext(js,{exports:m.exports,require:n=>n==='pg'?{Client}:load(n.replace(/^\.\//,'')),Date:FixedDate,Intl,performance:{now:()=>elapsed},process:{env},setTimeout,clearTimeout,setImmediate});
 return m.exports;
}
function reset(fail=0,step=1){calls=[];failAt=fail;batch=0;elapsed=0;advance=step;closed=0;active=0;peak=0;}
(async()=>{
 const {createSqlHealthAudit}=load('sql-health-audit');
 let count=0;function pass(msg){count++;console.log('PASS '+msg);}
 reset();const a=createSqlHealthAudit();try{
 await a.tick();const s=a.snapshot();assert.equal(s.status,'SQL_READ_OK');assert.equal(batch,29);assert.equal(peak,1);assert.equal(s.result.combinations,203);assert.equal(s.result.symbols.length,29);assert.equal(s.result.totals.SQL_MISSING,0);assert.equal(s.result.totals.SESSION_UNKNOWN,0);assert.equal(s.result.recovery.executionAllowed,false);pass('29 sequential batches, all 203 combinations, fixed 48h window');
 assert.equal(calls[1],'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');assert.ok(calls.includes("SET LOCAL statement_timeout = '8s'"));assert.ok(calls.includes("SET LOCAL lock_timeout = '1s'"));assert.equal(calls.at(-1),'ROLLBACK');assert.equal(closed,1);pass('single read-only snapshot, timeout limits, rollback and close');
 reset(5);await a.tick();const f=a.snapshot();assert.equal(f.status,'SQL_UNAVAILABLE');assert.equal(f.errorCode,'57014');assert.equal(batch,5);assert.equal(f.result,s.result);assert.equal(f.lastSuccessAt,s.lastSuccessAt);assert.equal(calls.at(-1),'ROLLBACK');assert.equal(closed,1);pass('failed batch preserves prior result, marks unavailable, closes connection');
 }finally{a.stop();}
 reset(3);const b=createSqlHealthAudit();try{await b.tick();assert.equal(b.snapshot().status,'SQL_UNAVAILABLE');assert.equal(b.snapshot().result,null);assert.equal(b.snapshot().lastSuccessAt,null);assert.equal(batch,3);pass('first failure publishes no partial result');}finally{b.stop();}
 reset(0,20000);const c=createSqlHealthAudit();try{await c.tick();assert.equal(c.snapshot().errorCode,'AUDIT_READ_BUDGET');assert.equal(c.snapshot().result,null);assert.equal(batch,3);assert.equal(calls.at(-1),'ROLLBACK');assert.equal(closed,1);pass('60-second soft read budget stops additional batches');}finally{c.stop();}
 reset();env.SQL_GAP_HEALTH_ENABLED='false';const d=createSqlHealthAudit();try{await d.tick();assert.equal(d.snapshot().status,'DISABLED');assert.equal(calls.length,0);pass('disabled audit does not connect');}finally{d.stop();}
 console.log(`${count}/6 PASS V5.8.6 isolated audit integration`);
})().catch(e=>{console.error(e);process.exitCode=1;});
