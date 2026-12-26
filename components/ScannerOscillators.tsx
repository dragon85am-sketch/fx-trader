"use client";
import React from "react";
import { syncCandleIndex, syncTimeAtX, syncVisibleIndices, syncProjection, syncProjectX, syncUnprojectX, syncClipBounds, type SyncProjection, type SyncCandle, type OscillatorChartSnapshot } from "./oscillator-chart-sync";

export const OSCILLATORS = ["RSI", "MACD", "Stochastic", "ADX", "ATR", "CCI", "Williams %R", "Momentum", "ROC", "Rate of Change", "Awesome Oscillator", "Accelerator Oscillator", "Bulls Power", "Bears Power", "OsMA", "Bollinger Bands Width", "Vortex", "DeMarker", "Aroon", "Price Momentum Oscillator"] as const;
export type OscillatorName = (typeof OSCILLATORS)[number];
type Candle = SyncCandle;
const EMPTY_CANDLES: Candle[] = [];
const avg = (a:number[]) => a.reduce((s,v)=>s+v,0)/a.length;
const ema = (a:number[],n:number) => {const out:number[]=[]; const k=2/(n+1); a.forEach((v,i)=>out.push(i?out[i-1]+k*(v-out[i-1]):v));return out;};
const rolling=(a:number[],n:number,fn:(x:number[])=>number)=>a.map((_,i)=>i+1<n?NaN:fn(a.slice(i+1-n,i+1)));
const divide=(a:number,b:number)=>b===0?0:a/b;
export type OscillatorSettings = { panelHeight?:number; manualPanelHeight?:number; fallingColor?:string; period:number; fast:number; slow:number; signal:number; smooth:number; lower:number; upper:number; color:string; lineWidth:number; signalWidth:number; histogramWidth:number; signalColor:string; levelWidth:number; levelStyle:"solid"|"dashed"|"dotted"; levelColor:string; showLevels:boolean };
export const defaultOscillatorSettings: OscillatorSettings = {period:14,fast:12,slow:26,signal:9,smooth:3,lower:30,upper:70,color:"",lineWidth:2,signalWidth:2,histogramWidth:2,signalColor:"",levelWidth:1,levelStyle:"dashed",levelColor:"#64748b",showLevels:true};
export const defaultsFor = (name:OscillatorName):OscillatorSettings => ({...defaultOscillatorSettings,...(name==="Awesome Oscillator"?{fast:5,slow:34}:name==="Price Momentum Oscillator"?{fast:35,slow:20,signal:10,fallingColor:"#f97316"}:{})});
const clampPeriod=(n:number)=>Math.max(1,Math.min(300,Math.round(Number(n)||14)));
type OscillatorNumericSetting = "period" | "fast" | "slow" | "signal" | "smooth" | "lower" | "upper";
type OscillatorResult = { lines:number[][]; colors:string[]; levels?:number[]; bounds?:number[]; histogram?:number };
export function calculate(name:OscillatorName,c:Candle[],settings:OscillatorSettings):OscillatorResult {
 const period=clampPeriod(settings.period);
 const close=c.map(x=>x.close),high=c.map(x=>x.high),low=c.map(x=>x.low);
 const diff=close.map((x,i)=>i?x-close[i-1]:0);
 const tr=c.map((x,i)=>Math.max(x.high-x.low,Math.abs(x.high-(c[i-1]?.close??x.close)),Math.abs(x.low-(c[i-1]?.close??x.close))));
 const atr=rolling(tr,period,avg);
 if(name==="Price Momentum Oscillator") {
   const roc=close.map((v,i)=>i && close[i-1]!==0 ? 100*(v/close[i-1]-1):0);
   const smoothPmo=(a:number[],n:number)=>{const out:number[]=[];const k=2/n; a.forEach((v,i)=>out.push(i?out[i-1]+k*(v-out[i-1]):v));return out;};
   const first=smoothPmo(roc,Math.max(2,clampPeriod(settings.fast)));
   const pmo=smoothPmo(first.map(v=>10*v),Math.max(2,clampPeriod(settings.slow)));
   return {lines:[pmo,ema(pmo,clampPeriod(settings.signal))],colors:["#2196f3","#ef4444"],levels:[0]};
 }
 if(name==="ATR")return {lines:[atr],colors:["#f59e0b"]};
 if(name==="RSI") {const gain=ema(diff.map(x=>Math.max(x,0)),period),loss=ema(diff.map(x=>Math.max(-x,0)),period);return {lines:[gain.map((v,i)=>loss[i]===0?100:100-100/(1+v/loss[i]))],colors:["#a78bfa"],levels:[settings.lower,settings.upper],bounds:[0,100]};}
 if(name==="MACD") {const f=ema(close,clampPeriod(settings.fast)),s=ema(close,clampPeriod(settings.slow)),m=f.map((v,i)=>v-s[i]),sig=ema(m,clampPeriod(settings.signal));return {lines:[m,sig,m.map((v,i)=>v-sig[i])],colors:["#38bdf8","#f59e0b","#34d399"],histogram:2};}
 if(name==="Stochastic") {const k=close.map((v,i)=>i<period-1?NaN:100*divide(v-Math.min(...low.slice(i-period+1,i+1)),Math.max(...high.slice(i-period+1,i+1))-Math.min(...low.slice(i-period+1,i+1))));const d=rolling(k,clampPeriod(settings.smooth),avg);return {lines:[k,d],colors:["#38bdf8","#fb923c"],levels:[settings.lower,settings.upper],bounds:[0,100]};}
 if(name==="CCI") {const tp=c.map(x=>(x.high+x.low+x.close)/3),ma=rolling(tp,period,avg);return {lines:[tp.map((v,i)=>i<period-1?NaN:divide(v-ma[i],0.015*avg(tp.slice(i-period+1,i+1).map(x=>Math.abs(x-ma[i])))))],colors:["#f59e0b"],levels:[settings.lower,settings.upper]};}
 if(name==="Williams %R")return {lines:[close.map((v,i)=>i<period-1?NaN:-100*divide(Math.max(...high.slice(i-period+1,i+1))-v,Math.max(...high.slice(i-period+1,i+1))-Math.min(...low.slice(i-period+1,i+1))))],colors:["#a78bfa"],levels:[-80,-20],bounds:[-100,0]};
 if(name==="Momentum")return {lines:[close.map((v,i)=>i<period?NaN:100*divide(v,close[i-period]))],colors:["#38bdf8"],levels:[100]};
 if(name==="ROC"||name==="Rate of Change")return {lines:[close.map((v,i)=>i<period?NaN:100*divide(v-close[i-period],close[i-period]))],colors:["#38bdf8"],levels:[0]};
 if(name==="Awesome Oscillator") {const mid=c.map(x=>(x.high+x.low)/2),a=rolling(mid,clampPeriod(settings.fast),avg),b=rolling(mid,clampPeriod(settings.slow),avg);return {lines:[a.map((v,i)=>v-b[i])],colors:["#34d399"],histogram:0,levels:[0]};}
 if(name==="Bulls Power"||name==="Bears Power") {const baseline=ema(close,period);return {lines:[c.map((v,i)=>(name==="Bulls Power"?v.high:v.low)-baseline[i])],colors:[name==="Bulls Power"?"#34d399":"#fb7185"],levels:[0]};}
 if(name==="OsMA") {const f=ema(close,clampPeriod(settings.fast)),sl=ema(close,clampPeriod(settings.slow)),m=f.map((v,i)=>v-sl[i]),sig=ema(m,clampPeriod(settings.signal));return {lines:[m.map((v,i)=>v-sig[i])],colors:["#34d399"],histogram:0,levels:[0]};}
 if(name==="Accelerator Oscillator") {const mid=c.map(v=>(v.high+v.low)/2),fast=rolling(mid,5,avg),slow=rolling(mid,34,avg),ao=fast.map((v,i)=>v-slow[i]),signal=rolling(ao,5,avg);return {lines:[ao.map((v,i)=>v-signal[i])],colors:["#34d399"],histogram:0,levels:[0]};}
 if(name==="Bollinger Bands Width") {const basis=rolling(close,period,avg);const width=close.map((_,i)=>{if(i<period-1)return NaN;const b=basis[i],v=close.slice(i-period+1,i+1);const std=Math.sqrt(avg(v.map(x=>(x-b)**2)));return b===0?0:400*std/Math.abs(b);});return {lines:[width],colors:["#a78bfa"]};}
 if(name==="Vortex") {const vp=c.map((v,i)=>i?Math.abs(v.high-c[i-1].low):0),vm=c.map((v,i)=>i?Math.abs(v.low-c[i-1].high):0);const sum=(a:number[])=>rolling(a,period,v=>v.reduce((x,y)=>x+y,0));const t=sum(tr),plus=sum(vp),minus=sum(vm);return {lines:[plus.map((v,i)=>divide(v,t[i])),minus.map((v,i)=>divide(v,t[i]))],colors:["#34d399","#fb7185"],levels:[1]};}
 if(name==="DeMarker") {const up=high.map((v,i)=>i?Math.max(v-high[i-1],0):0),dn=low.map((v,i)=>i?Math.max(low[i-1]-v,0):0),u=rolling(up,period,avg),d=rolling(dn,period,avg);return {lines:[u.map((v,i)=>divide(v,v+d[i]))],colors:["#a78bfa"],levels:[0.3,0.7],bounds:[0,1]};}
 if(name==="Aroon") {const up=high.map((_,i)=>i<period-1?NaN:100*(period-(period-1-(high.slice(i-period+1,i+1).lastIndexOf(Math.max(...high.slice(i-period+1,i+1))))))/period),down=low.map((_,i)=>i<period-1?NaN:100*(period-(period-1-(low.slice(i-period+1,i+1).lastIndexOf(Math.min(...low.slice(i-period+1,i+1))))))/period);return {lines:[up,down],colors:["#34d399","#f87171"],bounds:[0,100],levels:[20,80]};}
 // Wilder-smoothed directional movement and ADX
 const plus=c.map((x,i)=>i?Math.max(x.high-c[i-1].high,0):0),minus=c.map((x,i)=>i?Math.max(c[i-1].low-x.low,0):0);
 const pd=plus.map((v,i)=>v>minus[i]?v:0),md=minus.map((v,i)=>v>plus[i]?v:0);
 const smooth=(a:number[])=>a.map((_,i)=>i<period-1?NaN:avg(a.slice(Math.max(0,i-period+1),i+1)));
 const ta=smooth(tr),p=smooth(pd).map((v,i)=>100*divide(v,ta[i])),m=smooth(md).map((v,i)=>100*divide(v,ta[i]));
 const dx=p.map((v,i)=>100*divide(Math.abs(v-m[i]),v+m[i]));return {lines:[smooth(dx),p,m],colors:["#fbbf24","#34d399","#f87171"],levels:[22]};
}
// Automatic height only sets the initial size. Manual resizing owns the plot
// height until reset, regardless of the viewport, chart type or live updates.
const OSC_MIN_HEIGHT = 64;
const OSC_MAX_HEIGHT = 900;
// Header, resize grip, border and spacing used by the initial viewport fit.
export const OSCILLATOR_PANEL_CHROME_HEIGHT = 66;
const clampOscHeight = (height:number) => Math.round(Math.max(OSC_MIN_HEIGHT, Math.min(OSC_MAX_HEIGHT, Number.isFinite(height) ? height : 200)));

