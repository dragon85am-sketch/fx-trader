import { readFileSync } from 'node:fs';
import { planRecovery } from '../lib/market/gap-recovery-planner';
try { const path=process.argv[2]; if(!path) throw new Error('Provide audit JSON path'); console.log(JSON.stringify(planRecovery(JSON.parse(readFileSync(path,'utf8').replace(/^\uFEFF/,''))),null,2)); } catch(e) { console.error(e instanceof Error?e.message:'Planner failed'); process.exitCode=1; }
