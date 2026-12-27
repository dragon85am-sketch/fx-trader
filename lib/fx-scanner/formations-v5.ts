// FORMATIONS V5 — independent visual signal engine. Only CLOSED market OHLC inputs.
export type FormationBar = {time:number; open:number; high:number; low:number; close:number};
export type FormationSide = "BUY" | "SELL";
export type FormationV5Settings = {
  trend:boolean; reversal:boolean; renko:boolean; ema:boolean; pmo:boolean;
  adx:boolean; sweep:boolean; choch:boolean;
};
export const DEFAULT_FORMATION_V5: Readonly<FormationV5Settings> = Object.freeze({
  trend:true,reversal:true,renko:true,ema:true,pmo:true,adx:true,sweep:true,choch:true,
});
export const V5_CONFIG = Object.freeze({swing:3, ema:200, atr:14, adx:25, cooldown:5,
  minSwingATR:0.25, minPullbackATR:1, maxExtensionATR:2, maxSwingAge:150,
  trendConfirmBars:5, chochBars:6, wickRatio:2, wickRange:0.55, maxBodyRange:0.35});
export type FormationV5Signal = {
  time:number; confirmedThrough:number; label:FormationSide; side:FormationSide;
  price:number; structureBoundary:number; confirmationLevel:number; setup:"TREND"|"REVERSAL";
};
export const ema = (values:readonly number[], period:number) => {
  let prev=values[0]??0; return values.map((v,i)=>i ? (prev+=(2/(period+1))*(v-prev)) : prev);
};
export function v5Metrics(bars:readonly FormationBar[]) {
  const close=bars.map(b=>b.close), ema200=ema(close,200);
  const roc=close.map((v,i)=>i&&close[i-1]>0?100*(v/close[i-1]-1):0);
  const smooth=(x:number[],p:number)=>{let prev=x[0]??0;return x.map((v,i)=>i?(prev+=2/p*(v-prev)):prev)};
  const pmo=smooth(smooth(roc,35).map(v=>10*v),20), pmoSignal=ema(pmo,10);
  const atr:number[]=Array(bars.length).fill(NaN), adx:number[]=Array(bars.length).fill(NaN);
  let tr=0,plus=0,minus=0,dxSum=0,dxCount=0,prevAdx=NaN;
  for(let i=1;i<bars.length;i++){
    const b=bars[i],p=bars[i-1],r=Math.max(b.high-b.low,Math.abs(b.high-p.close),Math.abs(b.low-p.close));
    const up=b.high-p.high,down=p.low-b.low,dp=up>down&&up>0?up:0,dm=down>up&&down>0?down:0;
    if(i<=14){tr+=r;plus+=dp;minus+=dm;if(i<14)continue;}
    else{tr+=r-tr/14;plus+=dp-plus/14;minus+=dm-minus/14;}
    atr[i]=tr/14;
    const dx=plus+minus>0?100*Math.abs(plus-minus)/(plus+minus):0;
    if(dxCount<14){dxSum+=dx;dxCount++;if(dxCount===14)prevAdx=dxSum/14;}
    else prevAdx=(prevAdx*13+dx)/14;
    adx[i]=prevAdx;
  }
  return {ema200,atr,adx,pmo,pmoSignal};
}
export function v5Pin(b:FormationBar,s:number) {
  const range=b.high-b.low,body=Math.abs(b.close-b.open);
  const lower=Math.min(b.open,b.close)-b.low,upper=b.high-Math.max(b.open,b.close);
  const wick=s===1?lower:upper,other=s===1?upper:lower;
  return range>0 && wick>=V5_CONFIG.wickRatio*body && wick>=range*V5_CONFIG.wickRange &&
    body<=range*V5_CONFIG.maxBodyRange && wick>other;
}
// Causal pivots: k enters the history only at k+3. Missing bar intervals
// invalidate setups. Price equality does not count as a structural break.
export function detectFormationV5(bars:readonly FormationBar[],step:number,settings:Readonly<FormationV5Settings>=DEFAULT_FORMATION_V5):FormationV5Signal[]{
  if(!(step>0)||bars.length<201)return [];
  const c=V5_CONFIG,m=v5Metrics(bars),out:FormationV5Signal[]=[],highs:number[]=[],lows:number[]=[];
  type Pending={i:number; known:number; s:number; trigger:number; boundary:number; price:number; setup:"TREND"|"REVERSAL"; pinConfirmed:boolean; key:string};
  let pend:Pending[]=[],last=-Infinity;
  const used=new Set<string>();
  const low=(i:number,s:number)=>s===1?bars[i].low:bars[i].high;
  const high=(i:number,s:number)=>s===1?bars[i].high:bars[i].low;
  const continuous=(a:number,b:number)=>bars[b].time-bars[a].time===(b-a)*step;
  const trend=(j:number,s:number)=>!settings.ema||s*(bars[j].close-m.ema200[j])>0;
  const momentum=(j:number,s:number)=>!settings.pmo||(s*(m.pmo[j]-m.pmoSignal[j])>0&&s*(m.pmo[j]-m.pmo[j-1])>0);
  const strength=(j:number)=>!settings.adx||m.adx[j]>=c.adx;
  for(let j=2*c.swing;j<bars.length;j++){
    const k=j-c.swing;
    if(!continuous(j-1,j)){pend=[];highs.length=0;lows.length=0;}
    const valid=continuous(k-c.swing,j);
    let hi=valid,lo=valid;
    for(let i=k-c.swing;i<=j;i++){if(i===k)continue;hi=hi&&bars[k].high>bars[i].high;lo=lo&&bars[k].low<bars[i].low;}
    if(hi)highs.push(k);if(lo)lows.push(k);
    if(j<200||!(m.atr[j]>0))continue;
    const a=m.atr[j];
    for(const s of [1,-1]){
      const own=s===1?lows:highs,other=s===1?highs:lows;
      const prev=own.at(-1),prev2=own.at(-2),imp=other.at(-1),imp2=other.at(-2);
      if(prev===undefined||prev2===undefined||imp===undefined||imp2===undefined)continue;
      if(j-Math.min(prev2,imp2)>c.maxSwingAge)continue;
      const boundary=high(imp,s);
      // Higher high then higher low (symmetrical for SELL) with a genuine pullback.
      if(settings.trend&&prev===k&&prev2<imp&&imp<prev&&imp2<imp&&
          s*(boundary-high(imp2,s))>=a*c.minSwingATR&&s*(low(prev,s)-low(prev2,s))>=a*c.minSwingATR&&
          s*(boundary-low(prev,s))>=a*c.minPullbackATR&&trend(j,s)){
        // Freeze the local correction's first post-pivot candle level.
        const trigger=high(k+1,s);
        if(s*(boundary-trigger)>0)pend.push({i:k,known:j,s,trigger,boundary,price:low(k,s),setup:"TREND",pinConfirmed:true,key:"T|"+s+"|"+imp});
      }
      // Pin reversal needs a previous opposite structure, a local extreme and
      // optional sweep/reclaim. It never uses the EMA continuation filter.
      if(settings.reversal&&continuous(j-3,j)&&v5Pin(bars[j],s)&&
          [1,2,3].every(n=>s*(low(j-n,s)-low(j,s))>0)&&
          s*(low(prev,s)-low(prev2,s))<=-a*c.minSwingATR&&
          s*(boundary-high(imp2,s))<=-a*c.minSwingATR&&
          (!settings.sweep||(s*(low(prev,s)-low(j,s))>0&&s*(bars[j].close-low(prev,s))>0))&&
          (!settings.choch||s*(boundary-bars[j].close)>0)){
        pend.push({i:j,known:j,s,trigger:high(j,s),boundary,price:low(j,s),setup:"REVERSAL",pinConfirmed:false,key:"R|"+s+"|"+prev});
      }
    }
    const ready:Pending[]=[],keep:Pending[]=[];
    for(const p of pend){
      const {s,i,known,price,trigger,boundary,setup}=p,b=bars[j];
      if(used.has(p.key)||!continuous(i,j)||s*(low(j,s)-price)<0)continue;
      if(setup==="TREND"){
        if(j-known>c.trendConfirmBars||!trend(j,s))continue;
        if(s*(b.close-trigger)<=0){keep.push(p);continue;}
        // Don't chase the first impulse high or a large extension from the HL.
        if(s*(boundary-b.close)<=0||!strength(j))continue;
      }else{
        if(j===i){keep.push(p);continue;}
        if(j-i>c.chochBars)continue;
        if(j===i+1){if(!(s*(b.close-trigger)>0))continue;p.pinConfirmed=true;}
        if(!p.pinConfirmed||s*(b.close-trigger)<=0)continue;
        if(settings.choch&&s*(b.close-boundary)<=0){keep.push(p);continue;}
      }
      // Confirmation is final: a failed filter cannot resurrect this setup later.
      if(!momentum(j,s)||s*(b.close-price)>a*c.maxExtensionATR||s*(b.close-b.open)<=0)continue;
      ready.push(p);
    }
    pend=keep;
    if(ready.length&&ready.every(p=>p.s===ready[0].s)&&j-last>=c.cooldown){
      const p=ready.find(p=>p.setup==="REVERSAL")??ready[0],side=p.s===1?"BUY":"SELL";
      out.push({time:bars[p.i].time,confirmedThrough:bars[j].time,label:side,side,price:p.price,structureBoundary:p.boundary,confirmationLevel:p.setup==="REVERSAL"&&settings.choch?p.boundary:p.trigger,setup:p.setup});
      last=j;
    }
    // Consume every completed setup for its wave, including cooldown rejects.
    for(const p of ready)used.add(p.key);
  }
  return out;
}
export type V5Brick=FormationBar&{renkoSourceTime?:number;renkoForming?:boolean};
// Project continuation signals onto the displayed, closed Renko bricks, never
// a forming/live brick. Require two same-direction bricks and a valid RAW trend.
// A brick group is evaluated only after its complete source candle has closed.
export function projectV5Renko<T extends V5Brick>(bricks:readonly T[],signals:readonly FormationV5Signal[],raw:readonly FormationBar[],step:number,sourceStep:number,now:number,settings:Readonly<FormationV5Settings>=DEFAULT_FORMATION_V5){
  const out:{signal:FormationV5Signal;bar:T;availableAt:number}[]=[];
  if(!settings.renko||!settings.trend||!(step>0&&sourceStep>0)||!raw.length)return out;
  const closeTime=(b:T)=>(b.renkoSourceTime??b.time)+sourceStep;
  const completed=bricks.filter(b=>!b.renkoForming&&closeTime(b)<=now);
  const m=v5Metrics(raw),idx=new Map(raw.map((b,i)=>[b.time,i]));
  let last=-Infinity;
  for(const signal of signals){
    if(signal.setup!=="TREND")continue;
    const s=signal.side==="BUY"?1:-1,start=signal.confirmedThrough+step;
    const initial=idx.get(signal.confirmedThrough);if(initial===undefined)continue;
    let lo=0,hi=completed.length;
    while(lo<hi){const mid=(lo+hi)>>>1;if(closeTime(completed[mid])<start)lo=mid+1;else hi=mid;}
    for(let i=Math.max(1,lo);i<completed.length;i++){
      const b=completed[i],availableAt=closeTime(b);
      if(availableAt>start+2*step)break;
      if(i+1<completed.length&&closeTime(completed[i+1])===availableAt)continue;
      // Use only raw bars whose period has closed at the source time.
      let j=initial;
      while(j+1<raw.length&&raw[j+1].time+step<=availableAt)j++;
      let valid=true;
      for(let k=initial+1;k<=j;k++){
        const r=raw[k];if(r.time-raw[k-1].time!==step||s*((s===1?r.low:r.high)-signal.price)<0||s*(r.close-signal.confirmationLevel)<=0||
          (settings.ema&&s*(r.close-m.ema200[k])<=0)){valid=false;break;}
      }
      if(!valid)break;
      if(s*(b.close-b.open)<=0||s*(completed[i-1].close-completed[i-1].open)<=0)continue;
      if(s*(b.close-signal.confirmationLevel)<=0||s*(signal.structureBoundary-b.close)<=0||
        s*(b.close-signal.price)>m.atr[j]*V5_CONFIG.maxExtensionATR||
        (settings.ema&&s*(b.close-m.ema200[j])<=0))continue;
      if(settings.pmo&&!(s*(m.pmo[j]-m.pmoSignal[j])>0&&s*(m.pmo[j]-m.pmo[j-1])>0))break;
      if(availableAt-last>=V5_CONFIG.cooldown*step){out.push({signal,bar:b,availableAt});last=availableAt;}
      break;
    }
  }
  return out;
}
