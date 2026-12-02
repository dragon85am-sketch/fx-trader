import { readFileSync } from 'node:fs';
import { summarizeRecovery } from '../lib/market/recovery-health-summary';
import { planRecovery } from '../lib/market/gap-recovery-planner';
const input = JSON.parse(readFileSync(process.argv[2] ?? 'SQL-AUDIT-48H.json','utf8').replace(/^\uFEFF/,''));
const s = summarizeRecovery(input), p = planRecovery(input);
if(s.executionAllowed || s.mode !== 'DRY_RUN' || s.groupCount !== p.groupCount || s.scope !== 203 || JSON.stringify(s.totals)!==JSON.stringify(p.totals) || 'groups' in s) throw new Error('Summary mismatch');
if(s.ranking.reduce((n,r)=>n+r.slots,0)!==p.totals.SQL_MISSING+p.totals.SESSION_UNKNOWN) throw new Error('Ranking mismatch');
let rejected=false;try{summarizeRecovery({});}catch{rejected=true;}if(!rejected)throw new Error('Invalid audit accepted');
console.log('PASS: scope, totals, ranking, dry run, compact summary, invalid audit');