type ResizeDrag = {
  id:number; y:number; height:number; startHeight:number; direction:number;
  startedAt:number; frameTime:number; frame:number; cleanup:()=>void;
};
function resizeEdgeGrowth(d: Pick<ResizeDrag,"y"|"height"|"direction"|"startedAt"|"frameTime">, now:number, bottom:number) {
  // A brief hold at the bottom also grows the plot when the pointer has
  // literally no room left to move down. Moving up immediately stops growth.
  if(d.height>=OSC_MAX_HEIGHT || d.y<bottom-44 || d.direction<0) return 0;
  if(d.direction===0 && now-d.startedAt<320) return 0;
  const elapsed=Math.max(0,Math.min(50,now-d.frameTime));
  return Math.max(1,Math.round(elapsed*0.24));
}

function OscillatorResizeHandle({name,height,onResize,onCommit,onReset,onDiscard}:{
  name:OscillatorName; height:number; onResize:(h:number)=>void; onCommit:(h:number)=>void; onReset:()=>void; onDiscard:()=>void;
}) {
  const grip=React.useRef<HTMLDivElement>(null);
  const drag=React.useRef<ResizeDrag|null>(null);
  const callbacks=React.useRef({onResize,onCommit,onDiscard});
  callbacks.current={onResize,onCommit,onDiscard};
  const adjust=(h:number)=>{
    const d=drag.current;
    if(!d)return;
    const next=clampOscHeight(h);
    if(next!==d.height){d.height=next;callbacks.current.onResize(next);}
  };
  const finish=(commit=true)=>{
    const d=drag.current;
    if(!d)return;
    drag.current=null;
    cancelAnimationFrame(d.frame);
    d.cleanup();
    const el=grip.current;
    if(el?.hasPointerCapture?.(d.id)){
      try{el.releasePointerCapture?.(d.id);}catch{}
    }
    if(commit && d.height!==d.startHeight)callbacks.current.onCommit(d.height);
    else if(commit)callbacks.current.onDiscard();
  };
  React.useEffect(()=>()=>finish(false),[]);
  // Wait for React to commit the new plot height, then reveal only its
  // bottom edge. No chart resize, chart pan, wheel or synthetic zoom.
  React.useLayoutEffect(()=>{
    const d=drag.current,el=grip.current;
    if(!d||!el||height!==d.height)return;
    const rect=el.getBoundingClientRect();
    const bottom=Math.min(window.innerHeight,window.visualViewport?.height??window.innerHeight);
    if(rect.bottom>bottom-6 || rect.top<0) {
      el.scrollIntoView({block:"nearest",inline:"nearest",behavior:"auto"});
    }
  },[height]);
  const start=(e:React.PointerEvent<HTMLDivElement>)=>{
    if(e.button!==0 || !e.isPrimary || drag.current)return;
    e.preventDefault();e.stopPropagation();
    const el=e.currentTarget;
    const startTime=performance.now(),id=e.pointerId;
    const move=(event:PointerEvent)=>{
      const d=drag.current;
      if(!d||event.pointerId!==d.id)return;
      if(event.pointerType==="mouse" && event.buttons===0){finish();return;}
      if(event.cancelable)event.preventDefault();
      event.stopPropagation();
      const delta=event.clientY-d.y;
      if(delta!==0){
        d.direction=Math.sign(delta);
        d.y=event.clientY;
        adjust(d.height+delta);
      }
    };
    const end=(event:PointerEvent)=>{
      if(event.pointerId!==id || drag.current?.id!==id)return;
      event.stopPropagation();
      finish();
    };
    const blur=()=>finish();
    const cleanup=()=>{
      window.removeEventListener("pointermove",move,true);
      window.removeEventListener("pointerup",end,true);
      window.removeEventListener("pointercancel",end,true);
      window.removeEventListener("blur",blur);
    };
    drag.current={id,y:e.clientY,height,startHeight:height,direction:0,startedAt:startTime,frameTime:startTime,frame:0,cleanup};
    // A window capture listener keeps the drag alive over other panels,
    // even if pointer capture is unavailable or the grip moves on screen.
    window.addEventListener("pointermove",move,{capture:true,passive:false});
    window.addEventListener("pointerup",end,true);
    window.addEventListener("pointercancel",end,true);
    window.addEventListener("blur",blur);
    try{el.setPointerCapture(id);}catch{}
    const tick=(now:number)=>{
      const d=drag.current;
      if(!d)return;
      const bottom=Math.min(window.innerHeight,window.visualViewport?.height??window.innerHeight);
      const growth=resizeEdgeGrowth(d,now,bottom);
      d.frameTime=now;
      if(growth>0){
        d.direction=1;
        adjust(d.height+growth);
      }
      d.frame=requestAnimationFrame(tick);
    };
    drag.current.frame=requestAnimationFrame(tick);
  };
  return <div ref={grip} data-oscillator-resize-handle="true" className="relative flex h-7 shrink-0 items-center justify-center border-t border-sky-400/30 bg-sky-400/[0.05] hover:bg-sky-400/20 focus-visible:bg-sky-400/20 cursor-ns-resize touch-none select-none"
    role="separator" aria-orientation="horizontal" tabIndex={0} aria-label={`Wysokość ${name}`}
    aria-valuemin={OSC_MIN_HEIGHT} aria-valuemax={OSC_MAX_HEIGHT} aria-valuenow={height}
    title="Przytrzymaj i przeciągnij w dół lub w górę • dwuklik: dopasuj automatycznie"
    onPointerDown={start}
    onLostPointerCapture={e=>{if(drag.current?.id===e.pointerId)finish();}}
    onDoubleClick={e=>{e.preventDefault();onReset();}}
    onKeyDown={e=>{
      const next=e.key==="ArrowDown"?height+20:e.key==="ArrowUp"?height-20:e.key==="Home"?OSC_MIN_HEIGHT:e.key==="End"?OSC_MAX_HEIGHT:null;
      if(next!==null){e.preventDefault();e.stopPropagation();onCommit(clampOscHeight(next));}
    }}>
    <span className="h-1 w-16 rounded-full bg-sky-100/80" aria-hidden="true"/>
  </div>;
}

