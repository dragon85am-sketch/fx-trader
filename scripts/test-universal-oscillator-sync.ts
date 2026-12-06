import assert from "node:assert/strict";
import { OSCILLATORS, calculate, defaultsFor } from "../components/ScannerOscillators";
import { chartSyncKey, syncCandleIndex, syncTimeAtX, syncVisibleIndices, type OscillatorChartSnapshot, type SyncCandle } from "../components/oscillator-chart-sync";
const raw: SyncCandle[] = Array.from({length:120},(_,i)=>{
  const open=100+i*0.17+Math.sin(i/3)*3, close=open+Math.cos(i/2);
  return {time:1700000000+i*60,open,close,high:Math.max(open,close)+0.4,low:Math.min(open,close)-0.4};
});
const ha: SyncCandle[]=[];
for(const c of raw){const close=(c.open+c.high+c.low+c.close)/4;const p=ha.at(-1);const open=p?(p.open+p.close)/2:(c.open+c.close)/2;ha.push({...c,open,close,high:Math.max(c.high,open,close),low:Math.min(c.low,open,close)});}
// Synthetic rendered bricks with unique +1-second keys, including irregular times.
const renko: SyncCandle[]=Array.from({length:120},(_,i)=>{const open=100+i*0.1,close=open+(i%3===0?-1:1);return {time:1700000000+Math.floor(i/3)*60+i%3,open,close,high:Math.max(open,close),low:Math.min(open,close)};});
assert.equal(OSCILLATORS.length,20);
for(const bars of [raw,ha,renko]){
  for(const name of OSCILLATORS){
    const result=calculate(name,bars,defaultsFor(name));
    assert.ok(result.lines.length>0,name);
    for(const line of result.lines){assert.equal(line.length,bars.length,name);assert.ok(Number.isFinite(line.at(-1)),`${name}: final value`);}
    const changed=[...bars,{...bars.at(-1)!,time:bars.at(-1)!.time+1}];
    for(const line of calculate(name,changed,defaultsFor(name)).lines)assert.equal(line.length,changed.length,name);
  }
}
assert.notDeepEqual(calculate('RSI',raw,defaultsFor('RSI')).lines,calculate('RSI',ha,defaultsFor('RSI')).lines);
assert.notDeepEqual(calculate('MACD',raw,defaultsFor('MACD')).lines,calculate('MACD',renko,defaultsFor('MACD')).lines);
const snapshot: OscillatorChartSnapshot={key:chartSyncKey('EURUSD','M5',true,false),candles:renko.slice(0,4),x:[-10,10,30,70],chartWidth:120,plotWidth:90,barSpacing:20};
assert.equal(syncTimeAtX(snapshot,10),renko[1].time);
assert.equal(syncTimeAtX(snapshot,30),renko[2].time);
assert.equal(syncTimeAtX(snapshot,50),null); // whitespace
assert.equal(syncTimeAtX(snapshot,100),null); // price axis
assert.equal(syncTimeAtX(snapshot,89),null); // future margin
assert.equal(syncCandleIndex(snapshot,renko[2].time),2);
assert.equal(syncCandleIndex(snapshot,123),-1);
assert.deepEqual(syncVisibleIndices(snapshot),[0,3]);
assert.deepEqual(syncVisibleIndices({...snapshot,x:[-100,-80,150,170]}),[0,-1]);
assert.equal(syncTimeAtX({...snapshot,x:[-50,-10,10,50]},10),renko[2].time); // pan
assert.equal(syncTimeAtX({...snapshot,x:[0,40,80,160],barSpacing:40},80),renko[2].time); // zoom
assert.notEqual(chartSyncKey('EURUSD','M5',false,false),chartSyncKey('EURUSD','M5',false,true));
assert.notEqual(chartSyncKey('EURUSD','M5',true,false),chartSyncKey('EURUSD','M1',true,false));
assert.notEqual(chartSyncKey('EURUSD','M5',true,false),chartSyncKey('GBPUSD','M5',true,false));
console.log('PASS: 20 oscillators x 3 modes, live lengths, exact time, gaps, margins, pan, zoom, context keys');
