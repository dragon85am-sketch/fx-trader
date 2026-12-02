import { SYMBOLS, FRAMES, verify, session } from '../lib/market/sql-gap-verifier';
function eq(a:unknown,b:unknown){if(a!==b)throw new Error(`${a} != ${b}`);}
const m=60000,t=Date.parse('2026-11-28T12:00:00Z');
eq(SYMBOLS.length,29);eq(FRAMES.length,7);
const r=verify('BTCUSD',m,t,t+3*m,t+12*m,new Set([t]));
eq(r.counts.SQL_PRESENT,1);eq(r.counts.SQL_MISSING,1);eq(r.counts.PENDING_GRACE,1);
eq(session('EURUSD',t),'POTENTIAL_SESSION_CLOSED');
eq(session('EURUSD',Date.parse('2026-11-30T12:00:00Z')),'SESSION_UNKNOWN');
eq(verify('EURUSD',m,t,t+m,t+20*m,new Set()).counts.POTENTIAL_SESSION_CLOSED,1);
eq(session('EURUSD',Date.parse('2026-07-05T21:30:00Z')),'SESSION_UNKNOWN');
eq(session('EURUSD',Date.parse('2026-11-29T21:30:00Z')),'POTENTIAL_SESSION_CLOSED');
console.log('PASS: scope, presence, missing, grace, weekend, DST');