export function OscillatorPanels({snapshot,active,onRemove,crosshairTime,onCrosshairTimeChange,autoPlotHeight}:{snapshot:OscillatorChartSnapshot|null;active:OscillatorName[];onRemove:(n:OscillatorName)=>void;crosshairTime?:number|null;onCrosshairTimeChange?:(time:number|null)=>void;autoPlotHeight?:number}) {
 const candles = snapshot?.candles ?? EMPTY_CANDLES;
 const panelsRef = React.useRef<HTMLDivElement>(null);
 const [projection,setProjection]=React.useState<SyncProjection|null>(null);
 const chartAnchor=snapshot?.chartElement;
 const chartWidth=snapshot?.chartWidth??0;
 const chartPlotOffset=snapshot?.plotOffset??0;
 const hasPlot=!!snapshot&&candles.length>0&&snapshot.plotWidth>0;
 // Both panes share the rendered chart's physical pixel geometry, even when
 // their CSS width, borders, or fullscreen layout differ. Never stretch a
 // Renko history to the right edge of the SVG.
 React.useLayoutEffect(()=>{
   const panels=panelsRef.current, chart=chartAnchor;
   if(!panels || !chart || !hasPlot || !active.length){setProjection(null);return;}
   const measure=()=>{
     const svg=panels.querySelector<SVGSVGElement>('svg[data-oscillator-plot]');
     if(!svg){setProjection(null);return;}
     const a=chart.getBoundingClientRect(), b=svg.getBoundingClientRect();
     const next=syncProjection(a.left,a.width,chartWidth,chartPlotOffset,b.left,b.width);
     setProjection(prev=>prev&&next&&prev.width===next.width&&prev.origin===next.origin&&prev.scale===next.scale?prev:next);
   };
   measure();
   const observer=new ResizeObserver(measure);
   observer.observe(panels); observer.observe(chart);
   window.addEventListener('resize',measure);
   return ()=>{observer.disconnect();window.removeEventListener('resize',measure);};
 },[chartAnchor,chartWidth,chartPlotOffset,hasPlot,active.length]);
 const [settings,setSettings]=React.useState<Partial<Record<OscillatorName,OscillatorSettings>>>({});
 const [resizingHeights,setResizingHeights]=React.useState<Partial<Record<OscillatorName,number>>>({});
 const [editing,setEditing]=React.useState<OscillatorName|null>(null);
 React.useEffect(()=>{try{const saved=localStorage.getItem("fx-scanner-oscillator-settings-v1");if(saved)setSettings(JSON.parse(saved));}catch{}},[]);
 const change=(name:OscillatorName,patch:Partial<OscillatorSettings>)=>setSettings(prev=>{const next={...prev,[name]:{...defaultsFor(name),...prev[name],...patch}};try{localStorage.setItem("fx-scanner-oscillator-settings-v1",JSON.stringify(next));}catch{}return next;});
 const data=React.useMemo(()=>active.map(name=>({name,config:{...defaultsFor(name),...settings[name]},calc:calculate(name,candles,{...defaultsFor(name),...settings[name]})})),[active,candles,settings]);
 if(!active.length)return null;
 return <div ref={panelsRef} data-oscillator-sync="v2" className="mt-2 w-full min-w-0 shrink-0 space-y-2 [overflow-anchor:none]" aria-label="Panele oscylatorów">
 {data.map(({name,calc,config})=>{
  const width=Math.max(1,projection?.width ?? snapshot?.chartWidth ?? 900),height=clampOscHeight(resizingHeights[name] ?? config.manualPanelHeight ?? autoPlotHeight ?? 200),pad=8;
  const [plotLeft,plotRight]=projection&&snapshot?syncClipBounds(projection,snapshot):[0,0];
  // Draw only within the main chart plot, not inside its price-axis margin.
  const plotWidth=Math.max(0,plotRight-plotLeft);
  const levels=calc.levels??[];
  const [firstVisible,lastVisible]=snapshot ? syncVisibleIndices(snapshot) : [0,-1];
  const visibleSamples=calc.lines.flatMap(l=>l.slice(firstVisible,lastVisible+1).filter(Number.isFinite));
  const fallbackSamples=calc.lines.flatMap(l=>l.filter(Number.isFinite));
  const samples=visibleSamples.length?visibleSamples:fallbackSamples;
  const finiteLevels=levels.filter(Number.isFinite);
  const isHistogram=calc.histogram!==undefined;
  let min=calc.bounds?.[0]??Math.min(...samples,...finiteLevels);
  let max=calc.bounds?.[1]??Math.max(...samples,...finiteLevels);
  if(!Number.isFinite(min)||!Number.isFinite(max)){min=-1;max=1;}
  if(isHistogram && !calc.bounds){
    const amplitude=Math.max(Math.abs(min),Math.abs(max),1e-10);
    min=-amplitude;max=amplitude;
  } else if(!calc.bounds){
    const spread=Math.max(max-min,Math.max(Math.abs(min),Math.abs(max))*0.02,1e-10);
    const margin=spread*0.12;
    min-=margin;max+=margin;
  }
  if(max<=min){const margin=Math.max(Math.abs(max)*0.05,1e-8);min-=margin;max+=margin;}
  const span=max-min;
  const y=(v:number)=>pad+(max-v)/span*(height-2*pad);
  const x=(i:number)=>projection&&snapshot?syncProjectX(projection,snapshot.x[i]??null):NaN;
  const line=(values:number[])=>{
    let path="", started=false;
    for(let i=firstVisible;i<=lastVisible;i++) {
      const v=values[i], px=x(i);
      if(!Number.isFinite(v)||!Number.isFinite(px)){started=false;continue;}
      path+=`${started?'L':'M'}${px.toFixed(2)},${y(v).toFixed(2)} `;started=true;
    }
    return path;
  };
  const hoverIndex=snapshot ? syncCandleIndex(snapshot,crosshairTime??null) : -1;
  const last=calc.lines[0][hoverIndex>=0?hoverIndex:candles.length-1];
  const hasSignal=["Price Momentum Oscillator","MACD","OsMA","Awesome Oscillator","Accelerator Oscillator"].includes(name);
  const hasLevels=["RSI","Stochastic","CCI","Williams %R","DeMarker","ADX","Aroon"].includes(name);
  return <div key={name} className="shrink-0 overflow-hidden rounded-xl border border-sky-400/25 bg-[#081426]">
    <div className="flex items-center justify-between border-b border-sky-400/10 px-3 py-1.5"><span className="text-xs font-bold text-slate-100">{name} <span title="Universal Oscillator Sync V2" className="ml-1 text-[9px] font-normal text-slate-400">SYNC V2</span> <span className="ml-2 text-cyan-300">{Number.isFinite(last)?last.toFixed(name==="Price Momentum Oscillator"?4:2):'—'}</span></span><div className="flex items-center gap-2"><button type="button" onClick={()=>setEditing(v=>v===name?null:name)} title={`Ustawienia ${name}`} aria-label={`Ustawienia ${name}`} className="rounded p-1 text-slate-300 hover:bg-white/10 hover:text-white">⚙</button><button type="button" onClick={()=>onRemove(name)} title={`Usuń ${name}`} className="rounded px-2 text-slate-400 hover:bg-white/10 hover:text-white" aria-label={`Usuń ${name}`}>×</button></div></div>
    {editing===name&&<div className="flex flex-wrap items-end gap-3 border-b border-sky-400/20 bg-[#10243e] p-3">
      <label className="flex flex-col gap-1 text-[11px] text-slate-300">Wysokość panelu (px)
        <input type="range" min={OSC_MIN_HEIGHT} max={OSC_MAX_HEIGHT} step={4} value={height} onChange={e=>change(name,{manualPanelHeight:clampOscHeight(Number(e.target.value))})} className="w-32 accent-sky-400" />
        <span>{height} px</span>
      </label>
      <button type="button" className="rounded border border-sky-400/30 px-2 py-1.5 text-xs text-sky-100" onClick={()=>change(name,{manualPanelHeight:undefined})}>Dopasuj automatycznie</button>
      {([...(name==="Price Momentum Oscillator"?[]:["period"]),...(hasSignal?["fast","slow"]:[]),...(["MACD","OsMA","Price Momentum Oscillator"].includes(name)?["signal"]:[]),...(name==="Stochastic"?["smooth"]:[]),...(hasLevels?["lower","upper"]:[])] as OscillatorNumericSetting[]).map(key=><label key={key} className="flex flex-col gap-1 text-[11px] text-slate-300"><span>{{period:"Okres",fast:"Fast",slow:"Slow",signal:"Signal",smooth:"Wygładzanie",lower:"Poziom dolny",upper:"Poziom górny"}[key]}</span><input type="number" min={key==="lower"||key==="upper"?-200:1} max={key==="lower"||key==="upper"?200:300} value={config[key]} onChange={e=>change(name,{[key]:Number(e.target.value)})} className="w-20 rounded border border-sky-400/30 bg-[#071426] px-2 py-1.5 text-white"/></label>)}
      <label className="flex flex-col gap-1 text-[11px] text-slate-300">Kolor<input type="color" value={config.color||calc.colors[0]} onChange={e=>change(name,{color:e.target.value})} className="h-8 w-12 cursor-pointer rounded bg-transparent"/></label>
      {name==="Price Momentum Oscillator"&&<label className="flex flex-col gap-1 text-[11px] text-slate-300">Kolor spadku<input type="color" value={config.fallingColor||"#f97316"} onChange={e=>change(name,{fallingColor:e.target.value})}/></label>}
      <label className="flex flex-col gap-1 text-[11px] text-slate-300">Grubość linii<input type="number" min="1" max="6" value={config.lineWidth} onChange={e=>change(name,{lineWidth:Math.max(1,Math.min(6,Number(e.target.value)||1))})} className="w-20 rounded border border-sky-400/30 bg-[#071426] px-2 py-1.5 text-white"/></label>
      {calc.lines.length>1&&calc.histogram!==1&&<><label className="flex flex-col gap-1 text-[11px] text-slate-300">Grubość Signal<input type="number" min="1" max="6" value={config.signalWidth} onChange={e=>change(name,{signalWidth:Math.max(1,Math.min(6,Number(e.target.value)||1))})} className="w-20 rounded border border-sky-400/30 bg-[#071426] px-2 py-1.5 text-white"/></label><label className="flex flex-col gap-1 text-[11px] text-slate-300">Kolor Signal<input type="color" value={config.signalColor||calc.colors[1]||"#f59e0b"} onChange={e=>change(name,{signalColor:e.target.value})} className="h-8 w-12 cursor-pointer rounded bg-transparent"/></label></>}
      {calc.histogram!==undefined&&<label className="flex flex-col gap-1 text-[11px] text-slate-300">Grubość histogramu<input type="number" min="1" max="6" value={config.histogramWidth} onChange={e=>change(name,{histogramWidth:Math.max(1,Math.min(6,Number(e.target.value)||1))})} className="w-20 rounded border border-sky-400/30 bg-[#071426] px-2 py-1.5 text-white"/></label>}
      <div className="flex w-full flex-wrap items-end gap-3 border-t border-sky-400/20 pt-3">
        <span className="w-full text-xs font-semibold text-sky-200">Poziomy poziome / linie odniesienia</span>
        <label className="flex items-center gap-2 text-[11px] text-slate-300"><input type="checkbox" checked={config.showLevels!==false} onChange={e=>change(name,{showLevels:e.target.checked})} /> Pokaż poziomy</label>
        <label className="flex flex-col gap-1 text-[11px] text-slate-300">Styl poziomów
          <select value={config.levelStyle||"dashed"} onChange={e=>change(name,{levelStyle:e.target.value as OscillatorSettings["levelStyle"]})} className="rounded border border-sky-400/30 bg-[#071426] px-2 py-1.5 text-white">
            <option value="solid">Ciągła</option><option value="dashed">Przerywana</option><option value="dotted">Kropkowana</option>
          </select>
        </label>
        <label className="flex flex-col gap-1 text-[11px] text-slate-300">Grubość poziomów (1–5 px)
          <input type="number" min="1" max="5" step="1" value={config.levelWidth??1} onChange={e=>change(name,{levelWidth:Math.max(1,Math.min(5,Number(e.target.value)||1))})} className="w-28 rounded border border-sky-400/30 bg-[#071426] px-2 py-1.5 text-white" />
        </label>
        <label className="flex flex-col gap-1 text-[11px] text-slate-300">Kolor poziomów
          <input type="color" value={config.levelColor||"#64748b"} onChange={e=>change(name,{levelColor:e.target.value})} className="h-8 w-12 cursor-pointer rounded bg-transparent" />
        </label>
      </div>
      <button type="button" className="rounded border border-sky-400/30 px-3 py-1.5 text-xs text-slate-200" onClick={()=>change(name,defaultsFor(name))}>Reset</button>
      <button type="button" className="rounded bg-sky-600 px-3 py-1.5 text-xs text-white" onClick={()=>setEditing(null)}>Gotowe</button>
    </div>}
    {!snapshot||!candles.length||snapshot.plotWidth<=0?<p className="p-4 text-xs text-slate-400" style={{height}}>Oczekiwanie na dane wykresu...</p>:<svg data-oscillator-plot="true" onMouseMove={e=>{const rect=e.currentTarget.getBoundingClientRect();const px=(e.clientX-rect.left)*width/Math.max(1,rect.width);onCrosshairTimeChange?.(projection?syncTimeAtX(snapshot,syncUnprojectX(projection,px)):null);}} onMouseLeave={()=>onCrosshairTimeChange?.(null)} viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" className="block w-full" style={{height}} role="img" aria-label={`Wykres ${name}`}>
      <defs><clipPath id={`fx-osc-clip-${OSCILLATORS.indexOf(name)}`}><rect x={plotLeft} y="0" width={plotWidth} height={height}/></clipPath></defs>
      {[0.25,0.5,0.75].map(v=><line key={v} x1="0" x2={width} y1={height*v} y2={height*v} stroke="#25334a" strokeDasharray="3 5"/>)}
      {config.showLevels!==false&&levels.map((v,i)=>{
        const levelY=y(v);
        const label=Number.isInteger(v)?String(v):String(Number(v.toFixed(4)));
        const labelWidth=Math.max(22,label.length*5+8);
        return <g key={`${v}-${i}`}>
          <line x1="0" x2={width} y1={levelY} y2={levelY} stroke={config.levelColor||"#64748b"} strokeWidth={Math.max(1,Math.min(5,Number(config.levelWidth)||1))} strokeDasharray={config.levelStyle==="solid"?undefined:config.levelStyle==="dotted"?"1 5":"6 5"} vectorEffect="non-scaling-stroke" opacity=".8"/>
          <rect x={width-labelWidth-5} y={Math.max(1,Math.min(height-15,levelY-6))} width={labelWidth} height="12" rx="2" fill="#0b1e34" stroke={config.levelColor||"#64748b"} strokeOpacity=".65" pointerEvents="none"/>
          <text x={width-11} y={Math.max(1,Math.min(height-15,levelY-6))+9.5} fill="#cbd5e1" fontSize="8" fontWeight="500" textAnchor="end" pointerEvents="none">{label}</text>
        </g>;
      })}
      <g clipPath={`url(#fx-osc-clip-${OSCILLATORS.indexOf(name)})`}>
      {calc.lines.map((series,i)=>i===calc.histogram?series.map((v,j)=>j>=firstVisible&&j<=lastVisible&&Number.isFinite(v)&&Number.isFinite(x(j))?<line key={j} x1={x(j)} x2={x(j)} y1={y(0)} y2={y(v)} stroke={v>=0?'#34d399':'#fb7185'} strokeWidth={config.histogramWidth||2}/>:null):name==="Price Momentum Oscillator"&&i===0?series.map((v,j)=>j>0&&j>=firstVisible&&j<=lastVisible&&Number.isFinite(v)&&Number.isFinite(series[j-1])&&Number.isFinite(x(j))&&Number.isFinite(x(j-1))?<line key={j} x1={x(j-1)} y1={y(series[j-1])} x2={x(j)} y2={y(v)} stroke={v>=series[j-1]?config.color||calc.colors[0]:config.fallingColor||"#f97316"} strokeWidth={config.lineWidth||2} vectorEffect="non-scaling-stroke"/>:null):<path key={i} strokeDasharray={name==="Price Momentum Oscillator"&&i===1?"4 4":undefined} d={line(series)} fill="none" stroke={i===0&&config.color?config.color:i===1&&config.signalColor?config.signalColor:calc.colors[i]} strokeWidth={i===1?config.signalWidth||2:config.lineWidth||2} vectorEffect="non-scaling-stroke"/>)}
      </g>
      {crosshairTime!=null&&(()=>{const idx=hoverIndex;if(idx<0)return null;const cx=x(idx);return cx>=plotLeft&&cx<plotRight?<line x1={cx} x2={cx} y1={0} y2={height} stroke="#94a3b8" strokeDasharray="4 3" strokeWidth="1" vectorEffect="non-scaling-stroke" pointerEvents="none"/>:null;})()}
    </svg>}
    <OscillatorResizeHandle name={name} height={height}
      onResize={h=>setResizingHeights(prev=>({...prev,[name]:h}))}
      onCommit={h=>{change(name,{manualPanelHeight:h});setResizingHeights(prev=>({...prev,[name]:undefined}));}}
      onReset={()=>{change(name,{manualPanelHeight:undefined});setResizingHeights(prev=>({...prev,[name]:undefined}));}}
      onDiscard={()=>setResizingHeights(prev=>({...prev,[name]:undefined}))}
    />
  </div>;
 })}
 </div>;
}
