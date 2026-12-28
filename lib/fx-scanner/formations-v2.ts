// FX Trade: V2 Candles / HA. Input consists exclusively of completed raw OHLC.
export type V2Bar = {time:number;open:number;high:number;low:number;close:number};
export type V2Settings = {trend:boolean;reversal:boolean;ema:boolean;pmo:boolean;adx:boolean;sweep:boolean;choch:boolean;fvg:boolean};
export const DEFAULT_FORMATION_V2: Readonly<V2Settings> = Object.freeze({trend:true,reversal:true,ema:true,pmo:false,adx:true,sweep:true,choch:true,fvg:true});
export function normalizeV2Settings(value:unknown): V2Settings {
  const out={...DEFAULT_FORMATION_V2};
  if(value && typeof value==="object") for(const k of Object.keys(out) as (keyof V2Settings)[]){
    const v=(value as Partial<V2Settings>)[k]; if(typeof v==="boolean")out[k]=v;
  }
  return out;
}
type Side="BUY"|"SELL";
export type V2Signal={time:number;confirmedThrough:number;label:Side;side:Side;price:number;structureBoundary:number;confirmationLevel:number;setup:"TREND"|"REVERSAL"};
const SWING=3, COOLDOWN=5;
const ema=(values:number[],period:number,k=2/(period+1))=>{let prev=values[0]??0;return values.map((v,i)=>i?(prev+=k*(v-prev)):prev);};
export function v2Metrics(raw:readonly V2Bar[]){
  const close=raw.map(b=>b.close), ema50=ema(close,50);
  const roc=close.map((v,i)=>i&&close[i-1]>0?100*(v/close[i-1]-1):0);
  const pmo=ema(ema(roc,35,2/35).map(v=>10*v),20,2/20),signal=ema(pmo,10);
  const atr:number[]=Array(raw.length).fill(NaN),adx:number[]=Array(raw.length).fill(NaN),plusDI:number[]=Array(raw.length).fill(NaN),minusDI:number[]=Array(raw.length).fill(NaN);
  let trSum=0,plus=0,minus=0,dxSum=0,dxCount=0,prevAdx=NaN;
  for(let i=1;i<raw.length;i++){
    const b=raw[i],p=raw[i-1],tr=Math.max(b.high-b.low,Math.abs(b.high-p.close),Math.abs(b.low-p.close));
    const u=b.high-p.high,d=p.low-b.low,dp=u>d&&u>0?u:0,dm=d>u&&d>0?d:0;
    if(i<=14){trSum+=tr;plus+=dp;minus+=dm;if(i<14)continue;}
    else{trSum+=tr-trSum/14;plus+=dp-plus/14;minus+=dm-minus/14;}
    atr[i]=trSum/14;plusDI[i]=trSum>0?100*plus/trSum:0;minusDI[i]=trSum>0?100*minus/trSum:0;
    const dx=plus+minus>0?100*Math.abs(plus-minus)/(plus+minus):0;
    if(dxCount<14){dxSum+=dx;dxCount++;if(dxCount===14)prevAdx=dxSum/14;}
    else prevAdx=(prevAdx*13+dx)/14;
    adx[i]=prevAdx;
  }
  return {ema50,atr,adx,plusDI,minusDI,pmo,signal};
}
const pin=(b:V2Bar,s:number)=>{
  const r=b.high-b.low,body=Math.abs(b.close-b.open),lower=Math.min(b.open,b.close)-b.low,upper=b.high-Math.max(b.open,b.close);
  const wick=s===1?lower:upper,other=s===1?upper:lower;
  return r>0&&wick>=2*body&&wick>=.55*r&&body<=.35*r&&wick>other;
};
export function detectFormationV2(bars:readonly V2Bar[],step:number,settings:Readonly<V2Settings>=DEFAULT_FORMATION_V2):V2Signal[]{
  if(!(step>0)||bars.length<7||(!settings.trend&&!settings.reversal))return [];
  const m=v2Metrics(bars),out:V2Signal[]=[],highs:number[]=[],lows:number[]=[];
  type Pending={i:number;known:number;s:number;trigger:number;boundary:number;price:number;setup:"TREND"|"REVERSAL";key:string;pinConfirmed:boolean};
  let pend:Pending[]=[],last=-Infinity;
  const used=new Set<string>();
  const low=(i:number,s:number)=>s===1?bars[i].low:bars[i].high;
  const high=(i:number,s:number)=>s===1?bars[i].high:bars[i].low;
  const continuous=(a:number,b:number)=>a>=0&&bars[b].time-bars[a].time===(b-a)*step;
  const emaSlope=(j:number,s:number)=>!settings.ema||(j>=54&&s*(m.ema50[j]-m.ema50[j-5])>0);
  const emaClose=(j:number,s:number)=>!settings.ema||s*(bars[j].close-m.ema50[j])>0;
  const momentum=(j:number,s:number)=>!settings.pmo||(j>=70&&s*(m.pmo[j]-m.signal[j])>0&&s*(m.pmo[j]-m.pmo[j-1])>0);
  const strength=(j:number,s:number)=>!settings.adx||(m.adx[j]>=20&&s*(m.plusDI[j]-m.minusDI[j])>=3);
  for(let j=2*SWING;j<bars.length;j++){
    const k=j-SWING;
    if(!continuous(j-1,j)){pend=[];highs.length=0;lows.length=0;}
    let hi=continuous(k-SWING,j),lo=hi;
    for(let i=k-SWING;i<=j;i++){if(i===k)continue;hi=hi&&bars[k].high>bars[i].high;lo=lo&&bars[k].low<bars[i].low;}
    if(hi)highs.push(k);if(lo)lows.push(k);
    if(!(m.atr[j]>0))continue;
    for(const s of [1,-1]){
      const own=s===1?lows:highs,other=s===1?highs:lows;
      const prev=own.at(-1),prev2=own.at(-2),imp=other.at(-1),imp2=other.at(-2);
      if(prev===undefined||prev2===undefined||imp===undefined||imp2===undefined)continue;
      if(j-Math.min(prev2,imp2)>150)continue;
      const boundary=high(imp,s),a=m.atr[k],price=low(k,s);
      // Original V2 continuation: confirmed HH/HL or LL/LH, local correction break.
      if(settings.trend&&prev===k&&prev2<imp&&imp<k&&a>0&&
        s*(boundary-high(imp2,s))>=.25*a&&s*(price-low(prev2,s))>=.25*a&&s*(boundary-price)>=a&&
        emaSlope(k,s)&&(!settings.ema||s*(price-m.ema50[k])>0)&&emaSlope(j,s)){
        let trigger=high(k,s);
        for(let i=Math.max(imp+1,k-2);i<k;i++){const p=high(i,s);if(s*(p-trigger)>0)trigger=p;}
        // The three right-hand candles were indispensable for pivot confirmation.
        if(continuous(k,j)&&[k+1,k+2,k+3].every(i=>s*(low(i,s)-price)>=0&&emaClose(i,s)))
          pend.push({i:k,known:j,s,trigger,boundary,price,setup:"TREND",key:"T|"+s+"|"+imp,pinConfirmed:true});
      }
      // V5-style pin reversal: previous opposite structure, optional sweep and CHoCH.
      if(settings.reversal&&continuous(j-3,j)&&pin(bars[j],s)&&
        [1,2,3].every(n=>s*(low(j-n,s)-low(j,s))>0)&&
        s*(low(prev,s)-low(prev2,s))<=-.25*m.atr[j]&&
        s*(boundary-high(imp2,s))<=-.25*m.atr[j]&&
        (!settings.sweep||(s*(low(prev,s)-low(j,s))>0&&s*(bars[j].close-low(prev,s))>0))&&
        (!settings.choch||s*(boundary-bars[j].close)>0)){
        pend.push({i:j,known:j,s,trigger:high(j,s),boundary,price:low(j,s),setup:"REVERSAL",key:"R|"+s+"|"+prev,pinConfirmed:false});
      }
    }
    const ready:Pending[]=[],keep:Pending[]=[];
    for(const p of pend){
      const {i,s,price,trigger,boundary,setup}=p,b=bars[j];
      if(used.has(p.key)||!continuous(i,j)||s*(low(j,s)-price)<0)continue;
      if(setup==="TREND"){
        if(j-i>8||!emaClose(j,s))continue;
        if(s*(b.close-trigger)<=0){keep.push(p);continue;}
        if(!emaSlope(j,s)||!strength(j,s))continue;
      }else{
        if(j===i){keep.push(p);continue;}
        if(j-i>6)continue;
        if(j===i+1){if(!(s*(b.close-trigger)>0))continue;p.pinConfirmed=true;}
        if(!p.pinConfirmed||s*(b.close-trigger)<=0)continue;
        if(settings.choch&&s*(b.close-boundary)<=0){keep.push(p);continue;}
        if(s*(b.close-price)>2*m.atr[j]||s*(b.close-b.open)<=0)continue;
      }
      if(!momentum(j,s))continue;
      ready.push(p);
    }
    pend=keep;
    if(ready.length&&ready.every(p=>p.s===ready[0].s)&&j-last>=COOLDOWN){
      const p=ready.find(p=>p.setup==="REVERSAL")??ready[0],side=p.s===1?"BUY":"SELL";
      out.push({time:bars[p.i].time,confirmedThrough:bars[j].time,label:side,side,price:p.price,structureBoundary:p.boundary,confirmationLevel:p.setup==="REVERSAL"&&settings.choch?p.boundary:p.trigger,setup:p.setup});
      last=j;
    }
    for(const p of ready)used.add(p.key);
  }
  return out;
}
export type V2Fvg={time:number;side:Side;low:number;high:number};
// Strict three consecutive closed bars; middle candle must point toward the imbalance.
// Only active zones, full fill removes the rectangle. Recent 500-bar window is intentional.
export function detectV2Fvg(bars:readonly V2Bar[],step:number):V2Fvg[]{
  if(!(step>0))return [];
  const start=Math.max(0,bars.length-500);
  let zones:V2Fvg[]=[];
  for(let i=start;i<bars.length;i++){
    const c=bars[i];
    zones=zones.filter(z=>z.side==="BUY"?c.low>z.low:c.high<z.high);
    if(i<start+2)continue;
    const a=bars[i-2],b=bars[i-1];
    if(b.time-a.time!==step||c.time-b.time!==step)continue;
    if(c.low>a.high&&b.close>b.open)zones.push({time:c.time,side:"BUY",low:a.high,high:c.low});
    if(c.high<a.low&&b.close<b.open)zones.push({time:c.time,side:"SELL",low:c.high,high:a.low});
  }
  return zones.slice(-30);
}

