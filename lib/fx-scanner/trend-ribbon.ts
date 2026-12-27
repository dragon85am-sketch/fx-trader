// FX TRADE – original visual trend ribbon. No order execution or AUTO4 dependency.
export type RibbonBar = {time:number;open:number;high:number;low:number;close:number};
export type RibbonDirection = "UP"|"DOWN"|"WAIT";
export type RibbonSide = "BUY"|"SELL";
export const RIBBON_PRESETS = {
  FAST: [5,8,13,21,34,55],
  STANDARD: [8,13,21,34,55,89],
  SLOW: [13,21,34,55,89,144],
} as const;
export const RIBBON_TFS = ["M1","M5","M15","M30","H1","H4","D1"] as const;
export type RibbonTf=typeof RIBBON_TFS[number];
export const RIBBON_SECONDS:Record<RibbonTf,number>={M1:60,M5:300,M15:900,M30:1800,H1:3600,H4:14400,D1:86400};
export type RibbonSettings = {
  preset:keyof typeof RIBBON_PRESETS;
  mainPeriod:number; mainFilter:boolean; adxFilter:boolean; adxMin:number;
  sensitivity:number; signalMode:"ALL"|"BUY"|"SELL"|"OFF"; showRibbon:boolean; showMain:boolean; dashboard:boolean; axisValue:boolean; visibleTfs:RibbonTf[];
  upColor:string; downColor:string; neutralColor:string; mainWidth:2|3|4;
};
export const DEFAULT_RIBBON:Readonly<RibbonSettings> = Object.freeze({
  preset:"STANDARD",mainPeriod:100,mainFilter:true,adxFilter:true,adxMin:20,
  sensitivity:5,signalMode:"ALL",showRibbon:true,showMain:true,dashboard:true,axisValue:false,visibleTfs:[...RIBBON_TFS],
  upColor:"#2dd4bf",downColor:"#fb7185",neutralColor:"#7890a9",mainWidth:3,
});
const clampInt=(v:unknown,min:number,max:number,fallback:number)=>typeof v==="number"&&Number.isFinite(v)?Math.max(min,Math.min(max,Math.round(v))):fallback;
const color=(v:unknown,fallback:string)=>typeof v==="string"&&/^#[0-9a-f]{6}$/i.test(v)?v:fallback;
export function normalizeRibbonSettings(s:Partial<RibbonSettings>):RibbonSettings{
  const preset=s.preset==="FAST"||s.preset==="SLOW"?s.preset:"STANDARD";
  const flag=(v:unknown,def:boolean)=>typeof v==="boolean"?v:def;
  return {preset,mainPeriod:clampInt(s.mainPeriod,10,300,100),mainFilter:flag(s.mainFilter,true),
    adxFilter:flag(s.adxFilter,true),adxMin:clampInt(s.adxMin,10,50,20),sensitivity:clampInt(s.sensitivity,1,10,5),
    signalMode:s.signalMode==="BUY"||s.signalMode==="SELL"||s.signalMode==="OFF"?s.signalMode:"ALL",
    showRibbon:flag(s.showRibbon,true),showMain:flag(s.showMain,true),dashboard:flag(s.dashboard,true),axisValue:flag(s.axisValue,false),
    visibleTfs:Array.isArray(s.visibleTfs)?RIBBON_TFS.filter(t=>s.visibleTfs!.includes(t)):[...RIBBON_TFS],
    upColor:color(s.upColor,DEFAULT_RIBBON.upColor),downColor:color(s.downColor,DEFAULT_RIBBON.downColor),
    neutralColor:color(s.neutralColor,DEFAULT_RIBBON.neutralColor),mainWidth:clampInt(s.mainWidth,2,4,3) as 2|3|4};
}
export type RibbonFrame={
  time:number; close:number; values:number[]; main:number; ribbon:RibbonDirection;
  mainTrend:RibbonDirection; trend:RibbonDirection; atr:number|null; adx:number|null; rsi:number|null;
  signal:RibbonSide|null; ready:boolean;
};
export type RibbonResult = {periods:readonly number[];frames:RibbonFrame[];settings:RibbonSettings};
// Strict chronological data; missing time buckets reset the confirmation streak.
// Indicator values remain defined over observed market candles (no invented prices).
export function computeTrendRibbon(bars:readonly RibbonBar[],step:number,settings:Readonly<RibbonSettings>=DEFAULT_RIBBON):RibbonResult{
  const s=normalizeRibbonSettings(settings),periods=RIBBON_PRESETS[s.preset],frames:RibbonFrame[]=[];
  if(!Number.isFinite(step)||step<=0)return {periods,frames,settings:s};
  let fast:number[]=[],main=0,trSum=0,plusSum=0,minusSum=0,gainSum=0,lossSum=0,dxSum=0,dxCount=0,adx:number|null=null;
  let streak=0,previousDir:RibbonDirection="WAIT",lastSignal:RibbonSide|null=null,lastSignalIndex=-Infinity,neutralBars=0;
  let prev:RibbonBar|undefined,seen=0;
  const warmup=Math.max(s.mainPeriod,periods[periods.length-1],28)+5;
  const confirmBars=s.sensitivity<=3?3:s.sensitivity>=8?1:2;
  const spreadATR=Math.max(0.08,0.15+(5-s.sensitivity)*0.02);
  for(const b of bars){
    if(![b.time,b.open,b.high,b.low,b.close].every(Number.isFinite)||b.close<=0||b.low>b.high||b.low>Math.min(b.open,b.close)||b.high<Math.max(b.open,b.close)||(prev&&b.time<=prev.time))throw Error("Invalid or unordered ribbon bars");
    if(!prev){fast=periods.map(()=>b.close);main=b.close;}
    else{
      fast=fast.map((v,i)=>v+2/(periods[i]+1)*(b.close-v));main+=2/(s.mainPeriod+1)*(b.close-main);
      const tr=Math.max(b.high-b.low,Math.abs(b.high-prev.close),Math.abs(b.low-prev.close));
      const up=b.high-prev.high,down=prev.low-b.low,plus=up>down&&up>0?up:0,minus=down>up&&down>0?down:0;
      const change=b.close-prev.close,gain=Math.max(0,change),loss=Math.max(0,-change);
      if(seen<=14){trSum+=tr;plusSum+=plus;minusSum+=minus;gainSum+=gain;lossSum+=loss;}
      else {trSum+=tr-trSum/14;plusSum+=plus-plusSum/14;minusSum+=minus-minusSum/14;gainSum+=gain-gainSum/14;lossSum+=loss-lossSum/14;}
      if(seen>=14){
        const dx=plusSum+minusSum>0?100*Math.abs(plusSum-minusSum)/(plusSum+minusSum):0;
        if(dxCount<14){dxSum+=dx;dxCount++;if(dxCount===14)adx=dxSum/14;}
        else adx=((adx??0)*13+dx)/14;
      }
    }
    const atr=seen>=14?trSum/14:null;
    const rsi=seen>=14?(gainSum+lossSum===0?50:100*gainSum/(gainSum+lossSum)):null;
    const ready=seen>=warmup&&atr!==null&&atr>0;
    const spread=fast[0]-fast[fast.length-1];
    const alignedUp=fast.every((v,i)=>!i||fast[i-1]>v),alignedDown=fast.every((v,i)=>!i||fast[i-1]<v);
    const ribbon:RibbonDirection=ready&&Math.abs(spread)>=atr!*spreadATR?(alignedUp?"UP":alignedDown?"DOWN":"WAIT"):"WAIT";
    const earlier=frames[frames.length-5]?.main;
    const mainTrend:RibbonDirection=ready&&earlier!==undefined?(main>earlier?"UP":main<earlier?"DOWN":"WAIT"):"WAIT";
    const mainOK=!s.mainFilter||(ribbon==="UP"?b.close>main&&mainTrend==="UP":ribbon==="DOWN"?b.close<main&&mainTrend==="DOWN":false);
    const momentum=ribbon==="UP"?b.close>fast[0]:ribbon==="DOWN"?b.close<fast[0]:false;
    const dir:RibbonDirection=ready&&mainOK&&momentum&&(!s.adxFilter||(adx!==null&&adx>=s.adxMin))?ribbon:"WAIT";
    const gap=prev!==undefined&&b.time-prev.time!==step;
    if(gap){streak=0;previousDir="WAIT";neutralBars=0;}
    if(dir==="WAIT"){streak=0;neutralBars++;if(neutralBars>=8)lastSignal=null;}
    else{streak=dir===previousDir?streak+1:1;neutralBars=0;}
    const trend:RibbonDirection=dir!=="WAIT"&&streak>=confirmBars?dir:"WAIT";
    const side=trend==="UP"?"BUY":trend==="DOWN"?"SELL":null;
    let signal:RibbonSide|null=null;
    // A single event per confirmed direction; allow same direction only after
    // 8 WAIT candles, and always leave six candle closes between new labels.
    if(side&&side!==lastSignal&&seen-lastSignalIndex>=6){
      signal=side;lastSignal=side;lastSignalIndex=seen;
    }
    frames.push({time:b.time,close:b.close,values:[...fast],main,ribbon,mainTrend,trend,atr,adx,rsi,signal,ready});
    previousDir=dir;prev=b;seen++;
  }
  return {periods,frames,settings:s};
}
export type RibbonDisplayBar=RibbonBar&{renkoSourceTime?:number;renkoForming?:boolean};
export type RibbonProjection<T extends RibbonDisplayBar=RibbonDisplayBar>={bar:T;frame:RibbonFrame;knownAt:number};
export type RibbonMarker<T extends RibbonDisplayBar=RibbonDisplayBar>={bar:T;side:RibbonSide;signalTime:number;availableAt:number};
export function projectTrendRibbon<T extends RibbonDisplayBar>(result:RibbonResult,displayed:readonly T[],step:number,sourceStep:number,renko:boolean,now:number) {
  const projection:RibbonProjection<T>[]=[],markers:RibbonMarker<T>[]=[];
  const frames=result.frames;
  if(!frames.length||!(step>0&&sourceStep>0))return {projection,markers};
  const sourceClose=(b:T)=>(renko?b.renkoSourceTime??b.time:b.time)+sourceStep;
  let j=-1;
  for(const b of displayed){
    const knownAt=Math.min(sourceClose(b),now);
    while(j+1<frames.length&&frames[j+1].time+step<=knownAt)j++;
    if(j>=0){const f=frames[j];if(f.ready)projection.push({bar:b,frame:f,knownAt});}
  }
  if(result.settings.signalMode==="OFF")return {projection,markers};
  const showSide=(side:RibbonSide|null):side is RibbonSide=>side!==null&&(result.settings.signalMode==="ALL"||result.settings.signalMode===side);
  if(!renko){
    const byTime=new Map(displayed.map(b=>[b.time,b]));
    for(const f of frames){
      const b=byTime.get(f.time);
      if(showSide(f.signal)&&b&&f.time+step<=now)markers.push({bar:b,side:f.signal,signalTime:f.time,availableAt:f.time+step});
    }
  }else{
    // One label on the LAST complete brick of a source candle. No forming
    // brick, no nearest-past-time mapping and no opposite-colored brick.
    const closed=projection.filter(p=>!p.bar.renkoForming&&sourceClose(p.bar)<=now);
    const complete=closed.filter((p,i)=>!(i+1<closed.length&&sourceClose(closed[i+1].bar)===sourceClose(p.bar)));
    let pos=0;const used=new Set<number>();
    for(const f of frames){
      if(!showSide(f.signal))continue;
      const at=f.time+step,dir=f.signal==="BUY"?"UP":"DOWN",sign=f.signal==="BUY"?1:-1;
      while(pos<complete.length&&sourceClose(complete[pos].bar)<at)pos++;
      for(let k=pos;k<complete.length;k++){
        const p=complete[k],b=p.bar,availableAt=sourceClose(b);
        if(availableAt>at+2*step)break;
        if(p.frame.trend!==dir)break;
        if(sign*(b.close-b.open)<=0)continue;
        if(result.settings.mainFilter&&sign*(b.close-p.frame.main)<=0)continue;
        if(!used.has(b.time)){markers.push({bar:b,side:f.signal,signalTime:f.time,availableAt});used.add(b.time);}
        break;
      }
    }
  }
  return {projection,markers};
}
