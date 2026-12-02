import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { planRecovery } from '../lib/market/gap-recovery-planner';
const input=JSON.parse(readFileSync(process.argv[2]||'SQL-AUDIT-48H.json','utf8').replace(/^\uFEFF/,''));
const p=planRecovery(input); assert.equal(p.executionAllowed,false); assert.equal(p.scope,203);
for(const [s,n] of Object.entries(p.totals)) assert.equal(n,input.results.reduce((sum:number,r:any)=>sum+r.counts[s],0));
for(const g of p.groups) { assert.ok(g.slots>0); assert.ok(Date.parse(g.toExclusive)>Date.parse(g.from)); }
assert.throws(()=>planRecovery({...input,results:input.results.slice(1)}));
assert.throws(()=>planRecovery({...input,status:'SQL_UNAVAILABLE'}));
const bad=JSON.parse(JSON.stringify(input)); const r=bad.results.find((r:any)=>r.gaps.length); r.gaps.push(r.gaps[0]); assert.throws(()=>planRecovery(bad));
console.log('PASS: scope, totals, dry run, invalid audit, duplicate gap');