// Compact FVG retest detector, independent from trend/pin-bar and AUTO 4/4.
// Inputs must be chronological, completed, real OHLC candles.
export const V2_FVG_BOX_BARS = 6;
export const V2_FVG_REACTION_BARS = 30;
export const V2_FVG_DISPLAY_BARS = 500;
export const V2_FVG_INPUT_BARS = V2_FVG_DISPLAY_BARS + V2_FVG_REACTION_BARS + 2;
export type V2FvgReactionKind = "REJECTION" | "BREAK" | "CONTINUATION";
export type V2FvgBox = V2Fvg & {startTime:number; reactionSide?:Side; reactionKind?:V2FvgReactionKind; reactionTime?:number};
export type V2FvgReaction = {time:number;zoneTime:number;side:Side;kind:V2FvgReactionKind;low:number;high:number};
export type V2FvgReactionResult = {boxes:V2FvgBox[];signals:V2FvgReaction[]};
export function detectV2FvgReactions(bars:readonly V2Bar[],step:number):V2FvgReactionResult {
  if(!(step>0)||bars.length<3)return {boxes:[],signals:[]};
  const from=Math.max(0,bars.length-V2_FVG_INPUT_BARS);
  const cutoff=Math.max(0,bars.length-V2_FVG_DISPLAY_BARS);
  type Active={box:V2FvgBox;index:number;lastCorrection:number;testIndex:number;trigger:number;
    touched:boolean;impulseExtreme:number;shallowIndex:number;shallowTrigger:number};
  let active:Active[]=[];
  const reacted:V2FvgBox[]=[],signals:V2FvgReaction[]=[];
  for(let i=from;i<bars.length;i++){
    const c=bars[i],prev=bars[i-1];
    // Do not infer price movement through missing market intervals.
    if(!prev||c.time-prev.time!==step)active=[];
    const keep:Active[]=[], events:V2FvgReaction[]=[];
    // Only the most recent valid zone per direction can start a no-touch
    // continuation. Older zones still support actual retests.
    const latest=new Map<Side,Active>();
    for(const z of active){
      const s=z.box.side==="BUY"?1:-1,far=s===1?z.box.low:z.box.high;
      if(i-z.index<=V2_FVG_REACTION_BARS&&s*(c.close-far)>0)latest.set(z.box.side,z);
    }
    for(const z of active){
      const f=z.box, s=f.side==="BUY"?1:-1;
      if(i-z.index>V2_FVG_REACTION_BARS)continue;
      const near=s===1?f.high:f.low, far=s===1?f.low:f.high;
      // A full close through the far edge invalidates the gap. No inverse signal.
      if(s*(c.close-far)<=0)continue;
      const toward=s*(c.close-c.open)<0&&s*(c.close-prev.close)<0;
      if(toward)z.lastCorrection=i;
      const touches=c.low<=f.high&&c.high>=f.low;
      const confirms=z.testIndex>=0&&i>z.testIndex&&i-z.testIndex<=3&&
        s*(c.close-c.open)>0&&s*(c.close-prev.close)>0&&
        s*(c.close-near)>0&&s*(c.close-z.trigger)>0;
      if(confirms){
        const side=f.side,kind="REJECTION" as const;
        const resolved:V2FvgBox={...f,reactionSide:side,reactionKind:kind,reactionTime:c.time};
        reacted.push(resolved);
        events.push({time:c.time,zoneTime:f.time,side,kind,low:f.low,high:f.high});
        continue;
      }
      // Retest must be a pullback from the correct side, with a recent
      // counter-direction candle. Freeze the retest extreme on contact.
      // Confirmation is on a different closed candle, not the touch itself.
      if(z.testIndex>=0&&i-z.testIndex>=3){
        z.testIndex=-1;z.trigger=NaN;
      }
      if(z.testIndex<0&&touches&&s*(prev.close-near)>=0&&i-z.lastCorrection<=3){
        z.testIndex=i;z.trigger=s===1?c.high:c.low;
      }

      // Shallow correction: stays entirely outside the FVG on its trend
      // side, then resumes through the prior impulse extreme on a later
      // directional close. A wick through that level is not confirmation.
      const outside=s===1?c.low>near:c.high<near;
      const extreme=s===1?c.high:c.low;
      if(!outside){z.touched=true;z.shallowIndex=-1;z.shallowTrigger=NaN;}
      if(!z.touched&&outside){
        const eligible=latest.get(f.side)===z;
        if(!eligible||(z.shallowIndex>=0&&i-z.shallowIndex>3)){
          z.shallowIndex=-1;z.shallowTrigger=NaN;
        }
        const continuation=eligible&&z.shallowIndex>=0&&i>z.shallowIndex&&
          s*(c.close-c.open)>0&&s*(c.close-prev.close)>0&&
          s*(c.close-z.shallowTrigger)>0;
        if(continuation){
          const side=f.side,kind="CONTINUATION" as const;
          reacted.push({...f,reactionSide:side,reactionKind:kind,reactionTime:c.time});
          events.push({time:c.time,zoneTime:f.time,side,kind,low:f.low,high:f.high});
          continue;
        }
        // Freeze the extreme known at the first corrective close, including
        // its wick. No future pivot information is used.
        if(eligible&&z.shallowIndex<0&&toward){
          z.shallowIndex=i;
          z.shallowTrigger=s===1?Math.max(z.impulseExtreme,extreme):Math.min(z.impulseExtreme,extreme);
        }
        z.impulseExtreme=s===1?Math.max(z.impulseExtreme,extreme):Math.min(z.impulseExtreme,extreme);
      }
      keep.push(z);
    }
    active=keep;
    // At most one visual FVG signal per candle. Mixed directions cancel.
    if(events.length&&events.every(e=>e.side===events[0].side)){
      // Real contact takes precedence if both variants confirm together.
      const event=[...events].reverse().find(e=>e.kind==="REJECTION")??events[events.length-1];
      if(i>=cutoff)signals.push(event);
    }
    // A new FVG is only known at the close of its third candle. It cannot
    // produce a reaction on that same candle.
    if(i<from+2)continue;
    const a=bars[i-2],b=bars[i-1];
    if(b.time-a.time!==step||c.time-b.time!==step)continue;
    let box:V2FvgBox|undefined;
    if(c.low>a.high&&b.close>b.open)box={time:c.time,startTime:a.time,side:"BUY",low:a.high,high:c.low};
    else if(c.high<a.low&&b.close<b.open)box={time:c.time,startTime:a.time,side:"SELL",low:c.high,high:a.low};
    if(box)active.push({box,index:i,lastCorrection:-Infinity,testIndex:-1,trigger:NaN,
      touched:false,impulseExtreme:box.side==="BUY"?c.high:c.low,shallowIndex:-1,shallowTrigger:NaN});
  }
  const cutoffTime=bars[cutoff].time;
  const boxes=[...reacted,...active.map(z=>z.box)]
    .filter(z=>z.time>=cutoffTime).sort((a,b)=>a.time-b.time).slice(-30);
  return {boxes,signals:signals.slice(-40)};
}
